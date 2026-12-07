import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { createTarGz, readTarGz, safeEntryPath } from '../src/tar.js';
import { tarEntry, tarGz } from './helpers/archives.js';

test('round trip is lossless and deterministic', () => {
  const files = [{ path: 'capsule/b.txt', data: Buffer.from('B') }, { path: 'capsule/a/x.bin', data: Buffer.from([0, 1, 2, 255]) }];
  const a = createTarGz(files);
  const b = createTarGz([...files].reverse());
  assert.deepEqual(a, b, 'same input in a different order gives identical bytes');
  const m = readTarGz(a);
  assert.deepEqual([...m.keys()], ['capsule/a/x.bin', 'capsule/b.txt']);
  assert.deepEqual(m.get('capsule/a/x.bin'), Buffer.from([0, 1, 2, 255]));
});

test('long paths use the ustar prefix field', () => {
  const p = `capsule/${'directory/'.repeat(12)}file.txt`;
  assert.ok(readTarGz(createTarGz([{ path: p, data: Buffer.from('x') }])).has(p));
});

for (const [label, name] of [['parent traversal', 'capsule/../../etc/passwd'], ['absolute path', '/etc/passwd'], ['windows drive', 'C:/x'], ['backslash', 'capsule\\..\\x'], ['dot segment', 'capsule/./x'], ['empty segment', 'capsule//x']]) {
  test(`rejects ${label}`, () => {
    assert.throws(() => readTarGz(tarGz([tarEntry(name, Buffer.from('x'))])), { code: 'E_UNSAFE_PATH' });
  });
}

for (const [label, type] of [['symlink', '2'], ['hard link', '1'], ['char device', '3'], ['FIFO', '6'], ['pax header', 'x'], ['GNU long name', 'L']]) {
  test(`rejects ${label} entries`, () => {
    assert.throws(() => readTarGz(tarGz([tarEntry('capsule/link', Buffer.alloc(0), { type, linkname: '/etc/passwd' })])), { code: 'E_UNSAFE_ENTRY' });
  });
}

test('rejects duplicate and case-colliding paths', () => {
  assert.throws(() => readTarGz(tarGz([tarEntry('capsule/a', Buffer.from('1')), tarEntry('capsule/a', Buffer.from('2'))])), { code: 'E_UNSAFE_ENTRY' });
  assert.throws(() => readTarGz(tarGz([tarEntry('capsule/A.js', Buffer.from('1')), tarEntry('capsule/a.js', Buffer.from('2'))])), { code: 'E_UNSAFE_ENTRY' });
});

test('decompression bomb is stopped by the size limit', () => {
  const bomb = gzipSync(Buffer.concat([tarEntry('capsule/zeros', Buffer.alloc(30 * 1024 * 1024))]));
  assert.ok(bomb.length < 100 * 1024, 'compressed bomb is small');
  assert.throws(() => readTarGz(bomb, { maxTotalBytes: 10 * 1024 * 1024 }), { code: 'E_TOO_BIG' });
});

test('enforces per-file, file-count and archive-size limits', () => {
  assert.throws(() => readTarGz(tarGz([tarEntry('capsule/big', Buffer.alloc(2048))]), { maxFileBytes: 1024 }), { code: 'E_TOO_BIG' });
  assert.throws(() => readTarGz(tarGz([1, 2, 3].map((i) => tarEntry(`capsule/f${i}`, Buffer.from('x')))), { maxFiles: 2 }), { code: 'E_TOO_BIG' });
  assert.throws(() => readTarGz(Buffer.alloc(2000, 1), { maxArchiveBytes: 1000 }), { code: 'E_TOO_BIG' });
});

test('rejects corrupt archives', () => {
  assert.throws(() => readTarGz(Buffer.from('not gzip')), { code: 'E_TAR' });
  assert.throws(() => readTarGz(tarGz([tarEntry('capsule/x', Buffer.from('x'), { badChecksum: true })])), { code: 'E_TAR' });
  assert.throws(() => readTarGz(gzipSync(tarEntry('capsule/x', Buffer.from('x'), { size: 99999 }).subarray(0, 600))), { code: 'E_TAR' });
});

test('safeEntryPath rejects control characters and deep nesting', () => {
  assert.throws(() => safeEntryPath('capsule/a\u0007b'), { code: 'E_UNSAFE_PATH' });
  assert.throws(() => safeEntryPath(`capsule/${'d/'.repeat(40)}x`), { code: 'E_UNSAFE_PATH' });
  assert.equal(safeEntryPath('capsule/ok/'), 'capsule/ok');
});
