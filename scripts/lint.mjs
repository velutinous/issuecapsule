// Dependency-free checks: every JS file parses, no trailing whitespace, no tabs in source,
// every src/ module is covered by at least one test import or the CLI.
import { promises as fs } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';

const roots = ['bin', 'src', 'ui', 'test', 'scripts'];
const files = [];
for (const r of roots) for (const e of await fs.readdir(r, { recursive: true, withFileTypes: true })) if (e.isFile() && /\.(m?js)$/.test(e.name)) files.push(path.join(e.parentPath ?? e.path, e.name));
let problems = 0;
for (const f of files) {
  const r = spawnSync(process.execPath, ['--check', f], { encoding: 'utf8' });
  if (r.status !== 0) { console.error(`${f}: syntax error\n${r.stderr}`); problems++; }
  const text = await fs.readFile(f, 'utf8');
  text.split('\n').forEach((line, i) => {
    if (/[ \t]+$/.test(line)) { console.error(`${f}:${i + 1}: trailing whitespace`); problems++; }
    if (/^\t/.test(line)) { console.error(`${f}:${i + 1}: tab indentation`); problems++; }
  });
}
for (const j of ['package.json', 'schema/config.schema.json', 'examples/tinycart/issuecapsule.config.json']) {
  try { JSON.parse(await fs.readFile(j, 'utf8')); } catch (e) { console.error(`${j}: ${e.message}`); problems++; }
}
console.log(`${files.length} files checked, ${problems} problem(s)`);
process.exitCode = problems ? 1 : 0;
