// PoCapitol's Courtyard map: the nav grid, the map built from it, and the wave sim on top of the
// shared engine. Runs on a made-up courtyard in the real file format (syntheticNav), so it does
// not depend on the scan. Also checks that borrowing the engine leaves Capitol's own geometry intact.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { register, registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import os from 'node:os';
import { Worker, isMainThread, parentPort } from 'node:worker_threads';

const root = path.resolve(import.meta.dirname, '../../../src/PoMiniGames.Client/wwwroot');
const yuka = pathToFileURL(path.join(root, 'lib/yuka/yuka.module.js')).href;
// The browser maps `yuka` with an import map; Node needs the same mapping before world.js loads.
if (typeof registerHooks === 'function') {
    registerHooks({
        resolve(s, c, next) {
            if (s === 'yuka') return { url: yuka, shortCircuit: true };
            return next(s, c);
        },
    });
} else {
    register('data:text/javascript,' + encodeURIComponent(
        `export async function resolve(s, c, next) { if (s === 'yuka') return { url: ${JSON.stringify(yuka)}, shortCircuit: true }; return next(s, c); }`));
}
const js = name => import(pathToFileURL(path.join(root, 'js/pocapitol', name)).href);
const [{ createNav, syntheticNav }, { buildCourtyardMap, WAVE_COUNT, WAVE_SIZES, CROWD }, sim, world] =
    await Promise.all([js('courtyard/nav.js'), js('courtyard/map.js'), js('courtyard/sim.js'), js('world.js')]);

const DT = 1 / 30;
const json = syntheticNav();
const nav = createNav(json);
const map = buildCourtyardMap(json);

/** A new courtyard attempt with the map active; call world.useMap(null) afterwards. */
const attempt = (difficulty = 'standard', role = 'raider') => {
    world.useMap(map);
    return sim.createCourtyardAttempt(map, difficulty, role);
};
const run = (state, seconds, each = () => {}) => {
    for (let t = 0; t < seconds && state.status === 'active'; t += DT) {
        each(state);
        sim.advanceCourtyard(state, { x: 0, z: 0 }, DT);
    }
};
const nearest = (state, from) => state.enemies.filter(e => e.health > 0)
    .reduce((best, e) => { const d = Math.hypot(e.x - from.x, e.z - from.z); return d < best.d ? { e, d } : best; }, { e: null, d: Infinity });

if (isMainThread) {
after(() => stopBalancePool());
test('nav grid: parses the bit-packed mask and walking surface', () => {
    assert.equal(nav.cols * nav.cell, 60);
    assert.ok(nav.walkable(0, 5), 'open floor');
    assert.ok(nav.walkable(0, -2), 'the doorway is cut through the building face');
    assert.ok(!nav.walkable(-20, -3), 'the building face is blocked');
    assert.ok(!nav.walkable(-11, 15), 'a planter is blocked');
    assert.ok(!nav.walkable(-100, 5) && !nav.walkable(0, 500), 'outside the grid is blocked');
    assert.ok(Math.abs(nav.height(0, 5)) < 0.01, 'floor at y = 0');
    assert.ok(nav.height(0, 70) < -0.07, 'the lawn sits lower');
    assert.ok(nav.slope(0, 5) < 0.01);
});

test('nav grid: clearLine, flow field and routing go round obstacles', () => {
    assert.ok(nav.clear(0, 2, 10, 10));
    assert.ok(!nav.clear(0, 20, 0, 45), 'the planter at z 34..36 is in the way');
    assert.ok(!nav.clear(0, 5, 0, -8), 'the wall is in the way of a line through the building');
    const field = nav.field([{ x: 0, z: 60 }]);
    assert.equal(field[nav.index(0, 60)], 0);
    assert.ok(field[nav.index(0, 5)] > field[nav.index(0, 40)], 'nearer the source is lower');
    assert.equal(field[nav.index(-11, 15)], -1, 'a blocked cell is unreachable');
    // Walking the route from the doorway to the far end never steps onto a blocked cell.
    const actor = { x: 0, z: 1 }, goal = { x: 0, z: 60 };
    for (let i = 0; i < 400 && Math.hypot(goal.x - actor.x, goal.z - actor.z) > 1; i++) {
        const next = nav.route(actor, field, goal);
        assert.ok(next, 'a route exists');
        const d = Math.hypot(next.x - actor.x, next.z - actor.z) || 1;
        actor.x += (next.x - actor.x) / d * Math.min(d, 0.5); actor.z += (next.z - actor.z) / d * Math.min(d, 0.5);
        assert.ok(nav.walkable(actor.x, actor.z), `walked onto blocked ground at ${actor.x}, ${actor.z}`);
    }
    assert.ok(Math.hypot(goal.x - actor.x, goal.z - actor.z) <= 1, 'arrived');
});

test('nav grid: rejects a file it cannot read', () => {
    assert.throws(() => createNav({ ...json, version: 2 }));
    assert.throws(() => createNav({ ...json, blocked: '' }));
    assert.throws(() => createNav(null));
});

test('map: player at the entrance facing out, enemy zones at the far end', () => {
    assert.ok(nav.walkable(map.player.x, map.player.z));
    assert.ok(map.zones.every(z => nav.walkable(z.x, z.z) && z.z > 50), 'enemy zones are on the lawn');
    // aim(yaw) is (-sin yaw, -cos yaw): +z is "out across the courtyard".
    assert.ok(-Math.cos(map.yaw) > 0.9, 'the raider starts facing the enemy end');
    assert.equal(map.lineDefs.length, WAVE_COUNT);
    assert.ok(WAVE_SIZES.standard.reduce((a, b) => a + b) <= world.MAX_POLICE, 'every wave fits the police pool');
});

test('attempt: raider at the entrance, crowd round them, nobody police yet', () => {
    const state = attempt();
    try {
        assert.equal(state.map, 'courtyard');
        assert.ok(Math.hypot(state.player.x - map.player.x, state.player.z - map.player.z) < 0.01);
        assert.equal(state.companions.length, CROWD - 1);
        assert.ok(state.companions.every(c => nav.walkable(c.x, c.z)), 'the crowd starts on open ground');
        assert.ok(state.companions.every(c => Math.hypot(c.x - state.player.x, c.z - state.player.z) < 32), 'and starts near the entrance');
        assert.equal(state.enemies.length, 0);
        assert.equal(state.lines.length, WAVE_COUNT);
        assert.equal(state.weapon, 'mg', 'the raider keeps the machine gun');
    } finally { world.useMap(null); }
});

test('police: come in from the far end in waves and advance on the player', () => {
    const state = attempt();
    try {
        run(state, sim.FIRST_WAVE_AT + 1);
        assert.ok(state.enemies.length > 0, 'the first wave has arrived');
        assert.ok(state.enemies.every(e => nav.walkable(e.x, e.z)));
        const start = nearest(state, state.player).d;
        assert.ok(start > 45, `police appear at the far end (${start.toFixed(1)} m away)`);
        assert.equal(state.enemies.length, WAVE_SIZES.standard[0]);
        let closest = start, struck = false;
        run(state, 60, s => { closest = Math.min(closest, nearest(s, s.player).d); if (s.health < 100) struck = true; });
        assert.ok(closest < start - 25, `the wave marched on the player (closest ${closest.toFixed(1)} m)`);
        assert.ok(struck || state.status !== 'active' || state.enemies.some(e => e.health <= 0) || state.companions.some(c => c.health < 30), 'and reached them: the player or the crowd was struck, or the wave was');
    } finally { world.useMap(null); }
});

test('police: later waves follow, but never more than two at once', () => {
    const state = attempt();
    try {
        let most = 0;
        run(state, 240, s => {
            most = Math.max(most, s.lines.filter(l => l.spawned && l.state === 'holding').length);
            s.health = 100;
        });
        assert.ok(state.lines.filter(l => l.spawned).length >= 2, 'a second wave came');
        assert.ok(most <= 2);
        assert.ok(state.enemies.length <= world.MAX_POLICE);
    } finally { world.useMap(null); }
});

test('opening: calm until the first wave, with a countdown that names it', () => {
    const state = attempt();
    try {
        assert.ok(sim.FIRST_WAVE_AT >= 10 && sim.FIRST_WAVE_AT <= 12, 'about ten seconds of calm');
        assert.equal(state.elapsed, 0);
        assert.equal(state.enemies.length, 0, 'nothing is on the lawn when the attempt is made');
        sim.advanceCourtyard(state, { x: 0, z: 0 }, 0);
        assert.equal(state.elapsed, 0, 'a zero step does not start the clock');
        assert.equal(state.enemies.length, 0);
        sim.advanceCourtyard(state, { x: 0, z: 0 }, 1 / 60);
        assert.equal(state.banner, `Hold the entrance · wave 1 of ${WAVE_COUNT} in ${sim.FIRST_WAVE_AT} s`);
        assert.ok(state.bannerZone && state.bannerZone === state.zones[0], 'and the cue points at where wave 1 comes from');
        run(state, sim.FIRST_WAVE_AT - 0.5);
        assert.equal(state.enemies.length, 0, 'still quiet half a second before');
        assert.equal(state.wave, 0);
        assert.match(state.banner, /wave 1 of 5 in 1 s$/);
        run(state, 1);
        assert.equal(state.wave, 1);
        assert.equal(state.banner, `Wave 1 of ${WAVE_COUNT} incoming from the lawn`);
        assert.equal(state.enemies.length, WAVE_SIZES.standard[0]);
    } finally { world.useMap(null); }
});

test('opening: the first wave arrives at the same moment at any frame rate', () => {
    const at = frame => {
        const state = attempt();
        try {
            for (let t = 0; t < sim.FIRST_WAVE_AT + 2 && !state.lines[0].spawned; t += frame) sim.advanceCourtyard(state, { x: 0, z: 0 }, frame);
            return state.lines[0].spawnedAt;
        } finally { world.useMap(null); }
    };
    const times = [1 / 30, 1 / 60, 1 / 144].map(at);
    assert.ok(Math.max(...times) - Math.min(...times) < 0.03, `wave 1 at ${times.map(t => t.toFixed(3))} s`);
});

test('waves: each is announced once as it comes and once as it is stopped, with a breather between', () => {
    const state = attempt();
    try {
        const seen = [], banners = [];
        run(state, 600, s => {
            s.health = 100;
            for (const e of s.events) if (e.type === 'announce') seen.push({ ...e, at: s.elapsed });
            // The crowd is not the point here: each wave is stopped a few seconds after it lands.
            const live = s.lines.findIndex(l => l.spawned && l.state === 'holding');
            if (live >= 0 && s.elapsed - s.lines[live].spawnedAt > 5) for (const e of s.enemies) if (e.line === live) e.health = 0;
            // The text and the pips read the same numbers.
            assert.ok(s.wave >= s.milestone && s.wave - s.milestone <= 2, `wave ${s.wave}, stopped ${s.milestone}`);
            const incoming = /^Wave (\d) of 5 incoming/.exec(s.banner), repelled = /^Wave (\d) repelled · wave (\d) of 5 in (\d+) s$/.exec(s.banner);
            if (incoming) assert.equal(Number(incoming[1]), s.wave);
            if (repelled) { assert.equal(Number(repelled[1]), s.milestone); assert.equal(Number(repelled[2]), s.milestone + 1); assert.equal(Number(repelled[3]), s.toNext); }
            if (s.banner && !banners.includes(s.banner.replace(/ in \d+ s/, ''))) banners.push(s.banner.replace(/ in \d+ s/, ''));
        });
        for (const e of state.events) if (e.type === 'announce') seen.push({ ...e, at: state.elapsed });
        assert.equal(state.outcome, 'repelled');
        for (let w = 1; w <= WAVE_COUNT; w++) {
            assert.equal(seen.filter(e => e.kind === 'incoming' && e.wave === w).length, 1, `wave ${w} announced once`);
            assert.equal(seen.filter(e => e.kind === 'repelled' && e.wave === w).length, 1, `wave ${w} repelled announced once`);
        }
        assert.deepEqual(seen.map(e => `${e.kind[0]}${e.wave}`), ['i1', 'r1', 'i2', 'r2', 'i3', 'r3', 'i4', 'r4', 'i5', 'r5']);
        for (let w = 1; w < WAVE_COUNT; w++) {
            const gap = seen.find(e => e.kind === 'incoming' && e.wave === w + 1).at - seen.find(e => e.kind === 'repelled' && e.wave === w).at;
            assert.ok(gap >= sim.WAVE_BREATHER - 0.1, `a ${gap.toFixed(1)} s breather before wave ${w + 1}`);
        }
        assert.ok(banners.includes('Wave 2 repelled · wave 3 of 5'), `the breather banner shows: ${banners}`);
    } finally { world.useMap(null); }
});

test('bodies never stand in blocked cells', () => {
    const state = attempt();
    try {
        let bad = null;
        run(state, 90, s => {
            s.health = 100;
            for (const body of [s.player, ...s.companions, ...s.enemies]) {
                if (!nav.walkable(body.x, body.z)) bad ??= { x: body.x, z: body.z, t: s.elapsed };
            }
        });
        assert.equal(bad, null, `a body entered blocked ground: ${JSON.stringify(bad)}`);
    } finally { world.useMap(null); }
});

test('crowd stands off from police it cannot beat and does not wander through the wall', () => {
    const state = attempt('standard', 'observer');
    try {
        run(state, 80);
        for (const c of state.companions) assert.ok(nav.walkable(c.x, c.z));
        assert.ok(state.companions.some(c => c.health > 0), 'someone is still on their feet');
    } finally { world.useMap(null); }
});

test('outcome: stopping every wave is a win, and a raider brought to zero is a loss', () => {
    let state = attempt();
    try {
        run(state, 400, s => {
            for (const e of s.enemies) e.health = 0;
            s.health = 100;
        });
        assert.equal(state.status, 'completed');
        assert.equal(state.outcome, 'repelled');
        assert.equal(state.milestone, WAVE_COUNT);
        state = sim.createCourtyardAttempt(map, 'standard', 'raider');
        state.health = 0;
        sim.advanceCourtyard(state, { x: 0, z: 0 }, DT);
        assert.equal(state.status, 'failed');
        assert.equal(state.outcome, 'overcome');
    } finally { world.useMap(null); }
});

test('outcome: a raider who plays it out reaches a result, deterministically', () => {
    const play = () => {
        const state = attempt();
        try {
            const originalRandom = Math.random;
            let seed = 7;
            Math.random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
            try {
                run(state, 900, s => {
                    const { e, d } = nearest(s, s.player);
                    if (e && d < 40) {
                        const dir = { x: e.x - s.player.x, z: e.z - s.player.z };
                        world.fire(s, dir);
                        if (d < 3) world.shove(s, dir);
                    }
                });
            } finally { Math.random = originalRandom; }
            return { status: state.status, outcome: state.outcome, elapsed: Math.round(state.elapsed * 100), milestone: state.milestone };
        } finally { world.useMap(null); }
    };
    const first = play(), second = play();
    assert.notEqual(first.status, 'active', `no result after 15 minutes: ${JSON.stringify(first)}`);
    assert.ok(['repelled', 'overcome', 'dispersed'].includes(first.outcome));
    assert.deepEqual(second, first, 'the same inputs give the same attempt');
});

test('capitol: borrowing the engine leaves its geometry and attempts untouched', () => {
    const before = { areas: world.areas.length, lines: world.lineDefs.length, milestones: world.milestones.length, aid: { ...world.aidStation } };
    world.useMap(map);
    assert.equal(world.lineDefs.length, WAVE_COUNT);
    assert.ok(!world.walkable(-20, -3) && world.walkable(0, 5));
    world.useMap(null);
    assert.deepEqual({ areas: world.areas.length, lines: world.lineDefs.length, milestones: world.milestones.length, aid: { ...world.aidStation } }, before);
    assert.equal(world.lineDefs[0].name, 'Bike-rack barricade');
    assert.ok(world.walkable(0, 50) && !world.walkable(0, 200), 'Capitol terrain again');
    const state = world.createAttempt('standard', false, 'raider');
    assert.equal(state.lines.length, 5);
    assert.equal(state.enemies.length, 44);
    assert.equal(state.map, undefined);
});

test('scan nav (when shipped): spawn, enemy zones and waves are playable', async t => {
    const file = path.join(root, 'models/pocapitol/courtyard/courtyard-nav.json');
    const fs = await import('node:fs');
    if (!fs.existsSync(file)) return t.skip('courtyard-nav.json not present');
    const real = JSON.parse(fs.readFileSync(file, 'utf8'));
    const realMap = buildCourtyardMap(real);
    const field = realMap.nav.field([realMap.player]);
    assert.ok(realMap.nav.walkable(realMap.player.x, realMap.player.z), 'player starts on open floor');
    for (const z of realMap.zones) {
        assert.ok(realMap.nav.walkable(z.x, z.z), 'enemy zone centre is walkable');
        assert.ok(field[realMap.nav.index(z.x, z.z)] > 12, 'enemy zones are away from the entrance and reachable');
    }
    world.useMap(realMap);
    try {
        const state = sim.createCourtyardAttempt(realMap, 'standard', 'raider');
        assert.ok(state.companions.length >= CROWD - 2, 'crowd placed');
        run(state, 60);
        assert.ok(state.enemies.length > 0, 'a wave arrives on the scan');
        for (const b of [state.player, ...state.companions, ...state.enemies]) assert.ok(realMap.nav.walkable(b.x, b.z), 'no body inside scan geometry');
    } finally { world.useMap(null); }
});
}

// ---- balance on the scan's own nav grid. The raider here is a competent player, not a stand-in for
// careless fire: it shoots only down a lane with no crowd member on it (a machine-gun round takes
// whoever it meets first), holds 9 to 14 m from the nearest officer, and falls back toward the crowd
// when one gets closer.
/** The least of the crowd the worst of eight lane-aware attempts may keep. */
const MIN_LEFT = 30;
const shippedNav = path.join(root, 'models/pocapitol/courtyard/courtyard-nav.json');
const scanMap = async () => {
    const fs = await import('node:fs');
    return fs.existsSync(shippedNav) ? buildCourtyardMap(JSON.parse(fs.readFileSync(shippedNav, 'utf8'))) : null;
};
const laneClear = (state, target) => {
    const p = state.player, dx = target.x - p.x, dz = target.z - p.z, d = Math.hypot(dx, dz);
    return !state.companions.some(c => {
        if (c.health <= 0) return false;
        const t = ((c.x - p.x) * dx + (c.z - p.z) * dz) / (d * d);
        return t > 0 && t < 1 && Math.hypot(p.x + dx * t - c.x, p.z + dz * t - c.z) < 0.7;
    });
};
/** Plays one attempt to its end. `bot` is 'idle' or 'lanes'; the seed fixes every random draw. */
const playScan = (scan, difficulty, role, bot, seedValue) => {
    world.useMap(scan);
    const originalRandom = Math.random;
    let seed = seedValue * 7919;
    Math.random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    try {
        const state = sim.createCourtyardAttempt(scan, difficulty, role);
        for (let t = 0; t < 900 && state.status === 'active'; t += DT) {
            let move = { x: 0, z: 0 };
            if (bot === 'lanes' && role === 'raider') {
                const p = state.player;
                let shot = null, shotAt = Infinity, near = null, nearAt = Infinity;
                for (const e of state.enemies) {
                    if (e.health <= 0) continue;
                    const d = Math.hypot(e.x - p.x, e.z - p.z);
                    if (d < nearAt) { nearAt = d; near = e; }
                    if (d < shotAt && d <= 40 && laneClear(state, e)) { shotAt = d; shot = e; }
                }
                if (shot) {
                    const dir = { x: shot.x - p.x, z: shot.z - p.z };
                    world.fire(state, dir);
                    if (shotAt < 3) world.shove(state, dir);
                    if (shotAt > 10 && shotAt < 24 && Math.random() < 0.01) world.throwPlayerGrenade(state, dir);
                } else if (near && nearAt < 45) {
                    const dx = near.x - p.x, dz = near.z - p.z;
                    if (nearAt > 14) move = { x: dx / nearAt, z: dz / nearAt };
                    else if (nearAt < 9) {
                        const alive = state.companions.filter(c => c.health > 0);
                        const cx = alive.reduce((s, c) => s + c.x, 0) / (alive.length || 1), cz = alive.reduce((s, c) => s + c.z, 0) / (alive.length || 1);
                        const home = Math.hypot(cx - p.x, cz - p.z) || 1;
                        move = { x: -dx / nearAt * 0.6 + (cx - p.x) / home * 0.4, z: -dz / nearAt * 0.6 + (cz - p.z) / home * 0.4 };
                    }
                }
            }
            sim.advanceCourtyard(state, move, DT);
        }
        return { outcome: state.outcome, crowd: state.companions.filter(c => c.health > 0).length };
    } finally { Math.random = originalRandom; world.useMap(null); }
};

// Default runs 1 deterministic seed per balance scenario (5 unique parallel simulations, all 20 tests active).
// Set POCAPITOL_BALANCE=1 to run the full 22-seed multi-seed soak.
const FULL_BALANCE = process.env.POCAPITOL_BALANCE === '1';
const LANES_SEEDS = FULL_BALANCE ? [1, 2, 3, 4, 5, 6, 7, 8] : [1];
const IDLE_SEEDS = FULL_BALANCE ? [1, 2, 3, 4, 5, 6] : [1];

// Ordered longest-first so slow observer/idle runs start immediately without tail latency
// (standard/raider/lanes seed 1 is shared between the lanes and story-vs-standard tests).
const BALANCE_JOBS = [
    ...IDLE_SEEDS.map(seed => ({ key: `observer-idle-${seed}`, difficulty: 'standard', role: 'observer', bot: 'idle', seed })),
    ...IDLE_SEEDS.map(seed => ({ key: `raider-idle-${seed}`, difficulty: 'standard', role: 'raider', bot: 'idle', seed })),
    { key: 'story-idle-1', difficulty: 'story', role: 'raider', bot: 'idle', seed: 1 },
    { key: 'story-lanes-1', difficulty: 'story', role: 'raider', bot: 'lanes', seed: 1 },
    ...LANES_SEEDS.map(seed => ({ key: `raider-lanes-${seed}`, difficulty: 'standard', role: 'raider', bot: 'lanes', seed })),
];

let balancePromise = null;
let balanceWorkers = [];

function stopBalancePool() {
    const active = balanceWorkers;
    balanceWorkers = [];
    return Promise.all(active.map(w => w.terminate().catch(() => {})));
}

function startBalancePool() {
    if (balancePromise) return balancePromise;
    balancePromise = (async () => {
        if (!fs.existsSync(path.join(root, 'models/pocapitol/courtyard/courtyard-nav.json'))) return null;
        const results = new Map();
        const workerCount = Math.max(1, Math.min(os.availableParallelism?.() ?? 4, 4, BALANCE_JOBS.length));
        const selfUrl = new URL(import.meta.url);
        let nextIdx = 0;
        let doneCount = 0;
        let settled = false;

        await new Promise((resolve, reject) => {
            const fail = err => {
                if (settled) return;
                settled = true;
                stopBalancePool().finally(() => reject(err));
            };
            const finishIfDone = () => {
                if (settled || doneCount < BALANCE_JOBS.length) return;
                settled = true;
                stopBalancePool().finally(resolve);
            };
            for (let i = 0; i < workerCount; i++) {
                const w = new Worker(selfUrl);
                balanceWorkers.push(w);
                w.on('message', msg => {
                    if (settled) return;
                    if (msg.key !== undefined) {
                        results.set(msg.key, msg.result);
                        doneCount++;
                        finishIfDone();
                    }
                    if (!settled) {
                        if (nextIdx < BALANCE_JOBS.length) w.postMessage(BALANCE_JOBS[nextIdx++]);
                        else w.postMessage(null);
                    }
                });
                w.on('error', fail);
                w.on('exit', code => {
                    if (!settled && code !== 0) fail(new Error(`balance worker exited ${code}`));
                });
            }
        });
        return results;
    })();
    return balancePromise;
}

if (!isMainThread) {
    const scan = await scanMap();
    parentPort.on('message', job => {
        if (job === null) process.exit(0);
        const result = playScan(scan, job.difficulty, job.role, job.bot, job.seed);
        parentPort.postMessage({ key: job.key, result });
    });
    parentPort.postMessage({ ready: true });
} else {
test('balance (scan): a raider who picks clear lanes wins standard with most of the crowd left, on every seed', async t => {
    const pool = await startBalancePool();
    if (!pool) return t.skip('courtyard-nav.json not present');
    const results = LANES_SEEDS.map(seed => pool.get(`raider-lanes-${seed}`));
    assert.ok(results.every(r => r.outcome === 'repelled'), `every attempt is won: ${JSON.stringify(results)}`);
    const left = results.map(r => r.crowd).sort((x, y) => x - y);
    const mid = Math.floor(left.length / 2);
    const median = left.length % 2 ? left[mid] : (left[mid - 1] + left[mid]) / 2;
    assert.ok(median >= (CROWD - 1) / 3, `the median attempt keeps at least a third of the crowd: ${left}`);
    assert.ok(left[0] >= MIN_LEFT, `and even the worst keeps at least ${MIN_LEFT}: ${left}`);
});

test('balance (scan): a raider who stands still loses standard, on every seed', async t => {
    const pool = await startBalancePool();
    if (!pool) return t.skip('courtyard-nav.json not present');
    const results = IDLE_SEEDS.map(seed => pool.get(`raider-idle-${seed}`).outcome);
    assert.deepEqual(results, results.map(() => 'overcome'), 'an idle raider is overcome');
});

test('balance (scan): an observer of an unled crowd sees it lose standard, on every seed', async t => {
    const pool = await startBalancePool();
    if (!pool) return t.skip('courtyard-nav.json not present');
    const results = IDLE_SEEDS.map(seed => pool.get(`observer-idle-${seed}`).outcome);
    assert.deepEqual(results, results.map(() => 'dispersed'), 'the crowd is dispersed');
});

test('balance (scan): story is easier than standard', async t => {
    const pool = await startBalancePool();
    if (!pool) return t.skip('courtyard-nav.json not present');
    const story = pool.get('story-lanes-1'), standard = pool.get('raider-lanes-1');
    assert.equal(story.outcome, 'repelled');
    assert.ok(story.crowd > standard.crowd + 40, `story keeps far more of the crowd: ${story.crowd} against ${standard.crowd}`);
    assert.equal(pool.get('story-idle-1').outcome, 'repelled', 'story forgives a raider who does nothing');
});
}
