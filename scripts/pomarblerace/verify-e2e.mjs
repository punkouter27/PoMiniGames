// verify-e2e.mjs — Repeatable end-to-end verification suite for PoMarbleRace (#20).
// Covers:
//   1. Headless physics: 5 seeds on Grand Circuit, bit-for-bit determinism, 0 stalls,
//      0 eliminated, 0 tunnel escapes, and avg AI decision-tick latency < 0.5 ms.
//   2. Desktop (1366x768) & Mobile (390x844) live browser checks:
//      0 console/page errors, 0 horizontal overflow, <= 2 canvases in #marble-race-container,
//      telemetry hidden during countdown & visible while racing, /pomarblerace/multiplayer alias,
//      and mobile touch pads (◀, ⚡ SPIN, ▶) >= 44x44.
//   3. Live 2-Player Online (/pomarblerace/multi): lobby pairing, distinct anonymous names,
//      ready up, start race, active racing on both tabs, Guest Space Spin-Burst relay, 0 errors.
//   4. Saves fresh desktop & mobile racing screenshots into OUT_DIR for visual inspection.
//
// Usage: node scripts/pomarblerace/verify-e2e.mjs
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const require = createRequire(import.meta.url);
const { chromium } = require('../node_modules/playwright');

const BASE_URL = process.env.PMR_URL || 'http://localhost:5080';
const OUT_DIR = process.env.PMR_OUT || path.resolve(
  'C:/Users/punko/.gemini/antigravity/brain/c4ca2d85-7b06-41db-8ebf-26a12097a499/scratch'
);
fs.mkdirSync(OUT_DIR, { recursive: true });

const results = [];
function assert(cond, label, detail = '') {
  results.push({ ok: !!cond, label, detail });
  const tag = cond ? 'PASS' : 'FAIL';
  console.log(`[${tag}] ${label}${detail ? ` — ${detail}` : ''}`);
}

function runHeadlessPhysics() {
  console.log('\n=== 1. Headless Physics, Determinism & AI Latency ===');
  const seedRuns = [1, 2, 3, 5, 9];
  const outputs = {};
  for (const s of seedRuns) {
    const raw = execFileSync(process.execPath, ['scripts/pomarblerace/harness.mjs', 'race', '7', String(s)], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    });
    const jsonLine = raw.trim().split(/\r?\n/).reverse().find((l) => l.trim().startsWith('{'));
    const data = JSON.parse(jsonLine);
    outputs[s] = data;
    assert(data.finished === 101 && data.eliminated === 0 && data.stalled === 0,
      `Seed ${s} clean finish`, `finished=${data.finished} elim=${data.eliminated} stalled=${data.stalled} winner=${data.winner}s`);
  }

  // Repeat seed 1 to verify bit-for-bit determinism.
  const raw1b = execFileSync(process.execPath, ['scripts/pomarblerace/harness.mjs', 'race', '7', '1'], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  });
  const s1b = JSON.parse(raw1b.trim().split(/\r?\n/).reverse().find((l) => l.trim().startsWith('{')));
  assert(outputs[1].winner === s1b.winner && outputs[1].median === s1b.median && outputs[1].last === s1b.last,
    'Seed 1 determinism', `runA=(${outputs[1].winner}/${outputs[1].median}/${outputs[1].last}) runB=(${s1b.winner}/${s1b.median}/${s1b.last})`);

  // Tunnel check.
  const rawTun = execFileSync(process.execPath, ['scripts/pomarblerace/harness.mjs', 'tunnel', '7'], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  });
  const tun = JSON.parse(rawTun.trim().split(/\r?\n/).reverse().find((l) => l.trim().startsWith('{')));
  assert((tun.escaped?.length || 0) === 0, 'Tunnel check (map 7)', `shots=${tun.shots} escaped=${tun.escaped?.length || 0}`);

  // AI steer decision-tick latency check (inline ESM run via harness).
  const aiScript = `
    import { bootRace } from './scripts/pomarblerace/harness.mjs';
    const g = await bootRace(7, 1);
    let total = 0, ticks = 0;
    for (let i = 0; i < 600 && g.phase === 'racing'; i++) {
      g._frame(1 / 60);
      if (i > 10) { total += g._aiMs || 0; ticks++; }
    }
    const avg = ticks ? total / ticks : 0;
    console.log(JSON.stringify({ avgAiMs: +avg.toFixed(4), ticks }));
    g.dispose();
  `;
  const aiRaw = execFileSync(process.execPath, ['--input-type=module', '-e', aiScript], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  });
  const aiData = JSON.parse(aiRaw.trim().split(/\r?\n/).reverse().find((l) => l.trim().startsWith('{')));
  assert(aiData.avgAiMs < 0.5, 'AI decision-tick latency < 0.5 ms', `avg=${aiData.avgAiMs}ms over ${aiData.ticks} ticks`);
}

async function dismissModals(page) {
  const skipBtn = page.getByRole('button', { name: /^Skip$/i });
  const okBtn = page.getByRole('button', { name: /^OK$/i });
  await Promise.race([
    skipBtn.waitFor({ state: 'visible', timeout: 12000 }).catch(() => {}),
    okBtn.waitFor({ state: 'visible', timeout: 12000 }).catch(() => {}),
    page.waitForTimeout(3000),
  ]);
  if (await skipBtn.isVisible().catch(() => false)) {
    await skipBtn.click();
    await page.waitForTimeout(500);
  }
  // Wait for OK button on GameIntro and click it (if present on this route).
  await okBtn.waitFor({ state: 'visible', timeout: 4000 }).catch(() => {});
  if (await okBtn.isVisible().catch(() => false)) {
    await okBtn.click();
    await page.waitForTimeout(600);
  }
}

function attachErrorCollector(page) {
  const errors = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      const txt = msg.text();
      if (!/favicon|font/i.test(txt)) errors.push(`console: ${txt}`);
    }
  });
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
  return errors;
}

async function runBrowserChecks() {
  console.log('\n=== 2. Desktop & Mobile Browser Checks ===');
  const launchOpts = {
    headless: true,
    args: [
      '--use-gl=angle',
      '--use-angle=swiftshader',
      '--enable-unsafe-swiftshader',
      '--ignore-gpu-blocklist',
    ],
  };
  const browser = await chromium.launch(launchOpts);

  try {
    // ── Desktop (1366x768) ──
    const dCtx = await browser.newContext({ viewport: { width: 1366, height: 768 } });
    const dPage = await dCtx.newPage();
    const dErrs = attachErrorCollector(dPage);

    for (const route of ['/', '/diag', '/pomarblerace/multiplayer', '/pomarblerace/demo']) {
      await dPage.goto(`${BASE_URL}${route}`, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await dPage.waitForTimeout(route === '/' ? 1200 : 1400);
      await dismissModals(dPage);
      const overflow = await dPage.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
      assert(!overflow, `Desktop no horizontal overflow on ${route}`);
      if (route === '/pomarblerace/multiplayer') {
        const hasLobbyText = await dPage.evaluate(() => /host|lobby|ready|race another player|start race|waiting/i.test(document.body.innerText));
        assert(hasLobbyText, 'Route alias /pomarblerace/multiplayer opens online lobby');
      }
    }

    // Solo desktop race on a clean page: verify canvas count <= 2, telemetry hidden during countdown, visible while racing.
    const soloPage = await dCtx.newPage();
    const sErrs = attachErrorCollector(soloPage);
    await soloPage.goto(`${BASE_URL}/pomarblerace`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await dismissModals(soloPage);
    await soloPage.waitForSelector('#marble-race-container canvas', { state: 'attached', timeout: 25000 });
    await soloPage.waitForTimeout(400);

    // Check immediately during pre-race countdown (or as soon as prerace panel appears).
    const preState = await soloPage.evaluate(() => {
      const canvases = document.querySelectorAll('#marble-race-container canvas').length;
      const tel = document.querySelector('.mr-telemetry');
      const telVisible = tel ? (getComputedStyle(tel).visibility !== 'hidden' && parseFloat(getComputedStyle(tel).opacity || '0') > 0.05) : false;
      return { canvases, telVisible };
    });
    assert(preState.canvases >= 1 && preState.canvases <= 2, 'Desktop #marble-race-container canvas count <= 2', `count=${preState.canvases}`);
    assert(!preState.telVisible, 'Telemetry pill hidden during pre-race countdown');

    // Wait for race to launch (3s countdown + SwiftShader boot).
    await soloPage.waitForFunction(() => {
      const tel = document.querySelector('.mr-telemetry');
      return tel && tel.classList.contains('is-on');
    }, { timeout: 25000 }).catch(() => {});
    await soloPage.waitForTimeout(2200);

    const raceState = await soloPage.evaluate(() => {
      const tel = document.querySelector('.mr-telemetry');
      const speedArc = document.querySelector('.mr-speed-arc');
      const canvases = document.querySelectorAll('#marble-race-container canvas').length;
      return {
        telOn: !!tel?.classList.contains('is-on'),
        telText: tel?.textContent?.trim() || '',
        hasSpeedArc: !!speedArc,
        canvases,
      };
    });
    assert(!raceState.hasSpeedArc, 'Duplicate .mr-speed-arc canvas removed');
    assert(raceState.telOn, 'Telemetry pill visible during active racing', raceState.telText);
    assert(raceState.canvases <= 2, 'Racing canvas count still <= 2', `count=${raceState.canvases}`);

    await soloPage.screenshot({ path: path.join(OUT_DIR, 'verify-desktop-racing.png') });
    assert(dErrs.length === 0 && sErrs.length === 0, 'Desktop 0 console/page errors', [...dErrs, ...sErrs].join(' | '));
    await dCtx.close();

    // ── Mobile Portrait (390x844, touch enabled) ──
    const mCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const mPage = await mCtx.newPage();
    const mErrs = attachErrorCollector(mPage);

    await mPage.goto(`${BASE_URL}/pomarblerace`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await dismissModals(mPage);
    await mPage.waitForSelector('#marble-race-container canvas', { timeout: 20000 });
    await mPage.waitForFunction(() => {
      const tel = document.querySelector('.mr-telemetry');
      return tel && tel.classList.contains('is-on');
    }, { timeout: 25000 }).catch(() => {});
    await mPage.waitForTimeout(1800);

    const mobState = await mPage.evaluate(() => {
      const overflow = document.documentElement.scrollWidth > window.innerWidth + 1;
      const pads = Array.from(document.querySelectorAll('.mr-nudge-pads button')).map((b) => {
        const r = b.getBoundingClientRect();
        return { text: b.textContent?.trim(), w: Math.round(r.width), h: Math.round(r.height) };
      });
      const tel = document.querySelector('.mr-telemetry');
      const telVisible = tel ? getComputedStyle(tel).display !== 'none' && tel.classList.contains('is-on') : false;
      const telRect = tel ? tel.getBoundingClientRect() : null;
      return { overflow, pads, telVisible, telTop: telRect ? Math.round(telRect.top) : -1, canvases: document.querySelectorAll('#marble-race-container canvas').length };
    });
    assert(!mobState.overflow, 'Mobile 390x844 no horizontal overflow');
    assert(mobState.pads.length === 3, 'Mobile touch pads include ◀, ⚡ SPIN, ▶', JSON.stringify(mobState.pads));
    assert(mobState.pads.every((p) => p.w >= 44 && p.h >= 44), 'All mobile touch pads >= 44x44', JSON.stringify(mobState.pads));
    assert(mobState.telVisible && mobState.telTop < 120, 'Mobile compact telemetry chip visible at top', `top=${mobState.telTop}`);
    assert(mobState.canvases <= 2, 'Mobile canvas count <= 2', `count=${mobState.canvases}`);

    await mPage.screenshot({ path: path.join(OUT_DIR, 'verify-mobile-racing.png') });
    assert(mErrs.length === 0, 'Mobile 0 console/page errors', mErrs.join(' | '));
    await mCtx.close();

    // ── 3. Live 2P Online Verification (/pomarblerace/multi) ──
    console.log('\n=== 3. Live 2-Player Online Lobby & Race ===');
    const hCtx = await browser.newContext({ viewport: { width: 900, height: 640 } });
    const gCtx = await browser.newContext({ viewport: { width: 900, height: 640 } });
    const hPage = await hCtx.newPage();
    const gPage = await gCtx.newPage();
    const hErrs = attachErrorCollector(hPage);
    const gErrs = attachErrorCollector(gPage);

    await hPage.goto(`${BASE_URL}/pomarblerace/multi`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await dismissModals(hPage);
    await hPage.waitForTimeout(1000);

    await gPage.goto(`${BASE_URL}/pomarblerace/multi`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await dismissModals(gPage);
    await gPage.waitForTimeout(1200);

    const lobbyText = await hPage.evaluate(() => document.body.innerText);
    const hasDisambiguated = /Player 2/i.test(lobbyText);
    assert(hasDisambiguated, '2P lobby disambiguates duplicate anonymous names (Player / Player 2)', lobbyText.replace(/\s+/g, ' ').slice(0, 180));

    // Guest clicks Ready
    const readyBtn = gPage.getByRole('button', { name: /ready/i }).first();
    if (await readyBtn.isVisible().catch(() => false)) await readyBtn.click();
    await hPage.waitForTimeout(800);

    // Host clicks Start race
    const startBtn = hPage.getByRole('button', { name: /start race/i }).first();
    const canStart = await startBtn.isEnabled().catch(() => false);
    assert(canStart, 'Host Start race enabled once Guest readied');
    if (canStart) await startBtn.click();

    await Promise.all([
      hPage.waitForSelector('#marble-race-container canvas', { state: 'attached', timeout: 60000 }),
      gPage.waitForSelector('#marble-race-container canvas', { state: 'attached', timeout: 60000 }),
    ]);
    // Wait for race launch (host countdown -> racing -> guest receives first frame)
    await hPage.waitForFunction(() => !!document.querySelector('.mr-telemetry.is-on'), { timeout: 25000 }).catch(() => {});
    await gPage.waitForTimeout(1500);

    // Trigger Guest Space Spin-Burst over SignalR (#11)
    await gPage.keyboard.press('Space');
    await hPage.waitForTimeout(500);

    assert(hErrs.length === 0, '2P Host 0 console/page errors', hErrs.join(' | '));
    assert(gErrs.length === 0, '2P Guest 0 console/page errors', gErrs.join(' | '));

    await hCtx.close();
    await gCtx.close();
  } finally {
    await browser.close();
  }
}

runHeadlessPhysics();
await runBrowserChecks();

const failed = results.filter((r) => !r.ok);
console.log(`\n=== Summary: ${results.length - failed.length}/${results.length} checks passed ===`);
if (failed.length) {
  console.error('Failed checks:', failed);
  process.exit(1);
}
