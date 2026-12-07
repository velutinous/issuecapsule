// IssueCapsule UI. All capsule content is inserted with textContent, never as HTML.
const app = document.getElementById('app');
const base = location.pathname.endsWith('/') ? location.pathname : location.pathname.replace(/[^/]*$/, '');
const staticEl = document.getElementById('capsule-data');

function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) if (kid !== null && kid !== undefined && kid !== false) el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  return el;
}
const fmtBytes = (n) => (n == null || n < 0 ? '—' : n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`);
const api = async (p, body, query = '') => {
  const res = await fetch(`${base}${p}${query}`, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {});
  const data = await res.json();
  if (!res.ok) throw new Error(data.error + (data.hint ? `\n${data.hint}` : ''));
  return data;
};

let state;
let model;
let tab = 'overview';
let kind = 'executable';
const accepted = new Set();
let redactFiles = false;

function toModel(s) {
  if (s.mode === 'review') {
    return {
      mode: 'review', title: s.report.title, steps: s.report.steps, expected: s.report.expected, actual: s.report.actual,
      outcome: s.run.outcome, env: s.run.manifest, ctx: s.run.browserContext, counts: s.run.counts, evidence: s.evidence,
      files: s.preview.files, findings: s.preview.findings, excluded: s.preview.excluded, redactions: s.preview.redactions,
      notes: s.preview.notes, approx: s.preview.approxSize, evidenceFiles: s.preview.evidence, selection: s.preview.selection, command: s.run.command,
    };
  }
  const c = s.capsule || {};
  return {
    mode: s.mode, title: c.report?.title, steps: c.report?.steps || [], expected: c.report?.expected, actual: c.report?.actual,
    outcome: c.outcome || {}, env: c.environment || {}, ctx: c.browserContext, counts: c.evidence?.counts || {}, evidence: s.evidence || {},
    files: (c.files || []).filter((f) => f.path.startsWith('project/')).map((f) => ({ ...f, path: f.path.slice(8), raw: f.path })),
    findings: [], excluded: c.review?.excluded || [], redactions: c.redaction?.placeholders || [], kind: c.kind,
    validation: s.validation, plan: s.plan, minimisation: c.minimisation, review: c.review, reproduce: c.reproduce, command: c.recordedCommand,
    fileName: s.fileName, sha256: s.sha256, bytes: s.bytes, createdAt: c.createdAt, tool: c.tool, redactedSource: c.redaction?.redactedSourceFiles || [],
  };
}

async function load() {
  try {
    state = staticEl ? JSON.parse(staticEl.textContent) : await api('api/state', null, `?kind=${kind}`);
    model = toModel(state);
    render();
  } catch (e) { app.replaceChildren(h('p', { class: 'err' }, `Could not load: ${e.message}`)); }
}

function badges() {
  const m = model;
  const st = m.outcome?.status;
  const b = [h('span', { class: `badge ${st === 'failed' ? 'bad' : 'ok'}` }, st === 'failed' ? '✗ test failed' : `✓ ${st ?? 'unknown'}`)];
  if (m.mode !== 'review') {
    b.push(h('span', { class: 'badge' }, m.kind === 'executable' ? '⚙ executable reproduction' : '📄 evidence only'));
    b.push(h('span', { class: `badge ${m.validation?.ok ? 'ok' : 'bad'}` }, m.validation?.ok ? '✓ valid' : '✗ invalid'));
    if (m.minimisation) b.push(h('span', { class: `badge ${m.minimisation.status === 'verified-1-minimal' ? 'ok' : 'warn'}` }, m.minimisation.status === 'verified-1-minimal' ? '✓ verified minimal' : 'partially minimised'));
  } else b.push(h('span', { class: 'badge' }, `≈ ${m.approx}`));
  if (m.redactions?.length) b.push(h('span', { class: 'badge' }, `${m.redactions.length} redacted`));
  return h('div', { class: 'badges' }, b);
}

function render() {
  const m = model;
  document.getElementById('mode').textContent = { review: 'review before sharing', view: 'capsule viewer', static: 'static viewer' }[m.mode];
  document.getElementById('top-meta').textContent = m.mode === 'review' ? `run ${state.run.id}` : `${m.fileName} · ${fmtBytes(m.bytes)} · sha256 ${m.sha256?.slice(0, 12)}…`;
  const tabs = [['overview', 'Overview'], ['evidence', 'Screenshot & steps'], ['console', 'Console', (m.evidence['console.json'] || []).length + (m.evidence['page-errors.json'] || []).length], ['network', 'Network', (m.evidence['network.json'] || []).length], ['files', 'Files', m.files.length], [m.mode === 'review' ? 'share' : 'run', m.mode === 'review' ? 'Share' : 'Reproduce']];
  app.replaceChildren(
    ...(m.mode === 'static' ? [h('p', { class: 'notice' }, 'Static snapshot of an example capsule, rendered by `issuecapsule export-html`. It is a read-only page: nothing here runs, and there is no server behind it.')] : []),
    h('section', { class: 'hero' },
      h('div', {}, h('h1', {}, m.title || '(untitled)'), h('div', { class: 'sub' }, m.outcome?.primary ? `${m.outcome.primary.title} · ${m.outcome.primary.project ?? 'default project'}` : '')),
      badges()),
    h('nav', { class: 'tabs', role: 'tablist' }, tabs.map(([id, label, count]) => h('button', { role: 'tab', 'aria-selected': String(tab === id), onclick: () => { tab = id; render(); } }, label, count !== undefined ? h('span', { class: 'count' }, count) : null))),
    ({ overview, evidence: evidenceTab, console: consoleTab, network: networkTab, files: filesTab, share: shareTab, run: runTab }[tab])(),
  );
}

function card(title, ...kids) { return h('section', { class: 'card' }, h('h2', {}, title), ...kids); }

function overview() {
  const m = model;
  const e = m.env || {};
  const left = h('div', {},
    card('Report',
      m.steps?.length ? h('ol', { class: 'steps' }, m.steps.map((s) => h('li', {}, s))) : h('p', { class: 'muted' }, 'No steps given.'),
      h('div', { class: 'ea', style: null }, h('div', { class: 'exp' }, h('b', {}, 'Expected'), m.expected || '—'), h('div', { class: 'act' }, h('b', {}, 'Actual'), m.actual || '—'))),
    card('Recorded failure', m.outcome?.primary?.error ? h('pre', {}, m.outcome.primary.error) : h('p', { class: 'muted' }, 'No error recorded.'),
      m.outcome?.primary?.signature ? h('p', { class: 'small muted' }, `Failure signature ${m.outcome.primary.signature} (used to confirm a reproduction is the same failure)`) : null),
    m.minimisation ? card('Minimisation', h('p', {}, m.minimisation.summary), m.minimisation.removed?.length ? h('p', { class: 'small muted' }, `Removed: ${m.minimisation.removed.join(', ')}`) : null) : null,
  );
  const c = m.counts || {};
  const right = h('div', {},
    card('Evidence', h('div', { class: 'stat' },
      h('div', {}, h('b', {}, c.consoleErrors ?? 0), h('span', { class: 'muted small' }, 'console errors')),
      h('div', {}, h('b', {}, c.pageErrors ?? 0), h('span', { class: 'muted small' }, 'page errors')),
      h('div', {}, h('b', {}, `${c.failedRequests ?? 0}/${c.network ?? 0}`), h('span', { class: 'muted small' }, 'failed requests')),
      h('div', {}, h('b', {}, c.steps ?? 0), h('span', { class: 'muted small' }, 'test steps')))),
    card('Environment', h('dl', { class: 'kv' },
      h('dt', {}, 'Runtime'), h('dd', {}, `Node ${e.runtime?.node ?? '?'} · npm ${e.runtime?.npm ?? '?'}`),
      h('dt', {}, 'OS'), h('dd', {}, `${e.os?.platform ?? '?'} ${e.os?.arch ?? ''} (${e.os?.release ?? ''})`),
      h('dt', {}, 'Playwright'), h('dd', {}, `@playwright/test ${e.playwright?.test ?? '?'}`),
      h('dt', {}, 'Browser'), h('dd', {}, `${e.browser?.name ?? '?'} ${e.browser?.version ?? e.browser?.note ?? ''}`),
      m.ctx ? [h('dt', {}, 'Viewport'), h('dd', {}, m.ctx.viewport ? `${m.ctx.viewport.width}×${m.ctx.viewport.height}, ${m.ctx.locale ?? ''}` : '—')] : null,
      h('dt', {}, 'Git'), h('dd', {}, e.git?.available ? `${e.git.commit ? e.git.commit.slice(0, 12) : 'no commits'}${e.git.branch ? ` on ${e.git.branch}` : ''}${e.git.dirty ? ` · dirty (${e.git.dirtyIncluded?.length ?? 0} included file(s) changed, ${e.git.dirtyOtherCount ?? 0} other change(s))` : ' · clean'}` : 'not a git repository'),
      (e.lockfiles || []).map((l) => [h('dt', {}, l.name), h('dd', { class: 'mono small' }, l.sha256)]),
      h('dt', {}, 'Dependencies'), h('dd', {}, (e.dependencies || []).map((d) => `${d.name}@${d.resolved ?? d.range}`).join(', ') || '—'))),
    m.command ? card('Recorded command', h('pre', {}, m.command.join(' '))) : null,
  );
  return h('div', { class: 'grid' }, left, right);
}

function evidenceTab() {
  const m = model;
  const steps = m.evidence['steps.json'] || [];
  return h('div', { class: 'grid' },
    card('Final screenshot', m.evidence['screenshot.jpg'] ? h('img', { class: 'shot', src: m.evidence['screenshot.jpg'], alt: 'Last frame of the page when the test ended' }) : h('p', { class: 'muted' }, 'No screenshot in this capsule.'),
      h('p', { class: 'small muted' }, 'Screenshots are not redacted automatically.')),
    card('Test steps', steps.length ? h('ol', { class: 'timeline' }, steps.map((s) => h('li', { class: s.error ? 'err' : '' }, h('span', { class: 'dot' }), h('div', {}, h('div', {}, s.title), s.error ? h('pre', { style: null }, s.error) : null), h('span', { class: 'muted small' }, `${s.durationMs} ms`)))) : h('p', { class: 'muted' }, 'No steps recorded.')),
  );
}

function consoleTab() {
  const rows = model.evidence['console.json'] || [];
  const errs = model.evidence['page-errors.json'] || [];
  return h('div', {},
    errs.length ? card('Uncaught page errors', errs.map((e) => h('pre', {}, `${e.message}\n${e.stack || ''}`))) : null,
    card('Console', rows.length ? h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Type'), h('th', {}, 'Message'), h('th', {}, 'Source'))),
      h('tbody', {}, rows.map((r) => h('tr', {}, h('td', {}, h('span', { class: `pill ${r.type}` }, r.type)), h('td', { class: 'mono small' }, r.text), h('td', { class: 'url' }, r.location ? `${r.location.url}:${r.location.line}` : ''))))) : h('p', { class: 'muted' }, 'No console messages.')),
  );
}

function networkTab() {
  const rows = model.evidence['network.json'] || [];
  const detail = h('div', {});
  const show = (r) => detail.replaceChildren(card(`${r.method} ${r.url}`,
    h('dl', { class: 'kv' }, h('dt', {}, 'Status'), h('dd', {}, `${r.status} ${r.statusText || ''}`), h('dt', {}, 'Type'), h('dd', {}, r.mimeType || '—'), h('dt', {}, 'Response size'), h('dd', {}, fmtBytes(r.responseBytes)), h('dt', {}, 'Request body'), h('dd', {}, r.requestBodyBytes ? `${fmtBytes(r.requestBodyBytes)} (content not captured)` : 'none'),
      h('dt', {}, 'Request headers'), h('dd', { class: 'mono small' }, r.requestHeaders.map((x) => (x.value === null ? x.name : `${x.name}: ${x.value}`)).join('\n')),
      h('dt', {}, 'Response headers'), h('dd', { class: 'mono small' }, r.responseHeaders.map((x) => (x.value === null ? x.name : `${x.name}: ${x.value}`)).join('\n'))),
    h('p', { class: 'small muted' }, 'Header values are withheld unless allow-listed; bodies are never captured.')));
  return h('div', {},
    card('Requests', h('p', { class: 'small muted' }, 'Metadata only: method, redacted URL, status, size and timing. Click a row for header names.'),
      h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Method'), h('th', {}, 'URL'), h('th', {}, 'Status'), h('th', { class: 'right' }, 'Size'), h('th', { class: 'right' }, 'Time'))),
        h('tbody', {}, rows.map((r) => h('tr', { class: `click ${r.failed ? 'fail' : ''}`, onclick: () => show(r) }, h('td', {}, r.method), h('td', { class: 'url' }, r.url), h('td', {}, r.status ?? 'failed'), h('td', { class: 'right' }, fmtBytes(r.responseBytes)), h('td', { class: 'right' }, r.durationMs != null ? `${r.durationMs} ms` : '')))))),
    detail);
}

function filesTab() {
  const m = model;
  const viewer = h('div', {}, card('File', h('p', { class: 'muted' }, m.files.length ? 'Select a file to read it.' : 'No project files.')));
  const open = async (f, li) => {
    li.parentElement.querySelectorAll('li').forEach((x) => x.classList.remove('sel')); li.classList.add('sel');
    let data;
    try { data = state.mode === 'static' ? state.fileContents[f.raw] : await api('api/file', null, `?path=${encodeURIComponent(m.mode === 'review' ? f.path : f.raw)}`); } catch (e) { data = { text: e.message }; }
    const fFind = m.findings.filter((x) => x.file === f.path);
    viewer.replaceChildren(card(f.path, fFind.map((x) => h('div', { class: `finding ${x.severity}` }, h('b', {}, `${x.severity} · ${x.kind} · line ${x.line}`), h('div', { class: 'mono small' }, x.excerpt))),
      data?.binary ? h('p', { class: 'muted' }, `Binary file, ${fmtBytes(data.size)}.`) : h('pre', {}, data?.text ?? '(not available)')));
  };
  const list = h('ul', { class: 'filelist' }, m.files.map((f) => {
    const li = h('li', { onclick: () => open(f, li) }, h('span', { class: 'name' }, f.path), f.findings ? h('span', { class: 'pill warning' }, `${f.findings} finding${f.findings > 1 ? 's' : ''}`) : null, h('span', { class: 'muted small' }, fmtBytes(f.size)));
    return li;
  }));
  return h('div', { class: 'files' },
    h('div', {}, card(`Included (${m.files.length})`, m.files.length ? list : h('p', { class: 'muted' }, m.kind === 'evidence' || kind === 'evidence' ? 'Evidence-only: no project files.' : 'Nothing selected.')),
      m.excluded.length ? card('Excluded', h('ul', { class: 'filelist' }, m.excluded.map((x) => h('li', {}, h('span', { class: 'name' }, x.path), h('span', { class: 'muted small' }, x.reason))))) : null,
      m.mode === 'review' ? selectionEditor() : null),
    viewer);
}

function selectionEditor() {
  const inc = h('textarea', { 'aria-label': 'Include patterns' }); inc.value = (model.selection?.include || []).join('\n');
  const exc = h('textarea', { 'aria-label': 'Exclude patterns' }); exc.value = (model.selection?.exclude || []).join('\n');
  const msg = h('p', { class: 'small' });
  return card('Selection (explicit globs)', h('p', { class: 'small muted' }, 'Only files matching these patterns are packed. Secrets, browser state and dependencies stay excluded whatever you write here.'),
    h('b', { class: 'small' }, 'Include'), inc, h('b', { class: 'small' }, 'Exclude'), exc,
    h('p', {}, h('button', { class: 'btn ghost', onclick: async () => {
      try { await api('api/selection', { include: inc.value.split('\n').map((s) => s.trim()).filter(Boolean), exclude: exc.value.split('\n').map((s) => s.trim()).filter(Boolean) }); await load(); tab = 'files'; render(); } catch (e) { msg.textContent = e.message; msg.className = 'small err'; }
    } }, 'Update selection')), msg);
}

function shareTab() {
  const m = model;
  const high = m.findings.filter((f) => f.severity === 'high');
  const blocking = () => (kind === 'executable' && !redactFiles ? high.filter((f) => !accepted.has(f.id)).length : 0);
  const result = h('div', {});
  const packBtn = h('button', { class: 'btn', onclick: async () => {
    packBtn.disabled = true; result.replaceChildren(h('p', { class: 'muted' }, 'Packing…'));
    try {
      const r = await api('api/pack', { kind, accept: [...accepted], redactFiles });
      result.replaceChildren(h('div', { class: 'notice ok' }, h('b', {}, 'Capsule created. '), `${r.files} files, ${fmtBytes(r.bytes)}. It stays on this machine until you share it.`), h('pre', {}, `${r.out}\nsha256 ${r.sha256}`), r.openFindings ? h('p', { class: 'notice' }, `${r.openFindings} medium finding(s) remain in the capsule.`) : '');
    } catch (e) { result.replaceChildren(h('pre', { class: 'err' }, e.message)); }
    packBtn.disabled = blocking() > 0;
  } }, 'Create capsule');
  const refresh = () => { packBtn.disabled = blocking() > 0; status.textContent = blocking() ? `${blocking()} likely secret(s) must be removed, redacted or acknowledged first.` : 'Ready to pack.'; status.className = blocking() ? 'notice bad' : 'notice ok'; };
  const status = h('p', {});
  const seg = h('div', { class: 'seg' }, ['executable', 'evidence'].map((k) => h('button', { 'aria-pressed': String(kind === k), onclick: async () => { kind = k; await load(); tab = 'share'; render(); } }, k === 'executable' ? 'Executable reproduction' : 'Evidence only')));
  const out = h('div', {},
    card('What to share', seg, h('p', { class: 'small muted' }, kind === 'executable' ? `Evidence plus ${m.files.length} project file(s) and the commands to reproduce in a container. About ${m.approx}.` : `Evidence and environment only: screenshot, console, network metadata, steps. No source, nothing executable. About ${m.approx}.`)),
    card('Before you share', m.notes.map((n) => h('p', { class: 'notice' }, n))),
    kind === 'executable' ? card(`Possible sensitive content in selected files (${m.findings.length})`,
      m.findings.length ? m.findings.map((f) => {
        const cb = h('input', { type: 'checkbox', onchange: () => { if (cb.checked) accepted.add(f.id); else accepted.delete(f.id); refresh(); } }); cb.checked = accepted.has(f.id);
        return h('div', { class: `finding ${f.severity}` }, h('label', { class: 'row' }, cb, h('span', {}, h('b', {}, `${f.severity} · ${f.kind}`), ` ${f.file}:${f.line} — I checked this and it is safe to share`)), h('div', { class: 'mono small' }, f.excerpt));
      }) : h('p', { class: 'muted' }, 'None found. Automated scanning is imperfect.'),
      (() => { const cb = h('input', { type: 'checkbox', onchange: () => { redactFiles = cb.checked; refresh(); } }); cb.checked = redactFiles; return h('label', { class: 'row' }, cb, h('span', {}, 'Replace detected values in source files with placeholders (may change behaviour; reproduce afterwards to confirm)')); })()) : null,
    card('Redaction placeholders in evidence', m.redactions.length ? h('table', {}, h('tbody', {}, m.redactions.map((r) => h('tr', {}, h('td', { class: 'mono' }, r.placeholder), h('td', { class: 'right muted' }, `×${r.occurrences}`))))) : h('p', { class: 'muted' }, 'None.')),
    card('Create', status, packBtn, result),
    reportEditor());
  refresh();
  return out;
}

function reportEditor() {
  const t = h('input', { type: 'text' }); t.value = model.title || '';
  const s = h('textarea', {}); s.value = (model.steps || []).join('\n');
  const e = h('textarea', {}); e.value = model.expected || '';
  const a = h('textarea', {}); a.value = model.actual || '';
  const msg = h('span', { class: 'small muted' });
  return card('Edit report', h('b', { class: 'small' }, 'Title'), t, h('b', { class: 'small' }, 'Steps (one per line)'), s, h('b', { class: 'small' }, 'Expected'), e, h('b', { class: 'small' }, 'Actual'), a,
    h('p', {}, h('button', { class: 'btn ghost', onclick: async () => { try { await api('api/report', { title: t.value, steps: s.value.split('\n'), expected: e.value, actual: a.value }); msg.textContent = 'Saved.'; await load(); tab = 'share'; render(); } catch (err) { msg.textContent = err.message; } } }, 'Save report'), ' ', msg));
}

function runTab() {
  const m = model;
  const v = m.validation || { errors: [], warnings: [] };
  return h('div', { class: 'grid' },
    h('div', {},
      card('Validation', h('p', { class: `notice ${v.ok ? 'ok' : 'bad'}` }, v.ok ? 'Passed: safe paths, sizes within limits, every file hash matches, commands are in the allowed form.' : 'Failed validation. Do not run this capsule.'),
        v.errors.map((x) => h('p', { class: 'err small' }, `error: ${x}`)), v.warnings.map((x) => h('p', { class: 'notice small' }, x))),
      m.kind === 'executable' && m.plan ? card('What `run` would do',
        h('p', { class: 'small muted' }, 'This viewer never executes anything. Copy the command and run it yourself when you are ready.'),
        h('pre', {}, `issuecapsule run ${m.fileName}`),
        h('dl', { class: 'kv' }, h('dt', {}, 'Image'), h('dd', { class: 'mono small' }, m.plan.image),
          m.plan.phases.map((p) => [h('dt', {}, p.name), h('dd', {}, h('code', {}, p.argv.join(' ')), h('div', { class: 'small muted' }, `network: ${p.network}`))])),
        h('ul', { class: 'small' }, m.plan.constraints.map((c) => h('li', {}, c)))) : card('Reproduce', h('p', {}, 'Evidence-only capsule: it has no project files and cannot be executed.'))),
    h('div', {},
      card('Capsule', h('dl', { class: 'kv' }, h('dt', {}, 'File'), h('dd', {}, m.fileName), h('dt', {}, 'SHA-256'), h('dd', { class: 'mono small' }, m.sha256), h('dt', {}, 'Created'), h('dd', {}, m.createdAt), h('dt', {}, 'Tool'), h('dd', {}, `${m.tool?.name} ${m.tool?.version}`))),
      card('Review record', h('p', { class: 'small' }, `${m.review?.acknowledgedFindings?.length ?? 0} finding(s) acknowledged by the sender, ${m.review?.openFindings?.length ?? 0} medium finding(s) left in place.`),
        m.redactedSource.length ? h('p', { class: 'small' }, `Redacted source files: ${m.redactedSource.join(', ')}`) : null,
        h('p', { class: 'small muted' }, 'Automated redaction is imperfect. Treat the contents as you would any file from another person.'))));
}

load();
