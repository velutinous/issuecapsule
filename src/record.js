// `issuecapsule record`: run the configured Playwright test with tracing, then
// extract redacted evidence. Everything stays in <project>/.issuecapsule/.
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { CapsuleError, exists, readJson, runCommand, scrubbedEnv, stripAnsi, writeJson } from './util.js';
import { loadConfig, workDir } from './config.js';
import { Redactor, literalsFromEnv, parseDotenv } from './redact.js';
import { extractTrace } from './trace.js';
import { summariseReport } from './outcome.js';
import { buildManifest } from './manifest.js';
import { selectFiles } from './select.js';

/** Collect literal secret values to redact: .env files, named and secret-looking env vars. */
export async function collectLiterals(projectDir, cfg) {
  const dotenv = {};
  for (const name of await fs.readdir(projectDir)) {
    if (/^\.env(\..+)?$/.test(name) && !/\.(example|sample|template)$/.test(name)) {
      try { dotenv[name] = parseDotenv(await fs.readFile(path.join(projectDir, name), 'utf8')); } catch { /* unreadable */ }
    }
  }
  const lits = literalsFromEnv(process.env, dotenv);
  for (const n of cfg.redact.env) if (process.env[n]) lits.push({ value: process.env[n], label: 'env-secret' });
  for (const v of cfg.redact.literals) lits.push({ value: v, label: 'configured-secret' });
  return lits;
}

/** argv for the test run: the configured command plus flags IssueCapsule needs. */
export function testArgv(cfg, outputDir) {
  const argv = [...cfg.test.command];
  if (cfg.test.spec) argv.push(cfg.test.spec);
  if (cfg.test.project) argv.push('--project', cfg.test.project);
  argv.push('--trace', 'on', '--reporter', 'json,line', '--retries', '0', '--workers', '1', '--output', outputDir);
  return argv;
}

async function findTraces(dir) {
  const out = [];
  if (!(await exists(dir))) return out;
  for (const e of await fs.readdir(dir, { withFileTypes: true, recursive: true })) {
    if (e.isFile() && e.name === 'trace.zip') out.push(path.join(e.parentPath ?? e.path, e.name));
  }
  return out.sort();
}

/**
 * Turn raw Playwright output (report + traces) into a run directory of redacted evidence.
 * Shared by `record` and by reproduction runs.
 */
export async function buildEvidence({ rawDir, reportFile, evidenceDir, redactor, cfgEvidence, stdout, stderr }) {
  await fs.mkdir(evidenceDir, { recursive: true });
  let report = null;
  if (await exists(reportFile)) { try { report = await readJson(reportFile); } catch { report = null; } }
  const outcome = summariseReport(report, redactor);
  const primaryTrace = outcome.primary?.attachments?.find((a) => a.name === 'trace')?.path;
  const traces = await findTraces(rawDir);
  const tracePath = primaryTrace && (await exists(primaryTrace)) ? primaryTrace : traces[0];
  let ev = { context: null, console: [], pageErrors: [], network: [], actions: [], screenshot: null };
  if (tracePath) ev = extractTrace(await fs.readFile(tracePath), redactor, cfgEvidence);
  const files = [];
  const put = async (name, value) => { await writeJson(path.join(evidenceDir, name), value); files.push(name); };
  await put('console.json', ev.console);
  await put('page-errors.json', ev.pageErrors);
  await put('network.json', ev.network);
  await put('steps.json', ev.actions);
  if (ev.screenshot) { await fs.writeFile(path.join(evidenceDir, 'screenshot.jpg'), ev.screenshot.data); files.push('screenshot.jpg'); }
  const log = redactor.text(stripAnsi(`${stdout || ''}${stderr ? `\n--- stderr ---\n${stderr}` : ''}`)).split('\n').slice(-200).join('\n');
  await fs.writeFile(path.join(evidenceDir, 'test-output.txt'), log); files.push('test-output.txt');
  for (const t of outcome.tests) for (const a of t.attachments) a.path = null; // raw paths never leave the run
  return { outcome, context: ev.context, files, counts: { console: ev.console.length, consoleErrors: ev.console.filter((c) => c.type === 'error').length, pageErrors: ev.pageErrors.length, network: ev.network.length, failedRequests: ev.network.filter((n) => n.failed).length, steps: ev.actions.length } };
}

export async function record(projectDir, { keepRaw = false, signal, onOutput, probeBrowser = true } = {}) {
  const cfg = await loadConfig(projectDir);
  if (!(await exists(path.join(projectDir, 'node_modules', '@playwright', 'test')))) {
    throw new CapsuleError('@playwright/test is not installed in this project.', { code: 'E_NO_PLAYWRIGHT', hint: 'Run npm install in the project first.' });
  }
  const wd = workDir(projectDir);
  await fs.mkdir(wd, { recursive: true });
  await fs.writeFile(path.join(wd, '.gitignore'), '*\n');
  const id = new Date().toISOString().replace(/[:.]/g, '-');
  const runDir = path.join(wd, 'runs', id);
  const rawDir = path.join(runDir, 'raw');
  await fs.mkdir(rawDir, { recursive: true });
  const reportFile = path.join(rawDir, 'report.json');
  const argv = testArgv(cfg, rawDir);
  const env = scrubbedEnv({ PLAYWRIGHT_JSON_OUTPUT_FILE: reportFile, FORCE_COLOR: '0' });
  for (const n of cfg.test.passEnv) if (process.env[n] !== undefined) env[n] = process.env[n];
  const started = new Date();
  let result;
  try {
    result = await runCommand(argv, { cwd: projectDir, env, timeoutMs: cfg.test.timeoutMs, signal, onOutput });
  } catch (e) {
    throw new CapsuleError(`Could not start the test command (${argv[0]}): ${e.message}`, { code: 'E_SPAWN' });
  }
  if (result.cancelled) { await fs.rm(runDir, { recursive: true, force: true }); throw new CapsuleError('Recording cancelled.', { code: 'E_CANCELLED' }); }
  const redactor = new Redactor({ projectDir, literals: await collectLiterals(projectDir, cfg) });
  const evidence = await buildEvidence({ rawDir, reportFile, evidenceDir: path.join(runDir, 'evidence'), redactor, cfgEvidence: cfg.evidence, stdout: result.stdout, stderr: result.stderr });
  const selection = await selectFiles(projectDir, cfg);
  const manifest = await buildManifest(projectDir, { includedPaths: selection.included.map((f) => f.path), browser: evidence.context?.browserName || 'chromium', probeBrowser });
  const run = {
    id,
    startedAt: started.toISOString(),
    durationMs: result.durationMs,
    command: argv.map((a) => (a === rawDir ? '<OUTPUT>' : a)),
    exitCode: result.code,
    timedOut: result.timedOut,
    outcome: evidence.outcome,
    browserContext: evidence.context,
    evidence: { files: evidence.files, counts: evidence.counts },
    redactions: redactor.summary(),
    manifest,
  };
  await writeJson(path.join(runDir, 'run.json'), run);
  if (!keepRaw) await fs.rm(rawDir, { recursive: true, force: true }); // raw trace holds unredacted data
  await writeJson(path.join(wd, 'latest.json'), { run: id });
  return { runDir, run };
}

export async function latestRun(projectDir, id) {
  const wd = workDir(projectDir);
  const runId = id || (await exists(path.join(wd, 'latest.json')) ? (await readJson(path.join(wd, 'latest.json'))).run : null);
  if (!runId || !/^[\w.-]+$/.test(runId)) throw new CapsuleError('No recorded run found.', { code: 'E_NO_RUN', hint: 'Run: issuecapsule record --project <dir>' });
  const runDir = path.join(wd, 'runs', runId);
  if (!(await exists(path.join(runDir, 'run.json')))) throw new CapsuleError(`Run ${runId} not found.`, { code: 'E_NO_RUN' });
  return { runDir, run: await readJson(path.join(runDir, 'run.json')) };
}
