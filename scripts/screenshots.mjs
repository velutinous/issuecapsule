// Capture README screenshots of the real UI against the TinyCart demo.
// Usage: node scripts/screenshots.mjs <executable.capsule.tgz>   (after `record` in examples/tinycart)
import { createRequire } from 'node:module';
import path from 'node:path';
import { startReviewServer } from '../src/server.js';

const require = createRequire(path.resolve('examples/tinycart/package.json'));
const { chromium } = require('@playwright/test');
const capsule = path.resolve(process.argv[2]);
const outDir = path.resolve('docs/images');
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1360, height: 900 }, deviceScaleFactor: 2, colorScheme: 'light' });

const view = await startReviewServer({ mode: 'view', capsuleFile: capsule });
await page.goto(view.url);
await page.getByRole('tab', { name: /Overview/ }).waitFor();
await page.screenshot({ path: `${outDir}/viewer-overview.png` });
await page.getByRole('tab', { name: /Screenshot/ }).click();
await page.screenshot({ path: `${outDir}/viewer-evidence.png` });
await page.getByRole('tab', { name: /Network/ }).click();
await page.locator('tr.fail').first().click();
await page.screenshot({ path: `${outDir}/viewer-network.png`, fullPage: true });
await page.getByRole('tab', { name: /Reproduce/ }).click();
await page.screenshot({ path: `${outDir}/viewer-reproduce.png` });
await view.close();

const review = await startReviewServer({ mode: 'review', projectDir: path.resolve('examples/tinycart') });
await page.goto(review.url);
await page.getByRole('tab', { name: /Share/ }).click();
await page.screenshot({ path: `${outDir}/review-share.png`, fullPage: true });
await page.getByRole('tab', { name: /Files/ }).click();
await page.locator('.filelist li', { hasText: 'server.js' }).first().click();
await page.waitForTimeout(300);
await page.screenshot({ path: `${outDir}/review-files.png` });
await review.close();
await browser.close();
console.log('screenshots written to', outDir);
