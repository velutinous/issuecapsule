import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { selectFiles, globToRegExp, denyReason } from '../src/select.js';
import { validateConfig } from '../src/config.js';

async function fixture(files) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ic-select-'));
  for (const [p, c] of Object.entries(files)) { await fs.mkdir(path.dirname(path.join(dir, p)), { recursive: true }); await fs.writeFile(path.join(dir, p), c); }
  return dir;
}

test('glob matching', () => {
  assert.ok(globToRegExp('src/**').test('src/a/b.js'));
  assert.ok(globToRegExp('**/*.js').test('a.js'));
  assert.ok(globToRegExp('**/*.js').test('x/y/a.js'));
  assert.ok(!globToRegExp('*.js').test('x/a.js'));
  assert.ok(globToRegExp('public/*.{js,css}').test('public/a.css'));
  assert.ok(!globToRegExp('public/*.{js,css}').test('public/a.html'));
  assert.ok(globToRegExp('./tests/a?.spec.js').test('tests/ab.spec.js'));
});

test('only explicitly included files are selected; unrelated files are not even listed', async () => {
  const dir = await fixture({ 'package.json': '{}', 'src/a.js': '1', 'private/diary.txt': 'x', 'notes.md': 'n' });
  const cfg = validateConfig({ files: { include: ['package.json', 'src/**'] } });
  const s = await selectFiles(dir, cfg);
  assert.deepEqual(s.included.map((f) => f.path), ['package.json', 'src/a.js']);
  assert.deepEqual(s.excluded, []);
});

test('deny list cannot be overridden by configuration', async () => {
  const dir = await fixture({ '.env': 'A=1', '.env.example': 'A=', '.npmrc': '//r/:_authToken=x', 'certs/server.key': 'k', 'playwright/.auth/user.json': '{}', 'storageState.json': '{}', 'trace.zip': 'z', 'test-results/x.txt': 'x', 'app.js': '1' });
  const cfg = validateConfig({ files: { include: ['**'] } });
  const s = await selectFiles(dir, cfg);
  assert.deepEqual(s.included.map((f) => f.path).sort(), ['.env.example', 'app.js']);
  const enforced = s.excluded.filter((e) => e.enforced).map((e) => e.path).sort();
  assert.deepEqual(enforced, ['.env', '.npmrc', 'certs/server.key', 'playwright/.auth/user.json', 'storageState.json', 'test-results/x.txt', 'trace.zip']);
});

test('symlinks are refused, not followed', async () => {
  const dir = await fixture({ 'a.js': '1' });
  await fs.symlink('/etc/passwd', path.join(dir, 'link.js'));
  const s = await selectFiles(dir, validateConfig({ files: { include: ['*.js'] } }));
  assert.deepEqual(s.included.map((f) => f.path), ['a.js']);
  assert.equal(s.excluded.find((e) => e.path === 'link.js').reason, 'symbolic link (never followed)');
});

test('reports missing explicit files, size limits and findings', async () => {
  const dir = await fixture({ 'big.js': 'x'.repeat(2000), 'k.js': `const t = "ghp_${'a'.repeat(36)}"` });
  const s = await selectFiles(dir, validateConfig({ files: { include: ['big.js', 'k.js', 'missing.js'] }, limits: { maxFileBytes: 1000 } }));
  assert.ok(s.excluded.some((e) => e.path === 'big.js' && e.reason.startsWith('larger than')));
  assert.ok(s.excluded.some((e) => e.path === 'missing.js' && e.missing));
  assert.equal(s.findings[0].id, 'k.js:1:github-token');
});

test('empty selection is an error, and total size is bounded', async () => {
  const dir = await fixture({ 'a.js': 'x'.repeat(600), 'b.js': 'x'.repeat(600) });
  await assert.rejects(selectFiles(dir, validateConfig({})), { code: 'E_NO_FILES' });
  await assert.rejects(selectFiles(dir, validateConfig({ files: { include: ['*.js'] }, limits: { maxTotalBytes: 1000 } })), { code: 'E_TOO_BIG' });
});

test('denyReason covers browser profiles and credential folders', () => {
  for (const p of ['profile/Default/Cookies', 'chrome-profile/x', '.ssh/id_ed25519', '.aws/credentials', 'x/id_rsa', 'data.sqlite', 'out.har']) assert.ok(denyReason(p), p);
  assert.equal(denyReason('src/cookies.js'), null);
});

test('config validation lists every problem', () => {
  assert.throws(() => validateConfig({ test: { command: 'npx playwright test', timeoutMs: 5 }, steps: 'x', bogus: 1 }), (e) => e.code === 'E_CONFIG' && /test\.command/.test(e.message) && /timeoutMs/.test(e.message) && /steps/.test(e.message) && /unknown key "bogus"/.test(e.message));
});
