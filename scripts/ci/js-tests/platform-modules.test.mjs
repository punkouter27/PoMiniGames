import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { promisify } from 'node:util';

import { PLATFORM_MODULES, getModulesByDomain } from '../../../src/PoMiniGames.Client/wwwroot/js/platform/modulesRegistry.js';
import { SparkSplatRenderer } from '../../../src/PoMiniGames.Client/wwwroot/js/platform/3d/sparkSplatRenderer.js';
import { BatchedBvhScene } from '../../../src/PoMiniGames.Client/wwwroot/js/platform/3d/bvhBatchedMesh.js';
import { createSsrGtaoPass } from '../../../src/PoMiniGames.Client/wwwroot/js/platform/3d/ssrGtaoPass.js';
import { MsdfText3D } from '../../../src/PoMiniGames.Client/wwwroot/js/platform/3d/msdfText3d.js';
import { MlsMpmSolver, MLS_MPM_MATERIALS } from '../../../src/PoMiniGames.Client/wwwroot/js/platform/3d/mlsMpmSolver.js';
import { GpuCrowdField } from '../../../src/PoMiniGames.Client/wwwroot/js/platform/3d/gpuCrowd.js';
import { VoxelGreedyMesher } from '../../../src/PoMiniGames.Client/wwwroot/js/platform/3d/voxelGreedyMesher.js';
import { FluidGridV2 } from '../../../src/PoMiniGames.Client/wwwroot/js/platform/3d/fluidGridV2.js';
import { ActiveRagdollController } from '../../../src/PoMiniGames.Client/wwwroot/js/platform/physics/activeRagdoll.js';
import { Box2DSim } from '../../../src/PoMiniGames.Client/wwwroot/js/platform/physics/box2dSim.js';
import { VehicleDynamics } from '../../../src/PoMiniGames.Client/wwwroot/js/platform/physics/vehicleDyn.js';
import { HrtfSpatializer, computeBinauralCues } from '../../../src/PoMiniGames.Client/wwwroot/js/platform/hrtfSpatializer.js';
import { AcousticZoneMixer } from '../../../src/PoMiniGames.Client/wwwroot/js/platform/acousticZones.js';
import { renderModalImpact, renderKarplusStrong, PhysicalModelSynth } from '../../../src/PoMiniGames.Client/wwwroot/js/platform/faustPhysicalDsp.js';
import { OnnxPolicyRunner } from '../../../src/PoMiniGames.Client/wwwroot/js/platform/ai/onnxPolicyRunner.js';
import { PoseMoveSegmenter, POSE_LANDMARK } from '../../../src/PoMiniGames.Client/wwwroot/js/platform/ai/poseMoveSegmenter.js';
import { SemanticMatcher } from '../../../src/PoMiniGames.Client/wwwroot/js/platform/ai/semanticMatcher.js';
import { isKtx2Buffer, KTX2_MAGIC, estimateKtx2Savings, createOptimizedGltfLoader } from '../../../src/PoMiniGames.Client/wwwroot/js/platform/storage/ktx2MeshoptLoader.js';
import { encodeSpz, decodeSpz, SpzSplatDecoder } from '../../../src/PoMiniGames.Client/wwwroot/js/platform/storage/spzSplatDecoder.js';
import { OpfsAssetCache } from '../../../src/PoMiniGames.Client/wwwroot/js/platform/storage/opfsCache.js';

const gzipAsync = promisify(zlib.gzip);

test('Registry contains all 20 modules across the 6 domains', () => {
    assert.equal(PLATFORM_MODULES.length, 20);
    assert.equal(getModulesByDomain('rendering').length, 4);
    assert.equal(getModulesByDomain('compute').length, 4);
    assert.equal(getModulesByDomain('physics').length, 3);
    assert.equal(getModulesByDomain('audio').length, 3);
    assert.equal(getModulesByDomain('ai').length, 3);
    assert.equal(getModulesByDomain('pipeline').length, 3);
});

test('1. SparkSplatRenderer sorts splats back-to-front via radix sort', () => {
    const renderer = new SparkSplatRenderer({ maxSplats: 100 });
    renderer.addChunk({
        id: 'room-a',
        center: [0, 0, 5],
        radius: 5,
        positions: new Float32Array([
            0, 0, 2,   // nearest (index 0)
            0, 0, 10,  // farthest (index 1)
            0, 0, 6,   // middle (index 2)
        ]),
    });
    const res = renderer.update({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 });
    assert.equal(res.visibleCount, 3);
    assert.deepEqual([...res.sortedIndices], [1, 2, 0]);
    assert.ok(renderer.getWgslSource().includes('computeDepthKeys'));
});

test('2. BatchedBvhScene raycasts and frustum-culls accurately', () => {
    const scene = new BatchedBvhScene();
    const nearId = scene.addInstance([-1, -1, 4, 1, 1, 6], { name: 'near' });
    const farId = scene.addInstance([-1, -1, 14, 1, 1, 16], { name: 'far' });
    scene.addInstance([20, 20, 20, 22, 22, 22], { name: 'off-ray' });

    const hits = scene.raycast({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 }, 50);
    assert.equal(hits.length, 2);
    assert.equal(hits[0].id, nearId);
    assert.equal(hits[1].id, farId);

    const cull = scene.cullFrustum([{ nx: 0, ny: 0, nz: 1, d: -10 }]); // z >= 10
    assert.equal(cull.visibleCount, 2);
    assert.equal(cull.visibleIds.has(nearId), false);
});

test('3. createSsrGtaoPass scales uniforms by quality tier', () => {
    const pass = createSsrGtaoPass({ tier: 'high', width: 1280, height: 720, wetness: 0.6 });
    assert.equal(pass.enabled, true);
    const highU = pass.packUniforms();
    assert.equal(highU[0], 1280);
    assert.equal(highU[6], 36); // ssrMaxSteps

    pass.setTier('low');
    assert.equal(pass.enabled, false);
    const lowU = pass.packUniforms();
    assert.equal(lowU[6], 0);
});

test('4. MsdfText3D wraps lines and emits indexed quad geometry', () => {
    const txt = new MsdfText3D({ text: 'BRAKE 100M', fontSize: 1.0, maxWidth: 4.0 });
    const geo = txt.buildGeometryData();
    assert.equal(geo.glyphCount, 9); // excludes space
    assert.equal(geo.lineCount, 2);
    assert.equal(geo.indices.length, 9 * 6);
    assert.ok(geo.fragmentShader.includes('median'));
});

test('5. MlsMpmSolver steps sand particles under gravity', () => {
    const solver = new MlsMpmSolver({ gridW: 32, gridH: 32, maxParticles: 16 });
    const idx = solver.addParticle(16, 20, 0, 0, MLS_MPM_MATERIALS.SAND);
    const startY = solver.posY[idx];
    for (let i = 0; i < 15; i++) solver.step(1 / 60);
    assert.ok(solver.posY[idx] < startY);
    assert.ok(solver.getWgslSource().includes('fn p2g'));
});

test('6. GpuCrowdField propagates pressure waves and separates agents', () => {
    const crowd = new GpuCrowdField({ capacity: 32 });
    const a = crowd.addAgent(0, 0);
    const b = crowd.addAgent(0.4, 0);
    const affected = crowd.injectPressureWave(-1, 0, 5, 3.0);
    assert.equal(affected, 2);
    crowd.step(1 / 60);
    assert.ok(crowd.posX[b] > crowd.posX[a]);
    assert.ok(crowd.pressure[a] > 0);
});

test('7. VoxelGreedyMesher merges faces and detects unsupported floating islands', () => {
    const mesher = new VoxelGreedyMesher(8, 8, 8);
    // Build a 2x4x2 tower grounded at y=0..3
    for (let y = 0; y < 4; y++) {
        for (let x = 2; x <= 3; x++) {
            for (let z = 2; z <= 3; z++) mesher.set(x, y, z, 1);
        }
    }
    const mesh = mesher.buildMesh();
    // A solid 2x4x2 rectangular prism greedy-meshes down to exactly 6 quads!
    assert.equal(mesh.quadCount, 6);
    assert.equal(mesher.findUnsupportedIslands().length, 0);

    // Destroy y=1 layer so y=2..3 detaches as 1 floating island of 8 voxels
    for (let x = 2; x <= 3; x++) {
        for (let z = 2; z <= 3; z++) mesher.set(x, 1, z, 0);
    }
    const islands = mesher.findUnsupportedIslands();
    assert.equal(islands.length, 1);
    assert.equal(islands[0].length, 8);
});

test('8. FluidGridV2 advects wake velocity and density with buoyancy', () => {
    const fluid = new FluidGridV2({ width: 32, height: 32, pressureIterations: 6 });
    fluid.splat(16, 16, 3, 5.0, 2.0, 2.0);
    for (let i = 0; i < 5; i++) fluid.step(1 / 30);
    const sample = fluid.sampleVelocity(16.5, 16.5);
    assert.ok(Math.hypot(sample.vx, sample.vy) > 0.05);
    assert.ok(fluid.getWgslSource().includes('fn advect'));
});

test('9. ActiveRagdollController drives PD joints toward target and handles KO', () => {
    const ragdoll = new ActiveRagdollController();
    ragdoll.setTargetPose({ rightElbow: 1.2 });
    for (let i = 0; i < 40; i++) ragdoll.step(1 / 60);
    assert.ok(ragdoll.joints.get('rightElbow').angle > 0.8);

    ragdoll.triggerKnockout();
    const res = ragdoll.step(1 / 60);
    assert.equal(res.effectiveTone, 0);
});

test('10. Box2DSim resolves deterministic circle-floor collision', () => {
    const sim = new Box2DSim({ gravityY: -10 });
    sim.createBody({ type: 'static', shape: 'box', x: 0, y: -1, halfW: 10, halfH: 1 });
    const disc = sim.createBody({ type: 'dynamic', shape: 'circle', x: 0, y: 0.6, radius: 0.5, restitution: 0.5 });
    let hit = false;
    for (let i = 0; i < 30; i++) {
        const contacts = sim.step(1 / 60);
        if (contacts.length > 0) hit = true;
    }
    assert.equal(hit, true);
    assert.ok(disc.y >= 0.45);
});

test('11. VehicleDynamics accelerates on tarmac and slows on gravel', () => {
    const tarmacCar = new VehicleDynamics();
    const gravelCar = new VehicleDynamics();
    for (let i = 0; i < 60; i++) {
        tarmacCar.step(1 / 60, { throttle: 1, brake: 0, steer: 0, surface: 'tarmac' });
        gravelCar.step(1 / 60, { throttle: 1, brake: 0, steer: 0, surface: 'gravel' });
    }
    assert.ok(tarmacCar.vx > gravelCar.vx);
    assert.ok(tarmacCar.vx > 5.0);
});

test('12. HrtfSpatializer computes Woodworth ITD and head-shadow ILD', () => {
    const cuesRight = computeBinauralCues(4, 0, 1);
    assert.ok(cuesRight.leftDelaySec > 0);
    assert.equal(cuesRight.rightDelaySec, 0);
    assert.ok(cuesRight.rightGain > cuesRight.leftGain);
    assert.ok(cuesRight.leftCutoffHz < cuesRight.rightCutoffHz);

    const spatial = new HrtfSpatializer();
    spatial.setListenerPose({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: -1 });
    const updated = spatial.updateSource('footstep-1', { x: -3, y: 0, z: -2 });
    assert.ok(updated.leftGain > updated.rightGain);
});

test('13. AcousticZoneMixer synthesizes deterministic IRs and crossfades zones', () => {
    const mixer = new AcousticZoneMixer();
    const ir1 = mixer.setZone('rotunda', 0.5);
    assert.ok(ir1.left.length > 48000);
    const wetStart = mixer.getWetMix();
    mixer.stepCrossfade(0.5, 0.5);
    const wetEnd = mixer.getWetMix();
    assert.ok(wetEnd > wetStart);
});

test('14. PhysicalModelSynth renders modal glass impacts and Karplus-Strong strings', () => {
    const glass = renderModalImpact('glass', { sampleRate: 24000, durationSec: 0.1, velocity: 0.9 });
    const peakGlass = Math.max(...glass.map(Math.abs));
    assert.ok(peakGlass > 0.1);

    const pluck = renderKarplusStrong(220, { sampleRate: 24000, durationSec: 0.1 });
    assert.equal(pluck.length, 2400);

    const synth = new PhysicalModelSynth();
    const ev = synth.triggerImpact('metal', 0.7, 1.1, -0.3);
    assert.equal(ev.material, 'metal');
});

test('15. OnnxPolicyRunner executes quantized INT8 MLP policy without eval', async () => {
    const runner = new OnnxPolicyRunner();
    runner.loadQuantizedMlp({
        layers: [
            { inDim: 2, outDim: 2, weights: new Int8Array([10, 0, 0, -10]), scale: 0.1, bias: new Float32Array([0, 0]), activation: 'relu' },
            { inDim: 2, outDim: 1, weights: new Int8Array([5, 5]), scale: 0.2, bias: new Float32Array([0.1]), activation: 'tanh' },
        ],
    });
    const out = await runner.run([1.0, 2.0]);
    assert.equal(out.length, 1);
    assert.ok(out[0] > 0.7);
});

test('16. PoseMoveSegmenter detects startup/active/recovery from 33-landmark clips', () => {
    const seg = new PoseMoveSegmenter({ fps: 30 });
    const makeFrame = (wristX) => {
        const lms = Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5, visibility: 1 }));
        lms[POSE_LANDMARK.RIGHT_WRIST] = { x: wristX, y: 0.4, visibility: 1 };
        lms[POSE_LANDMARK.NOSE] = { x: 0.45, y: 0.2, visibility: 1 };
        lms[POSE_LANDMARK.LEFT_ANKLE] = { x: 0.4, y: 0.9, visibility: 1 };
        return lms;
    };
    const frames = [0.50, 0.51, 0.53, 0.70, 0.88, 0.90, 0.82, 0.65, 0.52].map(makeFrame);
    const result = seg.analyzeClip(frames, 'punch');
    assert.ok(result.frameData.startup >= 1);
    assert.ok(result.frameData.active >= 1);
    assert.ok(result.frameData.recovery >= 1);
    assert.ok(result.hitbox.w > 0 && result.hurtbox.h > 0.5);
});

test('17. SemanticMatcher matches paraphrased couples-quiz answers locally', async () => {
    const matcher = new SemanticMatcher({ threshold: 0.55 });
    const paraphrase = await matcher.compare('Our trip to Rome', 'Italy vacation');
    assert.equal(paraphrase.matched, true);
    assert.ok(paraphrase.score >= 0.55);

    const unrelated = await matcher.compare('Blue Subaru', 'Chocolate cake');
    assert.equal(unrelated.matched, false);
});

test('18. ktx2MeshoptLoader validates KTX2 headers and wires loaders', async () => {
    assert.equal(isKtx2Buffer(KTX2_MAGIC), true);
    assert.equal(isKtx2Buffer(new Uint8Array(12)), false);
    const savings = estimateKtx2Savings(1024, 1024, 'etc1s');
    assert.equal(savings.ratio, 8);

    let configuredKtx2 = false;
    let configuredMeshopt = false;
    class MockGLTF {
        setKTX2Loader() { configuredKtx2 = true; }
        setMeshoptDecoder() { configuredMeshopt = true; }
    }
    class MockKTX2 {
        setTranscoderPath(p) { this.path = p; }
        detectSupport() { this.detected = true; }
        dispose() {}
    }
    const bundle = await createOptimizedGltfLoader({}, {
        GLTFLoader: MockGLTF,
        KTX2Loader: MockKTX2,
        MeshoptDecoder: { ready: true },
    });
    assert.equal(configuredKtx2, true);
    assert.equal(configuredMeshopt, true);
    assert.equal(bundle.hasMeshopt, true);
    bundle.dispose();
});

test('19. SpzSplatDecoder round-trips raw and gzip-compressed SPZ v2 payloads', async () => {
    const raw = encodeSpz({
        positions: new Float32Array([1.25, -2.5, 3.75, -0.5, 0.25, 1.0]),
        colors: new Uint8Array([255, 128, 64, 10, 20, 30]),
        scales: new Float32Array([0.1, 0.2, 0.3, 0.05, 0.05, 0.05]),
        opacities: new Float32Array([0.9, 0.5]),
        rotations: new Float32Array([0, 0, 0, 1, 0.1, 0.2, 0.3, 0.92]),
    });
    const decoded = decodeSpz(raw);
    assert.equal(decoded.count, 2);
    assert.ok(Math.abs(decoded.positions[0] - 1.25) < 0.01);
    assert.equal(decoded.colors[0], 255);

    const gz = await gzipAsync(raw);
    const decoder = new SpzSplatDecoder();
    const fromGz = await decoder.decode(new Uint8Array(gz));
    assert.equal(fromGz.count, 2);
    assert.ok(Math.abs(fromGz.positions[2] - 3.75) < 0.01);
});

test('20. OpfsAssetCache stores compressed entries and enforces LRU quota', async () => {
    const cache = new OpfsAssetCache({ maxBytes: 400, enableCompression: true });
    await cache.init();
    const payload = { game: 'PoMarbleRace', ticks: Array.from({ length: 40 }, (_, i) => i) };
    const put1 = await cache.put('replay-1', payload);
    assert.equal(put1.compressed, true);
    assert.ok(put1.storedBytes < put1.rawBytes);

    const restored = await cache.getJson('replay-1');
    assert.deepEqual(restored, payload);

    // Fill past maxBytes to trigger LRU eviction
    await cache.put('blob-a', new Uint8Array(300), { compress: false });
    await cache.put('blob-b', new Uint8Array(300), { compress: false });
    assert.equal(await cache.get('replay-1'), null);
    assert.ok((await cache.get('blob-b')).byteLength === 300);
});

test('All 20 platform modules are actively imported by at least one game runtime', () => {
    const jsRoot = path.resolve('src/PoMiniGames.Client/wwwroot/js');
    const gameSources = [];
    const walk = (dir) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) {
                if (entry.name === 'worklets') continue;
                walk(full);
            } else if (entry.name.endsWith('.js') || entry.name.endsWith('.mjs')) {
                const rel = path.relative(jsRoot, full).replace(/\\/g, '/');
                // Include all game engines + shared splats.js runtime (used by PoCabinet/PoCapitol/PoMarbleRace)
                if (!rel.startsWith('platform/') || rel === 'platform/3d/splats.js') {
                    gameSources.push({ rel, content: fs.readFileSync(full, 'utf8') });
                }
            }
        }
    };
    walk(jsRoot);

    const unused = [];
    for (const mod of PLATFORM_MODULES) {
        const fileName = path.basename(mod.path);
        const imported = gameSources.some((src) => src.content.includes(fileName));
        if (!imported) unused.push(mod.id);
    }
    assert.deepEqual(unused, [], `Expected all 20 modules to be imported by game code; unused: ${unused.join(', ')}`);
});
