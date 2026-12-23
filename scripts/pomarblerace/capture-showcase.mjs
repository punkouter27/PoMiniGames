// capture-showcase.mjs — records frames for the PoMarbleRace showcase from a VISIBLE browser window
// (real GPU, so WebGPU canvases are not blank). Run with the app up on http://localhost:5080:
//   node scripts/pomarblerace/capture-showcase.mjs
// Output: SCREENSHOTS/261223-pomarblerace-showcase/frames/{flyover,terrains,action}/f_###.png + stills.
// Then build GIFs/annotations:  python scripts/pomarblerace/build-showcase-media.py
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const BASE = process.env.BASE_URL || 'http://localhost:5080';
const OUT = path.resolve('SCREENSHOTS/261223-pomarblerace-showcase/frames');
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

const shot = async (page, rel) => {
  const f = path.join(OUT, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  await page.screenshot({ path: f, timeout: 15000 });
};
const dismiss = (page) => page.evaluate(() => {
  const b = [...document.querySelectorAll('button')].find((x) => /^(ok|start|play|skip|got it)$/i.test((x.textContent || '').trim()));
  if (b) b.click();
});
const seq = async (page, name, n, gap) => {
  for (let i = 0; i < n; i++) { await shot(page, `${name}/f_${String(i).padStart(3, '0')}.png`); await page.waitForTimeout(gap); }
};

const browser = await chromium.launch({ headless: false, args: ['--ignore-gpu-blocklist', '--window-size=1320,860'] });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
const page = await ctx.newPage();
await page.goto(`${BASE}/pomarblerace/demo`, { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(4000);
await dismiss(page);
await seq(page, 'flyover', 14, 200);
await page.waitForTimeout(2500);
await shot(page, 'still_terrains.png');
await seq(page, 'terrains', 16, 250);
await page.waitForTimeout(4000);
await shot(page, 'still_puddles.png');
await seq(page, 'action', 16, 250);
await ctx.close();

const m = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
const mp = await m.newPage();
await mp.goto(`${BASE}/pomarblerace`, { waitUntil: 'domcontentloaded' });
await mp.waitForTimeout(3000);
await dismiss(mp);
await mp.waitForTimeout(5000);
await shot(mp, 'still_mobile.png');
await browser.close();
console.log('Frames saved to', OUT);
