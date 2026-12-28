import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { createNavGrid } from '../../../src/PoMiniGames.Client/wwwroot/js/pozombie/nav.js';
import { createDemoAi, STAIRS_HOLD_SECONDS } from '../../../src/PoMiniGames.Client/wwwroot/js/pozombie/demoAi.js';
import {
    createWeaponState, PISTOL_TOTAL_BULLETS, stepWeapon, triggerReload, tryFire, WEAPONS,
} from '../../../src/PoMiniGames.Client/wwwroot/js/pozombie/weapons.js';
import {
    createRagdollState, pushCorpseFromBody, sampleCorpseElevation, separateCorpses, stepRagdoll,
} from '../../../src/PoMiniGames.Client/wwwroot/js/pozombie/ragdoll.js';
import {
    ARCHETYPES, assertRunInvariants, createRunState, getWaveConfig, pickArchetype,
    recordKill, stepWaveDirector, STREAK_WINDOW_SECONDS, waveForTime,
} from '../../../src/PoMiniGames.Client/wwwroot/js/pozombie/waves.js';
import {
    computeAtmosphereState, nextWeatherPreset, WEATHER_ORDER, WEATHER_PRESETS,
} from '../../../src/PoMiniGames.Client/wwwroot/js/pozombie/weather.js';
import { createClothState, stepClothState } from '../../../src/PoMiniGames.Client/wwwroot/js/pozombie/cloth.js';
import { createPacingDirector } from '../../../src/PoMiniGames.Client/wwwroot/js/pozombie/director.js';
import {
    createRunTelemetry, generateTacticalTip, sampleGhostPose,
} from '../../../src/PoMiniGames.Client/wwwroot/js/pozombie/telemetry.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..', '..', '..');

test('weapons: starts with 50-bullet pistol, no reload, permanently switches to knife', () => {
    const state = createWeaponState();
    assert.equal(state.weaponId, 'pistol');
    assert.equal(state.ammo, 50);
    assert.equal(state.maxAmmo, 50);
    assert.equal(triggerReload(state), false);

    let switched = false;
    for (let i = 0; i < PISTOL_TOTAL_BULLETS; i++) {
        const res = tryFire(state);
        assert.ok(res?.fired);
        assert.equal(res.weapon.id, 'pistol');
        if (i === PISTOL_TOTAL_BULLETS - 1) {
            assert.equal(res.switchedToKnife, true);
            switched = true;
        }
        stepWeapon(state, WEAPONS.pistol.fireInterval + 0.01);
    }
    assert.equal(switched, true);
    assert.equal(state.weaponId, 'knife');
    assert.equal(state.ammo, 0);
    assert.equal(state.maxAmmo, 0);
    assert.equal(triggerReload(state), false);

    // Unlimited knife swings for the rest of the game
    for (let i = 0; i < 10; i++) {
        const res = tryFire(state);
        assert.ok(res?.fired);
        assert.equal(res.weapon.id, 'knife');
        assert.equal(res.weapon.isMelee, true);
        assert.ok(state.slashAnim > 0);
        stepWeapon(state, WEAPONS.knife.fireInterval + 0.01);
    }
    assert.equal(state.weaponId, 'knife');
});

test('ragdoll: collapses flat, stays persistent, and is shoved & spun by walking zombies', () => {
    const z = { x: 0, y: -2.85, z: -10, yawDeg: 0, arch: ARCHETYPES.shambler, dead: true };
    z.ragdoll = createRagdollState(z, { dir: { x: 0, y: 0, z: -1 }, isHeadshot: true }, () => 0.3);
    assert.equal(z.ragdoll.fallSign, -1, 'front shot should knock zombie backward');

    // Step 1.8s so gravity collapse + bounce settles flat onto the leaf litter.
    for (let i = 0; i < 60; i++) stepRagdoll(z, 0.03, null);
    assert.ok(Math.abs(z.ragdoll.pitchDeg) >= 85, `Expected fallen corpse pitch >= 85, got ${z.ragdoll.pitchDeg}`);
    assert.equal(z.ragdoll.settled, true);
    assert.ok(z.ragdoll.lieLift > 0.1, 'fallen corpse should rest above leaf litter surface');

    const startX = z.x;
    const startZ = z.z;
    const startYaw = z.yawDeg;

    // A living zombie walks straight through the corpse for 0.6s, pushing it aside & spinning it.
    for (let i = 0; i < 30; i++) {
        const mx = 0.12;
        const mz = -10.8 + i * 0.05;
        pushCorpseFromBody(z, mx, mz, 0.45, 0, 2.4, 0.02);
        stepRagdoll(z, 0.02, null);
    }
    const disp = Math.hypot(z.x - startX, z.z - startZ);
    assert.ok(disp > 0.25, `Expected walking zombie to push corpse > 0.25m, got ${disp.toFixed(3)}m`);
    assert.notEqual(Math.round(z.yawDeg - startYaw), 0, 'clipping a corpse should spin its yaw angle');

    // Stacked corpses placed directly on top of each other separate cleanly side-by-side.
    const z2 = { x: z.x + 0.05, y: -2.85, z: z.z, yawDeg: 20, arch: ARCHETYPES.runner, dead: true };
    z2.ragdoll = createRagdollState(z2, { dir: { x: 0.2, y: 0, z: -1 }, isHeadshot: false }, () => 0.7);
    for (let i = 0; i < 40; i++) stepRagdoll(z2, 0.03, null);
    z2.x = z.x + 0.06;
    z2.z = z.z + 0.02;
    const dBefore = Math.hypot(z.x - z2.x, z.z - z2.z);
    for (let i = 0; i < 30; i++) separateCorpses([z, z2], 0.03, null);
    const dAfter = Math.hypot(z.x - z2.x, z.z - z2.z);
    assert.ok(dAfter > dBefore, `Expected separateCorpses to spread bodies apart (${dBefore.toFixed(2)} -> ${dAfter.toFixed(2)})`);
});

test('waves: no enemy drops powerups or pickups (pure survival)', () => {
    for (const arch of [ARCHETYPES.shambler, ARCHETYPES.runner, ARCHETYPES.brute]) {
        const run = createRunState();
        const k = recordKill(run, arch, true);
        assert.equal(k.dropKind, null, `${arch.id} must not drop any pickup/powerup`);
    }
});

test('waves: ~60s fast-paced escalation unlocks Runner in W2 and Brute in W3+', () => {
    assert.equal(waveForTime(0), 1);
    assert.equal(waveForTime(15), 2);
    assert.equal(waveForTime(32), 3);
    assert.equal(waveForTime(50), 4);
    assert.equal(waveForTime(66), 5);

    const w1 = getWaveConfig(1);
    const w3 = getWaveConfig(3);
    const w4 = getWaveConfig(4);
    assert.equal(w1.runnerChance, 0);
    assert.equal(w1.bruteChance, 0);
    assert.ok(w3.bruteChance > 0);
    assert.ok(w4.maxActive > w3.maxActive);
    assert.ok(w4.spawnInterval < w3.spawnInterval);
    assert.ok(w4.speedScale > w3.speedScale);

    assert.equal(pickArchetype(1, () => 0.99).id, 'shambler');
    assert.equal(pickArchetype(3, () => 0.01).id, 'brute');
});

test('waves: kill-streak multiplier, decay, zero drops, and invariants', () => {
    const run = createRunState();
    const k1 = recordKill(run, ARCHETYPES.shambler, false);
    assert.equal(k1.streak, 1);
    assert.equal(k1.points, 100);
    assert.equal(k1.dropKind, null);

    const k2 = recordKill(run, ARCHETYPES.brute, true);
    assert.equal(k2.streak, 2);
    assert.equal(k2.points, Math.round(350 * 1.5 * 2));
    assert.equal(k2.dropKind, null, 'No pickups or powerups should drop');
    assert.equal(assertRunInvariants(run), true);

    stepWaveDirector(run, STREAK_WINDOW_SECONDS + 0.1, 0);
    assert.equal(run.streak, 0);
});

test('nav: yard-nav.json decodes cleanly with visible front-treeline spawns', () => {
    const navPath = path.join(repoRoot, 'src/PoMiniGames.Client/wwwroot/models/pozombie/yard-nav.json');
    const data = JSON.parse(fs.readFileSync(navPath, 'utf8'));
    const nav = createNavGrid(data);
    assert.equal(nav.spawn.forestSpawns.length, 6);
    assert.ok(nav.isWalkable(nav.spawn.player.x, nav.spawn.player.z));

    for (const sp of nav.spawn.forestSpawns) {
        assert.ok(sp.x >= -6 && sp.x <= 8, `Spawn x=${sp.x} should stay in front treeline (not behind porch)`);
        assert.ok(sp.z <= -15, `Spawn z=${sp.z} should emerge from forest treeline`);
        const d = nav.getDistanceMeters(sp.x, sp.z);
        assert.ok(d > 10 && d < 50, `Expected forest spawn (${sp.x},${sp.z}) within 10..50m of stairs, got ${d}m`);
        const dir = nav.getFlowDir(sp.x, sp.z, nav.spawn.player.x, nav.spawn.player.z);
        const len = Math.hypot(dir.x, dir.z);
        assert.ok(len > 0.9 && len < 1.1, 'flow direction should be normalized');
    }
});

test('demoAi: holds top of stairs shooting pistol for 5s, then charges into melee with knife', () => {
    const fakeNav = {
        spawn: {
            player: { x: 0, y: 0, z: -0.25, yawDeg: 8, pitchDeg: -10 },
            yardWaypoints: [{ x: 0, y: -2.85, z: -10 }],
        },
    };
    const ai = createDemoAi(fakeNav);
    const player = {
        state: { pos: { x: 0, y: 0, z: -0.25 }, yawDeg: 8, pitchDeg: -10, hp: 100 },
        getEyePosition() { return { x: this.state.pos.x, y: this.state.pos.y + 1.65, z: this.state.pos.z }; },
    };
    const weapon = { weaponId: 'pistol', ammo: 50, reloadRemaining: 0 };

    for (let i = 0; i < 20; i++) {
        const inp = ai.step(0.1, player, [], weapon);
        assert.equal(inp.moveX, 0);
        assert.equal(inp.moveForward, 0);
        assert.equal(inp.reload, false);
    }

    const zombie = { dead: false, x: -1.0, y: -2.85, z: -14.0, arch: ARCHETYPES.shambler };
    let firedCount = 0;
    for (let i = 0; i < 48; i++) {
        const inp = ai.step(0.1, player, [zombie], weapon);
        player.state.yawDeg += inp.yawDelta;
        player.state.pitchDeg += inp.pitchDelta;
        assert.equal(inp.moveX, 0);
        assert.equal(inp.moveForward, 0);
        if (inp.fire) firedCount++;
    }
    assert.ok(firedCount > 0, 'Demo AI should shoot pistol during the 5s stairs hold');

    // After 5.0s, descends
    let movedDown = false;
    for (let i = 0; i < 5; i++) {
        const inp = ai.step(0.1, player, [zombie], weapon);
        if (Math.hypot(inp.moveX, inp.moveForward) > 0.1) movedDown = true;
    }
    assert.equal(movedDown, true, `Demo AI should descend stairs after ${STAIRS_HOLD_SECONDS}s`);

    // Knife mode: rushes forward toward distant zombie and slashes when close
    ai.reset();
    const knifeWeapon = { weaponId: 'knife', ammo: 0, reloadRemaining: 0 };
    const rush = ai.step(0.1, player, [zombie], knifeWeapon);
    assert.ok(Math.hypot(rush.moveX, rush.moveForward) > 0.5, 'Knife AI should immediately pursue zombies');
    assert.equal(rush.reload, false);

    const closeZombie = { dead: false, x: 0, y: 0, z: -2.0, arch: ARCHETYPES.shambler };
    player.state.yawDeg = 0;
    player.state.pitchDeg = 0;
    const slash = ai.step(0.1, player, [closeZombie], knifeWeapon);
    assert.equal(slash.fire, true, 'Knife AI should slash zombie within melee range');
});

test('weather: 4 PCG presets cycle cleanly and autumn shifts toward dusk on Wave 3+', () => {
    assert.deepEqual(WEATHER_ORDER, ['autumn', 'dusk', 'rain', 'bloodmoon']);
    let cur = 'autumn';
    for (let i = 0; i < 4; i++) {
        assert.ok(WEATHER_PRESETS[cur]);
        cur = nextWeatherPreset(cur);
    }
    assert.equal(cur, 'autumn');

    const w1 = computeAtmosphereState('autumn', 1, 5);
    const w4 = computeAtmosphereState('autumn', 4, 55);
    assert.ok(w4.duskShift > w1.duskShift);
    assert.ok(w4.porchLampIntensity > w1.porchLampIntensity);
    assert.equal(w4.flashlightAuto, true);

    const rain = computeAtmosphereState('rain', 1, 5);
    assert.ok(rain.rainIntensity > 0.8 && rain.wetness > 0.7);
    const moon = computeAtmosphereState('bloodmoon', 1, 5);
    assert.equal(moon.flashlightAuto, true);
});

test('cloth: XPBD solver stays finite and bounded under extreme wind and spin', () => {
    const c = createClothState(7);
    for (let i = 0; i < 80; i++) {
        const out = stepClothState(c, 15, -12, 320, 8, -7, 0.1);
        assert.ok(Number.isFinite(out.coatPitch) && Math.abs(out.coatPitch) <= 32);
        assert.ok(Number.isFinite(out.coatRoll) && Math.abs(out.coatRoll) <= 32);
        assert.ok(Number.isFinite(out.hairLagX) && Math.abs(out.hairLagX) <= 18);
        assert.ok(Number.isFinite(out.sleeveSwing) && Math.abs(out.sleeveSwing) <= 18);
    }
});

test('director: adapts tension across ~60s and eases on low HP / knife transition', () => {
    const dir = createPacingDirector();
    const early = dir.evaluate({ elapsed: 5, wave: 1, hp: 100, ammo: 50, isMelee: false, activeZombies: 3, streak: 4, kills: 4 });
    const late = dir.evaluate({ elapsed: 58, wave: 4, hp: 90, ammo: 15, isMelee: false, activeZombies: 10, streak: 3, kills: 20 });
    assert.ok(late.tensionTarget > early.tensionTarget);
    assert.ok(early.spawnIntervalMult < 1.0, 'cruising player should tighten spawn interval');

    const lowHp = dir.evaluate({ elapsed: 30, wave: 2, hp: 20, ammo: 12, isMelee: false, activeZombies: 8, streak: 0, kills: 8 });
    assert.ok(lowHp.spawnIntervalMult > 1.0, 'low HP should ease spawn interval');

    const knife = dir.evaluate({ elapsed: 40, wave: 3, hp: 70, ammo: 0, isMelee: true, activeZombies: 7, streak: 1, kills: 12 });
    assert.ok(knife.spawnIntervalMult > 1.0, 'knife transition should grant brief breather');
});

test('telemetry: builds compact SVG heatmap summary, coach tip, and interpolates ghost pose', () => {
    const tel = createRunTelemetry();
    tel.samplePath(0, 0, 0, -0.25, 8);
    tel.samplePath(0.6, -1.2, -1.4, -4.5, 16);
    tel.samplePath(1.2, -2.0, -2.8, -8.5, 22);
    tel.recordKill(-1.5, -11, true, false);
    tel.recordKill(-2.5, -9, false, true);
    tel.recordAmmoEmpty(-2.0, -8.5, 1.1);
    tel.recordDeath(-2.0, -8.5, 1.2);

    const summary = tel.buildSummary({ score: 1250, wave: 2, kills: 2, headshots: 1, survivalSeconds: 32, weatherId: 'dusk' });
    assert.ok(JSON.stringify(summary).length < 4096);
    assert.equal(summary.killDots.length, 2);
    assert.equal(summary.knifeKills, 1);
    assert.equal(summary.headshotPct, 50);
    assert.ok(summary.ammoEmptyDot && summary.deathDot);
    assert.ok(summary.coachTip.length > 12);

    const mid = sampleGhostPose(tel.getGhostPath(), 0.9);
    assert.ok(mid.z < -4.5 && mid.z > -8.5);
    assert.ok(generateTacticalTip({ kills: 0 }).length > 10);
});

test('nav pressure field & ragdoll corpse elevation & demoAi LOS check', () => {
    const navPath = path.join(repoRoot, 'src/PoMiniGames.Client/wwwroot/models/pozombie/yard-nav.json');
    const data = JSON.parse(fs.readFileSync(navPath, 'utf8'));
    const nav = createNavGrid(data);
    nav.updateCrowdDensity([{ dead: false, x: 0, z: -12 }, { dead: false, x: 0.2, z: -12.1 }]);
    const flankL = nav.getFlankFlowDir(0, -14, 0, -0.25, -1);
    const flankR = nav.getFlankFlowDir(0, -14, 0, -0.25, 1);
    assert.notEqual(flankL.x.toFixed(2), flankR.x.toFixed(2), 'opposing flankers should diverge');

    const c = { x: 0, y: -2.85, z: -10, yawDeg: 0, arch: ARCHETYPES.shambler, dead: true };
    c.ragdoll = createRagdollState(c, { dir: { x: 0, y: 0, z: -1 } }, () => 0.5);
    for (let i = 0; i < 60; i++) stepRagdoll(c, 0.03, null);
    assert.equal(sampleCorpseElevation(10, 10, [c]), 0);
    const lift = sampleCorpseElevation(c.x, c.z, [c]);
    assert.ok(lift > 0 && lift <= 0.28, `expected bounded corpse pile lift, got ${lift}`);

    const ai = createDemoAi(nav);
    const player = {
        state: { pos: { x: 0, y: 0, z: -0.25 }, yawDeg: 0, pitchDeg: -10, hp: 100 },
        getEyePosition() { return { x: this.state.pos.x, y: this.state.pos.y + 1.65, z: this.state.pos.z }; },
    };
    const zombie = { dead: false, x: 0, y: -2.85, z: -12.0, arch: ARCHETYPES.shambler };
    const blockedWall = { raycastWorld: () => 2.0 };
    const inp = ai.step(0.1, player, [zombie], { weaponId: 'pistol', ammo: 50, reloadRemaining: 0 }, blockedWall);
    assert.equal(inp.fire, false, 'Demo AI must not shoot through walls when collision LOS is blocked');
});
