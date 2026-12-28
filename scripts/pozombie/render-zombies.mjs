// Renders both a close-up lineup and a top-of-stairs forest-blend gameplay shot of the
// weathered Blender 5.3 zombie GLBs using the exact same scene-matched autumn light rig
// and grounded contact/directional shadows as the live game.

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
};

const HTML = /* html */ `<!doctype html>
<html>
<head><meta charset="utf-8" /><style>html,body,canvas{margin:0;padding:0;width:1280px;height:720px;overflow:hidden;background:#101820;}</style></head>
<body>
<canvas id="c" width="1280" height="720"></canvas>
<script type="module">
import * as pc from '/lib/playcanvas/playcanvas.mjs';
const canvas = document.getElementById('c');
const nav = await (await fetch('/models/pozombie/yard-nav.json')).json();

const device = await pc.createGraphicsDevice(canvas, {
    deviceTypes: [pc.DEVICETYPE_WEBGPU, pc.DEVICETYPE_WEBGL2],
    antialias: true,
});
const app = new pc.AppBase(canvas);
app.init({
    graphicsDevice: device,
    componentSystems: [pc.RenderComponentSystem, pc.CameraComponentSystem, pc.LightComponentSystem, pc.GSplatComponentSystem],
    resourceHandlers: [pc.TextureHandler, pc.ContainerHandler, pc.GSplatHandler],
});
app.setCanvasFillMode(pc.FILLMODE_NONE, 1280, 720);
app.setCanvasResolution(pc.RESOLUTION_FIXED, 1280, 720);
app.scene.ambientLight = new pc.Color(0.38, 0.39, 0.42);
app.start();

// Exact same autumn light rig as scene.js
const sun = new pc.Entity('sun');
sun.addComponent('light', { type: 'directional', color: new pc.Color(1.0, 0.90, 0.76), intensity: 2.15 });
sun.setEulerAngles(32, 38, 0);
app.root.addChild(sun);

const skyFill = new pc.Entity('sky-fill');
skyFill.addComponent('light', { type: 'directional', color: new pc.Color(0.58, 0.74, 0.95), intensity: 0.85 });
skyFill.setEulerAngles(55, -135, 0);
app.root.addChild(skyFill);

const groundBounce = new pc.Entity('ground-bounce');
groundBounce.addComponent('light', { type: 'directional', color: new pc.Color(0.50, 0.39, 0.27), intensity: 0.55 });
groundBounce.setEulerAngles(-60, 15, 0);
app.root.addChild(groundBounce);

const rimLight = new pc.Entity('rim-light');
rimLight.addComponent('light', { type: 'directional', color: new pc.Color(0.96, 0.80, 0.56), intensity: 0.72 });
rimLight.setEulerAngles(24, -145, 0);
app.root.addChild(rimLight);

const cam = new pc.Entity('cam');
cam.addComponent('camera', { fov: 56, nearClip: 0.1, farClip: 300, clearColor: new pc.Color(0.35, 0.52, 0.72) });
app.root.addChild(cam);

const makeShadowMat = (opacity) => {
    const c = document.createElement('canvas');
    c.width = 64; c.height = 64;
    const ctx = c.getContext('2d');
    const grad = ctx.createRadialGradient(32, 32, 4, 32, 32, 30);
    grad.addColorStop(0.0, 'rgba(14, 11, 8, 0.72)');
    grad.addColorStop(0.55, 'rgba(16, 13, 9, 0.36)');
    grad.addColorStop(1.0, 'rgba(16, 13, 9, 0.0)');
    ctx.fillStyle = grad; ctx.fillRect(0, 0, 64, 64);
    const tex = new pc.Texture(device, { width: 64, height: 64, format: pc.PIXELFORMAT_RGBA8, mipmaps: true });
    tex.setSource(c);
    tex.addressU = pc.ADDRESS_CLAMP_TO_EDGE;
    tex.addressV = pc.ADDRESS_CLAMP_TO_EDGE;
    const m = new pc.StandardMaterial();
    m.useLighting = false;
    m.emissive = new pc.Color(0.02, 0.015, 0.012);
    m.opacityMap = tex;
    m.opacityMapChannel = 'a';
    m.opacity = opacity;
    m.blendType = pc.BLEND_NORMAL;
    m.depthWrite = false;
    m.cull = pc.CULLFACE_NONE;
    m.update();
    return m;
};
const aoMat = makeShadowMat(0.75);
const castMat = makeShadowMat(0.45);

const addGroundedZombie = (asset, x, y, z, yaw, scale) => {
    const root = new pc.Entity();
    root.setPosition(x, y, z);
    const model = asset.resource.instantiateRenderEntity();
    model.setLocalEulerAngles(0, yaw, 0);
    root.addChild(model);

    const ao = new pc.Entity();
    ao.addComponent('render', { type: 'plane', material: aoMat });
    ao.setLocalPosition(0, 0.08, 0);
    ao.setLocalScale(1.25 * scale, 1, 1.15 * scale);
    root.addChild(ao);

    const cast = new pc.Entity();
    cast.addComponent('render', { type: 'plane', material: castMat });
    cast.setLocalPosition(-0.95 * scale, 0.065, 0.28 * scale);
    cast.setLocalEulerAngles(0, -16, 0);
    cast.setLocalScale(2.7 * scale, 1, 0.92 * scale);
    root.addChild(cast);

    app.root.addChild(root);
    return root;
};

const load = (name, type, url) => new Promise((res, rej) => {
    const a = new pc.Asset(name, type, { url });
    a.on('load', () => res(a));
    a.on('error', (e) => rej(new Error(url + ': ' + e)));
    app.assets.add(a);
    app.assets.load(a);
});

const [splatAsset, shambler, runner, brute] = await Promise.all([
    load('yard', 'gsplat', '/models/pozombie/yard.sog'),
    load('shambler', 'container', '/models/pozombie/zombie-shambler.glb'),
    load('runner', 'container', '/models/pozombie/zombie-runner.glb'),
    load('brute', 'container', '/models/pozombie/zombie-brute.glb'),
]);

const splat = new pc.Entity('yard-splat');
splat.addComponent('gsplat', { asset: splatAsset, unified: false });
splat.setLocalEulerAngles(0, 0, 180);
app.root.addChild(splat);

const groundY = -2.85;
const lineup = [
    addGroundedZombie(shambler, -1.55, groundY, -9.5, 14, 1.0),
    addGroundedZombie(runner, 0.0, groundY, -9.15, -4, 0.96),
    addGroundedZombie(brute, 1.75, groundY, -9.6, -16, 1.24),
];

const waitFrames = (n = 20) => new Promise((res) => {
    let left = n;
    const t = () => (--left <= 0 ? res() : requestAnimationFrame(t));
    requestAnimationFrame(t);
});

cam.setPosition(0.1, groundY + 1.55, -5.2);
cam.lookAt(0.05, groundY + 1.15, -9.5);
await waitFrames(24);

window.__switchForestView = async () => {
    // Reposition into realistic staggered forest horde advancing toward top of stairs!
    for (const z of lineup) z.destroy();
    addGroundedZombie(runner, -1.8, -2.85, -10.5, 16, 0.96);
    addGroundedZombie(shambler, 0.6, -2.85, -13.2, -8, 1.0);
    addGroundedZombie(brute, -2.9, -2.85, -16.8, 14, 1.24);
    addGroundedZombie(shambler, 3.2, -2.85, -15.4, -22, 1.0);
    addGroundedZombie(runner, -0.4, -2.85, -18.5, 5, 0.96);

    const sp = nav.spawn.player;
    const eye = [sp.x, sp.y + (sp.eyeHeight ?? 1.65), sp.z];
    const yawRad = (sp.yawDeg ?? 8) * Math.PI / 180;
    const pitchRad = (sp.pitchDeg ?? -10) * Math.PI / 180;
    cam.camera.fov = 72;
    cam.setPosition(eye[0], eye[1], eye[2]);
    cam.lookAt(
        eye[0] - Math.sin(yawRad) * Math.cos(pitchRad) * 10,
        eye[1] + Math.sin(pitchRad) * 10,
        eye[2] - Math.cos(yawRad) * Math.cos(pitchRad) * 10,
    );
    await waitFrames(24);
};

window.__ready = true;
</script>
</body>
</html>`;

const server = http.createServer((req, res) => {
    const urlPath = (req.url || '/').split('?')[0];
    if (urlPath === '/favicon.ico') { res.writeHead(204); res.end(); return; }
    if (urlPath === '/__lineup.html') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(HTML); return; }
    const filePath = path.join(wwwroot, path.normalize(urlPath).replace(/^(\.\.[/\\])+/, ''));
    if (!filePath.startsWith(wwwroot) || !fs.existsSync(filePath)) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream' });
    fs.createReadStream(filePath).pipe(res);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;

const errors = [];
const browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--enable-webgl', '--ignore-gpu-blocklist'],
});
try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(`http://127.0.0.1:${port}/__lineup.html`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.__ready === true, { timeout: 60000 });
    await page.screenshot({ path: path.join(outDir, 'zombie-lineup.png') });
    console.log(`[render-zombies] Wrote zombie-lineup.png`);
    await page.evaluate(() => window.__switchForestView());
    await page.screenshot({ path: path.join(outDir, 'zombie-forest-blend.png') });
    console.log(`[render-zombies] Wrote zombie-forest-blend.png (errors=${errors.length})`);
    for (const e of errors) console.error(' ', e);
} finally {
    await browser.close();
    server.close();
}
