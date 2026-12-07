// Record docs/images/demo.gif: a replay of the REAL transcript in docs/demo-transcript.txt
// (selected commands, output unchanged) followed by the viewer on the example capsule.
// Usage: node scripts/record-demo.mjs   (needs the demo's Playwright and ffmpeg)
import { createRequire } from 'node:module';
import path from 'node:path';
import os from 'node:os';
import { promises as fs } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { startReviewServer } from '../src/server.js';

const require = createRequire(path.resolve('examples/tinycart/package.json'));
const { chromium } = require('@playwright/test');
const transcript = await fs.readFile('docs/demo-transcript.txt', 'utf8');

// Split into command blocks and keep the interesting ones (output is not edited, only shortened).
const blocks = transcript.split(/\n(?=\$ issuecapsule )/).filter((b) => b.startsWith('$ issuecapsule'));
const want = [/^\$ issuecapsule record/, /^\$ issuecapsule preview/, /^\$ issuecapsule minimise/, /^\$ issuecapsule pack --project \. --redact/, /^\$ issuecapsule run/];
const shown = want.map((re) => blocks.find((b) => re.test(b))).filter(Boolean).map((b) => {
  let lines = b.split('\n').filter((l) => l.trim() !== '');
  if (/^\$ issuecapsule record/.test(lines[0])) lines = [lines[0], ...lines.filter((l) => /^(✗|Error: expect|Locator|Expected|Received|Evidence:|Redacted|Saved run)/.test(l))];
  if (/^\$ issuecapsule run/.test(lines[0])) lines = [lines[0], ...lines.slice(lines.findIndex((l) => l.startsWith('Run plan')))].filter((l) => !/^\s+- /.test(l));
  return lines.slice(0, 26);
});

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
const html = `<!doctype html><meta charset="utf-8"><style>
body{margin:0;background:#0f1117;color:#d6dae3;font:15px/1.45 ui-monospace,Menlo,monospace;padding:22px 28px;height:100vh;box-sizing:border-box;overflow:hidden}
.cmd{color:#fff;font-weight:700}.cmd::before{content:"$ ";color:#7b93ff}.ok{color:#6fd58f}.bad{color:#ff7b7b}.warn{color:#f2c14e}.dim{color:#8b92a1}
#t div{white-space:pre-wrap}.cap{position:fixed;right:18px;bottom:12px;color:#8b92a1;font-size:12px}</style>
<div id=t></div><div class=cap>replay of real output from docs/demo-transcript.txt</div><script>
const blocks=${JSON.stringify(shown)};const t=document.getElementById('t');
const cls=l=>/^(✓|verified)/.test(l)?'ok':/^(✗|error|\\s+high)/.test(l)?'bad':/^(•|\\s+warning|\\s+medium|  environment)/.test(l)?'warn':'';
(async()=>{for(const b of blocks){t.innerHTML='';const c=document.createElement('div');c.className='cmd';t.append(c);
for(const ch of b[0].slice(2)){c.textContent+=ch;await new Promise(r=>setTimeout(r,28))}await new Promise(r=>setTimeout(r,450));
for(const l of b.slice(1)){const d=document.createElement('div');d.className=cls(l);d.textContent=l;t.append(d);await new Promise(r=>setTimeout(r,90))}
await new Promise(r=>setTimeout(r,2600))}document.title='done'})();</script>`;
const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ic-rec-'));
await fs.writeFile(path.join(tmp, 'term.html'), html.replace(/<div id=t>/, '<div id=t>').replace('${esc}', ''));

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1200, height: 700 }, recordVideo: { dir: tmp, size: { width: 1200, height: 700 } } });
const page = await ctx.newPage();
await page.goto(`file://${path.join(tmp, 'term.html')}`);
await page.waitForFunction(() => document.title === 'done', null, { timeout: 120000 });
const view = await startReviewServer({ mode: 'view', capsuleFile: path.resolve('examples/capsules/tinycart.executable.capsule.tgz') });
await page.goto(view.url);
await page.getByRole('tab', { name: /Overview/ }).waitFor();
await page.waitForTimeout(2500);
for (const [tab, after] of [['Screenshot', null], ['Console', null], ['Network', async () => { await page.locator('tr.fail').first().click(); }], ['Files', async () => { await page.locator('.filelist li', { hasText: 'app.js' }).first().click(); }], ['Reproduce', null]]) {
  await page.getByRole('tab', { name: new RegExp(tab) }).click();
  await page.waitForTimeout(900);
  if (after) { await after(); await page.waitForTimeout(600); }
  await page.waitForTimeout(1600);
}
await view.close();
const video = await page.video().path();
await ctx.close();
await browser.close();
const out = path.resolve('docs/images/demo.gif');
execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', video, '-vf', 'fps=8,scale=960:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=96[p];[b][p]paletteuse=dither=bayer:bayer_scale=4', out]);
execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', video, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', '-vf', 'scale=1200:-2', path.resolve('docs/images/demo.mp4')]);
console.log('wrote', out, (await fs.stat(out)).size, 'bytes');
