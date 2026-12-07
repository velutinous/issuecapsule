import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Redactor, scanText, parseDotenv, literalsFromEnv } from '../src/redact.js';

test('same value gets the same placeholder; different values are numbered', () => {
  const r = new Redactor({ home: '/home/alex' });
  const a = r.text('Authorization: Bearer abcdefghijklmnop12345 then Bearer abcdefghijklmnop12345');
  assert.equal(a, 'Authorization: Bearer [REDACTED:bearer-token#1] then Bearer [REDACTED:bearer-token#1]');
  const b = r.text('Bearer zzzzzzzzzzzzzzzz99999');
  assert.equal(b, 'Bearer [REDACTED:bearer-token#2]');
  assert.deepEqual(r.summary().map((s) => [s.placeholder, s.occurrences]), [['[REDACTED:bearer-token#1]', 2], ['[REDACTED:bearer-token#2]', 1]]);
});

test('detects common credential formats', () => {
  const r = new Redactor({ home: '/nonexistent-home' });
  const cases = {
    'github-token': 'ghp_' + 'a'.repeat(36),
    'aws-access-key-id': 'AKIA' + 'B'.repeat(16),
    jwt: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U',
    'stripe-key': 'sk_live_' + 'x1'.repeat(12),
    'anthropic-key': 'sk-ant-api03-' + 'q'.repeat(30),
    'slack-token': 'xoxb-1234567890-abcdefghij',
    'google-api-key': 'AIza' + 'c'.repeat(35),
  };
  for (const [kind, value] of Object.entries(cases)) {
    const out = r.text(`value=${value} end`);
    assert.ok(!out.includes(value), `${kind} leaked: ${out}`);
    assert.match(out, /\[REDACTED:[a-z-]+#\d+\]/, kind);
  }
});

test('redacts credentials embedded in URLs and private keys', () => {
  const r = new Redactor({ home: '/x' });
  assert.equal(r.text('postgres://admin:hunter22@db:5432/app'), 'postgres://[REDACTED:url-credentials#1]@db:5432/app');
  const key = '-----BEGIN RSA PRIVATE KEY-----\nMIIabc\n-----END RSA PRIVATE KEY-----';
  assert.equal(r.text(`k=${key}`), 'k=[REDACTED:private-key#1]');
});

test('card numbers only when the Luhn check passes', () => {
  const r = new Redactor({ home: '/x' });
  assert.match(r.text('card 4242 4242 4242 4242'), /REDACTED:card-number#1/);
  assert.equal(r.text('order 1234567890123'), 'order 1234567890123');
});

test('does not flag code references as secret assignments', () => {
  assert.deepEqual(scanText('const token = demoToken;\nconst apiKey = process.env.API_KEY;\nconfig.secret = settings.secret'), []);
  assert.equal(scanText('password = "Tr0ub4dor&3xyz"')[0].kind, 'secret-assignment');
});

test('literal values from env files are redacted wherever they appear', () => {
  const lits = literalsFromEnv({ PATH: '/usr/bin', MY_TOKEN: 'abc123def456', SHORT_SECRET: 'x' }, { '.env': parseDotenv('A=1\nDB_URL="mysql://u:p@h/db"\n# c\nexport K=plainvalue99') });
  const r = new Redactor({ literals: lits, home: '/x' });
  assert.equal(r.text('token abc123def456 and plainvalue99'), 'token [REDACTED:env-secret#1] and [REDACTED:env-file-value#1]');
  assert.ok(!lits.some((l) => l.value === '/usr/bin'));
});

test('replaces home and project paths with fixed markers', () => {
  const r = new Redactor({ projectDir: '/home/alex/code/shop', home: '/home/alex' });
  assert.equal(r.text('at /home/alex/code/shop/src/a.js and /home/alex/.npm and /Users/sam/x'), 'at <PROJECT>/src/a.js and <HOME>/.npm and <HOME>/x');
});

test('deep redaction keeps structure', () => {
  const r = new Redactor({ home: '/x' });
  const v = r.value({ a: ['Bearer abcdefghijklmnopqrst'], n: 3, b: { c: null } });
  assert.deepEqual(v, { a: ['Bearer [REDACTED:bearer-token#1]'], n: 3, b: { c: null } });
});

test('scanText masks values in excerpts', () => {
  const f = scanText('const k = "ghp_' + 'z'.repeat(36) + '"');
  assert.equal(f[0].kind, 'github-token');
  assert.ok(!f[0].excerpt.includes('z'.repeat(36)));
});
