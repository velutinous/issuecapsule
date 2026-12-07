// Small shared helpers. No runtime dependencies beyond Node's standard library.
import { createHash, randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';

export class CapsuleError extends Error {
  /** @param {string} message @param {{code?: string, hint?: string}} [opts] */
  constructor(message, opts = {}) {
    super(message);
    this.name = 'CapsuleError';
    this.code = opts.code || 'E_CAPSULE';
    this.hint = opts.hint;
  }
}

export const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
export const randomId = (bytes = 6) => randomBytes(bytes).toString('hex');

export function humanBytes(n) {
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(v < 10 ? 1 : 0)} ${units[i]}`;
}

export async function exists(p) {
  try { await fs.lstat(p); return true; } catch { return false; }
}

export async function readJson(p) {
  const text = await fs.readFile(p, 'utf8');
  try { return JSON.parse(text); } catch (e) {
    throw new CapsuleError(`${p} is not valid JSON: ${e.message}`, { code: 'E_JSON' });
  }
}

export async function writeJson(p, value) {
  await fs.mkdir(path.dirname(p), { recursive: true });
  const tmp = `${p}.${randomId(4)}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(value, null, 2) + '\n');
  await fs.rename(tmp, p);
}

export function stripAnsi(s) {
  // eslint-disable-next-line no-control-regex
  return String(s).replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '');
}

/** True when `child` resolves inside `parent` (both absolute). */
export function isInside(parent, child) {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * Run a command without a shell. Supports timeout and AbortSignal cancellation.
 * The child runs in its own process group so the whole tree is killed.
 * @returns {Promise<{code: number|null, signal: string|null, stdout: string, stderr: string, timedOut: boolean, cancelled: boolean, durationMs: number}>}
 */
export function runCommand(argv, { cwd, env, timeoutMs = 0, signal, onOutput, maxOutput = 4 * 1024 * 1024 } = {}) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    let child;
    try {
      child = spawn(argv[0], argv.slice(1), { cwd, env, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) { reject(e); return; }
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let cancelled = false;
    const kill = () => {
      try {
        if (process.platform !== 'win32') process.kill(-child.pid, 'SIGTERM'); else child.kill('SIGTERM');
      } catch { /* already gone */ }
      setTimeout(() => { try { if (process.platform !== 'win32') process.kill(-child.pid, 'SIGKILL'); else child.kill('SIGKILL'); } catch { /* gone */ } }, 3000).unref();
    };
    const timer = timeoutMs > 0 ? setTimeout(() => { timedOut = true; kill(); }, timeoutMs) : null;
    const onAbort = () => { cancelled = true; kill(); };
    if (signal) { if (signal.aborted) onAbort(); else signal.addEventListener('abort', onAbort, { once: true }); }
    const take = (which) => (chunk) => {
      const s = chunk.toString();
      if (onOutput) onOutput(s, which);
      if (which === 'stdout') { if (stdout.length < maxOutput) stdout += s; } else if (stderr.length < maxOutput) stderr += s;
    };
    child.stdout.on('data', take('stdout'));
    child.stderr.on('data', take('stderr'));
    child.on('error', (e) => { if (timer) clearTimeout(timer); reject(e); });
    child.on('close', (code, sig) => {
      if (timer) clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve({ code, signal: sig, stdout, stderr, timedOut, cancelled, durationMs: Date.now() - started });
    });
  });
}

/** Minimal environment for child processes: never forwards tokens or credentials. */
export function scrubbedEnv(extra = {}) {
  const keep = ['PATH', 'LANG', 'LC_ALL', 'TZ', 'SYSTEMROOT', 'COMSPEC', 'PATHEXT', 'WINDIR', 'TEMP', 'TMP', 'TMPDIR',
    'PLAYWRIGHT_BROWSERS_PATH', 'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'https_proxy', 'http_proxy', 'no_proxy', 'NODE_EXTRA_CA_CERTS', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA'];
  const env = {};
  for (const k of keep) if (process.env[k] !== undefined) env[k] = process.env[k];
  return { ...env, ...extra };
}
