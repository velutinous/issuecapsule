// Extract reviewable evidence from a Playwright trace. The trace itself is never
// packed: it can hold cookies, full headers and request/response bodies. Only an
// allow-listed subset is copied out, and every string goes through the Redactor.
import { readZip } from './zip.js';
import { stripAnsi } from './util.js';

const STEP_KINDS = new Set(['pw:api', 'expect', 'test.step']);
const LIFECYCLE = /^(Launch browser|Create context|Create page|Close context|Close browser)$/;
const SENSITIVE_QUERY = /(token|key|secret|sig|signature|password|pass|auth|session|code|credential|jwt|access)/i;

export function redactUrl(raw, redactor) {
  let u;
  try { u = new URL(raw); } catch { return redactor.text(raw); }
  if (u.username || u.password) { u.username = redactor.placeholderFor(`${u.username}:${u.password}`, 'url-credentials'); u.password = ''; }
  for (const [k, v] of [...u.searchParams.entries()]) {
    if (SENSITIVE_QUERY.test(k) && v) u.searchParams.set(k, redactor.placeholderFor(v, 'query-param'));
  }
  // URLSearchParams percent-encodes the placeholder brackets; show them plainly.
  return redactor.text(decodeURIComponent(u.toString().replace(/%(?![0-9A-F]{2})/gi, '%25')));
}

function jsonl(buf) {
  if (!buf) return [];
  const out = [];
  for (const line of buf.toString('utf8').split('\n')) {
    if (!line.trim()) continue;
    try { out.push(JSON.parse(line)); } catch { /* skip partial line */ }
  }
  return out;
}

/**
 * @param {Buffer} zipBuf Playwright trace.zip
 * @param {import('./redact.js').Redactor} redactor
 * @param {{screenshots?: boolean, console?: boolean, network?: boolean, headerValues?: string[]}} opts
 */
export function extractTrace(zipBuf, redactor, opts = {}) {
  const zip = readZip(zipBuf);
  const names = zip.names();
  const headerValues = new Set((opts.headerValues || []).map((h) => h.toLowerCase()));
  const consoleEntries = [];
  const pageErrors = [];
  const network = [];
  const actions = [];
  const frames = [];
  let contextInfo = null;

  for (const name of names.filter((n) => /(^|\/)\d*-?trace\.trace$/.test(n) && n !== 'test.trace')) {
    for (const ev of jsonl(zip.read(name))) {
      if (ev.type === 'context-options' && ev.browserName) {
        contextInfo = contextInfo || {
          browserName: ev.browserName,
          playwrightVersion: ev.playwrightVersion,
          viewport: ev.options?.viewport || null,
          locale: ev.options?.locale || null,
          isMobile: !!ev.options?.isMobile,
          baseURL: ev.options?.baseURL ? redactUrl(ev.options.baseURL, redactor) : null,
        };
      } else if (ev.type === 'console') {
        consoleEntries.push({
          type: ev.messageType,
          text: redactor.text(ev.text),
          location: ev.location ? { url: redactUrl(ev.location.url, redactor), line: ev.location.lineNumber + 1, column: ev.location.columnNumber + 1 } : null,
          timeMs: Math.round(ev.time || 0),
        });
      } else if (ev.type === 'event' && ev.method === 'pageError') {
        const err = ev.params?.error?.error || ev.params?.error || {};
        pageErrors.push({ message: redactor.text(err.message || String(err.value ?? 'Uncaught error')), stack: redactor.text(err.stack || ''), timeMs: Math.round(ev.time || 0) });
      } else if (ev.type === 'screencast-frame') {
        frames.push({ file: ev.file || `resources/${ev.sha1}`, timestamp: ev.timestamp, width: ev.width, height: ev.height });
      }
    }
  }

  for (const name of names.filter((n) => n.endsWith('.network'))) {
    for (const ev of jsonl(zip.read(name))) {
      if (ev.type !== 'resource-snapshot') continue;
      const s = ev.snapshot || {};
      const req = s.request || {};
      const res = s.response || {};
      network.push({
        method: req.method,
        url: redactUrl(req.url || '', redactor),
        status: res.status ?? null,
        statusText: res.statusText || '',
        mimeType: res.content?.mimeType || null,
        responseBytes: typeof res.content?.size === 'number' ? res.content.size : null,
        requestBodyBytes: typeof req.bodySize === 'number' && req.bodySize >= 0 ? req.bodySize : (req.postData?.text ? Buffer.byteLength(req.postData.text) : 0), // size only, never the body
        durationMs: typeof s.time === 'number' ? Math.round(s.time) : null,
        failed: !!s._failureText || (res.status ?? 0) >= 400 || res.status === -1,
        failureText: s._failureText ? redactor.text(s._failureText) : null,
        requestHeaders: (req.headers || []).map((h) => headerEntry(h, headerValues, redactor)),
        responseHeaders: (res.headers || []).map((h) => headerEntry(h, headerValues, redactor)),
        startedAt: s.startedDateTime || null,
      });
    }
  }

  // Test steps (actions and assertions) from the test runner's own trace.
  if (zip.has('test.trace')) {
    const before = new Map();
    for (const ev of jsonl(zip.read('test.trace'))) {
      const kind = ev.category || ev.method;
      if (ev.type === 'before' && STEP_KINDS.has(kind) && !LIFECYCLE.test(ev.title || '')) before.set(ev.callId, { ...ev, kind });
      if (ev.type === 'after' && before.has(ev.callId)) {
        const b = before.get(ev.callId);
        let title = b.title || b.method || '';
        if (opts.maskFillValues) title = title.replace(/^(Fill|Type|Press sequentially) "[\s\S]*"$/, '$1 "[typed text hidden]"');
        actions.push({
          title: redactor.text(title),
          category: b.kind,
          durationMs: Math.max(0, Math.round((ev.endTime || 0) - (b.startTime || 0))),
          error: ev.error ? redactor.text(stripAnsi(ev.error.message || '')).split('\n').slice(0, 6).join('\n') : null,
        });
      }
    }
  }

  let screenshot = null;
  if (opts.screenshots !== false && frames.length) {
    frames.sort((a, b) => a.timestamp - b.timestamp);
    for (let i = frames.length - 1; i >= 0 && !screenshot; i--) {
      const data = zip.read(frames[i].file) || zip.read(`resources/${frames[i].file.split('/').pop()}`);
      if (data) screenshot = { data, width: frames[i].width, height: frames[i].height, mime: 'image/jpeg' };
    }
  }

  return {
    context: contextInfo,
    console: opts.console === false ? [] : consoleEntries,
    pageErrors,
    network: opts.network === false ? [] : network,
    actions,
    screenshot,
  };
}

function headerEntry(h, allowValues, redactor) {
  const name = String(h.name || '').toLowerCase();
  if (allowValues.has(name)) return { name, value: redactor.text(String(h.value ?? '')) };
  return { name, value: null }; // value withheld by default
}
