// Build a capsule from a recorded run and the explicit file selection.
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { CapsuleError, humanBytes, readJson, sha256, writeJson, exists } from './util.js';
import { loadConfig, workDir } from './config.js';
import { selectFiles } from './select.js';
import { Redactor, RULES_VERSION } from './redact.js';
import { collectLiterals, latestRun, testArgv } from './record.js';
import { createTarGz } from './tar.js';
import { FORMAT, ROOT, INSTALL_ARGV, imageFor } from './format.js';
import { VERSION } from './version.js';

/** Everything a reviewer needs before sharing: files, sizes, findings, redactions. */
export async function preview(projectDir, { runId, kind = 'executable', selectionOverride } = {}) {
  const cfg = await loadConfig(projectDir);
  const { runDir, run } = await latestRun(projectDir, runId);
  const literals = await collectLiterals(projectDir, cfg);
  const override = selectionOverride || (await loadSelection(projectDir));
  const sel = await selectFiles(projectDir, cfg, { literals, override });
  const evidence = [];
  for (const f of run.evidence.files) {
    const st = await fs.stat(path.join(runDir, 'evidence', f));
    evidence.push({ path: `evidence/${f}`, size: st.size });
  }
  const evidenceBytes = evidence.reduce((s, f) => s + f.size, 0);
  const sourceBytes = kind === 'executable' ? sel.totalBytes : 0;
  const notes = [];
  if (run.outcome.status !== 'failed') notes.push(`The recorded test did not fail (status: ${run.outcome.status}). A capsule should capture a failing run.`);
  if (run.manifest.git?.dirty) notes.push('The working tree has uncommitted changes; the capsule carries the files as they are on disk.');
  if (run.evidence.files.includes('screenshot.jpg')) notes.push('The screenshot is not redacted automatically. Check it for on-screen personal data before sharing.');
  notes.push('Automated redaction is imperfect. Review every file before you share the capsule.');
  return {
    run: { id: run.id, status: run.outcome.status, primary: run.outcome.primary },
    kind,
    files: kind === 'executable' ? sel.included : [],
    evidence,
    excluded: sel.excluded,
    findings: kind === 'executable' ? sel.findings : [],
    redactions: run.redactions,
    approxBytes: sourceBytes + evidenceBytes + 8192,
    approxSize: humanBytes(sourceBytes + evidenceBytes + 8192),
    selection: override || { include: cfg.files.include, exclude: cfg.files.exclude },
    notes,
  };
}

const SELECTION_FILE = 'selection.json';
export async function loadSelection(projectDir) {
  const p = path.join(workDir(projectDir), SELECTION_FILE);
  return (await exists(p)) ? readJson(p) : null;
}
export async function saveSelection(projectDir, sel) {
  const clean = { include: (sel.include || []).filter((s) => typeof s === 'string'), exclude: (sel.exclude || []).filter((s) => typeof s === 'string') };
  await writeJson(path.join(workDir(projectDir), SELECTION_FILE), clean);
  return clean;
}

function slug(s) { return (s || 'capsule').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48) || 'capsule'; }

function reproduceMd(c) {
  const lines = [
    `# ${c.report.title || 'Untitled failure'}`, '',
    `IssueCapsule ${c.kind === 'executable' ? 'executable reproduction' : 'evidence-only capsule'} · created ${c.createdAt}`, '',
    '## Steps', ...c.report.steps.map((s, i) => `${i + 1}. ${s}`), '',
    `**Expected:** ${c.report.expected}`, '', `**Actual:** ${c.report.actual}`, '',
    '## Recorded failure', '', `Test: \`${c.outcome.primary?.title ?? 'n/a'}\` (${c.outcome.primary?.status ?? 'n/a'})`, '', '```', c.outcome.primary?.error ?? '', '```', '',
    '## Environment', '',
    `- Node ${c.environment.runtime.node}, npm ${c.environment.runtime.npm ?? '?'} on ${c.environment.os.platform} ${c.environment.os.arch}`,
    `- @playwright/test ${c.environment.playwright.test ?? '?'}, ${c.environment.browser.name} ${c.environment.browser.version ?? '(version unknown)'}`,
    `- Commit ${c.environment.git.commit ?? '(none)'}${c.environment.git.dirty ? ' with uncommitted changes' : ''}`,
    ...c.environment.lockfiles.map((l) => `- ${l.name} sha256 ${l.sha256}`), '',
  ];
  if (c.kind === 'executable') {
    lines.push('## Reproduce', '', 'Inspect first. Nothing runs until you confirm.', '', '```sh', 'issuecapsule inspect <this-file>.capsule.tgz', 'issuecapsule run <this-file>.capsule.tgz', '```', '',
      `Runs in \`${c.reproduce.image}\`: \`${c.reproduce.install.join(' ')}\` (network on, scripts off), then \`${c.reproduce.test.join(' ')}\` with no network.`, '');
  } else lines.push('## Reproduce', '', 'Evidence-only capsule: it carries no project files and cannot be executed.', '');
  lines.push('## Redaction', '', `${c.redaction.placeholders.length} distinct value(s) replaced with placeholders such as \`[REDACTED:kind#n]\`. Automated redaction is imperfect.`, '');
  if (c.minimisation) lines.push('## Minimisation', '', c.minimisation.summary, '');
  return lines.join('\n');
}

/**
 * @param {string} projectDir
 * @param {{kind?: 'evidence'|'executable', out?: string, runId?: string, accept?: string[]|'all', redactFiles?: boolean, allowPassing?: boolean, minimisation?: any}} opts
 */
export async function pack(projectDir, opts = {}) {
  const kind = opts.kind || 'executable';
  const cfg = await loadConfig(projectDir);
  const { runDir, run } = await latestRun(projectDir, opts.runId);
  if (run.outcome.status !== 'failed' && !opts.allowPassing) {
    throw new CapsuleError(`The recorded run did not fail (status: ${run.outcome.status}).`, { code: 'E_NOT_FAILING', hint: 'Record a failing run, or pass --allow-passing to pack anyway.' });
  }
  const literals = await collectLiterals(projectDir, cfg);
  const override = opts.selectionOverride || (await loadSelection(projectDir));
  const sel = await selectFiles(projectDir, cfg, { literals, override });
  if (kind === 'evidence') sel.findings = []; // no source files are shipped, so source findings do not apply
  const accepted = new Set(opts.accept === 'all' ? sel.findings.map((f) => f.id) : opts.accept || []);
  const blocking = kind === 'executable' && !opts.redactFiles ? sel.findings.filter((f) => f.severity === 'high' && !accepted.has(f.id)) : [];
  if (blocking.length) {
    const list = blocking.slice(0, 10).map((f) => `  ${f.id}  ${f.excerpt}`).join('\n');
    throw new CapsuleError(`Selected files contain ${blocking.length} likely secret(s):\n${list}`, { code: 'E_FINDINGS', hint: 'Remove the file from the selection, pass --redact-files, or accept a finding with --accept <id> after checking it.' });
  }
  const redactor = new Redactor({ projectDir, literals });
  // Seed the redactor with the run's placeholders so numbering stays consistent.
  for (const r of run.redactions) redactor.counters.set(r.kind, Math.max(redactor.counters.get(r.kind) || 0, Number(r.placeholder.split('#')[1]) || 0));

  const entries = [];
  const add = (rel, data) => entries.push({ path: `${ROOT}/${rel}`, data, rel });
  for (const f of run.evidence.files) add(`evidence/${f}`, await fs.readFile(path.join(runDir, 'evidence', f)));
  let redactedFiles = [];
  if (kind === 'executable') {
    for (const f of sel.included) {
      let data = await fs.readFile(path.join(projectDir, f.path));
      if (opts.redactFiles && f.text && f.findings) {
        const before = data.toString('utf8');
        const after = redactor.text(before);
        if (after !== before) { data = Buffer.from(after); redactedFiles.push(f.path); }
      }
      add(`project/${f.path}`, data);
    }
  }
  const playwrightVersion = run.manifest.playwright.test || run.outcome.playwrightVersion;
  const image = imageFor(playwrightVersion);
  if (kind === 'executable' && !image) throw new CapsuleError('Cannot pick a Playwright container image: @playwright/test version unknown.', { code: 'E_NO_IMAGE' });
  const recordedArgv = testArgv(cfg, '<OUTPUT>');
  const reproArgv = recordedArgv.slice(0, recordedArgv.indexOf('--output'));
  const { attachments, ...primary } = run.outcome.primary || {};
  const capsule = {
    format: FORMAT,
    kind,
    createdAt: new Date().toISOString(),
    tool: { name: 'issuecapsule', version: VERSION },
    report: { title: cfg.title, steps: cfg.steps, expected: cfg.expected, actual: cfg.actual },
    outcome: { status: run.outcome.status, primary, tests: run.outcome.tests.map(({ attachments: _a, ...t }) => t), errors: run.outcome.errors, recordedAt: run.startedAt, durationMs: run.durationMs },
    environment: run.manifest,
    browserContext: run.browserContext,
    evidence: { files: run.evidence.files.map((f) => `evidence/${f}`), counts: run.evidence.counts },
    recordedCommand: run.command,
    reproduce: kind === 'executable' ? { runner: 'docker', image, workdir: 'project', install: INSTALL_ARGV, test: reproArgv, expect: { title: primary.title, project: primary.project, status: primary.status, signature: primary.signature } } : null,
    redaction: { rulesVersion: RULES_VERSION, placeholders: mergePlaceholders(run.redactions, redactor.summary()), redactedSourceFiles: redactedFiles, note: 'Automated redaction is imperfect; review before sharing.' },
    review: {
      excluded: sel.excluded.map(({ path: p, reason }) => ({ path: p, reason })),
      acknowledgedFindings: sel.findings.filter((f) => accepted.has(f.id)).map((f) => ({ id: f.id, kind: f.kind, severity: f.severity })),
      openFindings: sel.findings.filter((f) => !accepted.has(f.id) && !(opts.redactFiles && redactedFiles.includes(f.file))).map((f) => ({ id: f.id, kind: f.kind, severity: f.severity })),
    },
    minimisation: opts.minimisation || (await loadMinimisation(projectDir, sel)),
    files: [],
  };
  const md = reproduceMd(capsule);
  add('REPRODUCE.md', Buffer.from(md));
  capsule.files = entries.map((e) => ({ path: e.rel, size: e.data.length, sha256: sha256(e.data) })).sort((a, b) => a.path.localeCompare(b.path));
  entries.push({ path: `${ROOT}/capsule.json`, data: Buffer.from(JSON.stringify(capsule, null, 2) + '\n') });
  const archive = createTarGz(entries);
  const outDir = path.join(workDir(projectDir), 'out');
  const out = path.resolve(opts.out || path.join(outDir, `${slug(cfg.title)}.${kind}.capsule.tgz`));
  await fs.mkdir(path.dirname(out), { recursive: true });
  await fs.writeFile(out, archive);
  return { out, bytes: archive.length, sha256: sha256(archive), capsule };
}

function mergePlaceholders(a, b) {
  const m = new Map();
  for (const x of [...a, ...b]) {
    const cur = m.get(x.placeholder);
    m.set(x.placeholder, cur ? { ...cur, occurrences: cur.occurrences + x.occurrences } : { ...x });
  }
  return [...m.values()];
}

/** A minimisation result applies only if the selection still equals what it verified. */
async function loadMinimisation(projectDir, sel) {
  const p = path.join(workDir(projectDir), 'minimisation.json');
  if (!(await exists(p))) return null;
  const m = await readJson(p);
  const now = sel.included.map((f) => `${f.path}:${f.sha256}`).sort().join('\n');
  if (m.selectionFingerprint !== sha256(now)) return null;
  const { selectionFingerprint: _f, ...rest } = m;
  return rest;
}
