// Multi-angle visual critique renderer for the photorealistic Blender 5.3 PoZombie GLBs
// using the EXACT same 3DGS-safe PlayCanvas layer pipeline, autumn forest EnvLighting atlas,
// lighting rig, and grounded directional shadows as scene.js.
//
// Outputs:
//   zombie-closeup.png       (~1.9m head/shoulders portrait of all 3 archetypes)
//   zombie-lineup.png        (~4.5m full-body lineup in the real 3DGS yard)
//   zombie-forest-blend.png  (top-of-stairs gameplay distance view)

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
import { createRagdollState, stepRagdoll } from '/js/pozombie/ragdoll.js';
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

// Exact 3DGS-safe layer pipeline matching scene.js
const worldLayer = app.scene.layers.getLayerByName('World');
const entitiesLayer = new pc.Layer({ name: 'Entities' });
const worldOpaqueIdx = app.scene.layers.getOpaqueIndex(worldLayer);
app.scene.layers.insertOpaque(entitiesLayer, worldOpaqueIdx + 1);
const worldTransIdx = app.scene.layers.getTransparentIndex(worldLayer);
app.scene.layers.insertTransparent(entitiesLayer, worldTransIdx + 1);

// Exact same autumn forest IBL envAtlas as scene.js
const envCanvas = document.createElement('canvas');
envCanvas.width = 256; envCanvas.height = 128;
const ectx = envCanvas.getContext('2d');
const grad = ectx.createLinearGradient(0, 0, 0, 128);
grad.addColorStop(0.0, '#6a96c4');
grad.addColorStop(0.32, '#9eb5c8');
grad.addColorStop(0.47, '#6f6659');
grad.addColorStop(0.55, '#473c30');
grad.addColorStop(1.0, '#2c241c');
ectx.fillStyle = grad; ectx.fillRect(0, 0, 256, 128);
const sunGrad = ectx.createRadialGradient(188, 36, 2, 188, 36, 42);
sunGrad.addColorStop(0.0, 'rgba(255, 240, 206, 0.95)');
sunGrad.addColorStop(0.35, 'rgba(255, 214, 158, 0.38)');
sunGrad.addColorStop(1.0, 'rgba(255, 200, 140, 0.0)');
ectx.fillStyle = sunGrad; ectx.fillRect(0, 0, 256, 128);
const envTex = new pc.Texture(device, {
    width: 256, height: 128, format: pc.PIXELFORMAT_RGBA8,
    projection: pc.TEXTUREPROJECTION_EQUIRECT,
    addressU: pc.ADDRESS_REPEAT, addressV: pc.ADDRESS_CLAMP_TO_EDGE, mipmaps: false,
});
envTex.setSource(envCanvas);
if (pc.EnvLighting?.generateAtlas) {
    app.scene.envAtlas = pc.EnvLighting.generateAtlas(envTex, { size: 256, numReflectionSamples: 256 });
    app.scene.skyboxIntensity = 0.85;
}

app.scene.ambientLight = new pc.Color(0.16, 0.16, 0.18);
app.start();

const sun = new pc.Entity('sun');
sun.addComponent('light', { type: 'directional', color: new pc.Color(1.0, 0.90, 0.76), intensity: 1.75, layers: [entitiesLayer.id] });
sun.setEulerAngles(32, 38, 0);
app.root.addChild(sun);

const skyFill = new pc.Entity('sky-fill');
skyFill.addComponent('light', { type: 'directional', color: new pc.Color(0.60, 0.76, 0.96), intensity: 0.45, layers: [entitiesLayer.id] });
skyFill.setEulerAngles(55, -135, 0);
app.root.addChild(skyFill);

const groundBounce = new pc.Entity('ground-bounce');
groundBounce.addComponent('light', { type: 'directional', color: new pc.Color(0.50, 0.39, 0.27), intensity: 0.35, layers: [entitiesLayer.id] });
groundBounce.setEulerAngles(-60, 15, 0);
app.root.addChild(groundBounce);

const rimLight = new pc.Entity('rim-light');
rimLight.addComponent('light', { type: 'directional', color: new pc.Color(0.96, 0.80, 0.56), intensity: 0.55, layers: [entitiesLayer.id] });
rimLight.setEulerAngles(24, -145, 0);
app.root.addChild(rimLight);

const cam = new pc.Entity('cam');
cam.addComponent('camera', {
    fov: 50, nearClip: 0.1, farClip: 300,
    clearColor: new pc.Color(0.35, 0.52, 0.72),
    layers: [worldLayer.id, entitiesLayer.id],
});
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
    m.useSkybox = false;
    m.useFog = false;
    m.diffuse = new pc.Color(0, 0, 0);
    m.emissive = new pc.Color(0.01, 0.008, 0.006);
    m.metalness = 0;
    m.roughness = 1;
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
    for (const rc of model.findComponents('render')) rc.layers = [entitiesLayer.id];
    model.setLocalEulerAngles(0, yaw, 0);
    root.addChild(model);

    // Log missing animation pivots so we verify hierarchy integrity immediately
    const missing = ['torso', 'head', 'armL', 'armR', 'legL', 'legR'].filter((n) => !model.findByName(n));
    if (missing.length > 0) console.error('MISSING PIVOTS:', missing.join(','));

    const ao = new pc.Entity();
    ao.addComponent('render', { type: 'plane', material: aoMat, layers: [entitiesLayer.id] });
    ao.setLocalPosition(0, 0.06, 0);
    ao.setLocalScale(1.15 * scale, 1, 1.05 * scale);
    root.addChild(ao);

    const cast = new pc.Entity();
    cast.addComponent('render', { type: 'plane', material: castMat, layers: [entitiesLayer.id] });
    cast.setLocalPosition(-0.88 * scale, 0.05, 0.25 * scale);
    cast.setLocalEulerAngles(0, -16, 0);
    cast.setLocalScale(2.5 * scale, 1, 0.85 * scale);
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

const [splatAsset, shambler, runner, brute, pistolAsset, knifeAsset] = await Promise.all([
    load('yard', 'gsplat', '/models/pozombie/yard.sog'),
    load('shambler', 'container', '/models/pozombie/zombie-shambler.glb'),
    load('runner', 'container', '/models/pozombie/zombie-runner.glb'),
    load('brute', 'container', '/models/pozombie/zombie-brute.glb'),
    load('pistol', 'container', '/models/pozombie/weapon-pistol.glb'),
    load('knife', 'container', '/models/pozombie/weapon-knife.glb'),
]);

const splat = new pc.Entity('yard-splat');
splat.addComponent('gsplat', { asset: splatAsset, unified: false });
splat.setLocalEulerAngles(0, 0, 180);
app.root.addChild(splat);

const groundY = -2.85;
const lineup = [
    addGroundedZombie(shambler, -1.05, groundY, -9.2, 18, 1.0),
    addGroundedZombie(runner, 0.0, groundY, -8.95, -6, 0.96),
    addGroundedZombie(brute, 1.15, groundY, -9.3, -20, 1.24),
];

const waitFrames = (n = 20) => new Promise((res) => {
    let left = n;
    const t = () => (--left <= 0 ? res() : requestAnimationFrame(t));
    requestAnimationFrame(t);
});

// 1. Tight head & shoulders closeup portrait (~2.2m away)
cam.camera.fov = 38;
cam.setPosition(0.05, groundY + 1.56, -6.3);
cam.lookAt(0.05, groundY + 1.46, -9.15);
await waitFrames(24);

window.__switchLineup = async () => {
    cam.camera.fov = 52;
    cam.setPosition(0.05, groundY + 1.38, -4.7);
    cam.lookAt(0.05, groundY + 1.02, -9.2);
    await waitFrames(18);
};

const forestZombies = [];
window.__switchForestView = async () => {
    for (const z of lineup) z.destroy();
    forestZombies.push(
        addGroundedZombie(runner, -1.8, -2.85, -10.5, 16, 0.96),
        addGroundedZombie(shambler, 0.6, -2.85, -13.2, -8, 1.0),
        addGroundedZombie(brute, -2.9, -2.85, -16.8, 14, 1.24),
        addGroundedZombie(shambler, 3.2, -2.85, -15.4, -22, 1.0),
        addGroundedZombie(runner, -0.4, -2.85, -18.5, 5, 0.96),
    );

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
    await waitFrames(18);
};

window.__switchWeaponsView = async () => {
    for (const z of forestZombies) z.destroy();
    splat.enabled = false;
    cam.camera.clearColor = new pc.Color(0.16, 0.19, 0.23);
    const pEnt = pistolAsset.resource.instantiateRenderEntity();
    for (const rc of pEnt.findComponents('render')) rc.layers = [entitiesLayer.id];
    pEnt.setPosition(-0.22, -2.0, -0.35);
    pEnt.setLocalEulerAngles(8, 62, 0);
    app.root.addChild(pEnt);

    const kEnt = knifeAsset.resource.instantiateRenderEntity();
    for (const rc of kEnt.findComponents('render')) rc.layers = [entitiesLayer.id];
    kEnt.setPosition(0.24, -2.0, -0.32);
    kEnt.setLocalEulerAngles(-6, -55, 18);
    app.root.addChild(kEnt);

    cam.camera.fov = 38;
    cam.setPosition(0.0, -1.94, 0.48);
    cam.lookAt(0.0, -2.0, -0.35);
    await waitFrames(16);
};

window.__switchRagdollView = async () => {
    splat.enabled = true;
    cam.camera.clearColor = new pc.Color(0.35, 0.52, 0.72);
    const applyPose = (asset, x, y, z, yaw, scale, fallDir, isHead, seed) => {
        let s = seed;
        const rng = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
        const fake = { x, y, z, yawDeg: yaw, arch: { scale } };
        const r = createRagdollState(fake, { dir: fallDir, isHeadshot: isHead }, rng);
        fake.ragdoll = r;
        for (let i = 0; i < 65; i++) stepRagdoll(fake, 0.03, null);

        const root = new pc.Entity();
        root.setPosition(fake.x, fake.y, fake.z);
        const model = asset.resource.instantiateRenderEntity();
        for (const rc of model.findComponents('render')) rc.layers = [entitiesLayer.id];
        model.setLocalPosition(0, r.lieLift, 0);
        model.setLocalEulerAngles(r.pitchDeg, fake.yawDeg, r.rollDeg);
        const setJ = (name, j) => {
            const e = model.findByName(name);
            if (!e) return;
            const b = e.getLocalEulerAngles();
            e.setLocalEulerAngles(b.x + j.x, b.y + j.y, b.z + j.z);
        };
        setJ('torso', r.joints.torso);
        setJ('head', r.joints.head);
        setJ('armL', r.joints.armL);
        setJ('armR', r.joints.armR);
        setJ('legL', r.joints.legL);
        setJ('legR', r.joints.legR);
        root.addChild(model);

        const sh = new pc.Entity();
        sh.addComponent('render', { type: 'plane', material: aoMat, layers: [entitiesLayer.id] });
        sh.setLocalPosition(r.bodyX - fake.x, 0.05, r.bodyZ - fake.z);
        sh.setLocalEulerAngles(0, fake.yawDeg, 0);
        sh.setLocalScale(1.15 * scale, 1, 2.2 * scale);
        root.addChild(sh);
        app.root.addChild(root);
    };

    // Hide weapon entities quickly by moving camera back onto fallen corpses + walking zombie!
    applyPose(shambler, -0.85, groundY, -9.2, 22, 1.0, { x: 0.2, y: 0, z: -1 }, true, 12);
    applyPose(runner, 0.55, groundY, -8.8, -48, 0.96, { x: -0.3, y: 0, z: -1 }, false, 44);
    applyPose(brute, 0.2, groundY, -10.8, 130, 1.24, { x: 0.1, y: 0, z: -1 }, true, 88);
    addGroundedZombie(shambler, -0.2, groundY, -11.4, 8, 1.0);

    cam.camera.fov = 52;
    cam.setPosition(0.1, groundY + 2.35, -5.8);
    cam.lookAt(0.0, groundY + 0.15, -9.8);
    await waitFrames(18);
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
    await page.waitForFunction(() => window.__ready === true, undefined, { timeout: 90000 });
    await page.screenshot({ path: path.join(outDir, 'zombie-closeup.png') });
    console.log('[render-zombies] Wrote zombie-closeup.png');
    await page.evaluate(() => window.__switchLineup());
    await page.screenshot({ path: path.join(outDir, 'zombie-lineup.png') });
    console.log('[render-zombies] Wrote zombie-lineup.png');
    await page.evaluate(() => window.__switchForestView());
    await page.screenshot({ path: path.join(outDir, 'zombie-forest-blend.png') });
    console.log('[render-zombies] Wrote zombie-forest-blend.png');
    await page.evaluate(() => window.__switchWeaponsView());
    await page.screenshot({ path: path.join(outDir, 'weapons-closeup.png') });
    console.log('[render-zombies] Wrote weapons-closeup.png');
    await page.evaluate(() => window.__switchRagdollView());
    await page.screenshot({ path: path.join(outDir, 'zombie-ragdoll.png') });
    console.log(`[render-zombies] Wrote zombie-ragdoll.png (errors=${errors.length})`);
    for (const e of errors) console.error(' ', e);
} finally {
    await browser.close();
    server.close();
}
