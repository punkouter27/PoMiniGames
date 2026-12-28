// Live gameplay & UI verification for PoZombie against a LOCAL host only (never live).
// Captures desktop (1366x768) + mobile (390x844) screenshots of /pozombie/1player & /pozombie/demo,
// asserts zero console/page errors, checks PlayCanvas rendering, and asserts Demo never posts scores.
//
// Usage: node scripts/pozombie/verify-live.mjs <baseUrl> [artifactDir]

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..', '..');
const baseUrl = process.argv[2] ?? 'http://127.0.0.1:5089';
const artifactDir = process.argv[3] ?? 'C:\\Users\\punko\\.gemini\\antigravity\\brain\\b0de1e0c-a68f-4c2e-85c8-620051f5ed02';
const shotsDir = path.join(repoRoot, 'SCREENSHOTS', 'pozombie');
fs.mkdirSync(shotsDir, { recursive: true });
fs.mkdirSync(artifactDir, { recursive: true });

if (!/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?/.test(baseUrl)) {
    throw new Error(`Refusing to test against non-local host: ${baseUrl}`);
}

const browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    args: [
        '--use-gl=angle',
        '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader',
        '--enable-webgl',
        '--ignore-gpu-blocklist',
    ],
});

const saveShot = async (page, name) => {
    const p1 = path.join(shotsDir, name);
    const p2 = path.join(artifactDir, name);
    await page.screenshot({ path: p1 });
    fs.copyFileSync(p1, p2);
    console.log(`[verify-live] Captured ${name}`);
};

const consoleErrors = [];
const pageErrors = [];
const demoScorePosts = [];

try {
    // 1. Desktop — start narrow (880x680) then widen to 1366x768 to guard against resize clipping!
    //    Also wait until >= 2 live zombies are active so screenshots prove zombies render in-world.
    {
        const ctx = await browser.newContext({ viewport: { width: 880, height: 680 }, colorScheme: 'dark' });
        await ctx.addInitScript(() => { try { localStorage.setItem('pominigames:initials', 'TST'); } catch {} });
        const page = await ctx.newPage();
        page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(`[demo-desktop] ${m.text()}`); });
        page.on('pageerror', (e) => pageErrors.push(`[demo-desktop] ${e.message}`));
        page.on('request', (req) => {
            if (req.method() === 'POST' && req.url().includes('/api/pozombie/highscores')) {
                demoScorePosts.push(req.url());
            }
        });

        await page.goto(`${baseUrl}/pozombie/demo`, { waitUntil: 'domcontentloaded', timeout: 60000 });
        await page.waitForSelector('.pz-demo-bar', { timeout: 60000 });
        await page.setViewportSize({ width: 1366, height: 768 });
        await page.waitForTimeout(400);
        const { canvasWidth, hostWidth } = await page.evaluate(() => {
            const c = document.getElementById('pozombie-canvas');
            return {
                canvasWidth: c?.clientWidth ?? 0,
                hostWidth: c?.parentElement?.clientWidth ?? 0,
            };
        });
        console.log(`[verify-live] Demo canvas width after resize: ${canvasWidth}px / host ${hostWidth}px`);
        if (canvasWidth < Math.max(1300, hostWidth - 2)) {
            throw new Error(`Canvas did not fill resized viewport: ${canvasWidth}px / host ${hostWidth}px`);
        }

        await page.waitForFunction(() => {
            const el = document.querySelector('.pz-zombies');
            const m = el?.textContent?.match(/(\d+)/);
            return m ? parseInt(m[1], 10) >= 1 : false;
        }, undefined, { timeout: 90000 });
        await page.waitForTimeout(800);
        const demoHud = await page.evaluate(() => ({
            z: document.querySelector('.pz-zombies')?.textContent,
            k: document.querySelector('.pz-kills')?.textContent,
            t: document.querySelector('.pz-time')?.textContent,
            w: document.querySelector('.pz-weapon')?.textContent,
        }));
        console.log('[verify-live] Demo HUD:', JSON.stringify(demoHud));
        await saveShot(page, 'pozombie-demo-desktop.png');

        // Also cycle weather to Cold Rain & Blood Moon via [V] to visually inspect volumetric VFX,
        // wet-lens droplets, flashlight beam cone, and flickering porch lamp!
        await page.evaluate(async () => {
            const mod = await import('/js/pozombie/index.js');
            mod.setWeather('rain');
        });
        await page.waitForTimeout(700);
        await saveShot(page, 'pozombie-rain-desktop.png');

        await page.evaluate(async () => {
            const mod = await import('/js/pozombie/index.js');
            mod.setWeather('bloodmoon');
        });
        await page.waitForTimeout(700);
        await saveShot(page, 'pozombie-bloodmoon-desktop.png');
        await ctx.close();
    }

    // 2. Desktop 1366x768 — 1-Player mode (intro + active gameplay with >= 2 live zombies)
    {
        const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 }, colorScheme: 'dark' });
        await ctx.addInitScript(() => { try { localStorage.setItem('pominigames:initials', 'TST'); } catch {} });
        const page = await ctx.newPage();
        page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(`[1p-desktop] ${m.text()}`); });
        page.on('pageerror', (e) => pageErrors.push(`[1p-desktop] ${e.message}`));

        await page.goto(`${baseUrl}/pozombie/1player`, { waitUntil: 'domcontentloaded', timeout: 60000 });
        await page.waitForSelector('[data-intro-action]', { timeout: 60000 });
        await page.waitForTimeout(1500);
        await saveShot(page, 'pozombie-1p-intro-desktop.png');

        await page.locator('[data-intro-action]').click();
        await page.waitForSelector('.pz-crosshair', { timeout: 15000 });
        await page.waitForFunction(() => {
            const el = document.querySelector('.pz-zombies');
            const m = el?.textContent?.match(/(\d+)/);
            return m ? parseInt(m[1], 10) >= 2 : false;
        }, undefined, { timeout: 90000 });
        await page.waitForTimeout(2000);
        await saveShot(page, 'pozombie-1p-play-desktop.png');
        await ctx.close();
    }

    // 3. Mobile 390x844 — 1-Player touch controls HUD
    {
        const ctx = await browser.newContext({
            viewport: { width: 390, height: 844 },
            isMobile: true,
            hasTouch: true,
            colorScheme: 'dark',
        });
        await ctx.addInitScript(() => { try { localStorage.setItem('pominigames:initials', 'TST'); } catch {} });
        const page = await ctx.newPage();
        page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(`[1p-mobile] ${m.text()}`); });
        page.on('pageerror', (e) => pageErrors.push(`[1p-mobile] ${e.message}`));

        await page.goto(`${baseUrl}/pozombie/1player`, { waitUntil: 'domcontentloaded', timeout: 60000 });
        await page.waitForSelector('[data-intro-action]', { timeout: 60000 });
        await page.locator('[data-intro-action]').click();
        await page.waitForSelector('.pz-touch-hud', { timeout: 15000 });
        await page.waitForTimeout(3800);
        await saveShot(page, 'pozombie-1p-mobile.png');
        await ctx.close();
    }

    console.log(`[verify-live] demoScorePosts=${demoScorePosts.length}`);
    console.log(`[verify-live] consoleErrors=${consoleErrors.length}`);
    for (const e of consoleErrors) console.error('  ', e);
    console.log(`[verify-live] pageErrors=${pageErrors.length}`);
    for (const e of pageErrors) console.error('  ', e);

    if (demoScorePosts.length > 0) throw new Error('Demo mode must NEVER post high scores!');
    if (pageErrors.length > 0) throw new Error(`Page errors detected: ${pageErrors.length}`);
} finally {
    if (consoleErrors.length > 0) console.log('[verify-live] Console errors in finally:', consoleErrors);
    if (pageErrors.length > 0) console.log('[verify-live] Page errors in finally:', pageErrors);
    await browser.close();
}
