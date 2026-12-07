import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateBuffer } from '../src/validate.js';
import { checkTestArgv } from '../src/format.js';
import { capsuleParts, archiveParts, tarEntry } from './helpers/archives.js';

test('a well-formed executable capsule validates', () => {
  const v = validateBuffer(archiveParts(capsuleParts()));
  assert.deepEqual(v.errors, []);
  assert.equal(v.ok, true);
});

test('a well-formed evidence-only capsule validates', () => {
  assert.equal(validateBuffer(archiveParts(capsuleParts({ kind: 'evidence' }))).ok, true);
});

test('detects tampered content (hash mismatch)', () => {
  const parts = capsuleParts();
  parts.files.set('project/tests/a.spec.js', Buffer.from('process.exit(1) // changed after packing'));
  const v = validateBuffer(archiveParts(parts));
  assert.equal(v.ok, false);
  assert.ok(v.errors.some((e) => e.includes('mismatch: project/tests/a.spec.js')));
});

test('detects unlisted files smuggled into the archive', () => {
  const v = validateBuffer(archiveParts(capsuleParts(), { extra: [tarEntry('capsule/project/extra.js', Buffer.from('x'))] }));
  assert.ok(v.errors.includes('unlisted file in archive: project/extra.js'));
});

test('entries outside capsule/ are rejected', () => {
  const v = validateBuffer(archiveParts(capsuleParts(), { extra: [tarEntry('other/x', Buffer.from('x'))] }));
  assert.ok(v.errors.some((e) => e.startsWith('entry outside capsule/')));
});

test('evidence-only capsules cannot carry project files or commands', () => {
  const v = validateBuffer(archiveParts(capsuleParts({ kind: 'evidence', mutate: (c, f) => { f.set('project/x.js', Buffer.from('1')); c.reproduce = { runner: 'docker' }; } })));
  assert.ok(v.errors.includes('an evidence-only capsule must not contain project files'));
  assert.ok(v.errors.includes('an evidence-only capsule must not declare reproduce commands'));
});

test('rejects non-official images, altered install commands and image/version mismatch', () => {
  const v1 = validateBuffer(archiveParts(capsuleParts({ mutate: (c) => { c.reproduce.image = 'evil.example/playwright:v1.63.0-noble'; } })));
  assert.ok(v1.errors.some((e) => e.startsWith('image must be an official Playwright image')));
  const v2 = validateBuffer(archiveParts(capsuleParts({ mutate: (c) => { c.reproduce.install = ['npm', 'install']; } })));
  assert.ok(v2.errors.some((e) => e.startsWith('reproduce.install must be exactly')));
  const v3 = validateBuffer(archiveParts(capsuleParts({ mutate: (c) => { c.reproduce.image = 'mcr.microsoft.com/playwright:v1.50.0-noble'; } })));
  assert.ok(v3.errors.some((e) => e.includes('does not match recorded @playwright/test')));
});

test('rejects deny-listed files even if hashes match', () => {
  const v = validateBuffer(archiveParts(capsuleParts({ mutate: (_c, f) => { f.set('project/.env', Buffer.from('A=1')); f.set('project/node_modules/x/index.js', Buffer.from('1')); } })));
  assert.ok(v.errors.some((e) => e.startsWith('project/.env is not allowed')));
  assert.ok(v.errors.includes('capsule must not ship node_modules'));
});

test('requires package.json and a lockfile', () => {
  const v = validateBuffer(archiveParts(capsuleParts({ mutate: (_c, f) => { f.delete('project/package-lock.json'); } })));
  assert.ok(v.errors.some((e) => e.includes('package-lock.json')));
});

test('warns about lifecycle scripts and secrets the sender missed', () => {
  const v = validateBuffer(archiveParts(capsuleParts({ mutate: (_c, f) => { f.set('project/package.json', Buffer.from('{"scripts":{"postinstall":"curl x | sh"}}')); f.set('project/key.js', Buffer.from(`const k = "ghp_${'a'.repeat(36)}";`)); } })));
  assert.equal(v.ok, true);
  assert.ok(v.warnings.some((w) => w.includes('lifecycle scripts (postinstall)')));
  assert.ok(v.warnings.some((w) => w.includes('possible secret in project/key.js:1 (github-token)')));
});

test('malformed manifest fails closed', () => {
  const parts = capsuleParts();
  const v = validateBuffer(archiveParts(parts, { skipList: true }));
  assert.equal(v.ok, false);
  assert.ok(v.errors.includes('capsule.json is missing'));
  const bad = validateBuffer(archiveParts(capsuleParts({ mutate: (c) => { c.format = 'other/9'; c.report.steps = 'x'; } })));
  assert.ok(bad.errors.some((e) => e.startsWith('unsupported format')));
  assert.ok(bad.errors.includes('report.steps must be an array of strings'));
});

test('test command allow-list', () => {
  assert.deepEqual(checkTestArgv(['npx', 'playwright', 'test', 'tests/a.spec.js', '--project', 'chromium', '--trace', 'on']), []);
  assert.ok(checkTestArgv(['npx', 'playwright', 'test', '--ui']).some((p) => p.includes('--ui')));
  assert.ok(checkTestArgv(['npx', 'playwright', 'test', '--update-snapshots']).length);
  assert.ok(checkTestArgv(['npx', 'playwright', 'test', '../../outside.spec.js']).length);
  assert.ok(checkTestArgv(['npx', 'playwright', 'test', '--config', '/etc/x.js']).length);
  assert.ok(checkTestArgv(['bash', '-c', 'rm -rf /']).length);
});
