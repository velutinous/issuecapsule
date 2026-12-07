// Deterministic tar writer and a strict, bounded tar reader for capsules.
// The reader is the import boundary for untrusted capsules: it accepts only
// regular files and directories with safe relative paths, and enforces count,
// per-file and total size limits while decompressing (zip-bomb safe).
import { gzipSync, gunzipSync } from 'node:zlib';
import { CapsuleError } from './util.js';

const BLOCK = 512;

function octal(n, width) { return n.toString(8).padStart(width - 1, '0') + '\0'; }

function header(name, size, type, mode) {
  const buf = Buffer.alloc(BLOCK);
  let prefix = '';
  let base = name;
  if (Buffer.byteLength(name) > 100) {
    const i = name.lastIndexOf('/', 154);
    if (i <= 0 || Buffer.byteLength(name.slice(i + 1)) > 100) throw new CapsuleError(`Path too long for capsule: ${name}`, { code: 'E_PATH' });
    prefix = name.slice(0, i); base = name.slice(i + 1);
  }
  buf.write(base, 0, 100, 'utf8');
  buf.write(octal(mode, 8), 100, 8, 'ascii');
  buf.write(octal(0, 8), 108, 8, 'ascii');
  buf.write(octal(0, 8), 116, 8, 'ascii');
  buf.write(octal(size, 12), 124, 12, 'ascii');
  buf.write(octal(0, 12), 136, 12, 'ascii'); // mtime 0: deterministic archives
  buf.fill(' ', 148, 156);
  buf.write(type, 156, 1, 'ascii');
  buf.write('ustar\0', 257, 6, 'ascii');
  buf.write('00', 263, 2, 'ascii');
  buf.write(prefix, 345, 155, 'utf8');
  let sum = 0;
  for (let i = 0; i < BLOCK; i++) sum += buf[i];
  buf.write(octal(sum, 7) + ' ', 148, 8, 'ascii');
  return buf;
}

/** @param {Array<{path: string, data: Buffer}>} files */
export function createTarGz(files) {
  const parts = [];
  const dirs = new Set();
  const sorted = [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  for (const f of sorted) {
    const segs = f.path.split('/');
    for (let i = 1; i < segs.length; i++) {
      const d = `${segs.slice(0, i).join('/')}/`;
      if (!dirs.has(d)) { dirs.add(d); parts.push(header(d, 0, '5', 0o755)); }
    }
    parts.push(header(f.path, f.data.length, '0', 0o644), f.data);
    const pad = (BLOCK - (f.data.length % BLOCK)) % BLOCK;
    if (pad) parts.push(Buffer.alloc(pad));
  }
  parts.push(Buffer.alloc(BLOCK * 2));
  return gzipSync(Buffer.concat(parts), { level: 9 });
}

export const DEFAULT_LIMITS = { maxArchiveBytes: 100 * 1024 * 1024, maxFiles: 5000, maxFileBytes: 50 * 1024 * 1024, maxTotalBytes: 200 * 1024 * 1024, maxPathLength: 240, maxDepth: 24 };

/** Check a path from an archive. Returns the normalised path or throws. */
export function safeEntryPath(raw, limits = DEFAULT_LIMITS) {
  if (typeof raw !== 'string' || raw.length === 0) throw new CapsuleError('Empty path in capsule.', { code: 'E_UNSAFE_PATH' });
  if (raw.includes('\0') || raw.includes('\\')) throw new CapsuleError(`Unsafe characters in path: ${JSON.stringify(raw)}`, { code: 'E_UNSAFE_PATH' });
  if (raw.startsWith('/') || /^[A-Za-z]:/.test(raw)) throw new CapsuleError(`Absolute path in capsule: ${raw}`, { code: 'E_UNSAFE_PATH' });
  const p = raw.endsWith('/') ? raw.slice(0, -1) : raw;
  const segs = p.split('/');
  if (segs.some((s) => s === '' || s === '.' || s === '..')) throw new CapsuleError(`Path traversal or empty segment in capsule: ${raw}`, { code: 'E_UNSAFE_PATH' });
  // eslint-disable-next-line no-control-regex
  if (segs.some((s) => /[\u0000-\u001f\u007f]/.test(s))) throw new CapsuleError(`Control character in path: ${JSON.stringify(raw)}`, { code: 'E_UNSAFE_PATH' });
  if (p.length > limits.maxPathLength) throw new CapsuleError(`Path too long: ${p.slice(0, 60)}…`, { code: 'E_UNSAFE_PATH' });
  if (segs.length > limits.maxDepth) throw new CapsuleError(`Path nested too deeply: ${p.slice(0, 60)}…`, { code: 'E_UNSAFE_PATH' });
  return p;
}

function parseOctal(buf, off, len) {
  const s = buf.toString('ascii', off, off + len).replace(/\0.*$/, '').trim();
  if (s === '') return 0;
  if (!/^[0-7]+$/.test(s)) throw new CapsuleError('Corrupt tar header (bad number).', { code: 'E_TAR' });
  return parseInt(s, 8);
}

/**
 * Read a .tgz capsule into memory with strict checks.
 * @returns {Map<string, Buffer>} path -> contents (regular files only)
 */
export function readTarGz(archive, limits = DEFAULT_LIMITS) {
  const lim = { ...DEFAULT_LIMITS, ...limits };
  if (archive.length > lim.maxArchiveBytes) throw new CapsuleError(`Capsule archive is larger than ${lim.maxArchiveBytes} bytes.`, { code: 'E_TOO_BIG' });
  if (archive.length < 2 || archive[0] !== 0x1f || archive[1] !== 0x8b) throw new CapsuleError('Not a gzip-compressed capsule.', { code: 'E_TAR' });
  let tar;
  try {
    // maxOutputLength bounds decompression: a gzip bomb fails here instead of filling memory.
    tar = gunzipSync(archive, { maxOutputLength: lim.maxTotalBytes + (lim.maxFiles + 2) * 2 * BLOCK });
  } catch (e) {
    throw new CapsuleError(e.code === 'ERR_BUFFER_TOO_LARGE' ? 'Capsule expands beyond the size limit (possible decompression bomb).' : `Capsule is not valid gzip: ${e.message}`, { code: e.code === 'ERR_BUFFER_TOO_LARGE' ? 'E_TOO_BIG' : 'E_TAR' });
  }
  const files = new Map();
  const seen = new Set();
  let off = 0;
  let total = 0;
  let count = 0;
  while (off + BLOCK <= tar.length) {
    const h = tar.subarray(off, off + BLOCK);
    if (h.every((b) => b === 0)) break;
    let sum = 0;
    for (let i = 0; i < BLOCK; i++) sum += i >= 148 && i < 156 ? 32 : h[i];
    if (sum !== parseOctal(h, 148, 8)) throw new CapsuleError('Corrupt tar header (checksum mismatch).', { code: 'E_TAR' });
    const type = String.fromCharCode(h[156] || 48);
    const name = h.toString('utf8', 0, 100).replace(/\0.*$/s, '');
    const prefix = h.toString('ascii', 257, 262) === 'ustar' ? h.toString('utf8', 345, 500).replace(/\0.*$/s, '') : '';
    const full = prefix ? `${prefix}/${name}` : name;
    const size = parseOctal(h, 124, 12);
    off += BLOCK;
    if (type !== '0' && type !== '5') {
      const what = { 1: 'hard link', 2: 'symbolic link', 3: 'character device', 4: 'block device', 6: 'FIFO', x: 'pax header', g: 'global pax header', L: 'GNU long name', K: 'GNU long link' }[type] || `type ${type}`;
      throw new CapsuleError(`Capsule contains a ${what} (${full}); only regular files and directories are allowed.`, { code: 'E_UNSAFE_ENTRY' });
    }
    const p = safeEntryPath(full, lim);
    const key = p.toLowerCase(); // also blocks case-only duplicates that collide on macOS/Windows
    if (type === '5') { off += Math.ceil(size / BLOCK) * BLOCK; continue; }
    if (seen.has(key)) throw new CapsuleError(`Duplicate path in capsule: ${p}`, { code: 'E_UNSAFE_ENTRY' });
    seen.add(key);
    if (++count > lim.maxFiles) throw new CapsuleError(`Capsule has more than ${lim.maxFiles} files.`, { code: 'E_TOO_BIG' });
    if (size > lim.maxFileBytes) throw new CapsuleError(`File too large in capsule: ${p}`, { code: 'E_TOO_BIG' });
    total += size;
    if (total > lim.maxTotalBytes) throw new CapsuleError('Capsule contents exceed the total size limit.', { code: 'E_TOO_BIG' });
    if (off + size > tar.length) throw new CapsuleError(`Truncated capsule (file ${p}).`, { code: 'E_TAR' });
    files.set(p, Buffer.from(tar.subarray(off, off + size)));
    off += Math.ceil(size / BLOCK) * BLOCK;
  }
  return files;
}
