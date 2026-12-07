// End-to-end: the real CLI against the TinyCart demo (a real Playwright run).
// Needs examples/tinycart/node_modules and a Chromium for Playwright.
// Docker steps run only when ISSUECAPSULE_DOCKER_TESTS=1.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { promises as fs, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { readTarGz } from '../src/tar.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const BIN = path.join(ROOT, 'bin/issuecapsule.js');
const DEMO = path.join(ROOT, 'examples/tinycart');
const TOKEN = 'tc_live_51HfakeDEMOtoken0000000000';
const haveDemo = existsSync(path.join(DEMO, 'node_modules/@playwright/test'));
const docker = process.env.ISSUECAPSULE_DOCKER_TESTS === '1';
const ca = process.env.ISSUECAPSULE_CA_CERT ? ['--ca-cert', process.env.ISSUECAPSULE_CA_CERT] : [];
const cli = (args, cwd) => spawnSync(process.execPath, [BIN, ...args], { cwd, encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' }, stdio: ['ignore', 'pipe', 'pipe'], timeout: 15 * 60_000 });

async function copyDemo() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ic-e2e-'));
  await fs.cp(DEMO, dir, { recursive: true, verbatimSymlinks: true, filter: (src) => !/[\\/](\.issuecapsule|test-results)([\\/]|$)/.test(src) });
  return dir;
}

async function allText(dir) {
  let out = '';
  for (const e of await fs.readdir(dir, { recursive: true, withFileTypes: true })) if (e.isFile()) out += await fs.readFile(path.join(e.parentPath ?? e.path, e.name), 'latin1');
  return out;
}

test('record → preview → pack → validate on the demo app', { skip: !haveDemo && 'run npm ci in examples/tinycart first', timeout: 10 * 60_000 }, async (t) => {
  const dir = await copyDemo();
  const rec = cli(['record', '--project', dir]);
  assert.equal(rec.status, 0, rec.stderr);
  assert.match(rec.stdout, /✗ failed/);
  assert.match(rec.stdout, /Received: "£NaN"/);
  const runs = path.join(dir, '.issuecapsule/runs');
  const [runId] = await fs.readdir(runs);
  const runDir = path.join(runs, runId);
  assert.ok(!existsSync(path.join(runDir, 'raw')), 'raw trace is deleted after extraction');
  const evidenceText = await allText(path.join(runDir, 'evidence'));
  assert.ok(!evidenceText.includes(TOKEN), 'token from .env is redacted from evidence');
  assert.match(evidenceText, /\[REDACTED:env-file-value#1\]/);
  assert.ok(!evidenceText.includes('4242424242424242'), 'request body (card number) never captured');
  const console = JSON.parse(await fs.readFile(path.join(runDir, 'evidence/console.json'), 'utf8'));
  assert.ok(console.some((c) => c.type === 'error' && c.text.includes('produced NaN total')));
  const network = JSON.parse(await fs.readFile(path.join(runDir, 'evidence/network.json'), 'utf8'));
  assert.ok(network.some((n) => n.url.endsWith('/api/recommendations') && n.status === 503 && n.failed));
  assert.ok(network.every((n) => n.requestHeaders.every((h) => h.name === 'content-type' || h.name === 'content-length' || h.name === 'cache-control' || h.value === null)));

  const pv = JSON.parse(cli(['preview', '--project', dir, '--json']).stdout);
  assert.ok(pv.excluded.some((e) => e.path === '.env' && e.enforced));
  assert.ok(pv.findings.some((f) => f.id === 'server.js:12:env-file-value' && f.severity === 'high'));

  const blocked = cli(['pack', '--project', dir]);
  assert.equal(blocked.status, 1);
  assert.match(blocked.stderr, /likely secret/);

  const out = path.join(dir, 'demo.capsule.tgz');
  const packed = cli(['pack', '--project', dir, '--redact-files', '--out', out]);
  assert.equal(packed.status, 0, packed.stderr);
  const files = readTarGz(await fs.readFile(out));
  assert.ok(!files.has('capsule/project/.env'));
  for (const [p, d] of files) assert.ok(!d.toString('latin1').includes(TOKEN), `token leaked in ${p}`);
  assert.equal(cli(['validate', out]).status, 0);

  const ev = path.join(dir, 'demo.evidence.capsule.tgz');
  assert.equal(cli(['pack', '--project', dir, '--kind', 'evidence', '--out', ev]).status, 0);
  const evFiles = readTarGz(await fs.readFile(ev));
  assert.ok(![...evFiles.keys()].some((p) => p.startsWith('capsule/project/')));
  assert.match(cli(['validate', ev]).stdout, /valid evidence capsule/);

  await t.test('reproduces in Docker, and a fixed copy does not', { skip: !docker && 'set ISSUECAPSULE_DOCKER_TESTS=1' }, async () => {
    const r = cli(['run', out, '--yes', '--out', path.join(dir, 'repro'), ...ca]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /✓ reproduced/);
    const result = JSON.parse(await fs.readFile(path.join(dir, 'repro/reproduction.json'), 'utf8'));
    assert.equal(result.verdict, 'reproduced');
    assert.deepEqual(result.phases.map((p) => p.name), ['install', 'test']);

    // Fix the bug, record the fixed code under the old expectation: the capsule must say "not reproduced".
    const app = path.join(dir, 'public/app.js');
    await fs.writeFile(app, (await fs.readFile(app, 'utf8')).replace('data.discount / 100', 'parseFloat(data.discount) / 100'));
    const fixedOut = path.join(dir, 'fixed.capsule.tgz');
    assert.equal(cli(['pack', '--project', dir, '--redact-files', '--out', fixedOut]).status, 0);
    const f = cli(['run', fixedOut, '--yes', '--out', path.join(dir, 'repro-fixed'), ...ca]);
    assert.equal(f.status, 3, f.stdout + f.stderr);
    assert.match(f.stdout, /not reproduced/);
  });
});

test('minimise removes files the failure does not need and verifies the result', { skip: (!haveDemo || !docker) && 'needs the demo and ISSUECAPSULE_DOCKER_TESTS=1', timeout: 20 * 60_000 }, async () => {
  const dir = await copyDemo();
  assert.equal(cli(['record', '--project', dir]).status, 0);
  const m = cli(['minimise', '--project', dir, '--yes', '--max-runs', '20', ...ca]);
  assert.equal(m.status, 0, m.stdout + m.stderr);
  assert.match(m.stdout, /verified-1-minimal/);
  const sel = JSON.parse(await fs.readFile(path.join(dir, '.issuecapsule/selection.json'), 'utf8'));
  for (const gone of ['README.md', 'public/help.html', 'public/style.css']) assert.ok(!sel.include.includes(gone), `${gone} should be removed`);
  for (const kept of ['server.js', 'public/app.js', 'public/index.html']) assert.ok(sel.include.includes(kept), `${kept} must stay`);
  const out = path.join(dir, 'min.capsule.tgz');
  assert.equal(cli(['pack', '--project', dir, '--redact-files', '--out', out]).status, 0);
  const capsule = JSON.parse(readTarGz(await fs.readFile(out)).get('capsule/capsule.json').toString());
  assert.equal(capsule.minimisation.status, 'verified-1-minimal');
});
