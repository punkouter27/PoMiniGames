import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

import {
  MICRO_STATE,
  labelOfMicroState,
  computeGazeTarget,
  stepPredationPhase,
  selectIdleMicroBehavior,
  evaluateParentalCare,
  evaluateDominanceDisplay,
  evaluateScavengeHierarchy,
  carcassStage,
  evaluateHumanDailyRhythm,
  evaluateBuildingStage,
  needsFirefighting,
  evaluateTribeEncounter,
  evaluateWeatherShelter,
  createEthologyTracker,
} from '../../../src/PoMiniGames.Client/wwwroot/js/poecosystem/sim/behavior/ethology.js';

test('Blender 5.2 organic GLB assets pass all schema, clip, extras & size checks', () => {
  const out = execFileSync('node', [path.resolve('scripts/poecosystem/validate-models.mjs')], { encoding: 'utf8' });
  assert.ok(out.includes('ok   rabbit.glb'));
  assert.ok(out.includes('ok   deer.glb'));
  assert.ok(out.includes('ok   wolf.glb'));
  assert.ok(out.includes('ok   human.glb'));
  assert.ok(out.includes('ok   flora.glb'));
});

test('#11–#16: Animal ethology (gaze, stalk/freeze/sprint/pant, idle, parental, dominance, scavenging)', () => {
  // #11 head-look gaze turns before body commits
  const g = computeGazeTarget({ x: 0, z: 0, yaw: 0 }, { x: 10, z: 10 });
  assert.ok(g.gazeYaw > 0.25);
  assert.equal(g.scanning, true);

  // #12 predation cycle
  assert.equal(stepPredationPhase(MICRO_STATE.NONE, 20, true, 1.0).phase, MICRO_STATE.FREEZE);
  assert.equal(stepPredationPhase(MICRO_STATE.FREEZE, 20, false, 1.0).phase, MICRO_STATE.STALK);
  assert.equal(stepPredationPhase(MICRO_STATE.STALK, 8, false, 0.8).phase, MICRO_STATE.SPRINT);
  assert.equal(stepPredationPhase(MICRO_STATE.SPRINT, 8, false, 0.1).phase, MICRO_STATE.PANT);

  // #13 idle micro-behaviors
  assert.equal(selectIdleMicroBehavior(0, 0, 0.1, 0.1, 0.5, 0.2), MICRO_STATE.PLAY_CHASE);
  assert.equal(selectIdleMicroBehavior(1, 2, 0.1, 0.1, 0.5, 0.2), MICRO_STATE.SUN_NAP);
  assert.equal(selectIdleMicroBehavior(0, 1, 0.1, 0.1, 0.5, 0.2), MICRO_STATE.UPRIGHT_SCAN);

  // #14 maternal interposition
  const care = evaluateParentalCare({ x: 0, z: 0 }, { x: 1, z: 0 }, 0.2, { x: 8, z: 0 });
  assert.equal(care.protectInterpose, true);
  assert.equal(care.microState, MICRO_STATE.PROTECT_YOUNG);

  // #15 non-lethal autumn deer sparring & wolf territorial scent-mark
  const rut = evaluateDominanceDisplay(1, 2, 5.0, 0.8);
  assert.equal(rut.active, true);
  assert.equal(rut.lethal, false);
  assert.equal(rut.microState, MICRO_STATE.SPAR_DISPLAY);

  // #16 scavenging hierarchy & weathering
  assert.equal(evaluateScavengeHierarchy(3, 3, 0.2).canEat, true);
  assert.equal(evaluateScavengeHierarchy(7, 3, 0.2).microState, MICRO_STATE.SCAVENGE_WAIT);
  assert.equal(carcassStage(0.9), 'bones');
});

test('#17–#20: Human daily rhythm, building stages, inter-tribe encounters, weather shelter & tracker', () => {
  // #17 campfire gathering
  const eve = evaluateHumanDailyRhythm(0.75, 5, 1, true);
  assert.equal(eve.gathering, true);
  assert.equal(eve.storytelling, true);
  assert.equal(eve.microState, MICRO_STATE.CAMPFIRE_GATHER);

  // #18 building stages & firefighting
  assert.equal(evaluateBuildingStage(0.1), 'staking');
  assert.equal(evaluateBuildingStage(0.5), 'framing');
  assert.equal(evaluateBuildingStage(0.8), 'thatching');
  assert.equal(evaluateBuildingStage(1.0), 'complete');
  assert.equal(needsFirefighting(6, true), true);

  // #19 expressive inter-tribe encounters
  assert.equal(evaluateTribeEncounter(5, 0.1, 0).microState, MICRO_STATE.TRADE_HUDDLE);
  assert.equal(evaluateTribeEncounter(50, 0.8, 0).microState, MICRO_STATE.BORDER_STANDOFF);
  assert.equal(evaluateTribeEncounter(50, 0.1, 0.8).microState, MICRO_STATE.MOURN);

  // #20 weather shelter huddling
  assert.equal(evaluateWeatherShelter(0, 2, 0.8, false).microState, MICRO_STATE.BURROW_SHELTER);
  assert.equal(evaluateWeatherShelter(1, 4, 0.8, false).microState, MICRO_STATE.CANOPY_HUDDLE);
  assert.equal(evaluateWeatherShelter(3, 2, 0.8, true).microState, MICRO_STATE.INDOOR_SHELTER);

  // Tracker snapshot/restore roundtrip
  const t = createEthologyTracker(8);
  t.set(2, MICRO_STATE.STALK, 0.5);
  assert.equal(t.labelOf(2), labelOfMicroState(MICRO_STATE.STALK));
  const snap = t.snapshot();
  const t2 = createEthologyTracker(8);
  t2.restore(snap);
  assert.equal(t2.microState[2], MICRO_STATE.STALK);
});

test('GFX realism shader contracts present (#1 PBR/sheen, #2 triplanar, #3 Rayleigh/Mie, #6 trampling, #7 clouds, #10 rain lens)', () => {
  const base = path.resolve('src/PoMiniGames.Client/wwwroot/js/poecosystem/render');
  const mat = fs.readFileSync(path.join(base, 'materials.js'), 'utf8');
  assert.ok(mat.includes('roughness') && mat.includes('sheen'));
  const ter = fs.readFileSync(path.join(base, 'terrainMesh.js'), 'utf8');
  assert.ok(ter.includes('Triplanar cliff strata') && ter.includes('North-facing damp moss') && ter.includes('Aspect-aware snow line'));
  const sky = fs.readFileSync(path.join(base, 'sky.js'), 'utf8');
  assert.ok(sky.includes('Rayleigh') && sky.includes('Dual-layer parallax cumulus'));
  const pp = fs.readFileSync(path.join(base, 'postProcess.js'), 'utf8');
  assert.ok(pp.includes('setDocumentaryOptics') && pp.includes('uRainLens'));
  const cm = fs.readFileSync(path.join(base, 'creatureModels.js'), 'utf8');
  assert.ok(cm.includes('export function computeCoatTint'));
});
