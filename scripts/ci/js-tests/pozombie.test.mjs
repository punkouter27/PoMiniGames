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
    ARCHETYPES, assertRunInvariants, createRunState, getWaveConfig, pickArchetype,
    pickDropKind, recordKill, stepWaveDirector, STREAK_WINDOW_SECONDS, waveForTime,
} from '../../../src/PoMiniGames.Client/wwwroot/js/pozombie/waves.js';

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

test('waves: drops are strictly medkit-only (no gun/ammo pickups)', () => {
    for (const hp of [100, 70, 50, 20]) {
        for (const r of [0.0, 0.25, 0.5, 0.75, 0.99]) {
            assert.equal(pickDropKind(hp, () => r), 'medkit');
        }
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

test('waves: kill-streak multiplier, decay, Brute guaranteed medkit drop, and invariants', () => {
    const run = createRunState();
    const k1 = recordKill(run, ARCHETYPES.shambler, false, 100, () => 0.99);
    assert.equal(k1.streak, 1);
    assert.equal(k1.points, 100);
    assert.equal(k1.dropKind, null);

    const k2 = recordKill(run, ARCHETYPES.brute, true, 50, () => 0.1);
    assert.equal(k2.streak, 2);
    assert.equal(k2.points, Math.round(350 * 1.5 * 2));
    assert.equal(k2.dropKind, 'medkit', 'Brute should always drop a medkit');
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
        const inp = ai.step(0.1, player, [], [], weapon);
        assert.equal(inp.moveX, 0);
        assert.equal(inp.moveForward, 0);
        assert.equal(inp.reload, false);
    }

    const zombie = { dead: false, x: -1.0, y: -2.85, z: -14.0, arch: ARCHETYPES.shambler };
    let firedCount = 0;
    for (let i = 0; i < 48; i++) {
        const inp = ai.step(0.1, player, [zombie], [], weapon);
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
        const inp = ai.step(0.1, player, [zombie], [], weapon);
        if (Math.hypot(inp.moveX, inp.moveForward) > 0.1) movedDown = true;
    }
    assert.equal(movedDown, true, `Demo AI should descend stairs after ${STAIRS_HOLD_SECONDS}s`);

    // Knife mode: rushes forward toward distant zombie and slashes when close
    ai.reset();
    const knifeWeapon = { weaponId: 'knife', ammo: 0, reloadRemaining: 0 };
    const rush = ai.step(0.1, player, [zombie], [], knifeWeapon);
    assert.ok(Math.hypot(rush.moveX, rush.moveForward) > 0.5, 'Knife AI should immediately pursue zombies');
    assert.equal(rush.reload, false);

    const closeZombie = { dead: false, x: 0, y: 0, z: -2.0, arch: ARCHETYPES.shambler };
    player.state.yawDeg = 0;
    player.state.pitchDeg = 0;
    const slash = ai.step(0.1, player, [closeZombie], [], knifeWeapon);
    assert.equal(slash.fire, true, 'Knife AI should slash zombie within melee range');
});
