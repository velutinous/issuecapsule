// Bounded, user-started minimisation: remove project files that the failure
// does not need, re-running the reproduction in Docker after every change.
// "verified-1-minimal" is claimed only after a full pass in which removing any
// single remaining (non-protected) file stopped the failure from reproducing.
import os from 'node:os';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { CapsuleError, sha256, writeJson } from './util.js';
import { loadConfig, workDir } from './config.js';
import { selectFiles } from './select.js';
import { collectLiterals, latestRun, testArgv } from './record.js';
import { loadSelection, saveSelection } from './pack.js';
import { INSTALL_ARGV, imageFor } from './format.js';
import { runFiles } from './run.js';

const ALWAYS_KEEP = /^(package\.json|package-lock\.json|npm-shrinkwrap\.json|playwright\.config\.[cm]?[jt]s)$/;

export async function minimise(projectDir, { maxRuns = 30, timeBudgetMs = 30 * 60_000, caCert, signal, onAttempt, limits } = {}) {
  const cfg = await loadConfig(projectDir);
  const { run } = await latestRun(projectDir);
  if (run.outcome.status !== 'failed') throw new CapsuleError('The recorded run did not fail; there is nothing to minimise.', { code: 'E_NOT_FAILING' });
  const sel = await selectFiles(projectDir, cfg, { literals: await collectLiterals(projectDir, cfg), override: await loadSelection(projectDir) });
  const all = new Map();
  for (const f of sel.included) all.set(f.path, await fs.readFile(path.join(projectDir, f.path)));
  const spec = cfg.test.spec ? cfg.test.spec.replace(/^\.\//, '') : null;
  const isProtected = (p) => ALWAYS_KEEP.test(p) || p === spec;
  const argv = testArgv(cfg, '<OUTPUT>');
  const capsule = {
    outcome: run.outcome,
    environment: run.manifest,
    reproduce: { image: imageFor(run.manifest.playwright.test), install: INSTALL_ARGV, test: argv.slice(0, argv.indexOf('--output')), expect: run.outcome.primary },
  };
  if (!capsule.reproduce.image) throw new CapsuleError('Unknown @playwright/test version; cannot pick an image.', { code: 'E_NO_IMAGE' });

  const deadline = Date.now() + timeBudgetMs;
  const attempts = [];
  const nm = await fs.mkdtemp(path.join(os.tmpdir(), 'issuecapsule-nm-'));
  const nmDir = path.join(nm, 'node_modules');
  const filesFor = (keep) => new Map([...keep].map((p) => [`project/${p}`, all.get(p)]));
  let runs = 0;
  const attempt = async (keep, removed, baseline = false) => {
    runs++;
    const started = Date.now();
    const res = await runFiles(filesFor(keep), capsule, { caCert, signal, limits, ...(baseline ? { keepNodeModules: nmDir } : { nodeModulesFrom: nmDir }) });
    const a = { removed, verdict: res.verdict, durationMs: Date.now() - started };
    attempts.push(a);
    onAttempt?.(a, runs);
    return res.verdict === 'reproduced';
  };

  try {
    let keep = new Set(all.keys());
    if (!(await attempt(keep, [], true))) {
      const result = { status: 'not-reproducible', summary: 'Minimisation stopped: the unchanged selection did not reproduce the failure in the container, so no file was removed.', attempts, removed: [], kept: [...keep], runs };
      await writeJson(path.join(workDir(projectDir), 'minimisation-last-attempt.json'), result);
      return result;
    }
    const budgetLeft = () => runs < maxRuns && Date.now() < deadline && !signal?.aborted;
    // Phase 1: try removing whole directories of candidates (cheap wins).
    const candidates = () => [...keep].filter((p) => !isProtected(p));
    const groups = new Map();
    for (const p of candidates()) { const d = p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '.'; groups.set(d, [...(groups.get(d) || []), p]); }
    for (const [, group] of [...groups].sort((a, b) => b[1].length - a[1].length)) {
      if (!budgetLeft() || group.length < 2) continue;
      const next = new Set([...keep].filter((p) => !group.includes(p)));
      if (await attempt(next, group)) keep = next;
    }
    // Phase 2: single files until a full pass removes nothing (1-minimal) or the budget ends.
    let verified = false;
    while (budgetLeft()) {
      let removedAny = false;
      let complete = true;
      for (const p of candidates()) {
        if (!budgetLeft()) { complete = false; break; }
        const next = new Set([...keep].filter((x) => x !== p));
        if (await attempt(next, [p])) { keep = next; removedAny = true; }
      }
      if (complete && !removedAny) { verified = true; break; }
      if (!complete) break;
    }
    const removed = [...all.keys()].filter((p) => !keep.has(p));
    const status = verified ? 'verified-1-minimal' : 'partial';
    const summary = verified
      ? `Verified 1-minimal for file removal: ${removed.length} file(s) removed; removing any one of the ${candidates().length} remaining non-protected file(s) stopped the failure reproducing (${runs} container runs). Protected files (package.json, lockfile, Playwright config, the test) were not tried. Verified on the unredacted files.`
      : `Partially minimised: ${removed.length} file(s) removed in ${runs} container runs before the budget ran out. NOT verified minimal.`;
    const kept = [...keep].sort();
    const fingerprint = sha256(sel.included.filter((f) => keep.has(f.path)).map((f) => `${f.path}:${f.sha256}`).sort().join('\n'));
    const result = { status, summary, verifiedAt: new Date().toISOString(), runs, removed, kept, protected: kept.filter(isProtected), image: capsule.reproduce.image, attempts, selectionFingerprint: fingerprint };
    await saveSelection(projectDir, { include: kept, exclude: [] });
    await writeJson(path.join(workDir(projectDir), 'minimisation.json'), result);
    return result;
  } finally {
    await fs.rm(nm, { recursive: true, force: true }).catch(() => {});
  }
}
