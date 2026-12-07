// Explicit file selection. Nothing is included unless a configured pattern names
// it, and a fixed deny list (credentials, browser state, dependencies, caches)
// can never be overridden by configuration.
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { CapsuleError, sha256 } from './util.js';
import { scanText } from './redact.js';

/** Convert a glob (supports **, *, ?, {a,b}) to a RegExp over POSIX relative paths. */
export function globToRegExp(glob) {
  let g = glob.replace(/\\/g, '/').replace(/^\.\//, '');
  if (g.endsWith('/')) g += '**';
  let re = '';
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === '*') {
      if (g[i + 1] === '*') {
        const slash = g[i + 2] === '/';
        re += slash ? '(?:.*/)?' : '.*';
        i += slash ? 2 : 1;
      } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else if (c === '{') {
      const end = g.indexOf('}', i);
      if (end === -1) { re += '\\{'; continue; }
      re += `(?:${g.slice(i + 1, end).split(',').map((p) => p.replace(/[.+^$()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*')).join('|')})`;
      i = end;
    } else re += c.replace(/[.+^$()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

/** Always excluded, whatever the config says. Matched against every path segment chain. */
export const DENY = [
  { re: /(^|\/)node_modules(\/|$)/, reason: 'dependencies (reinstalled from the lockfile)' },
  { re: /(^|\/)\.git(\/|$)/, reason: 'git internals' },
  { re: /(^|\/)\.issuecapsule(\/|$)/, reason: 'IssueCapsule work directory' },
  { re: /(^|\/)(test-results|playwright-report|blob-report|coverage|\.cache|\.next|\.turbo|dist)(\/|$)/, reason: 'build output or cache' },
  { re: /(^|\/)\.env(\.[^/]*)?$/, allow: /(^|\/)\.env\.(example|sample|template)$/, reason: 'environment file (may hold secrets)' },
  { re: /(^|\/)\.(npmrc|yarnrc|yarnrc\.yml|netrc|pgpass|git-credentials)$/, reason: 'credentials file' },
  { re: /(^|\/)(\.ssh|\.aws|\.gnupg|\.docker|\.kube|\.azure|\.config\/gcloud)(\/|$)/, reason: 'credentials directory' },
  { re: /\.(pem|key|p12|pfx|jks|keystore|kdbx|crt)$/i, reason: 'key or certificate file' },
  { re: /(^|\/)id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/, reason: 'SSH key' },
  { re: /(^|\/)(credentials|secrets?)(\.[a-z]+)?$/i, reason: 'credentials file' },
  { re: /(^|\/)(\.auth|playwright\/\.auth)(\/|$)|storage-?state[^/]*\.json$/i, reason: 'saved browser login state' },
  { re: /(^|\/)(Cookies|Login Data|Local State|Web Data|History)(-journal)?$|(^|\/)(user-data-dir|chrome-profile|browser-profile)(\/|$)/, reason: 'browser profile data' },
  { re: /\.(har|trace|zip|tgz|tar|gz|7z|rar)$/i, reason: 'archive or raw capture (may hold full request bodies)' },
  { re: /\.(sqlite3?|db)$/i, reason: 'database file' },
];

export function denyReason(rel) {
  for (const d of DENY) if (d.re.test(rel) && !(d.allow && d.allow.test(rel))) return d.reason;
  return null;
}

const SKIP_WALK = new Set(['node_modules', '.git', '.issuecapsule']);

async function walk(root, rel = '', out = [], depth = 0) {
  if (depth > 32) return out;
  const entries = await fs.readdir(path.join(root, rel), { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const e of entries) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) { if (!SKIP_WALK.has(e.name)) await walk(root, r, out, depth + 1); } else out.push({ rel: r, dirent: e });
  }
  return out;
}

function isProbablyText(buf) {
  const n = Math.min(buf.length, 8000);
  for (let i = 0; i < n; i++) if (buf[i] === 0) return false;
  return true;
}

/**
 * Build the export selection for a project.
 * @returns {Promise<{included: Array, excluded: Array, findings: Array, totalBytes: number}>}
 */
export async function selectFiles(projectDir, cfg, { literals = [], override } = {}) {
  const include = (override?.include ?? cfg.files.include).map(globToRegExp);
  const exclude = (override?.exclude ?? cfg.files.exclude).map(globToRegExp);
  if (include.length === 0) {
    throw new CapsuleError('No files are selected: files.include is empty.', { code: 'E_NO_FILES', hint: 'List the files the reproduction needs in issuecapsule.config.json → files.include.' });
  }
  const all = await walk(projectDir);
  const included = [];
  const excluded = [];
  const findings = [];
  let totalBytes = 0;
  for (const { rel, dirent } of all) {
    if (!include.some((re) => re.test(rel))) continue; // not selected: unrelated files are not even listed
    if (exclude.some((re) => re.test(rel))) { excluded.push({ path: rel, reason: 'excluded by files.exclude' }); continue; }
    const deny = denyReason(rel);
    if (deny) { excluded.push({ path: rel, reason: deny, enforced: true }); continue; }
    if (dirent.isSymbolicLink()) { excluded.push({ path: rel, reason: 'symbolic link (never followed)', enforced: true }); continue; }
    if (!dirent.isFile()) { excluded.push({ path: rel, reason: 'not a regular file', enforced: true }); continue; }
    const abs = path.join(projectDir, rel);
    const st = await fs.stat(abs);
    if (st.size > cfg.limits.maxFileBytes) { excluded.push({ path: rel, reason: `larger than limits.maxFileBytes (${st.size} bytes)`, enforced: true }); continue; }
    const buf = await fs.readFile(abs);
    const text = isProbablyText(buf);
    const fileFindings = text ? scanText(buf.toString('utf8'), { literals }) : [];
    for (const f of fileFindings) findings.push({ id: `${rel}:${f.line}:${f.kind}`, file: rel, ...f });
    included.push({ path: rel, size: st.size, sha256: sha256(buf), text, findings: fileFindings.length });
    totalBytes += st.size;
  }
  // Explicitly named files that were not found are reported, so typos are visible.
  for (const pattern of override?.include ?? cfg.files.include) {
    if (!/[*?{]/.test(pattern) && !included.some((f) => f.path === pattern.replace(/^\.\//, '')) && !excluded.some((f) => f.path === pattern.replace(/^\.\//, ''))) {
      excluded.push({ path: pattern, reason: 'listed in files.include but not found', missing: true });
    }
  }
  if (totalBytes > cfg.limits.maxTotalBytes) {
    throw new CapsuleError(`Selected files total ${totalBytes} bytes, above limits.maxTotalBytes (${cfg.limits.maxTotalBytes}).`, { code: 'E_TOO_BIG' });
  }
  return { included, excluded, findings, totalBytes };
}
