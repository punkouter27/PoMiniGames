// PoZombie Slice 1 calibration preview renderer using real PlayCanvas 2.25.0 + Playwright.
// Serves src/PoMiniGames.Client/wwwroot locally and renders 4 verification PNGs into the output dir:
//   1. spawn-view.png        — First-person top-of-stairs view (yard.sog only)
//   2. yard-overview.png     — Elevated 3/4 view (yard.sog)
//   3. collision-overlay.png — Exact spawn view with yard-collision.glb overlaid semi-transparently
//   4. nav-overlay.png       — Top-down 2D map of yard-nav.json (heights, walkable mask, spawns, BFS paths)
//
// Usage:
//   node scripts/pozombie/render-preview.mjs [outDir]

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..', '..');
const wwwroot = path.join(repoRoot, 'src/PoMiniGames.Client/wwwroot');
const outDir = process.argv[2] ?? 'C:\\Users\\punko\\.gemini\\antigravity\\brain\\b0de1e0c-a68f-4c2e-85c8-620051f5ed02';
fs.mkdirSync(outDir, { recursive: true });

const MIME = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.sog': 'application/octet-stream',
    '.glb': 'model/gltf-binary',
    '.wasm': 'application/wasm',
    '.png': 'image/png',
};

const HARNESS_HTML = /* html */ `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  html, body, canvas { margin: 0; padding: 0; width: 1280px; height: 720px; overflow: hidden; background: #101820; }
</style>
</head>
<body>
<canvas id="c" width="1280" height="720"></canvas>
<script type="module">
import * as pc from '/lib/playcanvas/playcanvas.mjs';

const canvas = document.getElementById('c');
const nav = await (await fetch('/models/pozombie/yard-nav.json')).json();

const device = await pc.createGraphicsDevice(canvas, {
    deviceTypes: [pc.DEVICETYPE_WEBGPU, pc.DEVICETYPE_WEBGL2],
    antialias: true,
    alpha: false,
});
window.__pcBackend = device.deviceType;

const app = new pc.AppBase(canvas);
app.init({
    graphicsDevice: device,
    componentSystems: [
        pc.RenderComponentSystem,
        pc.CameraComponentSystem,
        pc.LightComponentSystem,
        pc.GSplatComponentSystem,
    ],
    resourceHandlers: [
        pc.TextureHandler,
        pc.ContainerHandler,
        pc.GSplatHandler,
    ],
});
app.setCanvasFillMode(pc.FILLMODE_NONE, 1280, 720);
app.setCanvasResolution(pc.RESOLUTION_FIXED, 1280, 720);
app.start();

// Camera
const cam = new pc.Entity('camera');
cam.addComponent('camera', {
    clearColor: new pc.Color(0.45, 0.65, 0.85),
    fov: 72,
    nearClip: 0.1,
    farClip: 500,
});
app.root.addChild(cam);

// Light for collision mesh overlay
const sun = new pc.Entity('sun');
sun.addComponent('light', { type: 'directional', color: new pc.Color(1, 1, 1), intensity: 1.4 });
sun.setEulerAngles(48, 35, 0);
app.root.addChild(sun);

const loadAsset = (name, type, url) => new Promise((resolve, reject) => {
    const asset = new pc.Asset(name, type, { url });
    asset.on('load', () => resolve(asset));
    asset.on('error', (err) => reject(new Error(type + ' load error: ' + err)));
    app.assets.add(asset);
    app.assets.load(asset);
});

const splatAsset = await loadAsset('yard', 'gsplat', '/models/pozombie/yard.sog');
const splatEntity = new pc.Entity('yard-splat');
splatEntity.addComponent('gsplat', { asset: splatAsset, unified: false });
// PlayCanvas gsplat stores Transform.PLY space; rotate 180 deg around Z to match Y-up game frame & yard-collision.glb.
splatEntity.setLocalEulerAngles(0, 0, 180);
app.root.addChild(splatEntity);

const glbAsset = await loadAsset('collision', 'container', '/models/pozombie/yard-collision.glb');
const colEntity = glbAsset.resource.instantiateRenderEntity();
colEntity.name = 'yard-collision';

const overlayMat = new pc.StandardMaterial();
overlayMat.emissive = new pc.Color(0.05, 0.95, 0.25);
overlayMat.diffuse = new pc.Color(0.05, 0.95, 0.25);
overlayMat.opacity = 0.28;
overlayMat.blendType = pc.BLEND_NORMAL;
overlayMat.cull = pc.CULLFACE_NONE;
overlayMat.depthWrite = false;
overlayMat.update();

const wireMat = new pc.StandardMaterial();
wireMat.emissive = new pc.Color(0.2, 1.0, 0.45);
wireMat.diffuse = new pc.Color(0.2, 1.0, 0.45);
wireMat.cull = pc.CULLFACE_NONE;
wireMat.update();

for (const rc of colEntity.findComponents('render')) {
    rc.renderStyle = pc.RENDERSTYLE_WIREFRAME;
    for (const mi of rc.meshInstances) {
        mi.material = wireMat;
    }
}
colEntity.enabled = false;
app.root.addChild(colEntity);

// Helper to wait N animation frames so gsplat worker/GPU sort settles completely.
const waitFrames = (n = 12) => new Promise((res) => {
    let left = n;
    const tick = () => { if (--left <= 0) res(); else requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
});

const sp = nav.spawn.player;
window.__setView = async ({ pos, target, euler, showCollision = false, solidOverlay = false, splatEuler = null }) => {
    if (splatEuler) splatEntity.setLocalEulerAngles(splatEuler[0], splatEuler[1], splatEuler[2]);
    colEntity.enabled = showCollision;
    if (showCollision) {
        for (const rc of colEntity.findComponents('render')) {
            rc.renderStyle = solidOverlay ? pc.RENDERSTYLE_SOLID : pc.RENDERSTYLE_WIREFRAME;
            for (const mi of rc.meshInstances) {
                mi.material = solidOverlay ? overlayMat : wireMat;
            }
        }
    }
    cam.setPosition(pos[0], pos[1], pos[2]);
    if (target) cam.lookAt(target[0], target[1], target[2]);
    else if (euler) cam.setEulerAngles(euler[0], euler[1], euler[2]);
    await waitFrames(18);
};

window.__nav = nav;
window.__ready = true;
</script>
</body>
</html>`;

// Lightweight static server for wwwroot + /__preview.html
const server = http.createServer((req, res) => {
    const urlPath = (req.url || '/').split('?')[0];
    if (urlPath === '/favicon.ico') {
        res.writeHead(204);
        res.end();
        return;
    }
    if (urlPath === '/__preview.html') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(HARNESS_HTML);
        return;
    }
    const safeRel = path.normalize(urlPath).replace(/^(\.\.[/\\])+/, '');
    const filePath = path.join(wwwroot, safeRel);
    if (!filePath.startsWith(wwwroot) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        res.writeHead(404);
        res.end('Not found');
        return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    fs.createReadStream(filePath).pipe(res);
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
const baseUrl = `http://127.0.0.1:${port}`;
console.log(`[render-preview] Serving wwwroot at ${baseUrl}`);

const consoleErrors = [];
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

try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    page.on('console', (msg) => {
        if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => consoleErrors.push(err.message));

    await page.goto(`${baseUrl}/__preview.html`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.__ready === true, { timeout: 60000 });

    const backend = await page.evaluate(() => window.__pcBackend);
    const nav = await page.evaluate(() => window.__nav);
    const sp = nav.spawn.player;
    console.log(`[render-preview] PlayCanvas backend: ${backend}`);

    const eye = [sp.x, sp.y + (sp.eyeHeight ?? 1.65), sp.z];
    // 1. Spawn view (matching yaw/pitch toward the forest)
    const yawRad = (sp.yawDeg ?? 8) * Math.PI / 180;
    const pitchRad = (sp.pitchDeg ?? -10) * Math.PI / 180;
    const lookTarget = [
        eye[0] - Math.sin(yawRad) * Math.cos(pitchRad) * 10,
        eye[1] + Math.sin(pitchRad) * 10,
        eye[2] - Math.cos(yawRad) * Math.cos(pitchRad) * 10,
    ];
    await page.evaluate((args) => window.__setView(args), { pos: eye, target: lookTarget, showCollision: false });
    await page.screenshot({ path: path.join(outDir, 'spawn-view.png') });
    console.log('[render-preview] Wrote spawn-view.png');

    // 2. Elevated 3/4 overview showing porch, stairs, yard, and forest
    await page.evaluate((args) => window.__setView(args), {
        pos: [-13, 8.5, -18],
        target: [0, -1.2, -5],
        showCollision: false,
    });
    await page.screenshot({ path: path.join(outDir, 'yard-overview.png') });
    console.log('[render-preview] Wrote yard-overview.png');

    // 3. Collision mesh overlay from spawn view (proves 3DGS <-> GLB alignment!)
    await page.evaluate((args) => window.__setView(args), {
        pos: eye,
        target: lookTarget,
        showCollision: true,
        solidOverlay: false,
    });
    await page.screenshot({ path: path.join(outDir, 'collision-overlay.png') });
    console.log('[render-preview] Wrote collision-overlay.png');

    // 4. Nav-grid top-down overlay (elevation + walkable mask + spawns + waypoints)
    const navPngBuf = await page.evaluate((navData) => {
        const { cols, rows, cell, origin, blocked, ground, spawn } = navData;
        const scale = 10;
        const c = document.createElement('canvas');
        c.width = cols * scale;
        c.height = rows * scale;
        const ctx = c.getContext('2d');
        ctx.fillStyle = '#0f1419';
        ctx.fillRect(0, 0, c.width, c.height);

        const bBytes = Uint8Array.from(atob(blocked), ch => ch.charCodeAt(0));
        const gRaw = Uint8Array.from(atob(ground), ch => ch.charCodeAt(0));
        const gCm = new Int16Array(gRaw.buffer);

        const isBlocked = (i) => ((bBytes[i >> 3] >> (i & 7)) & 1) === 1;
        const toPx = (wx, wz) => [((wx - origin[0]) / cell) * scale, ((wz - origin[1]) / cell) * scale];

        for (let r = 0; r < rows; r++) {
            for (let col = 0; col < cols; col++) {
                const i = r * cols + col;
                if (isBlocked(i)) continue;
                const y = gCm[i] / 100;
                // Color ramp from yard (-3.0m = dark green) -> top of stairs (0.0m = bright gold)
                const t = Math.max(0, Math.min(1, (y + 3.0) / 3.0));
                const R = Math.round(35 + t * 210);
                const G = Math.round(135 + t * 75);
                const B = Math.round(55 + (1 - t) * 40);
                ctx.fillStyle = `rgb(${R},${G},${B})`;
                ctx.fillRect(col * scale, r * scale, scale, scale);
            }
        }

        // Draw subtle grid lines every 5m
        ctx.strokeStyle = 'rgba(255,255,255,0.12)';
        ctx.lineWidth = 1;
        const step = Math.round(5 / cell) * scale;
        for (let x = 0; x <= c.width; x += step) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, c.height); ctx.stroke(); }
        for (let y = 0; y <= c.height; y += step) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(c.width, y); ctx.stroke(); }

        // Draw BFS shortest path from each forestSpawn to player spawn!
        const startC = Math.max(0, Math.min(cols - 1, Math.floor((spawn.player.x - origin[0]) / cell)));
        const startR = Math.max(0, Math.min(rows - 1, Math.floor((spawn.player.z - origin[1]) / cell)));
        const startIdx = startR * cols + startC;
        const parent = new Int32Array(cols * rows).fill(-1);
        const q = [startIdx];
        parent[startIdx] = startIdx;
        const dirs = [[1,0],[-1,0],[0,1],[0,-1]];
        let qh = 0;
        while (qh < q.length) {
            const cur = q[qh++];
            const cr = Math.floor(cur / cols), cc = cur % cols;
            const cy = gCm[cur] / 100;
            for (const [dc, dr] of dirs) {
                const nc = cc + dc, nr = cr + dr;
                if (nc < 0 || nc >= cols || nr < 0 || nr >= rows) continue;
                const ni = nr * cols + nc;
                if (parent[ni] >= 0 || isBlocked(ni)) continue;
                if (Math.abs((gCm[ni] / 100) - cy) > 0.46) continue;
                parent[ni] = cur;
                q.push(ni);
            }
        }

        ctx.strokeStyle = 'rgba(255, 80, 80, 0.85)';
        ctx.lineWidth = 2.5;
        for (const fs of spawn.forestSpawns) {
            let cur = Math.floor((fs.z - origin[1]) / cell) * cols + Math.floor((fs.x - origin[0]) / cell);
            if (parent[cur] < 0) continue;
            ctx.beginPath();
            let first = true;
            for (let guard = 0; guard < 1000 && cur !== startIdx; guard++) {
                const cr = Math.floor(cur / cols), cc = cur % cols;
                const px = (cc + 0.5) * scale, py = (cr + 0.5) * scale;
                if (first) { ctx.moveTo(px, py); first = false; } else ctx.lineTo(px, py);
                cur = parent[cur];
            }
            ctx.stroke();
        }

        // Yard waypoints (cyan)
        for (const wp of spawn.yardWaypoints) {
            const [x, y] = toPx(wp.x, wp.z);
            ctx.fillStyle = '#00e5ff';
            ctx.beginPath(); ctx.arc(x, y, 7, 0, Math.PI * 2); ctx.fill();
            ctx.strokeStyle = '#003040'; ctx.lineWidth = 2; ctx.stroke();
        }

        // Forest spawns (red)
        ctx.font = 'bold 13px sans-serif';
        spawn.forestSpawns.forEach((fs, idx) => {
            const [x, y] = toPx(fs.x, fs.z);
            ctx.fillStyle = '#ff3b30';
            ctx.beginPath(); ctx.arc(x, y, 9, 0, Math.PI * 2); ctx.fill();
            ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; ctx.stroke();
            ctx.fillStyle = '#fff'; ctx.fillText(`F${idx + 1} (${fs.distM}m)`, x + 12, y + 5);
        });

        // Player spawn (gold star/circle + facing arrow)
        const [px, py] = toPx(spawn.player.x, spawn.player.z);
        const yaw = (spawn.player.yawDeg ?? 8) * Math.PI / 180;
        ctx.strokeStyle = '#ffe033'; ctx.lineWidth = 4;
        ctx.beginPath(); ctx.moveTo(px, py); ctx.lineTo(px - Math.sin(yaw) * 32, py - Math.cos(yaw) * 32); ctx.stroke();
        ctx.fillStyle = '#ffe033';
        ctx.beginPath(); ctx.arc(px, py, 11, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = '#222'; ctx.lineWidth = 2; ctx.stroke();
        ctx.fillStyle = '#ffe033'; ctx.fillText('SPAWN (Stair Top)', px + 14, py + 5);

        // Legend
        ctx.fillStyle = 'rgba(0,0,0,0.65)';
        ctx.fillRect(10, 10, 310, 86);
        ctx.fillStyle = '#fff';
        ctx.font = 'bold 14px sans-serif';
        ctx.fillText('PoZombie Nav Grid (0.5 m cells, -Z = Forest)', 20, 32);
        ctx.font = '12px sans-serif';
        ctx.fillStyle = '#ffe033'; ctx.fillText('● Player Spawn (top of stairs, y=0.0m)', 20, 52);
        ctx.fillStyle = '#ff6b6b'; ctx.fillText('● Forest Spawns + BFS stair routes', 20, 70);
        ctx.fillStyle = '#00e5ff'; ctx.fillText('● Yard Waypoints (kiting & drops)', 20, 88);

        return c.toDataURL('image/png').split(',')[1];
    }, nav);
    fs.writeFileSync(path.join(outDir, 'nav-overlay.png'), Buffer.from(navPngBuf, 'base64'));
    console.log('[render-preview] Wrote nav-overlay.png');

    console.log(`[render-preview] Console errors: ${consoleErrors.length}`);
    for (const e of consoleErrors) console.error('  [browser]', e);
} finally {
    await browser.close();
    server.close();
}
