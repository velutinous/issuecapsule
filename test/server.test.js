import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { promises as fs } from 'node:fs';
import { startReviewServer, exportStatic } from '../src/server.js';
import { capsuleParts, archiveParts } from './helpers/archives.js';

async function capsuleFile(mutate) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ic-srv-'));
  const f = path.join(dir, 'c.capsule.tgz');
  await fs.writeFile(f, archiveParts(capsuleParts({ mutate })));
  return f;
}

function request(url, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method, headers }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

test('viewer requires the session token and a loopback Host header', async () => {
  const s = await startReviewServer({ mode: 'view', capsuleFile: await capsuleFile() });
  try {
    const u = new URL(s.url);
    assert.equal(u.hostname, '127.0.0.1');
    assert.equal((await request(`http://127.0.0.1:${u.port}/api/state`)).status, 403);
    assert.equal((await request(`http://127.0.0.1:${u.port}/${'0'.repeat(48)}/api/state`)).status, 403);
    assert.equal((await request(`${s.url}api/state`, { headers: { host: `evil.example:${u.port}` } })).status, 403);
    const ok = await request(`${s.url}api/state`);
    assert.equal(ok.status, 200);
    assert.match(ok.headers['content-security-policy'], /script-src 'self'/);
    assert.equal(ok.headers['x-content-type-options'], 'nosniff');
    const state = JSON.parse(ok.body);
    assert.equal(state.validation.ok, true);
    assert.equal(state.plan.image, 'mcr.microsoft.com/playwright:v1.63.0-noble');
    const page = await request(s.url);
    assert.match(page.body, /<main id="app">/);
  } finally { await s.close(); }
});

test('viewer serves only files listed in the capsule and accepts no writes', async () => {
  const s = await startReviewServer({ mode: 'view', capsuleFile: await capsuleFile() });
  try {
    const f = await request(`${s.url}api/file?path=${encodeURIComponent('project/tests/a.spec.js')}`);
    assert.match(JSON.parse(f.body).text, /test\('a'/);
    assert.equal((await request(`${s.url}api/file?path=${encodeURIComponent('../../../etc/passwd')}`)).status, 404);
    assert.equal((await request(`${s.url}api/pack`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 404);
    assert.equal((await request(`${s.url}api/pack`, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{}' })).status, 415);
    assert.equal((await request(`${s.url}api/pack`, { method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://evil.example' }, body: '{}' })).status, 403);
  } finally { await s.close(); }
});

test('static export escapes capsule text so it cannot break out of the data block', async () => {
  const f = await capsuleFile((c) => { c.report.title = '</script><script>alert(1)</script>'; });
  const out = await fs.mkdtemp(path.join(os.tmpdir(), 'ic-static-'));
  const p = await exportStatic(f, out);
  const html = await fs.readFile(p, 'utf8');
  assert.ok(!html.includes('<script>alert(1)'));
  assert.match(html, /\\u003c\/script\\u003e/);
  assert.match(html, /http-equiv="Content-Security-Policy"/);
  for (const a of ['app.js', 'app.css']) await fs.access(path.join(out, a));
});
