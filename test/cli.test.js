import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { capsuleParts, archiveParts } from './helpers/archives.js';

const BIN = fileURLToPath(new URL('../bin/issuecapsule.js', import.meta.url));
const run = (args, opts = {}) => spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' }, stdio: ['ignore', 'pipe', 'pipe'], ...opts });

async function write(parts) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ic-cli-'));
  const f = path.join(dir, 'c.capsule.tgz');
  await fs.writeFile(f, archiveParts(parts));
  return f;
}

test('--version and --help', () => {
  assert.match(run(['--version']).stdout, /^\d+\.\d+\.\d+/);
  const h = run(['--help']);
  assert.equal(h.status, 0);
  assert.match(h.stdout, /issuecapsule <command>/);
  assert.equal(run([]).status, 2);
  assert.equal(run(['frobnicate']).status, 2);
  assert.equal(run(['validate', '--nope']).status, 2);
});

test('create commands require an explicit project directory', () => {
  const r = run(['record']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /explicit project directory is required/);
});

test('validate exit codes and JSON output', async () => {
  const good = run(['validate', await write(capsuleParts()), '--json']);
  assert.equal(good.status, 0);
  assert.equal(JSON.parse(good.stdout).ok, true);
  const tampered = capsuleParts();
  tampered.files.set('project/tests/a.spec.js', Buffer.from('changed'));
  const bad = run(['validate', await write(tampered)]);
  assert.equal(bad.status, 1);
  assert.match(bad.stdout, /hash mismatch/);
});

test('inspect shows the plan and runs nothing', async () => {
  const r = run(['inspect', await write(capsuleParts())]);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /Run plan \(nothing has run yet\)/);
  assert.match(r.stdout, /network: none/);
});

test('run refuses without confirmation, and refuses evidence-only capsules', async () => {
  const r = run(['run', await write(capsuleParts())]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /Confirmation needed/);
  const e = run(['run', await write(capsuleParts({ kind: 'evidence' })), '--yes']);
  assert.equal(e.status, 1);
  assert.match(e.stdout, /Evidence-only capsule: nothing to execute/);
});

test('init writes a starter config and will not overwrite it', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ic-init-'));
  await fs.writeFile(path.join(dir, 'package.json'), '{}');
  await fs.writeFile(path.join(dir, 'package-lock.json'), '{}');
  assert.equal(run(['init', '--project', dir, '--spec', 'tests/bug.spec.js']).status, 0);
  const cfg = JSON.parse(await fs.readFile(path.join(dir, 'issuecapsule.config.json'), 'utf8'));
  assert.deepEqual(cfg.files.include, ['package.json', 'package-lock.json', 'tests/bug.spec.js']);
  assert.equal(run(['init', '--project', dir]).status, 1);
});
