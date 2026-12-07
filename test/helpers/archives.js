// Craft archives by hand, including malformed and hostile ones, for tests.
import { gzipSync, deflateRawSync } from 'node:zlib';
import { createHash } from 'node:crypto';

export function tarEntry(name, data = Buffer.alloc(0), { type = '0', size, badChecksum = false, linkname = '' } = {}) {
  const h = Buffer.alloc(512);
  h.write(name, 0, 100, 'utf8');
  h.write('0000644\0', 100);
  h.write('0000000\0', 108); h.write('0000000\0', 116);
  h.write(`${(size ?? data.length).toString(8).padStart(11, '0')}\0`, 124);
  h.write('00000000000\0', 136);
  h.fill(' ', 148, 156);
  h.write(type, 156);
  h.write(linkname, 157, 100);
  h.write('ustar\0', 257); h.write('00', 263);
  let sum = 0;
  for (const b of h) sum += b;
  h.write(`${(badChecksum ? sum + 1 : sum).toString(8).padStart(6, '0')}\0 `, 148);
  const pad = Buffer.alloc((512 - (data.length % 512)) % 512);
  return Buffer.concat([h, data, pad]);
}

export function tarGz(entries) { return gzipSync(Buffer.concat([...entries, Buffer.alloc(1024)])); }

const sha = (b) => createHash('sha256').update(b).digest('hex');

/** A minimal valid capsule as {path -> Buffer}, plus a function to archive it. */
export function capsuleParts({ kind = 'executable', mutate } = {}) {
  const files = new Map();
  files.set('evidence/console.json', Buffer.from('[]'));
  files.set('evidence/steps.json', Buffer.from('[]'));
  files.set('REPRODUCE.md', Buffer.from('# x\n'));
  if (kind === 'executable') {
    files.set('project/package.json', Buffer.from('{"name":"x","devDependencies":{"@playwright/test":"1.63.0"}}'));
    files.set('project/package-lock.json', Buffer.from('{"lockfileVersion":3}'));
    files.set('project/tests/a.spec.js', Buffer.from("import { test } from '@playwright/test'; test('a', () => {});"));
  }
  const capsule = {
    format: 'issuecapsule/1', kind, createdAt: '2026-12-07T00:00:00.000Z', tool: { name: 'issuecapsule', version: 'test' },
    report: { title: 't', steps: ['s'], expected: 'e', actual: 'a' },
    outcome: { status: 'failed', primary: { title: 'a', project: null, status: 'failed', error: 'Error: boom', signature: 'abc' }, tests: [] },
    environment: { os: { platform: 'linux', arch: 'x64', release: '1' }, runtime: { node: 'v22.0.0', npm: '10' }, playwright: { test: '1.63.0' }, browser: { name: 'chromium', version: '1' }, lockfiles: [], dependencies: [], git: { available: false } },
    evidence: { files: [], counts: {} },
    reproduce: kind === 'executable' ? { runner: 'docker', image: 'mcr.microsoft.com/playwright:v1.63.0-noble', workdir: 'project', install: ['npm', 'ci', '--ignore-scripts', '--no-audit', '--no-fund'], test: ['npx', 'playwright', 'test', 'tests/a.spec.js', '--trace', 'on'], expect: { title: 'a', signature: 'abc' } } : null,
    redaction: { rulesVersion: 3, placeholders: [], redactedSourceFiles: [] },
    review: { excluded: [], acknowledgedFindings: [], openFindings: [] },
    minimisation: null,
    files: [],
  };
  mutate?.(capsule, files);
  capsule.files = [...files].map(([p, d]) => ({ path: p, size: d.length, sha256: sha(d) }));
  return { capsule, files };
}

export function archiveParts({ capsule, files }, { extra = [], skipList = false } = {}) {
  const entries = [];
  for (const [p, d] of files) entries.push(tarEntry(`capsule/${p}`, d));
  if (!skipList) entries.push(tarEntry('capsule/capsule.json', Buffer.from(JSON.stringify(capsule))));
  return tarGz([...entries, ...extra]);
}

/** Build a ZIP (deflate) from {name: Buffer}. */
export function zip(entries) {
  const locals = []; const central = []; let offset = 0;
  for (const [name, data] of Object.entries(entries)) {
    const comp = deflateRawSync(data);
    const nameBuf = Buffer.from(name);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(8, 8);
    lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(nameBuf.length, 26);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(8, 10);
    ch.writeUInt32LE(comp.length, 20); ch.writeUInt32LE(data.length, 24); ch.writeUInt16LE(nameBuf.length, 28); ch.writeUInt32LE(offset, 42);
    locals.push(lh, nameBuf, comp); central.push(ch, nameBuf);
    offset += 30 + nameBuf.length + comp.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(entries).length, 8); end.writeUInt16LE(Object.keys(entries).length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}
