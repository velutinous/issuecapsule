// Minimal, bounded ZIP reader for Playwright trace archives (stored/deflate only).
// Used only on traces produced by the local test run; still bounded so a corrupt
// or hostile archive cannot exhaust memory.
import { inflateRawSync } from 'node:zlib';
import { CapsuleError } from './util.js';

export function readZip(buf, { maxEntries = 20000, maxEntryBytes = 64 * 1024 * 1024, maxTotalBytes = 512 * 1024 * 1024 } = {}) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new CapsuleError('Trace archive is not a ZIP file.', { code: 'E_ZIP' });
  const count = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (count === 0xffff || cdOffset === 0xffffffff) throw new CapsuleError('ZIP64 traces are not supported.', { code: 'E_ZIP' });
  if (count > maxEntries) throw new CapsuleError('Trace archive has too many entries.', { code: 'E_ZIP' });
  if (cdOffset + cdSize > buf.length) throw new CapsuleError('Trace archive is truncated.', { code: 'E_ZIP' });
  const entries = new Map();
  let p = cdOffset;
  let total = 0;
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new CapsuleError('Corrupt ZIP central directory.', { code: 'E_ZIP' });
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const size = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOffset = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    p += 46 + nameLen + extraLen + commentLen;
    if (size > maxEntryBytes) throw new CapsuleError(`Trace entry ${name} is too large.`, { code: 'E_ZIP' });
    total += size;
    if (total > maxTotalBytes) throw new CapsuleError('Trace archive expands beyond the size limit.', { code: 'E_ZIP' });
    entries.set(name, { method, compSize, size, localOffset });
  }
  return {
    names: () => [...entries.keys()],
    has: (name) => entries.has(name),
    read(name) {
      const e = entries.get(name);
      if (!e) return null;
      const lo = e.localOffset;
      if (buf.readUInt32LE(lo) !== 0x04034b50) throw new CapsuleError('Corrupt ZIP local header.', { code: 'E_ZIP' });
      const start = lo + 30 + buf.readUInt16LE(lo + 26) + buf.readUInt16LE(lo + 28);
      const data = buf.subarray(start, start + e.compSize);
      if (e.method === 0) return Buffer.from(data);
      if (e.method === 8) return inflateRawSync(data, { maxOutputLength: e.size || maxEntryBytes });
      throw new CapsuleError(`Unsupported ZIP compression method ${e.method}.`, { code: 'E_ZIP' });
    },
  };
}
