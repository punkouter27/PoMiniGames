import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
    configureRenderer,
    createGpuTimer,
    createRenderer,
    createRendererPending,
    warmupCompute,
} from '../../../src/PoMiniGames.Client/wwwroot/js/platform/3d/renderer.js';
import {
    disposeObject3D,
    disposeRenderer,
    snapshotGpuResources,
    diffGpuResources,
} from '../../../src/PoMiniGames.Client/wwwroot/js/platform/3d/dispose.js';
import {
    BatchedBvhScene,
    createSharedBatchedMesh,
} from '../../../src/PoMiniGames.Client/wwwroot/js/platform/3d/bvhBatchedMesh.js';
import { computeMipSplatFactor } from '../../../src/PoMiniGames.Client/wwwroot/js/platform/3d/splats.js';
import { attachNativeClusteredLighting } from '../../../src/PoMiniGames.Client/wwwroot/js/platform/3d/clusteredLights.js';
import {
    R188_FEATURE_CATALOG,
    SKY_PRESETS,
    createCrossfadeLod,
    loadNativeGaussianSplat,
    createBakedGiProbeGrid,
    bakeStaticLightMap,
    createCubePmremEnv,
    applyEonRoughDiffuse,
    createPhysicalSky,
    createVolumetricFogConfig,
    createVolumetricFogNode,
    createImpostorLod,
    applyRetroreflectivity,
    calibratePbrMetal,
    createBlurredBackdrop,
} from '../../../src/PoMiniGames.Client/wwwroot/js/platform/3d/r188Features.js';

const REPO_ROOT = path.resolve('.');

test('Pin check: index.html, debris.js, and scripts/package.json all pin three@0.188.0 with SRI', () => {
    const html = fs.readFileSync(path.join(REPO_ROOT, 'src/PoMiniGames.Client/wwwroot/index.html'), 'utf8');
    assert.ok(html.includes('three@0.188.0/build/three.webgpu.js'));
    assert.ok(html.includes('three@0.188.0/build/three.core.js'));
    assert.ok(html.includes('three@0.188.0/build/three.tsl.js'));
    assert.ok(html.includes('three@0.188.0/examples/jsm/tsl/display/BloomNode.js'));
    assert.equal(html.includes('three@0.186.1'), false);

    const debris = fs.readFileSync(path.join(REPO_ROOT, 'src/PoMiniGames.Client/wwwroot/js/pocapitol/debris.js'), 'utf8');
    assert.ok(debris.includes('three@0.188.0/examples/jsm/libs/draco/gltf/'));

    const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'scripts/package.json'), 'utf8'));
    assert.equal(pkg.dependencies.three, '0.188.0');
});

test('Migration hygiene: zero live trackTimestamp:true or CubeUVReflectionMapping in wwwroot/js', () => {
    const jsRoot = path.join(REPO_ROOT, 'src/PoMiniGames.Client/wwwroot/js');
    const hits = [];
    const walk = (dir) => {
        for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, e.name);
            if (e.isDirectory()) walk(full);
            else if (e.name.endsWith('.js')) {
                const txt = fs.readFileSync(full, 'utf8');
                for (const line of txt.split('\n')) {
                    const t = line.trim();
                    if (t.startsWith('//') || t.startsWith('*')) continue;
                    if (/trackTimestamp\s*:\s*true|trackTimestamp\s*:\s*gpuTimeWanted|THREE\.CubeUVReflectionMapping/.test(t)) {
                        hits.push(`${path.relative(REPO_ROOT, full)}: ${t}`);
                    }
                }
            }
        }
    };
    walk(jsRoot);
    assert.deepEqual(hits, []);
});

test('R188_FEATURE_CATALOG lists all 20 upgrades with unique ids', () => {
    assert.equal(R188_FEATURE_CATALOG.length, 20);
    const ids = new Set(R188_FEATURE_CATALOG.map((f) => f.id));
    assert.equal(ids.size, 20);
});

test('Item 1: createGpuTimer wraps GPUTimer on WebGPU and degrades safely on WebGL2', async () => {
    let begun = 0;
    let ended = 0;
    class FakeGPUTimer {
        begin() { begun++; }
        async end() { ended++; return { start: 1, end: 5.5, delta: 4.5 }; }
    }
    const gpuRenderer = { backend: { isWebGPUBackend: true } };
    const timer = createGpuTimer({ GPUTimer: FakeGPUTimer }, gpuRenderer);
    assert.equal(timer.supported, true);
    assert.equal(timer.begin(), true);
    const res = await timer.end();
    assert.equal(begun, 1);
    assert.equal(ended, 1);
    assert.equal(res.delta, 4.5);
    assert.equal(timer.lastDelta, 4.5);
    timer.dispose();

    const glTimer = createGpuTimer({ GPUTimer: FakeGPUTimer }, { backend: { isWebGPUBackend: false } });
    assert.equal(glTimer.supported, false);
    assert.equal(glTimer.begin(), false);
    assert.equal(await glTimer.end(), null);
});

test('Item 5: configureRenderer applies WebGPU dithering flag', () => {
    const renderer = { dithering: false };
    configureRenderer({}, renderer, { dithering: true });
    assert.equal(renderer.dithering, true);
    configureRenderer({}, renderer, { dithering: false });
    assert.equal(renderer.dithering, false);
});

test('createRenderer falls back to WebGL2 quietly when the WebGPU device is lost during startup', async () => {
    const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    Object.defineProperty(globalThis, 'navigator', { value: { gpu: { requestAdapter: async () => ({}) } }, configurable: true });
    const seen = [];
    class FakeWebGPURenderer {
        constructor(opts = {}) {
            this.opts = opts;
            this.backend = { isWebGPUBackend: !opts.forceWebGL };
            this.domElement = {};
            this.userData = {};
            this.onDeviceLost = () => seen.push('default-lost');
        }
        async init() {
            seen.push({ forceWebGL: !!this.opts.forceWebGL, fallbackDisabled: this._getFallback === null });
            if (!this.opts.forceWebGL) {
                this.onDeviceLost({ api: 'WebGPU', message: 'device lost' });
                throw new Error('WebGPU init failed');
            }
        }
        async dispose() { seen.push(this.opts.forceWebGL ? 'disposed:webgl' : 'disposed:webgpu'); }
    }
    try {
        const renderer = await createRenderer({ WebGPURenderer: FakeWebGPURenderer }, { api: 'webgpu', tone: 'none' });
        assert.equal(renderer.backend.isWebGPUBackend, false);
        assert.deepEqual(seen, [
            { forceWebGL: false, fallbackDisabled: true },
            'disposed:webgpu',
            { forceWebGL: true, fallbackDisabled: false },
        ]);
    } finally {
        if (previousNavigator) Object.defineProperty(globalThis, 'navigator', previousNavigator);
        else delete globalThis.navigator;
    }
});

test('createRendererPending silences Three warnings and keeps the WebGL2 fallback on startup device loss', async () => {
    const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    Object.defineProperty(globalThis, 'navigator', { value: { gpu: { requestAdapter: async () => ({}) } }, configurable: true });
    const warnings = [], seen = [];
    const originalWarn = console.warn;
    console.warn = (...args) => warnings.push(args.join(' '));
    class FakeWebGPURenderer {
        constructor(opts = {}) {
            this.opts = opts;
            this.backend = { isWebGPUBackend: !opts.forceWebGL };
            this.domElement = {};
            this.userData = {};
            this.onDeviceLost = () => seen.push('default-lost');
            this._getFallback = () => {
                console.warn('WebGPURenderer: WebGPU is not available, running under WebGL2 backend.');
                return { isWebGPUBackend: false, init: async () => { } };
            };
        }
        async init() {
            if (this.opts.forceWebGL) { seen.push('webgl-init'); return; }
            seen.push('gpu-init');
            this.onDeviceLost({ api: 'WebGPU', message: 'device lost' });
            const fallback = this._getFallback;
            if (typeof fallback === 'function') {
                const backend = fallback(new Error('device lost'));
                await backend.init(this);
                this.backend = backend;
                return;
            }
            throw new Error('WebGPU init failed');
        }
    }
    try {
        const { renderer, ready } = createRendererPending({ WebGPURenderer: FakeWebGPURenderer }, { configure: false });
        const resolved = await ready;
        assert.equal(resolved, renderer);
        assert.equal(renderer.backend.isWebGPUBackend, false);
        assert.deepEqual(seen, ['gpu-init']);
        assert.deepEqual(warnings, []);
    } finally {
        console.warn = originalWarn;
        if (previousNavigator) Object.defineProperty(globalThis, 'navigator', previousNavigator);
        else delete globalThis.navigator;
    }
});

test('Item 9: warmupCompute runs compileComputeAsync on WebGPU and skips WebGL2', async () => {
    const seen = [];
    const gpu = { backend: { isWebGPUBackend: true }, compileComputeAsync: async (n) => { seen.push(n); } };
    assert.equal(await warmupCompute(gpu, [{ id: 'a' }, { id: 'b' }], 500), 2);
    assert.equal(seen.length, 2);

    const gl = { backend: { isWebGPUBackend: false }, compileComputeAsync: async () => { throw new Error('should not run'); } };
    assert.equal(await warmupCompute(gl, [{ id: 'a' }], 500), 0);
});

test('Item 3: createSharedBatchedMesh & BatchedBvhScene attach/dispose', () => {
    let disposed = false;
    class FakeBatchedMesh {
        constructor(maxInst, maxVert, maxIdx, mat) {
            this.maxInst = maxInst;
            this.maxVert = maxVert;
            this.maxIdx = maxIdx;
            this.material = mat;
        }
        dispose() { disposed = true; }
    }
    const mesh = createSharedBatchedMesh({ BatchedMesh: FakeBatchedMesh }, { maxInstanceCount: 128, material: { id: 'm' } });
    assert.equal(mesh.userData.sharedNodeBuild, true);
    const scene = new BatchedBvhScene();
    scene.attachBatchedMesh(mesh);
    scene.addInstance([0, 0, 0, 1, 1, 1]);
    scene.dispose();
    assert.equal(disposed, true);
    assert.equal(scene.batchedMesh, null);
});

test('Items 6 & 7: disposeObject3D/disposeRenderer & GPU resource diffing', () => {
    let texDisposed = 0;
    let objDisposed = 0;
    let lightingDisposed = 0;
    const nodeTex = { value: { isTexture: true, dispose() { texDisposed++; } } };
    const child = {
        geometry: { dispose() {} },
        material: { nodeTex, dispose() {} },
        dispose() { objDisposed++; },
    };
    const root = { traverse(fn) { fn(root); fn(child); } };
    const counts = disposeObject3D(root);
    assert.equal(counts.geometries, 1);
    assert.equal(counts.materials, 1);
    assert.equal(counts.objects, 1);
    assert.equal(texDisposed, 1);
    assert.equal(objDisposed, 1);

    const renderer = {
        lighting: { dispose() { lightingDisposed++; } },
        dispose() {},
        info: { memory: { geometries: 10, textures: 5 }, render: { calls: 4, triangles: 100 }, compute: { calls: 1 }, resources: { a: 1 } },
    };
    const before = snapshotGpuResources(renderer);
    assert.equal(before.geometries, 10);
    assert.equal(before.resourcesCount, 1);
    const after = { ...before, textures: 7 };
    const diff = diffGpuResources(before, after);
    assert.equal(diff.textures, 2);
    assert.equal(diff.leaked, true);
    disposeRenderer(renderer, { loseContext: false, remove: false });
    assert.equal(lightingDisposed, 1);
});

test('Item 10: computeMipSplatFactor attenuates sub-pixel splats and preserves large splats', () => {
    const tiny = computeMipSplatFactor(0.02, 0, 0.02, 0.3);
    const large = computeMipSplatFactor(40, 0, 40, 0.3);
    assert.ok(tiny < 0.35, `expected tiny < 0.35, got ${tiny}`);
    assert.ok(tiny >= Math.sqrt(0.05) - 1e-6);
    assert.ok(large > 0.99, `expected large > 0.99, got ${large}`);
});

test('Item 10 (native loader): loadNativeGaussianSplat constructs and disposes cleanly', async () => {
    let disposed = false;
    class FakeLoader { async loadAsync(u) { return { url: u }; } }
    class FakeSplat { constructor(d) { this.data = d; } dispose() { disposed = true; } }
    const res = await loadNativeGaussianSplat('room.ksplat', { LoaderClass: FakeLoader, GaussianSplatClass: FakeSplat });
    assert.equal(res.object.data.url, 'room.ksplat');
    res.dispose();
    assert.equal(disposed, true);
});

test('Item 16: attachNativeClusteredLighting assigns renderer.lighting on WebGPU only', async () => {
    let disposed = false;
    class FakeClustered {
        constructor(...args) { this.args = args; }
        dispose() { disposed = true; }
    }
    const gpu = { backend: { isWebGPUBackend: true } };
    const res = await attachNativeClusteredLighting(gpu, { tier: 'high', ClusteredLightingClass: FakeClustered });
    assert.equal(res.enabled, true);
    assert.equal(gpu.lighting, res.lighting);
    res.dispose();
    assert.equal(disposed, true);
    assert.equal(gpu.lighting, null);

    const gl = { backend: { isWebGPUBackend: false } };
    const glRes = await attachNativeClusteredLighting(gl, { tier: 'high', ClusteredLightingClass: FakeClustered });
    assert.equal(glRes.enabled, false);
});

test('Items 8 & 17: createCrossfadeLod & createImpostorLod enable transition crossfading', async () => {
    class FakeLOD {
        constructor() { this.levels = []; this.transition = false; }
        addLevel(object, distance, hysteresis) { this.levels.push({ object, distance, hysteresis }); }
    }
    const mat = { userData: {} };
    const hero = { material: mat };
    const lod = createCrossfadeLod({ LOD: FakeLOD }, [
        { object: hero, distance: 0, hysteresis: 0.1 },
        { object: { material: {} }, distance: 40, hysteresis: 0.15 },
    ], { transition: true, dither: true, TSL: { lodDither: () => ({ kind: 'dither' }) } });
    assert.equal(lod.transition, true);
    assert.equal(lod.levels.length, 2);
    assert.equal(mat.alphaTestNode.kind, 'dither');

    let atlasDisposed = false;
    let impDisposed = false;
    class FakeAtlas { dispose() { atlasDisposed = true; } }
    class FakeImpostor { constructor(a) { this.atlas = a; } dispose() { impDisposed = true; } }
    const imp = await createImpostorLod({ LOD: FakeLOD }, hero, { ImpostorAtlasClass: FakeAtlas, ImpostorClass: FakeImpostor });
    assert.equal(imp.lod.levels.length, 2);
    imp.dispose();
    assert.equal(atlasDisposed, true);
    assert.equal(impDisposed, true);
});

test('Item 12: createBakedGiProbeGrid & bakeStaticLightMap invoke bakers on WebGPU', async () => {
    let gridBaked = false;
    let lmBaked = false;
    class FakeGrid { constructor() { this.position = { set() {} }; } dispose() {} }
    class FakeBaker { async bake() { gridBaked = true; } dispose() {} }
    class FakeMapper { async bake() { lmBaked = true; } dispose() {} }
    const scene = { added: [], add(o) { this.added.push(o); }, remove() {} };
    const gpu = { backend: { isWebGPUBackend: true } };

    const gi = await createBakedGiProbeGrid(gpu, scene, { LightProbeGridClass: FakeGrid, LightProbeGridVoxelBakerClass: FakeBaker });
    assert.equal(gi.enabled, true);
    assert.equal(gridBaked, true);
    gi.dispose();

    const lm = await bakeStaticLightMap(gpu, scene, { LightMapperClass: FakeMapper });
    assert.equal(lm.enabled, true);
    assert.equal(lmBaked, true);
    lm.dispose();
});

test('Items 13, 14, 15, 18, 19, 20: PMREM, EON, Sky/Fog, Retro, Metal, BackgroundBlur', async () => {
    let pmremDisposed = false;
    let srcDisposed = false;
    class FakePMREM {
        compileEquirectangularShader() {}
        fromEquirectangular() { return { texture: { userData: {} }, dispose() {} }; }
        dispose() { pmremDisposed = true; }
    }
    const env = createCubePmremEnv(
        { PMREMGenerator: FakePMREM, LinearMipmapLinearFilter: 1, LinearFilter: 2 },
        {},
        { dispose() { srcDisposed = true; } },
        { disposeSource: true },
    );
    assert.equal(env.texture.userData.cubePmrem, true);
    assert.equal(pmremDisposed, true);
    assert.equal(srcDisposed, true);

    const stoneMat = applyEonRoughDiffuse({ userData: {} }, 0.82);
    assert.equal(stoneMat.diffuseRoughness, 0.82);

    const chevronMat = applyRetroreflectivity({ userData: {} }, 0.9);
    assert.equal(chevronMat.retroreflectivity, 0.9);

    const chromeMat = calibratePbrMetal({ clearcoat: 0, userData: {} }, { metalness: 0.96, roughness: 0.14, clearcoat: 0.5 });
    assert.equal(chromeMat.metalness, 0.96);
    assert.equal(chromeMat.clearcoat, 0.5);

    assert.ok(SKY_PRESETS.goldenHour && SKY_PRESETS.aurora);
    class FakeSky {
        constructor() { this.material = { uniforms: { turbidity: { value: 0 }, rayleigh: { value: 0 }, mieCoefficient: { value: 0 }, mieDirectionalG: { value: 0 } } }; this.scale = { setScalar() {} }; }
    }
    const sky = await createPhysicalSky({}, 'dusk', { SkyMeshClass: FakeSky });
    assert.equal(sky.sky.material.uniforms.turbidity.value, SKY_PRESETS.dusk.turbidity);
    assert.equal(createVolumetricFogConfig({ tier: 'high' }).enabled, true);
    assert.equal(createVolumetricFogConfig({ tier: 'low' }).enabled, false);
    assert.equal(createVolumetricFogNode(null, { tier: 'high' }), null);

    class FakeBlurGen { fromTexture(tex, b) { return { texture: { tex, b }, dispose() {} }; } }
    const blur = createBlurredBackdrop({ BackgroundBlurGenerator: FakeBlurGen }, {}, { id: 'env' }, 0.6);
    const fakeScene = {};
    blur.apply(fakeScene);
    assert.equal(fakeScene.background.b, 0.6);
    blur.dispose();
});
