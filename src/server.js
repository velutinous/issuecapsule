// Local review UI and capsule viewer. Binds to 127.0.0.1 only, requires a random
// per-session token in every URL, checks Host/Origin, and serves a strict CSP.
// The viewer never executes anything from a capsule.
import http from 'node:http';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { CapsuleError, readJson, writeJson } from './util.js';
import { CONFIG_FILE, loadConfig } from './config.js';
import { latestRun } from './record.js';
import { pack, preview, saveSelection } from './pack.js';
import { validateCapsule } from './validate.js';
import { runPlan } from './run.js';
import { EVIDENCE_FILES } from './format.js';
import { VERSION } from './version.js';

const UI_DIR = fileURLToPath(new URL('../ui/', import.meta.url));
const ASSETS = { 'index.html': 'text/html; charset=utf-8', 'app.js': 'text/javascript; charset=utf-8', 'app.css': 'text/css; charset=utf-8' };
export const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

function send(res, status, body, type = 'application/json; charset=utf-8') {
  res.writeHead(status, {
    'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
    'content-security-policy': CSP, 'referrer-policy': 'no-referrer', 'cross-origin-resource-policy': 'same-origin', 'x-frame-options': 'DENY',
  });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

async function readBody(req, max = 256 * 1024) {
  let size = 0;
  const chunks = [];
  for await (const ch of req) { size += ch.length; if (size > max) throw new CapsuleError('Request too large', { code: 'E_BODY' }); chunks.push(ch); }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { throw new CapsuleError('Invalid JSON body', { code: 'E_BODY' }); }
}

function textPreview(buf, limit = 200 * 1024) {
  if (buf.includes(0)) return { binary: true, size: buf.length };
  const s = buf.toString('utf8');
  return { text: s.length > limit ? `${s.slice(0, limit)}\n… (truncated)` : s, size: buf.length };
}

/** View-mode state: everything the viewer needs, built from a validated capsule. */
export async function capsuleState(file) {
  const v = await validateCapsule(file);
  const evidence = {};
  for (const name of EVIDENCE_FILES) {
    const d = v.files.get(`evidence/${name}`);
    if (!d) continue;
    if (name.endsWith('.json')) { try { evidence[name] = JSON.parse(d.toString('utf8')); } catch { evidence[name] = []; } }
    else if (name === 'screenshot.jpg') evidence[name] = `data:image/jpeg;base64,${d.toString('base64')}`;
    else evidence[name] = d.toString('utf8');
  }
  return {
    mode: 'view', version: VERSION, fileName: path.basename(file), sha256: v.archiveSha256, bytes: v.archiveBytes,
    validation: { ok: v.ok, errors: v.errors, warnings: v.warnings },
    capsule: v.capsule, evidence,
    plan: v.ok && v.capsule?.kind === 'executable' ? runPlan(v.capsule) : null,
    _files: v.files,
  };
}

async function reviewState(projectDir, kind) {
  const cfg = await loadConfig(projectDir);
  const { runDir, run } = await latestRun(projectDir);
  const evidence = {};
  for (const name of run.evidence.files) {
    const p = path.join(runDir, 'evidence', name);
    if (name.endsWith('.json')) evidence[name] = await readJson(p);
    else if (name === 'screenshot.jpg') evidence[name] = `data:image/jpeg;base64,${(await fs.readFile(p)).toString('base64')}`;
    else evidence[name] = await fs.readFile(p, 'utf8');
  }
  return {
    mode: 'review', version: VERSION,
    report: { title: cfg.title, steps: cfg.steps, expected: cfg.expected, actual: cfg.actual },
    run: { id: run.id, outcome: run.outcome, manifest: run.manifest, browserContext: run.browserContext, counts: run.evidence.counts, command: run.command },
    preview: await preview(projectDir, { kind }),
    evidence,
  };
}

export async function startReviewServer({ mode, projectDir, capsuleFile, port = 0, host = '127.0.0.1' }) {
  const token = randomBytes(24).toString('hex');
  let viewState = mode === 'view' ? await capsuleState(capsuleFile) : null;
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://x');
      const parts = url.pathname.split('/').filter(Boolean);
      const given = Buffer.from(parts[0] || '');
      if (given.length !== token.length || !timingSafeEqual(given, Buffer.from(token))) return send(res, 403, { error: 'forbidden' });
      const addr = server.address();
      const okHosts = [`127.0.0.1:${addr.port}`, `localhost:${addr.port}`];
      if (!okHosts.includes(req.headers.host)) return send(res, 403, { error: 'bad host' }); // DNS-rebinding defence
      if (req.method !== 'GET') {
        if (req.headers.origin && !okHosts.map((h) => `http://${h}`).includes(req.headers.origin)) return send(res, 403, { error: 'bad origin' });
        if (!String(req.headers['content-type'] || '').startsWith('application/json')) return send(res, 415, { error: 'json only' });
      }
      const rest = parts.slice(1).join('/');
      if (rest === '' || ASSETS[rest]) {
        const name = rest || 'index.html';
        return send(res, 200, await fs.readFile(path.join(UI_DIR, name)), ASSETS[name]);
      }
      if (mode === 'view') {
        if (rest === 'api/state' && req.method === 'GET') { const { _files, ...s } = viewState; return send(res, 200, s); }
        if (rest === 'api/file' && req.method === 'GET') {
          const p = url.searchParams.get('path') || '';
          if (!viewState.capsule?.files?.some((f) => f.path === p)) return send(res, 404, { error: 'not in capsule' });
          return send(res, 200, textPreview(viewState._files.get(p)));
        }
      } else {
        const kind = url.searchParams.get('kind') === 'evidence' ? 'evidence' : 'executable';
        if (rest === 'api/state' && req.method === 'GET') return send(res, 200, await reviewState(projectDir, kind));
        if (rest === 'api/file' && req.method === 'GET') {
          const p = url.searchParams.get('path') || '';
          const pv = await preview(projectDir, { kind: 'executable' });
          if (!pv.files.some((f) => f.path === p)) return send(res, 404, { error: 'not selected' });
          return send(res, 200, textPreview(await fs.readFile(path.join(projectDir, p))));
        }
        if (rest === 'api/report' && req.method === 'POST') {
          const b = await readBody(req);
          const cfgPath = path.join(projectDir, CONFIG_FILE);
          const raw = await readJson(cfgPath);
          for (const k of ['title', 'expected', 'actual']) if (typeof b[k] === 'string') raw[k] = b[k].slice(0, 2000);
          if (Array.isArray(b.steps)) raw.steps = b.steps.filter((s) => typeof s === 'string' && s.trim()).map((s) => s.slice(0, 500)).slice(0, 50);
          await writeJson(cfgPath, raw);
          await loadConfig(projectDir); // re-validate
          return send(res, 200, { ok: true });
        }
        if (rest === 'api/selection' && req.method === 'POST') {
          const b = await readBody(req);
          const sel = await saveSelection(projectDir, { include: b.include, exclude: b.exclude });
          return send(res, 200, { ok: true, selection: sel, preview: await preview(projectDir, { kind }) });
        }
        if (rest === 'api/pack' && req.method === 'POST') {
          const b = await readBody(req);
          const r = await pack(projectDir, { kind: b.kind === 'evidence' ? 'evidence' : 'executable', accept: Array.isArray(b.accept) ? b.accept.filter((x) => typeof x === 'string') : [], redactFiles: b.redactFiles === true });
          return send(res, 200, { ok: true, out: r.out, bytes: r.bytes, sha256: r.sha256, files: r.capsule.files.length, openFindings: r.capsule.review.openFindings.length });
        }
      }
      return send(res, 404, { error: 'not found' });
    } catch (e) {
      return send(res, e instanceof CapsuleError ? 400 : 500, { error: e.message, hint: e.hint || null });
    }
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, host, resolve); });
  const url = `http://127.0.0.1:${server.address().port}/${token}/`;
  return {
    url,
    token,
    server,
    refresh: async () => { if (mode === 'view') viewState = await capsuleState(capsuleFile); },
    open() {
      const opener = process.platform === 'darwin' ? ['open', url] : process.platform === 'win32' ? ['cmd', '/c', 'start', '', url] : ['xdg-open', url];
      try { const ch = spawn(opener[0], opener.slice(1), { stdio: 'ignore', detached: true }); ch.on('error', () => {}); ch.unref(); } catch { /* no browser */ }
    },
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

/** Write a static, self-contained viewer (for sharing alongside a capsule or on GitHub Pages). */
export async function exportStatic(capsuleFile, outDir) {
  const state = await capsuleState(capsuleFile);
  const { _files, ...s } = state;
  s.mode = 'static';
  s.fileContents = {};
  for (const f of s.capsule?.files || []) {
    if (f.path.startsWith('project/') || f.path === 'REPRODUCE.md') s.fileContents[f.path] = textPreview(_files.get(f.path), 100 * 1024);
  }
  await fs.mkdir(outDir, { recursive: true });
  const json = JSON.stringify(s).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  let html = await fs.readFile(path.join(UI_DIR, 'index.html'), 'utf8');
  html = html.replace('<!--STATIC-DATA-->', `<script type="application/json" id="capsule-data">${json}</script>`)
    .replace('<meta name="issuecapsule-csp" content="">', `<meta http-equiv="Content-Security-Policy" content="${CSP}">`);
  await fs.writeFile(path.join(outDir, 'index.html'), html);
  for (const a of ['app.js', 'app.css']) await fs.copyFile(path.join(UI_DIR, a), path.join(outDir, a));
  return path.join(outDir, 'index.html');
}
