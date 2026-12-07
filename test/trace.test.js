import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractTrace, redactUrl } from '../src/trace.js';
import { readZip } from '../src/zip.js';
import { Redactor } from '../src/redact.js';
import { zip } from './helpers/archives.js';

const jl = (...o) => Buffer.from(o.map((x) => JSON.stringify(x)).join('\n'));
const JPEG1 = Buffer.from([0xff, 0xd8, 1]);
const JPEG2 = Buffer.from([0xff, 0xd8, 2]);
function traceZip() {
  return zip({
    'test.trace': jl(
      { type: 'before', callId: 'pw:api@1', method: 'pw:api', title: 'Launch browser', startTime: 0 }, { type: 'after', callId: 'pw:api@1', endTime: 5 },
      { type: 'before', callId: 'pw:api@2', method: 'pw:api', title: 'Fill "hunter2-password"', startTime: 10 }, { type: 'after', callId: 'pw:api@2', endTime: 15 },
      { type: 'before', callId: 'expect@3', method: 'expect', title: 'Expect "toHaveText"', startTime: 20 }, { type: 'after', callId: 'expect@3', endTime: 2020, error: { message: '\u001b[31mError: boom\u001b[39m' } }),
    '1-trace.trace': jl(
      { type: 'context-options', browserName: 'chromium', playwrightVersion: '1.63.0', options: { viewport: { width: 800, height: 600 }, baseURL: 'http://127.0.0.1:3000' } },
      { type: 'console', messageType: 'error', text: 'token is Bearer abcdefghijklmnop1234', location: { url: 'http://127.0.0.1:3000/app.js?api_key=SECRETVALUE', lineNumber: 4, columnNumber: 0 }, time: 10 },
      { type: 'event', method: 'pageError', params: { error: { error: { message: 'Uncaught TypeError: x is undefined', stack: 'at /home/someone/app.js:1' } } }, time: 12 },
      { type: 'screencast-frame', file: 'screencast/a.jpeg', timestamp: 1, width: 10, height: 10 },
      { type: 'screencast-frame', file: 'screencast/b.jpeg', timestamp: 2, width: 10, height: 10 }),
    '1-trace.network': jl({
      type: 'resource-snapshot',
      snapshot: {
        time: 12.6,
        request: { method: 'POST', url: 'http://u:pw@127.0.0.1:3000/api/login?session=abc123&page=2', headers: [{ name: 'Authorization', value: 'Bearer abcdefghijklmnop1234' }, { name: 'Cookie', value: 'sid=1' }, { name: 'Content-Type', value: 'application/json' }], bodySize: 42, postData: { text: '{"password":"hunter2"}' } },
        response: { status: 500, statusText: 'Server Error', headers: [{ name: 'Set-Cookie', value: 'sid=2' }], content: { size: 18, mimeType: 'application/json' } },
      },
    }),
    'screencast/a.jpeg': JPEG1,
    'screencast/b.jpeg': JPEG2,
  });
}

test('extracts allow-listed evidence and never copies bodies or header values', () => {
  const r = new Redactor({ home: '/home/someone' });
  const ev = extractTrace(traceZip(), r, { headerValues: ['content-type'] });
  const json = JSON.stringify(ev.network);
  assert.ok(!json.includes('hunter2'), 'request body must not be copied');
  assert.ok(!json.includes('sid=1') && !json.includes('sid=2'), 'cookie values withheld');
  assert.ok(!json.includes('abcdefghijklmnop1234'), 'authorization withheld');
  assert.ok(!json.includes('abc123'), 'sensitive query value redacted');
  assert.ok(!json.includes('u:pw'), 'url credentials redacted');
  const n = ev.network[0];
  assert.equal(n.method, 'POST'); assert.equal(n.status, 500); assert.equal(n.failed, true); assert.equal(n.requestBodyBytes, 42);
  assert.deepEqual(n.requestHeaders, [{ name: 'authorization', value: null }, { name: 'cookie', value: null }, { name: 'content-type', value: 'application/json' }]);
  assert.match(n.url, /page=2/);
});

test('console, page errors, steps and context are redacted', () => {
  const ev = extractTrace(traceZip(), new Redactor({ home: '/home/someone' }), {});
  assert.equal(ev.console[0].text, 'token is Bearer [REDACTED:bearer-token#1]');
  assert.ok(!ev.console[0].location.url.includes('SECRETVALUE'));
  assert.equal(ev.console[0].location.line, 5);
  assert.equal(ev.pageErrors[0].message, 'Uncaught TypeError: x is undefined');
  assert.equal(ev.pageErrors[0].stack, 'at <HOME>/app.js:1');
  assert.deepEqual(ev.actions.map((a) => a.title), ['Fill "hunter2-password"', 'Expect "toHaveText"'], 'browser lifecycle steps dropped');
  assert.equal(ev.actions[1].error, 'Error: boom');
  assert.equal(ev.context.browserName, 'chromium');
});

test('maskFillValues hides typed text; screenshot is the last frame', () => {
  const ev = extractTrace(traceZip(), new Redactor({ home: '/x' }), { maskFillValues: true });
  assert.equal(ev.actions[0].title, 'Fill "[typed text hidden]"');
  assert.deepEqual(ev.screenshot.data, JPEG2);
  assert.equal(extractTrace(traceZip(), new Redactor({ home: '/x' }), { screenshots: false, network: false, console: false }).screenshot, null);
});

test('zip reader bounds and errors', () => {
  assert.throws(() => readZip(Buffer.from('nope')), { code: 'E_ZIP' });
  assert.throws(() => readZip(zip({ a: Buffer.alloc(5000) }), { maxEntryBytes: 100 }), { code: 'E_ZIP' });
  assert.deepEqual(readZip(zip({ a: Buffer.from('hi') })).read('a'), Buffer.from('hi'));
});

test('redactUrl handles invalid URLs as text', () => {
  assert.equal(redactUrl('not a url Bearer abcdefghijklmnop1234', new Redactor({ home: '/x' })), 'not a url Bearer [REDACTED:bearer-token#1]');
});
