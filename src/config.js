// issuecapsule.config.json: the explicit description of what to record and pack.
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { CapsuleError, exists, readJson, writeJson } from './util.js';

export const CONFIG_FILE = 'issuecapsule.config.json';
export const WORK_DIR = '.issuecapsule';

const DEFAULTS = {
  title: '',
  steps: [],
  expected: '',
  actual: '',
  test: { command: ['npx', 'playwright', 'test'], spec: null, project: null, timeoutMs: 300000, passEnv: [] },
  files: { include: [], exclude: [] },
  evidence: { screenshots: true, console: true, network: true, maskFillValues: false, headerValues: ['content-type', 'content-length', 'cache-control'] },
  redact: { env: [], literals: [] },
  limits: { maxFileBytes: 5 * 1024 * 1024, maxTotalBytes: 50 * 1024 * 1024 },
};

/** Resolve and check the explicit project directory. */
export async function resolveProject(dir) {
  if (!dir) throw new CapsuleError('An explicit project directory is required (--project <dir>).', { code: 'E_NO_PROJECT' });
  const abs = path.resolve(dir);
  let st;
  try { st = await fs.stat(abs); } catch { throw new CapsuleError(`Project directory not found: ${abs}`, { code: 'E_NO_PROJECT' }); }
  if (!st.isDirectory()) throw new CapsuleError(`Not a directory: ${abs}`, { code: 'E_NO_PROJECT' });
  return fs.realpath(abs);
}

function isStringArray(v) { return Array.isArray(v) && v.every((x) => typeof x === 'string'); }

/** Validate a parsed config object; throws CapsuleError listing every problem. */
export function validateConfig(raw) {
  const errors = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new CapsuleError('Config must be a JSON object.', { code: 'E_CONFIG' });
  const cfg = structuredClone(DEFAULTS);
  for (const k of ['title', 'expected', 'actual']) {
    if (raw[k] !== undefined) { if (typeof raw[k] !== 'string') errors.push(`${k} must be a string`); else cfg[k] = raw[k]; }
  }
  if (raw.steps !== undefined) { if (!isStringArray(raw.steps)) errors.push('steps must be an array of strings'); else cfg.steps = raw.steps; }
  const t = raw.test || {};
  if (t.command !== undefined) {
    if (!isStringArray(t.command) || t.command.length === 0) errors.push('test.command must be a non-empty array of strings (argv, no shell)');
    else cfg.test.command = t.command;
  }
  if (t.spec !== undefined && t.spec !== null) { if (typeof t.spec !== 'string') errors.push('test.spec must be a string'); else cfg.test.spec = t.spec; }
  if (t.project !== undefined && t.project !== null) { if (typeof t.project !== 'string') errors.push('test.project must be a string'); else cfg.test.project = t.project; }
  if (t.timeoutMs !== undefined) {
    if (!Number.isInteger(t.timeoutMs) || t.timeoutMs < 1000 || t.timeoutMs > 3600000) errors.push('test.timeoutMs must be an integer between 1000 and 3600000');
    else cfg.test.timeoutMs = t.timeoutMs;
  }
  if (t.passEnv !== undefined) { if (!isStringArray(t.passEnv)) errors.push('test.passEnv must be an array of env var names'); else cfg.test.passEnv = t.passEnv; }
  const f = raw.files || {};
  if (f.include !== undefined) { if (!isStringArray(f.include)) errors.push('files.include must be an array of glob strings'); else cfg.files.include = f.include; }
  if (f.exclude !== undefined) { if (!isStringArray(f.exclude)) errors.push('files.exclude must be an array of glob strings'); else cfg.files.exclude = f.exclude; }
  const e = raw.evidence || {};
  for (const k of ['screenshots', 'console', 'network', 'maskFillValues']) {
    if (e[k] !== undefined) { if (typeof e[k] !== 'boolean') errors.push(`evidence.${k} must be true or false`); else cfg.evidence[k] = e[k]; }
  }
  if (e.headerValues !== undefined) { if (!isStringArray(e.headerValues)) errors.push('evidence.headerValues must be an array of header names'); else cfg.evidence.headerValues = e.headerValues.map((h) => h.toLowerCase()); }
  const r = raw.redact || {};
  if (r.env !== undefined) { if (!isStringArray(r.env)) errors.push('redact.env must be an array of env var names'); else cfg.redact.env = r.env; }
  if (r.literals !== undefined) { if (!isStringArray(r.literals)) errors.push('redact.literals must be an array of strings'); else cfg.redact.literals = r.literals; }
  const l = raw.limits || {};
  for (const k of ['maxFileBytes', 'maxTotalBytes']) {
    if (l[k] !== undefined) { if (!Number.isInteger(l[k]) || l[k] <= 0) errors.push(`limits.${k} must be a positive integer`); else cfg.limits[k] = l[k]; }
  }
  const allowedTop = new Set(['$schema', 'title', 'steps', 'expected', 'actual', 'test', 'files', 'evidence', 'redact', 'limits']);
  for (const k of Object.keys(raw)) if (!allowedTop.has(k)) errors.push(`unknown key "${k}"`);
  if (errors.length) throw new CapsuleError(`Invalid ${CONFIG_FILE}:\n  - ${errors.join('\n  - ')}`, { code: 'E_CONFIG' });
  return cfg;
}

export async function loadConfig(projectDir) {
  const p = path.join(projectDir, CONFIG_FILE);
  if (!(await exists(p))) {
    throw new CapsuleError(`No ${CONFIG_FILE} in ${projectDir}.`, { code: 'E_NO_CONFIG', hint: `Run: issuecapsule init --project ${projectDir}` });
  }
  return validateConfig(await readJson(p));
}

/** Write a starter config with an explicit, editable file list. Never overwrites. */
export async function initConfig(projectDir, { spec, force = false } = {}) {
  const p = path.join(projectDir, CONFIG_FILE);
  if (!force && (await exists(p))) throw new CapsuleError(`${CONFIG_FILE} already exists.`, { code: 'E_EXISTS', hint: 'Edit it, or pass --force to replace it.' });
  const include = ['package.json'];
  for (const lock of ['package-lock.json', 'npm-shrinkwrap.json']) if (await exists(path.join(projectDir, lock))) include.push(lock);
  for (const c of ['playwright.config.js', 'playwright.config.ts', 'playwright.config.mjs']) if (await exists(path.join(projectDir, c))) include.push(c);
  if (spec) include.push(spec);
  const cfg = {
    $schema: 'https://velutinous.github.io/issuecapsule/schema/config.schema.json',
    title: 'Describe the failure in one line',
    steps: ['Open the page', 'Do the thing', 'See the wrong result'],
    expected: 'What should happen',
    actual: 'What happens instead',
    test: { command: ['npx', 'playwright', 'test'], spec: spec || 'tests/your-bug.spec.js', project: null, timeoutMs: 300000, passEnv: [] },
    files: { include, exclude: [] },
    evidence: { screenshots: true, console: true, network: true },
    redact: { env: [], literals: [] },
  };
  await writeJson(p, cfg);
  return p;
}

export function workDir(projectDir) { return path.join(projectDir, WORK_DIR); }
