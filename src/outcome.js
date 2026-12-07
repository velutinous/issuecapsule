// Turn a Playwright JSON report into a compact outcome with a stable failure
// signature, so a reproduction run can be compared with the original.
import { sha256, stripAnsi } from './util.js';

/** Normalise an error message: no colours, timings, paths or line/column numbers. */
export function normaliseError(message) {
  const lines = stripAnsi(message || '').split('\n');
  const keep = [];
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (/^(Call log:|at |- |Error Context:|attachment #)/.test(line)) break;
    if (/^Timeout:/.test(line)) continue;
    keep.push(line
      .replace(/\b\d+(\.\d+)?\s?ms\b/g, '<N>ms')
      .replace(/(?:\/|[A-Z]:\\)[^\s:'"()]+/g, '<PATH>')
      .replace(/:\d+:\d+/g, ':<L>:<C>'));
    if (keep.length >= 6) break;
  }
  return keep.join('\n');
}

export function signature(testTitle, message) {
  return sha256(`${testTitle}\n${normaliseError(message)}`).slice(0, 16);
}

function* walkSuites(suites, parents = []) {
  for (const s of suites || []) {
    const chain = s.title ? [...parents, s.title] : parents;
    for (const spec of s.specs || []) yield { spec, chain };
    yield* walkSuites(s.suites, chain);
  }
}

/**
 * @param {any} report Playwright JSON reporter output
 * @param {import('./redact.js').Redactor} [redactor]
 */
export function summariseReport(report, redactor) {
  const r = (s) => (redactor ? redactor.text(s) : s);
  const tests = [];
  for (const { spec, chain } of walkSuites(report?.suites)) {
    for (const t of spec.tests || []) {
      const last = (t.results || [])[t.results.length - 1] || {};
      const message = last.error?.message || (last.errors || [])[0]?.message || '';
      const title = [...chain.filter((c) => !/\.(spec|test)\.[cm]?[jt]sx?$/.test(c)), spec.title].join(' › ');
      tests.push({
        title: r(title),
        file: r(spec.file),
        line: spec.line,
        project: t.projectName || null,
        status: last.status || t.status || 'unknown',
        durationMs: last.duration ?? null,
        error: message ? r(normaliseError(message)) : null,
        signature: message ? signature(title, message) : null,
        attachments: (last.attachments || []).map((a) => ({ name: a.name, contentType: a.contentType, path: a.path || null })),
      });
    }
  }
  const failed = tests.filter((t) => t.status === 'failed' || t.status === 'timedOut' || t.status === 'interrupted');
  return {
    status: tests.length === 0 ? 'no-tests' : failed.length ? 'failed' : tests.every((t) => t.status === 'skipped') ? 'skipped' : 'passed',
    playwrightVersion: report?.config?.version || null,
    tests,
    primary: failed[0] || tests[0] || null,
    errors: (report?.errors || []).map((e) => r(normaliseError(e.message))),
  };
}

/** Compare a reproduction with the original outcome. */
export function compareOutcomes(original, repro) {
  const o = original?.primary;
  if (!repro?.tests?.length) return { verdict: 'error', reason: 'the reproduction produced no test result (setup failed before the test ran; see test-output.txt)' };
  const p = repro?.tests?.find((t) => t.title === o?.title && (!o?.project || t.project === o.project)) || repro?.primary;
  if (!o || !p) return { verdict: 'inconclusive', reason: 'the test was not found in one of the runs' };
  if (o.status === 'passed') return { verdict: 'inconclusive', reason: 'the original run did not fail' };
  if (p.status === 'passed') return { verdict: 'not-reproduced', reason: 'the test passed in the reproduction' };
  if (p.signature && p.signature === o.signature) return { verdict: 'reproduced', reason: 'same test failed with the same normalised error' };
  return { verdict: 'different-failure', reason: 'the test failed, but with a different error', original: o.error, reproduction: p.error };
}
