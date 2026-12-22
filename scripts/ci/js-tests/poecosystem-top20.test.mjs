import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { generateIsland, generateIslandFromGeo } from '../../../src/PoMiniGames.Client/wwwroot/js/poecosystem/sim/terrain/island.js';
import { createEcologicalFields, SCENT_CHANNEL, buildHazardFlowField } from '../../../src/PoMiniGames.Client/wwwroot/js/poecosystem/sim/environment/fields.js';
import { EXTRA_MEMORY_KIND, createExtendedMemory, createTribeCulturalMemory } from '../../../src/PoMiniGames.Client/wwwroot/js/poecosystem/sim/behavior/memory.js';
import { createNeuralPolicyController, POLICY_MODES } from '../../../src/PoMiniGames.Client/wwwroot/js/poecosystem/sim/behavior/neuralPolicy.js';
import { GOAL, scoreGoals, computeBiomechanicalState } from '../../../src/PoMiniGames.Client/wwwroot/js/poecosystem/sim/behavior/utility.js';
import { createTribeGoapPlanner, planPackFlank, planDebrisDetour } from '../../../src/PoMiniGames.Client/wwwroot/js/poecosystem/sim/tribe/goapPlanner.js';
import { scoreDiplomacyRelation } from '../../../src/PoMiniGames.Client/wwwroot/js/poecosystem/sim/tribe/diplomacy.js';
import { computeDopplerRatio } from '../../../src/PoMiniGames.Client/wwwroot/js/poecosystem/render/audio.js';
import { composeTribeMotif, getTribeWaveformBars } from '../../../src/PoMiniGames.Client/wwwroot/js/poecosystem/render/leitmotif.js';
import { ClothBody } from '../../../src/PoMiniGames.Client/wwwroot/js/platform/3d/clothSolver.js';
import { PcgBiomeScatter } from '../../../src/PoMiniGames.Client/wwwroot/js/platform/3d/pcgScatter.js';
import { GEO_PRESETS, synthesizeGeoDem, fetchGeoTwinProfile } from '../../../src/PoMiniGames.Client/wwwroot/js/poecosystem/host/geoTwin.js';
import { synthesizeLocalDispatch } from '../../../src/PoMiniGames.Client/wwwroot/js/poecosystem/host/naturalistChronicler.js';
import { createBrowserRlLab } from '../../../src/PoMiniGames.Client/wwwroot/js/poecosystem/host/rlLab.js';
import { detectEcologicalAnomalies, selectTimelapseHighlights, packDeltaKeyframes, unpackDeltaKeyframes } from '../../../src/PoMiniGames.Client/wwwroot/js/poecosystem/host/anomalyReplay.js';
import { createEntities } from '../../../src/PoMiniGames.Client/wwwroot/js/poecosystem/sim/core/entities.js';
import { TILE_STATE } from '../../../src/PoMiniGames.Client/wwwroot/js/poecosystem/sim/terrain/tiles.js';

test('#1, #4, #5, #6: Ecological fields handle smoke, shallow-water flood, scent diffusion, and hazard flow fields', () => {
  const terrain = generateIsland(7);
  const fields = createEcologicalFields(terrain, { grid: 32 });
  const tileState = new Uint8Array(terrain.size * terrain.size);
  tileState[100 * terrain.size + 100] = TILE_STATE.FIRE;

  fields.depositScent(80, 80, SCENT_CHANNEL.PREDATOR, 0.9);
  for (let k = 0; k < 5; k++) fields.step({ dt: 0.25, windX: 0.5, windZ: 0.1, rain: 0.8, storm: 0.9, tileState });

  assert.ok(fields.sampleScent(80, 80, SCENT_CHANNEL.PREDATOR) > 0);
  const vis = fields.visibilityAt(100, 100);
  assert.ok(vis >= 0.25 && vis <= 1.0);
  assert.equal(typeof fields.needsSmokeEvacuation(100, 100), 'boolean');
  assert.equal(typeof fields.isFloodHazard(5, 5, 0), 'boolean');

  const scentLayer = fields.getLayerGrid('scent');
  assert.equal(scentLayer.side, 32);
  assert.equal(scentLayer.values.length, 32 * 32);

  const flowField = buildHazardFlowField(terrain, [100 * terrain.size + 100], { tileState, maxCost: 120 });
  assert.equal(flowField.cost[100 * terrain.size + 100], 0);
  assert.equal(typeof flowField.stepFrom(100 * terrain.size + 101), 'number');
});

test('#3 & #13: Extended spatial memory and tribal cultural memory snapshot/restore cleanly', () => {
  const ext = createExtendedMemory();
  ext.rememberExtra(1, EXTRA_MEMORY_KIND.SHADE_REFUGE, 420, 100, 'cool canopy');
  assert.equal(ext.recallExtra(1, EXTRA_MEMORY_KIND.SHADE_REFUGE, 150), 420);
  assert.equal(ext.recallExtra(1, EXTRA_MEMORY_KIND.SHADE_REFUGE, 9999), -1);
  assert.equal(ext.summarizeFor(1, 150).length, 1);

  const cult = createTribeCulturalMemory();
  cult.recordEvent(0, 'war', 1, 0.7);
  assert.equal(cult.relationMemory(0, 1).grudge, 0.7);
  cult.recordEvent(0, 'peace', 1, 0.6);
  assert.ok(cult.relationMemory(0, 1).trust > 0.5);
  const snap = cult.snapshot();
  const cult2 = createTribeCulturalMemory();
  cult2.restore(snap);
  assert.deepEqual(cult2.moodOf(0), cult.moodOf(0));
});

test('#14 & #17: INT8 neural policy A/B modes, hot-swap, and browser RL ES lab', () => {
  const ctrl = createNeuralPolicyController({ mode: 'hybrid' });
  assert.deepEqual(POLICY_MODES, ['classic', 'neural', 'hybrid']);
  const meta = ctrl.getMetadata();
  assert.ok(meta.byteSize > 0 && meta.byteSize < 4096);

  const res = ctrl.evaluate({ hunger: 0.9, thirst: 0.1, health: 0.8, threatNear: 0.9, smoke: 0.7, flood: 0.0, stamina: 0.6 });
  const sum = res.probs.reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(sum - 1) < 0.01);

  ctrl.setMode('classic');
  const classic = ctrl.evaluate({ hunger: 0.9, threatNear: 0.9 });
  assert.ok(classic.deltas.every((d) => d === 0));

  const lab = createBrowserRlLab();
  const gen1 = lab.evolveGeneration({ candidates: 4, sigma: 8 });
  assert.equal(gen1.generation, 1);
  assert.ok(gen1.bytes.byteLength < 4096);
  const swapped = ctrl.hotSwap(gen1.bytes);
  assert.equal(swapped.policyId, 'custom-qmlp');
});

test('#1-#14 Utility scoring & #8 biomechanical locomotion state', () => {
  const e = createEntities(4);
  const i = e.alloc();
  e.species[i] = 1; // deer
  e.hunger[i] = 0.5;
  e.thirst[i] = 0.2;
  e.health[i] = 0.35; // injured
  const baseScores = scoreGoals(e, i, { tick: 10, threatDist: Infinity, foodDist: 10, waterDist: 15, mateDist: Infinity, parentDist: Infinity });
  const augScores = scoreGoals(e, i, {
    tick: 10, threatDist: Infinity, foodDist: 10, waterDist: 15, mateDist: Infinity, parentDist: Infinity,
    smokeEvac: true, floodHazard: true, predatorScent: 0.8, injured: true, stamina: 0.2, alarmHeard: true,
    policyDeltas: [0.2, 0, 0, 0, 0.15, 0],
  });
  assert.ok(augScores[GOAL.FLEE] > baseScores[GOAL.FLEE]);
  assert.ok(augScores[GOAL.REST] > baseScores[GOAL.REST]);

  const bio = computeBiomechanicalState(2.2, 0.2, 0.35, 0.2, 0.1);
  assert.equal(bio.injured, true);
  assert.equal(bio.gait, 'limp');
});

test('#10 & #16: GOAP tribal planner, pack flanker, and debris detour', () => {
  const planner = createTribeGoapPlanner();
  const plan = planner.planForTribe({ id: 0, tech: 1, population: 6, wood: 25, stone: 10, food: 30, warriors: 1 }, { buildingCount: 1, atWar: false });
  assert.ok(plan.steps.length >= 1);
  assert.equal(plan.bottleneck, 'food');

  const flank = planPackFlank([{ x: 0, z: 0 }, { x: 1, z: 2 }, { x: 1, z: -2 }], { x: 10, z: 0 }, { x: 2, z: 0 });
  assert.equal(flank[0].role, 'chaser');
  assert.equal(flank[1].role, 'flank-left');
  assert.equal(flank[2].role, 'flank-right');

  const blocked = new Set([5 * 20 + 5]);
  const detour = planDebrisDetour(5 * 20 + 2, 5 * 20 + 8, blocked, 20);
  assert.ok(detour.length >= 1);
  assert.notEqual(detour[0], 5 * 20 + 5);
});

test('#7, #8, #9, #12, #13, #15, #18, #19, #20: Rendering helpers, audio, digital twin, chronicler, anomalies', async () => {
  // #7 flock disturbance ring-buffer, #8 terrain posture IK, #9 cloth & #19 PCG scatter
  const flockSrc = fs.readFileSync(path.resolve('src/PoMiniGames.Client/wwwroot/js/poecosystem/render/flock.js'), 'utf8');
  assert.ok(flockSrc.includes('export function createDisturbanceMemory'));
  const modelsSrc = fs.readFileSync(path.resolve('src/PoMiniGames.Client/wwwroot/js/poecosystem/render/creatureModels.js'), 'utf8');
  assert.ok(modelsSrc.includes('export function computeTerrainPosture'));
  const settSrc = fs.readFileSync(path.resolve('src/PoMiniGames.Client/wwwroot/js/poecosystem/render/settlementMesh.js'), 'utf8');
  assert.ok(settSrc.includes('export function createBannerCloth') && settSrc.includes('export function generateSettlementScatter'));

  // Verify underlying pure cloth & PCG scatter engines directly
  const cloth = new ClothBody({ tier: 'medium', cols: 8, rows: 5, width: 1.0, height: 0.65, pinTopRow: true });
  cloth.step(1 / 60, 2.0, -9.81, 1.5);
  assert.ok(cloth.count > 0);
  const sc = new PcgBiomeScatter({ seed: 42, tier: 'medium' }).generate({ areaSize: 24, count: 18, minSpacing: 2.2 });
  assert.equal(sc.drawCalls, 1);

  // #12 Doppler
  assert.ok(computeDopplerRatio(20) > 1.0);
  assert.ok(computeDopplerRatio(-20) < 1.0);

  // #13 tribal motif & waveform
  const motif = composeTribeMotif(1, 2, 'triumph', false);
  assert.equal(motif.notes.length, 5);
  assert.equal(getTribeWaveformBars(1, 'triumph', false, 1.2).length, 6);

  // #15 diplomacy scorer & local chronicler
  const dip = scoreDiplomacyRelation({ id: 0, food: 20, wood: 10, stone: 5, tech: 1, casualtyCount: 0 }, { id: 1, food: 80, wood: 60, stone: 20, tech: 0 }, 0.6);
  assert.ok(dip.warScore > 0.5);
  const dispatch = synthesizeLocalDispatch([{ text: 'Wolves moved north' }], { year: 4, alive: 90, counts: [40, 20, 10, 20], weather: { name: 'Storm' } });
  assert.equal(dispatch.provider, 'local');

  // #18 geospatial digital twin
  assert.ok(GEO_PRESETS.length >= 5);
  const dem = synthesizeGeoDem(44.4, -110.5, 16);
  const profile = await fetchGeoTwinProfile({ presetId: 'yellowstone', targetSize: 16, fetchImpl: null, storage: null });
  const baseIsland = generateIsland(19);
  const twinIsland = generateIslandFromGeo(19, { ...profile, heights: dem.heights });
  assert.notEqual(twinIsland.hash, baseIsland.hash);
  assert.equal(twinIsland.geoMeta.id, 'yellowstone');

  // #20 anomaly detector & delta keyframes
  const years = [
    [0, 50, 25, 8, 15, 0, 1100],
    [1, 52, 26, 8, 16, 0, 1100],
    [2, 54, 27, 9, 17, 1, 1100],
    [3, 12, 8, 0, 10, 1, 850],
  ];
  const anomalies = detectEcologicalAnomalies(years, [{ year: 3, kind: 'war', text: 'Border war' }]);
  assert.ok(anomalies.some((a) => a.kind === 'extinction'));
  assert.ok(selectTimelapseHighlights(anomalies, 3).length <= 3);
  const kfs = [{ year: 10, tick: 6000, counts: [40, 20, 5, 12] }, { year: 20, tick: 12000, counts: [45, 22, 6, 14] }];
  const roundtrip = unpackDeltaKeyframes(packDeltaKeyframes(kfs));
  assert.deepEqual(roundtrip, kfs);
});

test('CSS guardrail: PoEcosystem CSS keeps exactly 2 files, zero hex literals, GPU-only transitions', () => {
  const dir = path.resolve('src/PoMiniGames.Client/wwwroot/css/poecosystem');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.css')).sort();
  assert.deepEqual(files, ['00-core.css', '10-hud-panels.css']);
  const hudCss = fs.readFileSync(path.join(dir, '10-hud-panels.css'), 'utf8');
  const markerIdx = hudCss.indexOf('Top-20 GPU-composited micro-interactions');
  assert.ok(markerIdx > 0);
  const added = hudCss.slice(markerIdx);
  assert.equal(/#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3})\b/.test(added), false);
  const transitions = added.match(/transition\s*:[^;]+;/g) || [];
  for (const t of transitions) {
    assert.equal(/\b(width|height|top|left|right|bottom|margin|padding|max-height)\b/.test(t), false);
  }
});
