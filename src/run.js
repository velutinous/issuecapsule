// Run an executable capsule in a constrained Docker container. Never starts
// without an explicit confirmation from the caller (the CLI asks first).
import os from 'node:os';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { CapsuleError, exists, isInside, randomId, readJson, runCommand, scrubbedEnv, writeJson } from './util.js';
import { validateCapsule } from './validate.js';
import { Redactor } from './redact.js';
import { buildEvidence } from './record.js';
import { compareOutcomes } from './outcome.js';

export const DEFAULT_RUN_LIMITS = { memory: '2g', cpus: '2', pids: 512, installTimeoutMs: 10 * 60_000, testTimeoutMs: 10 * 60_000, shmSize: '1g', tmpSize: '1g' };

/** Describe exactly what `run` will do, for display before confirmation. */
export function runPlan(capsule, { limits = DEFAULT_RUN_LIMITS, caCert = null } = {}) {
  const r = capsule.reproduce;
  return {
    image: r.image,
    phases: [
      { name: 'install', argv: r.install, network: 'default bridge (needed to download packages from the registry)', timeoutMs: limits.installTimeoutMs },
      { name: 'test', argv: [...r.test, '--output', '<run>/raw'], network: 'none', timeoutMs: limits.testTimeoutMs },
    ],
    constraints: [
      'only the capsule project files are mounted (no home directory, SSH keys, cloud credentials or Docker socket)',
      'environment contains only CI=1, HOME=/tmp/home and npm cache paths: host variables are not passed',
      `all Linux capabilities dropped, no-new-privileges, pids ≤ ${limits.pids}, memory ≤ ${limits.memory}, cpus ≤ ${limits.cpus}`,
      'test phase: no network, read-only root filesystem, writable /tmp and project directory only',
      'runs as an unprivileged user id',
      ...(caCert ? [`CA certificate ${path.basename(caCert)} mounted read-only for the install phase only`] : []),
    ],
    expect: r.expect,
  };
}

async function docker(args, opts = {}) {
  return runCommand(['docker', ...args], { env: scrubbedEnv(), ...opts });
}

export async function dockerAvailable() {
  try {
    const r = await docker(['version', '--format', '{{.Server.Version}}'], { timeoutMs: 15000 });
    return r.code === 0 ? r.stdout.trim() : null;
  } catch { return null; }
}

/** Write validated project files into a fresh directory. */
export async function materialise(files, dest) {
  for (const [p, data] of files) {
    if (!p.startsWith('project/')) continue;
    const target = path.join(dest, p.slice(8));
    if (!isInside(dest, target)) throw new CapsuleError(`Refusing to write outside the run directory: ${p}`, { code: 'E_UNSAFE_PATH' });
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, data, { flag: 'wx', mode: 0o644 });
  }
}

async function chownTree(dir, uid, gid) {
  await fs.chown(dir, uid, gid);
  for (const e of await fs.readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) await chownTree(p, uid, gid); else await fs.chown(p, uid, gid);
  }
}

function baseArgs(name, work, user, limits) {
  return ['run', '--rm', '--init', '--name', name, '--label', 'issuecapsule=1',
    '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--pids-limit', String(limits.pids), '--memory', limits.memory, '--cpus', limits.cpus,
    '--user', user, '--tmpfs', `/tmp:rw,exec,size=${limits.tmpSize}`, '--shm-size', limits.shmSize,
    '-e', 'CI=1', '-e', 'HOME=/tmp/home', '-e', 'npm_config_cache=/tmp/.npm', '-e', 'npm_config_update_notifier=false',
    '-v', `${work}:/work`, '-w', '/work'];
}

/**
 * @param {string} capsuleFile
 * @param {{confirmed: boolean, outDir?: string, limits?: object, caCert?: string, keep?: boolean, signal?: AbortSignal, onOutput?: Function, onPhase?: Function, prepared?: {work: string}}} opts
 */
export async function runCapsule(capsuleFile, opts = {}) {
  if (opts.confirmed !== true) throw new CapsuleError('Refusing to run a capsule without explicit confirmation.', { code: 'E_NOT_CONFIRMED' });
  const limits = { ...DEFAULT_RUN_LIMITS, ...(opts.limits || {}) };
  const v = await validateCapsule(capsuleFile);
  if (!v.ok) throw new CapsuleError(`Capsule failed validation:\n  - ${v.errors.join('\n  - ')}`, { code: 'E_INVALID' });
  if (v.capsule.kind !== 'executable') throw new CapsuleError('This is an evidence-only capsule; it has nothing to execute.', { code: 'E_NOT_EXECUTABLE', hint: 'Open it with: issuecapsule view <file>' });
  const res = await runFiles(v.files, v.capsule, { ...opts, limits });
  res.capsuleSha256 = v.archiveSha256;
  if (opts.outDir) await writeJson(path.join(opts.outDir, 'reproduction.json'), res);
  return res;
}

/** Run already-validated capsule files. Also used by minimisation. */
export async function runFiles(files, capsule, opts = {}) {
  const limits = { ...DEFAULT_RUN_LIMITS, ...(opts.limits || {}) };
  const dockerVersion = await dockerAvailable();
  if (!dockerVersion) throw new CapsuleError('Docker is not available.', { code: 'E_NO_DOCKER', hint: 'Install Docker (or start the daemon) to run executable capsules. `issuecapsule view` works without it.' });
  const r = capsule.reproduce;
  const id = randomId(4);
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'issuecapsule-run-'));
  const work = path.join(tmp, 'work');
  await fs.mkdir(work);
  const phases = [];
  const kill = (name) => docker(['kill', name], { timeoutMs: 15000 }).catch(() => {});
  let currentName = null;
  const onAbort = () => { if (currentName) kill(currentName); };
  opts.signal?.addEventListener('abort', onAbort, { once: true });
  try {
    if (opts.nodeModulesFrom) {
      await materialise(files, work);
      await fs.cp(opts.nodeModulesFrom, path.join(work, 'node_modules'), { recursive: true, verbatimSymlinks: true });
    } else await materialise(files, work);
    let uid = process.getuid?.() ?? 1000;
    let gid = process.getgid?.() ?? 1000;
    if (uid === 0) { uid = 1000; gid = 1000; await chownTree(work, uid, gid); }
    const user = `${uid}:${gid}`;

    const image = await docker(['image', 'inspect', '--format', '{{index .RepoDigests 0}}', r.image], { timeoutMs: 30000 });
    let imageDigest = image.code === 0 ? image.stdout.trim() : null;
    if (!imageDigest) {
      opts.onPhase?.('pull', r.image);
      const pull = await docker(['pull', r.image], { timeoutMs: 15 * 60_000, signal: opts.signal, onOutput: opts.onOutput });
      if (pull.code !== 0) throw new CapsuleError(`Could not pull ${r.image}.`, { code: 'E_PULL' });
      const again = await docker(['image', 'inspect', '--format', '{{index .RepoDigests 0}}', r.image], { timeoutMs: 30000 });
      imageDigest = again.stdout.trim() || null;
    }

    if (!opts.nodeModulesFrom) {
      opts.onPhase?.('install', r.install.join(' '));
      currentName = `issuecapsule-${id}-install`;
      const args = baseArgs(currentName, work, user, limits);
      if (opts.caCert) {
        const ca = path.resolve(opts.caCert);
        if (!(await exists(ca))) throw new CapsuleError(`CA certificate not found: ${ca}`, { code: 'E_CA' });
        args.push('-v', `${ca}:/etc/issuecapsule-ca.crt:ro`, '-e', 'NODE_EXTRA_CA_CERTS=/etc/issuecapsule-ca.crt', '-e', 'npm_config_cafile=/etc/issuecapsule-ca.crt');
      }
      args.push(r.image, ...r.install);
      const inst = await docker(args, { timeoutMs: limits.installTimeoutMs, signal: opts.signal, onOutput: opts.onOutput });
      if (inst.timedOut) await kill(currentName);
      phases.push({ name: 'install', exitCode: inst.code, durationMs: inst.durationMs, timedOut: inst.timedOut });
      if (inst.cancelled) throw new CapsuleError('Run cancelled.', { code: 'E_CANCELLED' });
      if (inst.code !== 0) throw new CapsuleError(`Dependency install failed (exit ${inst.code}${inst.timedOut ? ', timed out' : ''}).\n${(inst.stderr || inst.stdout).split('\n').slice(-15).join('\n')}`, { code: 'E_INSTALL' });
      if (opts.keepNodeModules) await fs.cp(path.join(work, 'node_modules'), opts.keepNodeModules, { recursive: true, verbatimSymlinks: true });
    }

    opts.onPhase?.('test', r.test.join(' '));
    currentName = `issuecapsule-${id}-test`;
    const outRel = '.issuecapsule-run';
    const args = baseArgs(currentName, work, user, limits);
    args.push('--network', 'none', '--read-only', '-e', `PLAYWRIGHT_JSON_OUTPUT_FILE=/work/${outRel}/report.json`, '-e', 'FORCE_COLOR=0', r.image, ...r.test, '--output', `/work/${outRel}/raw`);
    const test = await docker(args, { timeoutMs: limits.testTimeoutMs, signal: opts.signal, onOutput: opts.onOutput });
    if (test.timedOut) await kill(currentName);
    currentName = null;
    phases.push({ name: 'test', exitCode: test.code, durationMs: test.durationMs, timedOut: test.timedOut });
    if (test.cancelled) throw new CapsuleError('Run cancelled.', { code: 'E_CANCELLED' });

    const evidenceDir = opts.outDir ? path.join(opts.outDir, 'evidence') : path.join(tmp, 'evidence');
    const redactor = new Redactor({ projectDir: '/work', home: '/tmp/home' });
    const ev = await buildEvidence({ rawDir: path.join(work, outRel, 'raw'), reportFile: path.join(work, outRel, 'report.json'), evidenceDir, redactor, cfgEvidence: { screenshots: true, console: true, network: true, headerValues: ['content-type'] }, stdout: test.stdout, stderr: test.stderr });
    const comparison = compareOutcomes(capsule.outcome, ev.outcome);
    if (test.timedOut) { comparison.verdict = 'inconclusive'; comparison.reason = 'the test phase timed out'; }
    const nodeInImage = await docker(['run', '--rm', '--network', 'none', '--cap-drop', 'ALL', r.image, 'node', '--version'], { timeoutMs: 60000 }).then((x) => x.stdout.trim()).catch(() => null);
    const differences = [];
    if (nodeInImage && capsule.environment?.runtime?.node && nodeInImage !== capsule.environment.runtime.node) differences.push(`Node ${capsule.environment.runtime.node} when recorded, ${nodeInImage} in the container`);
    if (capsule.environment?.os?.platform && capsule.environment.os.platform !== 'linux') differences.push(`recorded on ${capsule.environment.os.platform}, reproduced on linux`);
    return {
      verdict: comparison.verdict,
      comparison,
      image: r.image,
      imageDigest,
      dockerVersion,
      phases,
      environmentDifferences: differences,
      outcome: ev.outcome,
      evidence: { counts: ev.counts, dir: opts.outDir ? 'evidence' : null },
      finishedAt: new Date().toISOString(),
    };
  } finally {
    opts.signal?.removeEventListener('abort', onAbort);
    if (!opts.keep) await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
}

export async function readReproduction(dir) { return readJson(path.join(dir, 'reproduction.json')); }
