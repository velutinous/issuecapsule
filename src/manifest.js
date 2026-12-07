// Environment manifest: what a reviewer needs to judge whether a failure can be
// reproduced elsewhere. Hostnames, usernames, remotes and env values are omitted.
import os from 'node:os';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { exists, runCommand, scrubbedEnv, sha256 } from './util.js';

const LOCKFILES = ['package-lock.json', 'npm-shrinkwrap.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lockb', 'bun.lock'];

async function git(projectDir, args) {
  try {
    const r = await runCommand(['git', ...args], { cwd: projectDir, env: scrubbedEnv({ GIT_TERMINAL_PROMPT: '0' }), timeoutMs: 15000 });
    return r.code === 0 ? r.stdout.trim() : null;
  } catch { return null; }
}

export async function gitInfo(projectDir, includedPaths = []) {
  const top = await git(projectDir, ['rev-parse', '--show-toplevel']);
  if (!top) return { available: false };
  const commit = await git(projectDir, ['rev-parse', 'HEAD']);
  const branch = await git(projectDir, ['rev-parse', '--abbrev-ref', 'HEAD']);
  const status = (await git(projectDir, ['status', '--porcelain=v1', '--untracked-files=all', '--', '.'])) ?? '';
  const prefix = path.relative(await fs.realpath(top), projectDir).split(path.sep).join('/');
  const dirty = status.split('\n').filter(Boolean).map((l) => ({ code: l.slice(0, 2).trim(), path: l.slice(3).replace(/^"|"$/g, '') }))
    .map((d) => ({ ...d, path: prefix && d.path.startsWith(`${prefix}/`) ? d.path.slice(prefix.length + 1) : d.path }));
  const included = new Set(includedPaths);
  return {
    available: true,
    commit: commit || null,
    branch: branch === 'HEAD' ? null : branch,
    dirty: dirty.length > 0,
    // Only paths that are in the capsule are named; other changes are only counted.
    dirtyIncluded: dirty.filter((d) => included.has(d.path)),
    dirtyOtherCount: dirty.filter((d) => !included.has(d.path)).length,
  };
}

async function readPkgVersion(projectDir, name) {
  try {
    const pkg = JSON.parse(await fs.readFile(path.join(projectDir, 'node_modules', name, 'package.json'), 'utf8'));
    return pkg.version || null;
  } catch { return null; }
}

/** Ask the project's own Playwright for the real browser version (bounded by a timeout). */
export async function browserVersion(projectDir, browserName = 'chromium', { timeoutMs = 45000 } = {}) {
  const script = `const pw = require(require.resolve('playwright-core', { paths: [process.cwd()] }));
const b = await pw[${JSON.stringify(browserName)}].launch();
process.stdout.write(b.version()); await b.close();`;
  try {
    const r = await runCommand([process.execPath, '-e', `(async()=>{${script}})().catch(e=>{process.stderr.write(String(e.message));process.exit(1)})`], { cwd: projectDir, env: scrubbedEnv(), timeoutMs });
    if (r.code === 0 && /^[\w.\-]+$/.test(r.stdout.trim())) return { name: browserName, version: r.stdout.trim() };
    return { name: browserName, version: null, note: r.timedOut ? 'timed out while launching the browser' : 'could not launch the browser to read its version' };
  } catch { return { name: browserName, version: null, note: 'could not launch the browser to read its version' }; }
}

function directDeps(pkg, lock) {
  const names = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
  const out = [];
  for (const [name, range] of Object.entries(names)) {
    const resolved = lock?.packages?.[`node_modules/${name}`]?.version ?? lock?.dependencies?.[name]?.version ?? null;
    out.push({ name, range, resolved });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

export async function buildManifest(projectDir, { includedPaths = [], browser = 'chromium', probeBrowser = true } = {}) {
  const lockfiles = [];
  for (const name of LOCKFILES) {
    const p = path.join(projectDir, name);
    if (await exists(p)) lockfiles.push({ name, sha256: sha256(await fs.readFile(p)) });
  }
  let pkg = {};
  let pkgHash = null;
  try { const buf = await fs.readFile(path.join(projectDir, 'package.json')); pkg = JSON.parse(buf.toString('utf8')); pkgHash = sha256(buf); } catch { /* no package.json */ }
  let lock = null;
  try { lock = JSON.parse(await fs.readFile(path.join(projectDir, 'package-lock.json'), 'utf8')); } catch { /* none */ }
  let npmVersion = null;
  try { const r = await runCommand(['npm', '--version'], { cwd: projectDir, env: scrubbedEnv(), timeoutMs: 20000 }); if (r.code === 0) npmVersion = r.stdout.trim(); } catch { /* npm missing */ }
  const playwrightTest = await readPkgVersion(projectDir, '@playwright/test');
  const playwrightCore = await readPkgVersion(projectDir, 'playwright-core');
  return {
    os: { platform: process.platform, release: os.release(), arch: process.arch },
    runtime: { node: process.version, npm: npmVersion },
    packageManager: lockfiles[0]?.name === 'pnpm-lock.yaml' ? 'pnpm' : lockfiles[0]?.name === 'yarn.lock' ? 'yarn' : lockfiles[0]?.name?.startsWith('bun') ? 'bun' : 'npm',
    playwright: { test: playwrightTest, core: playwrightCore },
    browser: probeBrowser && playwrightCore ? await browserVersion(projectDir, browser) : { name: browser, version: null, note: 'not probed' },
    packageJson: { name: pkg.name || null, sha256: pkgHash, engines: pkg.engines || null },
    lockfiles,
    dependencies: directDeps(pkg, lock),
    git: await gitInfo(projectDir, includedPaths),
  };
}
