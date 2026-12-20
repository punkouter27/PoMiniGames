import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { ClusteredLightGrid, CLUSTER_TIERS } from '../../../src/PoMiniGames.Client/wwwroot/js/platform/3d/clusteredLights.js';
import { PcgBiomeScatter } from '../../../src/PoMiniGames.Client/wwwroot/js/platform/3d/pcgScatter.js';
import { ClothBody, CLOTH_TIER_BUDGETS } from '../../../src/PoMiniGames.Client/wwwroot/js/platform/3d/clothSolver.js';
import { SparkSplatRenderer } from '../../../src/PoMiniGames.Client/wwwroot/js/platform/3d/sparkSplatRenderer.js';
import { ANIMAL_SPECIES_PROFILES, computeAnimalVoiceParams, BioAcousticSynthesizer } from '../../../src/PoMiniGames.Client/wwwroot/js/platform/animalAudio.js';
import { AI_PILLARS, AUTONOMY_MODULES, getAutonomyByPillar, assertAiFrameBudget } from '../../../src/PoMiniGames.Client/wwwroot/js/platform/ai/autonomyRegistry.js';
import { OnnxPolicyRunner, encodeInt8Policy, decodeInt8Policy } from '../../../src/PoMiniGames.Client/wwwroot/js/platform/ai/onnxPolicyRunner.js';
import { PLATFORM_MODULES, PLATFORM_EXTENDED_MODULES } from '../../../src/PoMiniGames.Client/wwwroot/js/platform/modulesRegistry.js';
import { createMlp, trainMlp, forwardMlp } from '../../ml/trainer.mjs';
import { quantizeMlpToInt8 } from '../../ml/quantizeInt8.mjs';
import { emitOnnxMlp } from '../../ml/onnxEmit.mjs';
import { fitLogisticIrls, splitBySeed, logLoss } from '../../ml/irls.mjs';

test('PoEcosystem CSS consolidation: 10 fragments merged into exactly 2 ordered stylesheets', () => {
    const dir = path.resolve('src/PoMiniGames.Client/wwwroot/css/poecosystem');
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.css')).sort();
    assert.deepEqual(files, ['00-core.css', '10-hud-panels.css']);
});

test('hudPolishBridge.js exports GPU-composited API without layout reads', () => {
    const raw = fs.readFileSync(path.resolve('src/PoMiniGames.Client/wwwroot/js/platform/polish/hudPolishBridge.js'), 'utf8');
    const code = raw.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
    assert.ok(code.includes('attachHudRail'));
    assert.ok(code.includes('attachGridGlider'));
    assert.ok(code.includes('flashVignette'));
    assert.ok(code.includes('recordTelemetry'));
    assert.equal(/getBoundingClientRect|offsetTop|offsetLeft|offsetWidth|offsetHeight/.test(code), false);
});

test('Item 14: ClusteredLightGrid bins 256 lights and enforces tier caps 16/8/4', () => {
    const grid = new ClusteredLightGrid({ tier: 'high', maxLights: 256 });
    for (let i = 0; i < 256; i++) {
        grid.addLight(0, 0, -5, 25, 1, 0.8, 0.5, 1.0);
    }
    const highRes = grid.assignClusters();
    assert.equal(highRes.lights, 256);
    assert.equal(highRes.maxPerCluster, CLUSTER_TIERS.high.maxLightsPerCluster);
    assert.ok(grid.getClusterLights(8, 4, 0).length <= 16);

    grid.setTier('medium');
    grid.assignClusters();
    assert.ok(grid.getClusterLights(8, 4, 0).length <= 8);

    grid.setTier('low');
    grid.assignClusters();
    assert.ok(grid.getClusterLights(8, 4, 0).length <= 4);
    assert.ok(grid.getWgslSource().includes('evalClusteredPointLight'));
});

test('Item 15: ClothBody enforces XPBD tier budgets and pinned row stability', () => {
    const cloth = new ClothBody({ tier: 'high', cols: 8, rows: 6, pinTopRow: true });
    const pinY0 = cloth.positions[1];
    for (let i = 0; i < 10; i++) cloth.step(1 / 60, 1.5, -9.81, 2.0);
    assert.equal(cloth.positions[1], pinY0); // pinned top vertex stays fixed
    assert.ok(cloth.positions[(cloth.count - 1) * 3 + 2] !== 0); // free bottom moves under wind

    const med = new ClothBody({ tier: 'medium', cols: 40, rows: 40 });
    assert.ok(med.count <= CLOTH_TIER_BUDGETS.medium.maxVertices);

    const low = new ClothBody({ tier: 'low', cols: 16, rows: 16 });
    assert.equal(low.budget.substeps, 0);
    assert.ok(low.count <= CLOTH_TIER_BUDGETS.low.maxVertices);
    low.step(0.1, 1, -9.81, 1.5);
    assert.ok(Number.isFinite(low.positions[(low.count - 1) * 3 + 2]));
});

test('Item 16: PcgBiomeScatter is deterministic and SparkSplatRenderer enforces LOD budgets', () => {
    const a = new PcgBiomeScatter({ seed: 42, tier: 'high' }).generate({
        areaSize: 100,
        count: 64,
        minSpacing: 3,
        isWater: (x) => x < 0,
    });
    const b = new PcgBiomeScatter({ seed: 42, tier: 'high' }).generate({
        areaSize: 100,
        count: 64,
        minSpacing: 3,
        isWater: (x) => x < 0,
    });
    assert.equal(a.count, b.count);
    assert.equal(a.drawCalls, 1);
    assert.deepEqual([...a.positions], [...b.positions]);
    for (let i = 0; i < a.count; i++) assert.ok(a.positions[i * 3] >= 0); // water mask respected

    const splats = new SparkSplatRenderer({ maxSplats: 500000 });
    splats.addChunk({ id: 'near', center: [0, 0, 5], radius: 2, positions: new Float32Array(120000 * 3) });
    splats.addChunk({ id: 'mid', center: [0, 0, 20], radius: 2, positions: new Float32Array(100000 * 3) });
    splats.addChunk({ id: 'far', center: [0, 0, 80], radius: 2, positions: new Float32Array(350000 * 3) });

    const high = splats.streamChunksByDistance({ x: 0, y: 0, z: 0 }, 'high');
    assert.ok(high.keptSplats <= 500000);
    assert.deepEqual(high.loadIds, ['near', 'mid']);

    const med = splats.streamChunksByDistance({ x: 0, y: 0, z: 0 }, 'medium');
    assert.ok(med.keptSplats <= 150000);
    assert.deepEqual(med.loadIds, ['near']);

    const low = splats.streamChunksByDistance({ x: 0, y: 0, z: 0 }, 'low');
    assert.equal(low.useMeshProxy, true);
    assert.equal(low.keptSplats, 0);
});

test('Item 17: Bio-Acoustic animal voice presets & mass/arousal scaling', () => {
    const expected = ['wolf', 'deer', 'rabbit', 'bird', 'flock', 'mule', 'wampus', 'eagle', 'elephant', 'bull', 'hawk', 'grizzly', 'rattlesnake', 'mustang'];
    assert.deepEqual(Object.keys(ANIMAL_SPECIES_PROFILES), expected);

    const smallWolf = computeAnimalVoiceParams('wolf', 'howl', { bodyMassKg: 20, arousal: 0.4 });
    const bigWolf = computeAnimalVoiceParams('wolf', 'howl', { bodyMassKg: 80, arousal: 0.4 });
    assert.ok(smallWolf.f0Peak > bigWolf.f0Peak); // larger mass -> lower fundamental
    assert.ok(smallWolf.f1Hz > bigWolf.f1Hz);

    const calm = computeAnimalVoiceParams('bird', 'chirp', { arousal: 0.1, fear: 0 });
    const scared = computeAnimalVoiceParams('bird', 'chirp', { arousal: 0.9, fear: 0.8 });
    assert.ok(scared.f0Peak > calm.f0Peak);
    assert.ok(scared.durSec < calm.durSec);

    const synth = new BioAcousticSynthesizer(null);
    const res = synth.trigger('mule', 'bray', { distance: 12 });
    assert.equal(res.backend, 'fallback-needed');
    assert.ok(res.params.grainMix > 0);

    const procSrc = fs.readFileSync(path.resolve('src/PoMiniGames.Client/wwwroot/js/worklets/animalVoiceProcessor.js'), 'utf8');
    assert.ok(procSrc.includes("registerProcessor('po-animal-voice'"));
    assert.ok(procSrc.includes('/* global AudioWorkletProcessor, registerProcessor, sampleRate */'));
});

test('Autonomy Registry (A1-E2): 10 modules evenly across 5 pillars with UE5.8/.NET 10 parity', () => {
    assert.equal(PLATFORM_MODULES.length, 20);
    assert.ok(PLATFORM_EXTENDED_MODULES.length >= 5);
    assert.equal(AI_PILLARS.length, 5);
    assert.equal(AUTONOMY_MODULES.length, 10);
    for (const pillar of AI_PILLARS) {
        assert.equal(getAutonomyByPillar(pillar).length, 2);
    }
    for (const mod of AUTONOMY_MODULES) {
        assert.ok(mod.unreal58?.runtime && mod.unreal58?.module);
        assert.ok(mod.dotnet10Wasm?.csharpPath && mod.dotnet10Wasm?.jsPath);
        assert.equal(typeof mod.factory, 'function');
        const inst = mod.factory();
        assert.ok(inst);
    }
    const budget = assertAiFrameBudget();
    assert.equal(budget.withinBudget, true);
    assert.ok(budget.totalUs <= budget.limitUs);
});

test('scripts/ml/ pipeline: trainMlp -> INT8 .qmlp round-trip, ONNX emit, and IRLS convergence', async () => {
    // XOR-like dataset
    const data = [
        { x: [0, 0], y: [0] },
        { x: [0, 1], y: [1] },
        { x: [1, 0], y: [1] },
        { x: [1, 1], y: [0] },
    ];
    const spec = createMlp([2, 8, 1], ['tanh', 'sigmoid'], 11);
    const { history } = trainMlp(spec, data, { epochs: 120, lr: 0.08, loss: 'mse', seed: 3 });
    assert.ok(history[history.length - 1] < history[0]);

    const quant = quantizeMlpToInt8(spec);
    const decoded = decodeInt8Policy(quant.binary);
    assert.equal(decoded.layers.length, 2);

    // Realistic policy network achieves > 3.0x INT8 compression vs FP32.
    const bigQuant = quantizeMlpToInt8(createMlp([16, 64, 32, 6], ['relu', 'relu', 'linear'], 9));
    assert.ok(bigQuant.stats.compressionRatio > 3.0, `Expected >3x compression, got ${bigQuant.stats.compressionRatio.toFixed(2)}`);

    const runner = new OnnxPolicyRunner();
    assert.equal(runner.loadInt8Binary(encodeInt8Policy(decoded)), 'quantized-int8-binary');
    const outFp32 = forwardMlp(spec, [0, 1]).output[0];
    const outInt8 = (await runner.run([0, 1]))[0];
    assert.ok(Math.abs(outFp32 - outInt8) < 0.1);

    const onnxBytes = emitOnnxMlp(spec, { trailingSoftmax: false });
    assert.ok(onnxBytes instanceof Uint8Array && onnxBytes.length > 40);

    // IRLS separable synthetic dataset
    const samples = [];
    for (let seed = 1; seed <= 12; seed++) {
        samples.push({ seed, x: [1, -2.0], y: 0 });
        samples.push({ seed, x: [1, 2.0], y: 1 });
        samples.push({ seed, x: [1, -1.0], y: 0 });
        samples.push({ seed, x: [1, 1.0], y: 1 });
    }
    const { train, test: te } = splitBySeed(samples, 4, 3);
    const w = fitLogisticIrls(train, { dim: 2, l2: 0.1, iterations: 30 });
    assert.ok(w[1] > 0.5);
    assert.ok(logLoss(te, w) < 0.35);
});
