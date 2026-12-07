// Command-line interface.
import path from 'node:path';
import { parseArgs } from 'node:util';
import { createInterface } from 'node:readline/promises';
import { promises as fs } from 'node:fs';
import { CapsuleError, humanBytes } from './util.js';
import { initConfig, resolveProject } from './config.js';
import { record } from './record.js';
import { pack, preview } from './pack.js';
import { validateCapsule } from './validate.js';
import { runCapsule, runPlan, dockerAvailable } from './run.js';
import { minimise } from './minimise.js';
import { VERSION } from './version.js';

const tty = process.stdout.isTTY && !process.env.NO_COLOR;
const c = (code) => (s) => (tty ? `\u001b[${code}m${s}\u001b[0m` : String(s));
const bold = c(1); const dim = c(2); const red = c(31); const green = c(32); const yellow = c(33); const cyan = c(36);
const out = (s = '') => process.stdout.write(`${s}\n`);

const HELP = `IssueCapsule ${VERSION}: package a failing Playwright test into a reviewable, shareable capsule.

Usage: issuecapsule <command> [options]

Create (in your project)
  init      --project <dir> [--spec <file>]       write issuecapsule.config.json
  record    --project <dir> [--keep-raw]          run the configured test with tracing, extract redacted evidence
  preview   --project <dir> [--kind evidence|executable] [--json]
                                                  list what would be shared: files, size, findings, redactions
  review    --project <dir> [--port <n>]          open the review UI in your browser (local only)
  minimise  --project <dir> [--max-runs 30] [--time-budget-min 30] [--ca-cert <pem>]
                                                  drop files the failure does not need, re-running it in Docker
  pack      --project <dir> [--kind evidence|executable] [--out <file>]
            [--accept <finding-id>]... [--accept-all] [--redact-files] [--allow-passing]

Receive (someone else's capsule)
  validate  <capsule> [--json]                    check structure, hashes, paths, sizes and commands
  inspect   <capsule>                             show manifest, commands and the run plan (runs nothing)
  view      <capsule> [--port <n>]                open the evidence viewer (local only, runs nothing)
  export-html <capsule> --out <dir>               write a static, self-contained viewer page
  run       <capsule> [--yes] [--out <dir>] [--ca-cert <pem>] [--timeout-min 10] [--memory 2g] [--cpus 2]
                                                  reproduce in a constrained Docker container after confirmation

Other
  doctor                                          check Node, npm and Docker
  --help, --version

Docs: https://github.com/velutinous/issuecapsule`;

const OPTIONS = {
  project: { type: 'string' }, spec: { type: 'string' }, force: { type: 'boolean' }, 'keep-raw': { type: 'boolean' },
  'no-browser-probe': { type: 'boolean' }, kind: { type: 'string' }, json: { type: 'boolean' }, port: { type: 'string' },
  'no-open': { type: 'boolean' }, out: { type: 'string' }, accept: { type: 'string', multiple: true }, 'accept-all': { type: 'boolean' },
  'redact-files': { type: 'boolean' }, 'allow-passing': { type: 'boolean' }, yes: { type: 'boolean' }, 'ca-cert': { type: 'string' },
  'timeout-min': { type: 'string' }, memory: { type: 'string' }, cpus: { type: 'string' }, 'max-runs': { type: 'string' },
  'time-budget-min': { type: 'string' }, keep: { type: 'boolean' }, run: { type: 'string' },
  help: { type: 'boolean', short: 'h' }, version: { type: 'boolean', short: 'v' },
};

function num(v, name, min, max) {
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max) throw new CapsuleError(`--${name} must be a number between ${min} and ${max}`, { code: 'E_USAGE' });
  return n;
}

function kindOpt(v) {
  if (v === undefined) return 'executable';
  if (v !== 'evidence' && v !== 'executable') throw new CapsuleError('--kind must be "evidence" or "executable"', { code: 'E_USAGE' });
  return v;
}

function withCancel(fn) {
  const ac = new AbortController();
  const onSig = () => { process.stderr.write(yellow('\nCancelling…\n')); ac.abort(); };
  process.once('SIGINT', onSig);
  process.once('SIGTERM', onSig);
  return fn(ac.signal).finally(() => { process.off('SIGINT', onSig); process.off('SIGTERM', onSig); });
}

async function confirm(question, yes) {
  if (yes) return true;
  if (!process.stdin.isTTY) throw new CapsuleError('Confirmation needed but stdin is not interactive.', { code: 'E_NOT_CONFIRMED', hint: 'Re-run with --yes after reading the plan above.' });
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try { return (await rl.question(question)).trim().toLowerCase() === 'run'; } finally { rl.close(); }
}

function printCapsuleSummary(v) {
  const cap = v.capsule;
  out(`${bold(cap.report.title || '(untitled)')}  ${dim(`${cap.kind} capsule · ${humanBytes(v.archiveBytes)} · sha256 ${v.archiveSha256.slice(0, 16)}…`)}`);
  out(`Created ${cap.createdAt} with IssueCapsule ${cap.tool?.version ?? '?'}`);
  if (cap.report.steps.length) { out(bold('\nSteps')); cap.report.steps.forEach((s, i) => out(`  ${i + 1}. ${s}`)); }
  out(`\n${bold('Expected')} ${cap.report.expected}\n${bold('Actual')}   ${cap.report.actual}`);
  const p = cap.outcome.primary;
  if (p) out(`\n${bold('Recorded failure')} ${p.title} ${dim(`[${p.project ?? 'default'}] ${p.status}`)}\n${dim(p.error || '')}`);
  const e = cap.environment;
  out(bold('\nEnvironment'));
  out(`  Node ${e.runtime.node} · npm ${e.runtime.npm ?? '?'} · ${e.os.platform}/${e.os.arch}`);
  out(`  @playwright/test ${e.playwright.test ?? '?'} · ${e.browser.name} ${e.browser.version ?? '(unknown)'}`);
  out(`  git ${e.git.available ? `${e.git.commit?.slice(0, 12) ?? '(no commit)'}${e.git.dirty ? yellow(' dirty') : ''}` : '(not a git repo)'}`);
  for (const l of e.lockfiles) out(`  ${l.name} ${dim(l.sha256)}`);
  const ec = cap.evidence.counts || {};
  out(bold('\nEvidence') + `  ${ec.consoleErrors ?? 0} console error(s), ${ec.pageErrors ?? 0} page error(s), ${ec.failedRequests ?? 0}/${ec.network ?? 0} failed request(s), ${ec.steps ?? 0} step(s)`);
  out(`${bold('Redaction')} ${cap.redaction.placeholders.length} placeholder(s); ${cap.redaction.note}`);
  if (cap.minimisation) out(`${bold('Minimisation')} ${cap.minimisation.summary}`);
  const projFiles = cap.files.filter((f) => f.path.startsWith('project/'));
  if (projFiles.length) { out(bold(`\nProject files (${projFiles.length})`)); for (const f of projFiles) out(`  ${f.path.slice(8)} ${dim(humanBytes(f.size))}`); }
}

function printPlan(plan) {
  out(bold('\nRun plan (nothing has run yet)'));
  out(`  image   ${plan.image}`);
  for (const ph of plan.phases) out(`  ${ph.name.padEnd(7)} ${cyan(ph.argv.join(' '))}\n          network: ${ph.network}; timeout ${Math.round(ph.timeoutMs / 60000)} min`);
  out(bold('  constraints'));
  for (const c2 of plan.constraints) out(`   - ${c2}`);
  out(`  success means: "${plan.expect.title}" fails again with signature ${plan.expect.signature}`);
}

export async function main(argv) {
  let parsed;
  try { parsed = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true, strict: true }); } catch (e) {
    process.stderr.write(`${red('error')} ${e.message}\n\n${HELP}\n`); return 2;
  }
  const { values: o, positionals } = parsed;
  const cmd = positionals[0];
  if (o.version) { out(VERSION); return 0; }
  if (o.help || !cmd) { out(HELP); return cmd || o.help ? 0 : 2; }
  const arg = positionals[1];
  const needCapsule = () => { if (!arg) throw new CapsuleError(`Usage: issuecapsule ${cmd} <capsule.tgz>`, { code: 'E_USAGE' }); return path.resolve(arg); };

  switch (cmd) {
    case 'init': {
      const dir = await resolveProject(o.project);
      const p = await initConfig(dir, { spec: o.spec, force: o.force });
      out(`${green('Created')} ${p}\nEdit the title, steps, expected/actual, test.spec and files.include, then run:\n  issuecapsule record --project ${o.project}`);
      return 0;
    }
    case 'record': {
      const dir = await resolveProject(o.project);
      out(dim(`Recording in ${dir} …`));
      const { run, runDir } = await withCancel((signal) => record(dir, { keepRaw: o['keep-raw'], signal, probeBrowser: !o['no-browser-probe'], onOutput: (s) => process.stdout.write(dim(s)) }));
      const p = run.outcome.primary;
      out(`\n${run.outcome.status === 'failed' ? red('✗ failed') : green(`✓ ${run.outcome.status}`)}  ${p ? p.title : ''}`);
      if (p?.error) out(dim(p.error));
      if (run.outcome.status === 'no-tests') out(yellow(`No test result was produced (exit code ${run.exitCode}${run.timedOut ? ', timed out' : ''}). Check the test output above and test.spec / test.project in the config.`));
      const ec = run.evidence.counts;
      out(`Evidence: ${ec.consoleErrors} console error(s), ${ec.pageErrors} page error(s), ${ec.failedRequests}/${ec.network} failed request(s), ${ec.steps} step(s)${run.evidence.files.includes('screenshot.jpg') ? ', final screenshot' : ''}`);
      out(`Redacted ${run.redactions.length} distinct value(s). Raw trace ${o['keep-raw'] ? 'kept (contains unredacted data!)' : 'deleted'}.`);
      out(`Saved run ${run.id} → ${path.relative(process.cwd(), runDir) || runDir}`);
      out(`Next: issuecapsule review --project ${o.project}   (or: preview / pack)`);
      return 0;
    }
    case 'preview': {
      const dir = await resolveProject(o.project);
      const p = await preview(dir, { kind: kindOpt(o.kind), runId: o.run });
      if (o.json) { out(JSON.stringify(p, null, 2)); return 0; }
      out(`${bold('Export preview')} (${p.kind} capsule, about ${p.approxSize}) for run ${p.run.id} [${p.run.status}]`);
      out(bold('\nIncluded project files'));
      if (!p.files.length) out(dim('  (none: evidence-only)'));
      for (const f of p.files) out(`  ${f.findings ? yellow('!') : ' '} ${f.path} ${dim(humanBytes(f.size))}`);
      out(bold('\nEvidence'));
      for (const f of p.evidence) out(`    ${f.path} ${dim(humanBytes(f.size))}`);
      if (p.excluded.length) { out(bold('\nExcluded')); for (const f of p.excluded) out(`    ${f.path} ${dim(`— ${f.reason}${f.enforced ? ' (always)' : ''}`)}`); }
      if (p.findings.length) {
        out(bold('\nPossible sensitive content'));
        for (const f of p.findings) out(`  ${f.severity === 'high' ? red('high  ') : yellow('medium')} ${f.id}\n         ${dim(f.excerpt)}`);
      }
      out(bold('\nRedaction placeholders in evidence'));
      if (!p.redactions.length) out(dim('  none'));
      for (const r of p.redactions) out(`  ${r.placeholder} ${dim(`×${r.occurrences}`)}`);
      out('');
      for (const n of p.notes) out(yellow(`• ${n}`));
      return 0;
    }
    case 'review': {
      const dir = await resolveProject(o.project);
      const { startReviewServer } = await import('./server.js');
      const s = await startReviewServer({ mode: 'review', projectDir: dir, port: num(o.port, 'port', 0, 65535) ?? 0 });
      out(`Review UI: ${bold(s.url)}\n${dim('Bound to 127.0.0.1 with a one-time token. Ctrl+C to stop.')}`);
      if (!o['no-open']) s.open();
      await new Promise((resolve) => { process.once('SIGINT', resolve); process.once('SIGTERM', resolve); });
      await s.close();
      return 0;
    }
    case 'pack': {
      const dir = await resolveProject(o.project);
      const r = await pack(dir, { kind: kindOpt(o.kind), out: o.out, runId: o.run, accept: o['accept-all'] ? 'all' : o.accept, redactFiles: o['redact-files'], allowPassing: o['allow-passing'] });
      out(`${green('Packed')} ${r.out}\n  ${humanBytes(r.bytes)} · sha256 ${r.sha256}`);
      out(`  ${r.capsule.files.length} files · ${r.capsule.redaction.placeholders.length} redaction placeholder(s)${r.capsule.redaction.redactedSourceFiles.length ? ` · redacted source: ${r.capsule.redaction.redactedSourceFiles.join(', ')}` : ''}`);
      if (r.capsule.review.openFindings.length) out(yellow(`  ${r.capsule.review.openFindings.length} medium finding(s) left in place; check them before sharing.`));
      out(dim('The capsule stays on this machine until you share it yourself.'));
      return 0;
    }
    case 'validate': {
      const v = await validateCapsule(needCapsule());
      if (o.json) { out(JSON.stringify({ ok: v.ok, errors: v.errors, warnings: v.warnings, kind: v.capsule?.kind, sha256: v.archiveSha256 }, null, 2)); return v.ok ? 0 : 1; }
      out(v.ok ? green(`✓ valid ${v.capsule.kind} capsule`) : red('✗ invalid capsule'));
      for (const e of v.errors) out(red(`  error: ${e}`));
      for (const w of v.warnings) out(yellow(`  warning: ${w}`));
      return v.ok ? 0 : 1;
    }
    case 'inspect': {
      const v = await validateCapsule(needCapsule());
      if (!v.capsule) { for (const e of v.errors) out(red(`error: ${e}`)); return 1; }
      printCapsuleSummary(v);
      out('');
      out(v.ok ? green('✓ passed validation') : red(`✗ failed validation:\n  ${v.errors.join('\n  ')}`));
      for (const w of v.warnings) out(yellow(`  warning: ${w}`));
      if (v.ok && v.capsule.kind === 'executable') { printPlan(runPlan(v.capsule)); out(dim(`\nTo execute: issuecapsule run ${arg}`)); }
      return v.ok ? 0 : 1;
    }
    case 'view': {
      const file = needCapsule();
      const { startReviewServer } = await import('./server.js');
      const s = await startReviewServer({ mode: 'view', capsuleFile: file, port: num(o.port, 'port', 0, 65535) ?? 0 });
      out(`Viewer: ${bold(s.url)}\n${dim('Read-only. Nothing in the capsule is executed. Ctrl+C to stop.')}`);
      if (!o['no-open']) s.open();
      await new Promise((resolve) => { process.once('SIGINT', resolve); process.once('SIGTERM', resolve); });
      await s.close();
      return 0;
    }
    case 'export-html': {
      const file = needCapsule();
      if (!o.out) throw new CapsuleError('--out <dir> is required', { code: 'E_USAGE' });
      const { exportStatic } = await import('./server.js');
      const p = await exportStatic(file, path.resolve(o.out));
      out(`${green('Wrote')} ${p}`);
      return 0;
    }
    case 'run': {
      const file = needCapsule();
      const v = await validateCapsule(file);
      if (!v.capsule) { for (const e of v.errors) out(red(`error: ${e}`)); return 1; }
      printCapsuleSummary(v);
      if (!v.ok) { out(red(`\n✗ failed validation; refusing to run:\n  ${v.errors.join('\n  ')}`)); return 1; }
      if (v.capsule.kind !== 'executable') { out(yellow('\nEvidence-only capsule: nothing to execute. Use `issuecapsule view`.')); return 1; }
      const timeout = num(o['timeout-min'], 'timeout-min', 1, 120);
      const limits = { ...(timeout ? { installTimeoutMs: timeout * 60000, testTimeoutMs: timeout * 60000 } : {}), ...(o.memory ? { memory: /^\d+[mg]$/.test(o.memory) ? o.memory : (() => { throw new CapsuleError('--memory like 2g or 512m', { code: 'E_USAGE' }); })() } : {}), ...(o.cpus ? { cpus: String(num(o.cpus, 'cpus', 0.5, 64)) } : {}) };
      printPlan(runPlan(v.capsule, { limits: { ...(await import('./run.js')).DEFAULT_RUN_LIMITS, ...limits }, caCert: o['ca-cert'] }));
      for (const w of v.warnings) out(yellow(`  warning: ${w}`));
      if (!(await confirm('\nType "run" to execute this capsule in Docker: ', o.yes))) { out('Not run.'); return 1; }
      const outDir = path.resolve(o.out || `issuecapsule-repro-${new Date().toISOString().replace(/[:.]/g, '-')}`);
      await fs.mkdir(outDir, { recursive: true });
      const r = await withCancel((signal) => runCapsule(file, { confirmed: true, outDir, caCert: o['ca-cert'], limits, keep: o.keep, signal, onPhase: (ph, d) => out(dim(`→ ${ph}: ${d}`)) }));
      const icon = { reproduced: green('✓ reproduced'), 'not-reproduced': yellow('✗ not reproduced'), 'different-failure': yellow('≠ different failure'), inconclusive: yellow('? inconclusive'), error: red('✗ error') }[r.verdict];
      out(`\n${icon}  ${r.comparison.reason}`);
      if (r.comparison.reproduction) out(dim(`original:     ${r.comparison.original}\nreproduction: ${r.comparison.reproduction}`));
      for (const d of r.environmentDifferences) out(yellow(`  environment difference: ${d}`));
      out(`Image ${r.imageDigest || r.image}\nResult and redacted evidence: ${outDir}`);
      return { reproduced: 0, 'not-reproduced': 3, 'different-failure': 4 }[r.verdict] ?? 5;
    }
    case 'minimise': case 'minimize': {
      const dir = await resolveProject(o.project);
      const maxRuns = num(o['max-runs'], 'max-runs', 2, 500) ?? 30;
      const budget = num(o['time-budget-min'], 'time-budget-min', 1, 600) ?? 30;
      out(`Minimise: up to ${maxRuns} Docker runs or ${budget} min, whichever comes first. Protected: package.json, lockfile, Playwright config, the test spec.`);
      if (!(await confirm('Type "run" to start: ', o.yes))) { out('Not started.'); return 1; }
      const r = await withCancel((signal) => minimise(dir, { maxRuns, timeBudgetMs: budget * 60000, caCert: o['ca-cert'], signal, onAttempt: (a, n) => out(`  run ${String(n).padStart(2)}  ${a.removed.length ? `without ${a.removed.join(', ')}` : 'baseline'} → ${a.verdict === 'reproduced' ? green(a.verdict) : dim(a.verdict)} ${dim(`${Math.round(a.durationMs / 1000)}s`)}`) }));
      out(`\n${r.status === 'verified-1-minimal' ? green(r.status) : yellow(r.status)}: ${r.summary}`);
      if (r.removed.length) out(`Removed: ${r.removed.join(', ')}\nThe selection was updated; the next \`pack\` uses it and records this result.`);
      return r.status === 'not-reproducible' ? 3 : 0;
    }
    case 'doctor': {
      out(`IssueCapsule ${VERSION}`);
      out(`Node ${process.version} ${Number(process.versions.node.split('.')[0]) >= 22 ? green('ok') : red('needs 22 or newer')}`);
      const d = await dockerAvailable();
      out(`Docker ${d ? green(`${d} ok`) : yellow('not available (needed only for run and minimise)')}`);
      return 0;
    }
    default:
      process.stderr.write(`${red('error')} unknown command "${cmd}"\n\n${HELP}\n`);
      return 2;
  }
}

export async function cli(argv) {
  try {
    process.exitCode = await main(argv);
  } catch (e) {
    if (e instanceof CapsuleError) {
      process.stderr.write(`${red('error')} ${e.message}\n${e.hint ? `${dim(e.hint)}\n` : ''}`);
      process.exitCode = e.code === 'E_USAGE' ? 2 : 1;
    } else {
      process.stderr.write(`${red('unexpected error')} ${e.stack || e}\n`);
      process.exitCode = 1;
    }
  }
}
