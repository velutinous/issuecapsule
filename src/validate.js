// Validate an imported capsule without executing anything.
import { promises as fs } from 'node:fs';
import { CapsuleError, sha256 } from './util.js';
import { readTarGz, safeEntryPath } from './tar.js';
import { FORMAT, ROOT, KINDS, INSTALL_ARGV, IMAGE_RE, EVIDENCE_FILES, checkTestArgv } from './format.js';
import { denyReason } from './select.js';
import { scanText } from './redact.js';

const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);

/**
 * @returns {Promise<{ok: boolean, errors: string[], warnings: string[], capsule: any, files: Map<string, Buffer>, archiveSha256: string, archiveBytes: number}>}
 */
export async function validateCapsule(file, limits) {
  let archive;
  try { archive = await fs.readFile(file); } catch (e) { throw new CapsuleError(`Cannot read capsule: ${e.message}`, { code: 'E_READ' }); }
  return validateBuffer(archive, limits);
}

export function validateBuffer(archive, limits) {
  const errors = [];
  const warnings = [];
  const raw = readTarGz(archive, limits); // throws on unsafe structure: fail closed
  const files = new Map();
  for (const [p, data] of raw) {
    if (!p.startsWith(`${ROOT}/`)) { errors.push(`entry outside ${ROOT}/: ${p}`); continue; }
    files.set(p.slice(ROOT.length + 1), data);
  }
  const manifestBuf = files.get('capsule.json');
  if (!manifestBuf) return { ok: false, errors: [...errors, 'capsule.json is missing'], warnings, capsule: null, files, archiveSha256: sha256(archive), archiveBytes: archive.length };
  let c;
  try { c = JSON.parse(manifestBuf.toString('utf8')); } catch (e) { return { ok: false, errors: [...errors, `capsule.json is not valid JSON: ${e.message}`], warnings, capsule: null, files, archiveSha256: sha256(archive), archiveBytes: archive.length }; }

  if (c.format !== FORMAT) errors.push(`unsupported format ${JSON.stringify(c.format)} (expected ${FORMAT})`);
  if (!KINDS.includes(c.kind)) errors.push(`unknown kind ${JSON.stringify(c.kind)}`);
  for (const k of ['report', 'outcome', 'environment', 'evidence', 'redaction', 'review']) if (!isObj(c[k])) errors.push(`${k} must be an object`);
  if (!Array.isArray(c.files)) errors.push('files must be an array');
  if (isObj(c.report)) {
    for (const k of ['title', 'expected', 'actual']) if (typeof c.report[k] !== 'string') errors.push(`report.${k} must be a string`);
    if (!Array.isArray(c.report.steps) || !c.report.steps.every((s) => typeof s === 'string')) errors.push('report.steps must be an array of strings');
  }

  // Every file listed with matching size and hash, and nothing unlisted.
  const listed = new Set();
  for (const f of Array.isArray(c.files) ? c.files : []) {
    if (!isObj(f) || typeof f.path !== 'string' || typeof f.sha256 !== 'string' || !Number.isInteger(f.size)) { errors.push('malformed files[] entry'); continue; }
    try { safeEntryPath(f.path); } catch (e) { errors.push(e.message); continue; }
    listed.add(f.path);
    const data = files.get(f.path);
    if (!data) { errors.push(`listed file missing: ${f.path}`); continue; }
    if (data.length !== f.size) errors.push(`size mismatch: ${f.path}`);
    if (sha256(data) !== f.sha256) errors.push(`hash mismatch: ${f.path}`);
  }
  for (const p of files.keys()) if (p !== 'capsule.json' && !listed.has(p)) errors.push(`unlisted file in archive: ${p}`);

  // Evidence files: only the known names.
  for (const p of listed) {
    if (p.startsWith('evidence/') && !EVIDENCE_FILES.includes(p.slice(9))) errors.push(`unexpected evidence file: ${p}`);
    if (!p.startsWith('evidence/') && !p.startsWith('project/') && p !== 'REPRODUCE.md') errors.push(`unexpected top-level file: ${p}`);
  }
  for (const name of ['console.json', 'page-errors.json', 'network.json', 'steps.json']) {
    const d = files.get(`evidence/${name}`);
    if (d) { try { if (!Array.isArray(JSON.parse(d.toString('utf8')))) errors.push(`evidence/${name} must be a JSON array`); } catch { errors.push(`evidence/${name} is not valid JSON`); } }
  }
  const shot = files.get('evidence/screenshot.jpg');
  if (shot && !(shot[0] === 0xff && shot[1] === 0xd8)) errors.push('evidence/screenshot.jpg is not a JPEG image');

  const projectFiles = [...listed].filter((p) => p.startsWith('project/')).map((p) => p.slice(8));
  if (c.kind === 'evidence') {
    if (projectFiles.length) errors.push('an evidence-only capsule must not contain project files');
    if (c.reproduce !== null && c.reproduce !== undefined) errors.push('an evidence-only capsule must not declare reproduce commands');
  }
  if (c.kind === 'executable') {
    const r = c.reproduce;
    if (!isObj(r)) errors.push('executable capsule needs a reproduce section');
    else {
      if (r.runner !== 'docker') errors.push(`unsupported runner ${JSON.stringify(r.runner)}`);
      const m = IMAGE_RE.exec(r.image || '');
      if (!m) errors.push(`image must be an official Playwright image (mcr.microsoft.com/playwright:vX.Y.Z-noble), got ${JSON.stringify(r.image)}`);
      else if (c.environment?.playwright?.test && m[1] !== c.environment.playwright.test) errors.push(`image Playwright ${m[1]} does not match recorded @playwright/test ${c.environment.playwright.test}`);
      if (r.workdir !== 'project') errors.push('reproduce.workdir must be "project"');
      if (JSON.stringify(r.install) !== JSON.stringify(INSTALL_ARGV)) errors.push(`reproduce.install must be exactly: ${INSTALL_ARGV.join(' ')}`);
      errors.push(...checkTestArgv(r.test));
      if (!isObj(r.expect) || typeof r.expect.signature !== 'string') errors.push('reproduce.expect.signature is required');
    }
    if (!projectFiles.includes('package.json')) errors.push('executable capsule must include project/package.json');
    if (!projectFiles.includes('package-lock.json') && !projectFiles.includes('npm-shrinkwrap.json')) errors.push('executable capsule must include package-lock.json (npm ci needs it)');
    if (projectFiles.some((p) => p === 'node_modules' || p.startsWith('node_modules/'))) errors.push('capsule must not ship node_modules');
    for (const p of projectFiles) {
      const why = denyReason(p);
      if (why) errors.push(`project/${p} is not allowed in a capsule (${why})`);
    }
    // Re-scan shipped text for secrets: the sender's redaction may have missed something.
    let n = 0;
    for (const p of projectFiles) {
      const d = files.get(`project/${p}`);
      if (!d || d.includes(0)) continue;
      for (const f of scanText(d.toString('utf8'))) if (f.severity === 'high' && n++ < 20) warnings.push(`possible secret in project/${p}:${f.line} (${f.kind})`);
    }
    const pkg = files.get('project/package.json');
    if (pkg) {
      try {
        const scripts = JSON.parse(pkg.toString('utf8')).scripts || {};
        const life = Object.keys(scripts).filter((k) => /^(pre|post)?(install|prepare|preinstall|postinstall|prepublish)$/.test(k));
        if (life.length) warnings.push(`package.json declares lifecycle scripts (${life.join(', ')}); they are skipped (npm ci --ignore-scripts)`);
      } catch { errors.push('project/package.json is not valid JSON'); }
    }
    warnings.push('Executing this capsule runs its code (tests and any Playwright webServer command) inside the container.');
  }
  return { ok: errors.length === 0, errors, warnings, capsule: c, files, archiveSha256: sha256(archive), archiveBytes: archive.length };
}
