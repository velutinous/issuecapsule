import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normaliseError, signature, summariseReport, compareOutcomes } from '../src/outcome.js';

const msg = (ms, file) => `\u001b[31mError: expect(locator).toHaveText(expected) failed\u001b[39m\n\nLocator: getByTestId('total')\nExpected: "£45.00"\nReceived: "£NaN"\nTimeout: ${ms}ms\n\nCall log:\n  - waiting\n    at ${file}:9:43`;

test('signature ignores colours, timeouts, paths and call logs', () => {
  assert.equal(signature('t', msg(2000, '/home/a/x.spec.js')), signature('t', msg(5000, '/work/x.spec.js')));
  assert.notEqual(signature('t', msg(2000, '/a')), signature('t', msg(2000, '/a').replace('NaN', '40.00')));
  assert.equal(normaliseError(msg(1, '/a')), 'Error: expect(locator).toHaveText(expected) failed\nLocator: getByTestId(\'total\')\nExpected: "£45.00"\nReceived: "£NaN"');
});

const report = (status, message) => ({ config: { version: '1.63.0' }, suites: [{ title: 'a.spec.js', specs: [], suites: [{ title: 'cart', specs: [{ title: 'coupon', file: 'a.spec.js', line: 3, tests: [{ projectName: 'chromium', results: [{ status, duration: 10, error: message ? { message } : undefined, attachments: [] }] }] }] }] }], errors: [] });

test('summarises nested suites', () => {
  const s = summariseReport(report('failed', msg(1, '/a')));
  assert.equal(s.status, 'failed');
  assert.equal(s.primary.title, 'cart › coupon');
  assert.equal(s.primary.project, 'chromium');
  assert.equal(summariseReport({ suites: [] }).status, 'no-tests');
  assert.equal(summariseReport(null).status, 'no-tests');
});

test('compareOutcomes verdicts', () => {
  const orig = summariseReport(report('failed', msg(1, '/a')));
  assert.equal(compareOutcomes(orig, summariseReport(report('failed', msg(9, '/b')))).verdict, 'reproduced');
  assert.equal(compareOutcomes(orig, summariseReport(report('passed'))).verdict, 'not-reproduced');
  assert.equal(compareOutcomes(orig, summariseReport(report('failed', 'Error: something else'))).verdict, 'different-failure');
  assert.equal(compareOutcomes(orig, summariseReport({ suites: [] })).verdict, 'error');
  assert.equal(compareOutcomes(summariseReport(report('passed')), orig).verdict, 'inconclusive');
});
