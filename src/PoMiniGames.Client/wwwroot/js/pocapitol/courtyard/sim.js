// pocapitol/courtyard/sim.js — the Courtyard attempt: the raider and a crowd at the building
// entrance, police arriving in waves from the far lawn and marching on them.
//
// It reuses the engine's own parts wherever they are not tied to Capitol's five fixed lines: the
// attempt record, bodies and contacts, harm, grenades, the machine gun and shove, shields, gas, and the
// crowd's morale and threshold contagion. What it replaces is the choreography. Capitol's police
// hold a line and give ground; these advance until nobody is left standing, and the crowd's job is
// to stop them. Nothing here shows injury: blows are impacts, a body that is down stays low, and the
// blast and gas rules are the engine's.
import { createAttempt, officer, difficulties, embodied, relocate, blow, deliver, inGas, inSmoke, stepGrenades, stepHarm,
    stepContacts, stepShots, steeringOf, baseMorale, pushingNow, thresholdOf, blocksWithShield, smokeObscures, clearLine,
    walkable, groundSlope, lineDefs } from '../world.js';
import { massOf } from '../physics.js';
import { WAVE_COUNT, WAVE_SIZES, CROWD, openPoint } from './map.js';

/** Seconds of calm, on the attempt's own clock, before wave 1 steps onto the lawn. */
export const FIRST_WAVE_AT = 10;
/** Seconds between a wave being stopped and the next one stepping on, and how long "incoming" stays up. */
export const WAVE_BREATHER = 8, ANNOUNCE_FOR = 4;
const STEP = 1 / 60, MAX_STEPS = 6;
/** A wave still standing this long after it came on lets the next one start behind it (never more than MAX_ACTIVE_WAVES). */
const WAVE_PATIENCE = 50, MAX_ACTIVE_WAVES = 2;
const OFFICER_HEALTH = { story: 9, standard: 11 };
/** A wave that has been in the field this long starts to wear out (heat, weight, no relief), so a few shielded officers cannot camp on the yard for ever. */
const EXHAUST_AFTER = { story: 45, standard: 80 }, EXHAUST_RATE = 0.3;
const SHIELD_HP = { story: 8, standard: 7 };
/** Police damage to the crowd, tuned for this yard's size; the engine's own tiers (Capitol) are left alone. */
export const COURTYARD_DIFFICULTY = { story: difficulties.story, standard: { ...difficulties.standard, baton: 5, spray: 3.5, gas: 0.6, interval: 1.5, playerBaton: 8, playerSpray: 5, playerGas: 3 } };
const OFFICER_PACE = 1.75, CHARGE_RANGE = 42, SIGHT = 9;
/** Crowd blows on an officer, as a multiple of the engine's `wear`: the courtyard crowd has to be able to stop a wave. */
const CROWD_BLOW = 5;
/** The crowd lands blows this much slower while nobody is leading it (the raider acting, within LEAD_HOLD seconds). */
const UNLED_SLOWDOWN = 20, LEAD_HOLD = 8;
const FIELD_EVERY = 0.4;
const fieldsByAttempt = new WeakMap();

/** A fresh courtyard attempt: roles are raider and observer. */
export function createCourtyardAttempt(map, difficulty = 'standard', role = 'raider') {
    if (role !== 'raider' && role !== 'observer') role = 'raider';
    const nav = map.nav;
    const state = createAttempt(difficulty, false, role);
    state.map = 'courtyard'; state.reach = Math.min(40, 0.4 * Math.hypot(nav.bounds[2] - nav.bounds[0], nav.bounds[3] - nav.bounds[1])); state.nav = nav; state.zones = map.zones; state.rally = map.rally; state.startYaw = map.yaw;
    state.player.x = map.player.x; state.player.z = map.player.z;
    state.lines = lineDefs.map((def, id) => ({ id, state: 'holding', integrity: 100, pressure: 0, hold: 0, support: 0,
        munition: 9 + id * 3, gasLeft: id < 2 ? 1 : 2, flashCooldown: 5, flashLeft: 1, brokenAt: -1, strain: 0,
        spawned: false, size: WAVE_SIZES[difficulty][id], alive: 0 }));
    state.wave = 0; state.announce = null; state.banner = ''; state.toNext = -1; state.bannerZone = null;
    state.enemies = []; state.racks = []; state.civilians = []; state.reinforcements = 0; state.lastSpawn = -Infinity;
    placeCrowd(state, nav, map);
    describeWaves(state);
    return state;
}

/** The crowd, packed in a spiral round the entrance on ground the raider can walk to. */
function placeCrowd(state, nav, map) {
    const reach = nav.field([map.player]);
    const keep = state.role === 'raider' ? CROWD - 1 : CROWD;
    state.companions.length = keep;
    const placed = [];
    for (let k = 0; placed.length < keep && k < 6000; k++) {
        const r = 1.4 * Math.sqrt(k + 1), a = k * 2.399963;
        const x = map.player.x + Math.sin(map.yaw) * 2.5 + Math.sin(a) * r, z = map.player.z + Math.cos(map.yaw) * 2.5 + Math.cos(a) * r;
        const cell = nav.index(x, z);
        if (cell < 0 || !nav.walkable(x, z) || reach[cell] < 0 || reach[cell] > 80) continue;
        if (Math.hypot(x - map.player.x, z - map.player.z) < 1.1) continue;
        if (placed.some(p => (p.x - x) ** 2 + (p.z - z) ** 2 < 1.0)) continue;
        placed.push({ x, z });
    }
    state.companions.forEach((c, i) => {
        const p = placed[i] ?? openPoint(nav, map.player.x, map.player.z);
        c.x = p.x; c.z = p.z; c.heading = Math.PI; c.reach = 0; c.delay = c.id % 5 * 0.1;
        c.anchorX = c.x; c.anchorZ = c.z;
    });
}

const alive = e => e.health > 0;

function refreshFields(state, force) {
    let f = fieldsByAttempt.get(state);
    if (!f) {
        f = { stamp: -Infinity, rally: state.nav.field([state.rally]), focus: new Int16Array(state.nav.cols * state.nav.rows),
            police: new Int16Array(state.nav.cols * state.nav.rows) };
        fieldsByAttempt.set(state, f);
    }
    if (!force && state.elapsed - f.stamp < FIELD_EVERY) return f;
    f.stamp = state.elapsed;
    // What the police march on: whoever is nearest, the raider included.
    state.nav.field(state.role === 'raider' && state.health > 0 ? [state.player, ...state.companions.filter(alive)] : state.companions.filter(alive), f.focus);
    state.nav.field(state.enemies.filter(alive), f.police);
    return f;
}

function spawnWave(state, k) {
    const line = state.lines[k], zone = state.zones[k % state.zones.length], size = line.size;
    const spacing = 1.4, perRow = Math.max(4, Math.min(10, Math.floor(zone.w / spacing)));
    const health = OFFICER_HEALTH[state.difficulty];
    for (let i = 0; i < size; i++) {
        const row = Math.floor(i / perRow), col = i % perRow, inRow = Math.min(perRow, size - row * perRow);
        const p = openPoint(state.nav, zone.x + (col - (inRow - 1) / 2) * spacing, zone.z + row * spacing);
        const e = officer(state.enemies.length, k, p.x, p.z);
        e.heading = 0; e.health = health; e.cooldown = 2 + i % 4 * 0.4;
        if (row === 0 || e.id % 3 === 0) { e.hasShield = true; e.shieldHp = SHIELD_HP[state.difficulty]; }
        state.enemies.push(e);
    }
    line.spawned = true; line.alive = size; line.spawnedAt = state.elapsed; state.lastSpawn = state.elapsed;
    state.wave = k + 1; state.announce = { kind: 'incoming', wave: k + 1, at: state.elapsed };
    state.events.push({ type: 'reinforce', x: zone.x, z: zone.z, line: k });
    state.events.push({ type: 'announce', kind: 'incoming', wave: k + 1, of: WAVE_COUNT });
}

/** Spawns the next wave when it is due, reads each wave's strength, and lets it use gas and flash-bangs. */
function runWaves(state, difficulty, dt) {
    const lines = state.lines;
    const next = lines.findIndex(l => !l.spawned);
    if (next >= 0) {
        const running = lines.filter(l => l.spawned && l.state === 'holding');
        const since = state.elapsed - state.lastSpawn;
        const due = next === 0 ? state.elapsed >= FIRST_WAVE_AT
            : running.length === 0 ? state.elapsed - Math.max(...lines.map(l => l.brokenAt)) >= WAVE_BREATHER
                : running.length < MAX_ACTIVE_WAVES && since >= WAVE_PATIENCE;
        if (due) spawnWave(state, next);
    }
    const humanRaider = state.role === 'raider' && state.health > 0;
    for (const [k, line] of lines.entries()) {
        if (!line.spawned || line.state !== 'holding') continue;
        const def = lineDefs[k];
        let count = 0, minZ = Infinity, minX = Infinity, maxX = -Infinity;
        for (const e of state.enemies) {
            if (e.line !== k || !alive(e)) continue;
            count++; minZ = Math.min(minZ, e.z); minX = Math.min(minX, e.x); maxX = Math.max(maxX, e.x);
        }
        line.alive = count;
        if (state.elapsed - line.spawnedAt > EXHAUST_AFTER[state.difficulty]) {
            for (const e of state.enemies) {
                if (e.line !== k || !alive(e)) continue;
                e.health = Math.max(0, e.health - EXHAUST_RATE * dt);
                if (e.health === 0) { count--; state.events.push({ type: 'down', x: e.x, z: e.z, energy: 20, material: 'body' }); }
            }
        }
        if (count === 0) { breakWave(state, k); continue; }
        line.integrity = 100 * count / line.size;
        def.z = minZ; def.x0 = minX; def.x1 = maxX;
        line.munition -= dt; line.flashCooldown -= dt;
        // The crowd close enough to the wave to be gassed or flashed.
        let support = 0, sumX = 0, sumZ = 0;
        for (const c of state.companions) {
            if (!alive(c) || c.retreating || Math.abs(c.z - minZ) > 12 || c.x < minX - 10 || c.x > maxX + 10) continue;
            support++; sumX += c.x; sumZ += c.z;
        }
        if (humanRaider && Math.abs(state.player.z - minZ) < 12 && state.player.x > minX - 10 && state.player.x < maxX + 10) { support++; sumX += state.player.x; sumZ += state.player.z; }
        line.pressure = support; line.support = support; line.hold = count;
        if (!support) continue;
        const cx = sumX / support, cz = sumZ / support;
        if (support >= 6 && line.gasLeft > 0 && line.munition <= 0 && Math.hypot(cx - def.x0, cz - minZ) < state.reach) {
            line.gasLeft--; line.munition = 24;
            state.effects.push({ type: 'gas', x: cx, z: cz, r: 4, life: 8, span: 8 });
            state.events.push({ type: 'gas', x: cx, z: cz });
        }
        if (line.integrity < 55 && support >= 3 && line.flashLeft > 0 && line.flashCooldown <= 0) {
            line.flashLeft--; line.flashCooldown = 25;
            const fx = cx, fz = Math.max(cz, minZ + 2);
            state.effects.push({ type: 'flash', x: fx, z: fz, r: 5, life: 0.5, span: 0.5 });
            state.events.push({ type: 'flash', x: fx, z: fz });
            for (const c of state.companions) {
                if (!alive(c) || Math.hypot(c.x - fx, c.z - fz) > 5) continue;
                c.stun = 1.5; c.morale = Math.max(0, c.morale - 0.3);
            }
            if (humanRaider && Math.hypot(state.player.x - fx, state.player.z - fz) < 5) state.flashed = 1.2;
        }
    }
}

/**
 * What the HUD says about the waves, from the state the sim runs on, so the text, the pips and what is on
 * the lawn cannot disagree: `wave` is how many have come on, `milestone` how many are stopped, `banner`
 * the line to show (empty when there is nothing to say), `toNext` the seconds to the next wave while one
 * is counting down (-1 otherwise) and `bannerZone` where that wave comes from.
 */
function describeWaves(state) {
    const next = state.lines.findIndex(l => !l.spawned), a = state.announce;
    const lastBreak = state.lines.reduce((t, l) => l.state === 'broken' ? Math.max(t, l.brokenAt) : t, -Infinity);
    const standing = state.lines.some(l => l.spawned && l.state === 'holding');
    state.toNext = next === 0 ? Math.max(1, Math.ceil(FIRST_WAVE_AT - state.elapsed))
        : next > 0 && !standing ? Math.max(1, Math.ceil(WAVE_BREATHER - (state.elapsed - lastBreak))) : -1;
    state.bannerZone = null; state.banner = '';
    if (next === 0) {
        state.banner = `Hold the entrance · wave 1 of ${WAVE_COUNT} in ${state.toNext} s`;
        state.bannerZone = state.zones[0];
    } else if (a?.kind === 'incoming' && state.elapsed - a.at < ANNOUNCE_FOR) {
        state.banner = `Wave ${a.wave} of ${WAVE_COUNT} incoming from the lawn`;
        state.bannerZone = state.zones[(a.wave - 1) % state.zones.length];
    } else if (state.toNext > 0) {
        state.banner = `Wave ${a.wave} repelled · wave ${next + 1} of ${WAVE_COUNT} in ${state.toNext} s`;
        state.bannerZone = state.zones[next % state.zones.length];
    } else if (a?.kind === 'repelled' && next >= 0 && state.elapsed - a.at < ANNOUNCE_FOR) state.banner = `Wave ${a.wave} repelled`;
}

/** A wave with nobody left standing: the crowd takes heart, and the next wave is the objective. */
function breakWave(state, k) {
    const line = state.lines[k];
    line.state = 'broken'; line.brokenAt = state.elapsed; line.integrity = 0; line.alive = 0;
    const at = state.enemies.filter(e => e.line === k).reduce((p, e) => ({ x: p.x + e.x / line.size, z: p.z + e.z / line.size }), { x: 0, z: 0 });
    state.events.push({ type: 'break', x: at.x, z: at.z, line: k, withdrawn: false });
    state.milestone = state.lines.filter(l => l.state === 'broken').length;
    state.announce = { kind: 'repelled', wave: k + 1, at: state.elapsed };
    state.events.push({ type: 'milestone', x: at.x, z: at.z });
    state.events.push({ type: 'announce', kind: 'repelled', wave: k + 1, of: WAVE_COUNT });
    for (const c of state.companions) {
        if (!alive(c) || Math.hypot(c.x - at.x, c.z - at.z) > state.reach) continue;
        c.morale = Math.min(1, c.morale + 0.3); c.surge = 3; c.retreating = false;
    }
}

/** Police: the nearest person in sight is closed on and struck; otherwise the wave marches down the field toward the focus. */
function updatePolice(state, difficulty, dt, fields) {
    const humanRaider = state.role === 'raider' && state.health > 0;
    const targets = [];
    if (humanRaider) targets.push(state.player);
    for (const c of state.companions) if (alive(c)) targets.push(c);
    for (const e of state.enemies) {
        e.attacking = Math.max(0, e.attacking - dt);
        e.stagger = Math.max(0, e.stagger - dt);
        e.cooldown -= dt; e.spray -= dt; e.moving = false;
        e.step = Math.max(0, (e.step ?? 0) - dt * 1.8);
        const fromX = e.x, fromZ = e.z;
        if (!alive(e)) { e.vx = e.vz = 0; continue; }
        let near = null, nearest = SIGHT;
        for (const t of targets) {
            const d = Math.hypot(t.x - e.x, t.z - e.z);
            if (d < nearest && d > 0.01) { near = t; nearest = d; }
        }
        if (near && ((nearest > 1.9 && !clearLine(e.x, e.z, near.x, near.z)) || smokeObscures(state.effects, e.x, e.z, near.x, near.z))) near = null;
        if (e.stagger <= 0) {
            let goal = null, pace = OFFICER_PACE * (1 + e.id % 3 * 0.04);
            if (near) { if (nearest > 1.4) { goal = near; pace *= 1.25; } }
            else {
                goal = state.nav.route(e, fields.focus, null);
                if (e.id % 4 === 0) pace *= 0.9;
            }
            if (goal) {
                const dx = goal.x - e.x, dz = goal.z - e.z, d = Math.hypot(dx, dz);
                if (d > 0.1) {
                    const step = Math.min(d, pace * (inSmoke(state, e) ? 0.6 : 1) * dt);
                    relocate(state, e, e.x + dx / d * step, e.z + dz / d * step, false);
                    e.moving = true; e.heading = Math.atan2(-dx, -dz);
                }
            }
        }
        e.vx = dt > 0 ? (e.x - fromX) / dt : 0; e.vz = dt > 0 ? (e.z - fromZ) / dt : 0;
        if (e.stagger > 0 || e.cooldown > 0) continue;
        // Baton at arm's length, spray beyond it.
        let target = null, reach = e.spray <= 0 ? 4.5 : 1.9, best = Infinity;
        for (const actor of targets) {
            const d = Math.hypot(actor.x - e.x, actor.z - e.z);
            if (d >= reach || d <= 0.01) continue;
            const score = d + (actor.hasShield ? -0.45 : 0) + ((actor.surge ?? 0) > 0 ? -0.25 : 0);
            if (score < best) { best = score; target = actor; }
        }
        if (!target) { e.cooldown = 0.25; continue; }
        const distance = Math.hypot(target.x - e.x, target.z - e.z);
        if ((distance > 1.9 && !clearLine(e.x, e.z, target.x, target.z)) || smokeObscures(state.effects, e.x, e.z, target.x, target.z)) { e.cooldown = 0.25; continue; }
        const dx = (target.x - e.x) / distance, dz = (target.z - e.z) / distance, baton = distance <= 1.9;
        e.heading = Math.atan2(-dx, -dz);
        e.cooldown = difficulty.interval + e.id % 3 * 0.25;
        e.attacking = 0.3; e.tool = baton ? 'baton' : 'spray';
        if (!baton) e.spray = difficulty.interval * 3;
        let energy = 0;
        if (blocksWithShield(target, e.x, e.z)) {
            target.shieldHp = (target.shieldHp ?? 8) - 1;
            energy = 70;
            state.events.push({ type: 'impact', x: target.x, z: target.z, material: 'metal', energy: 120 });
            if (target.shieldHp <= 0) { target.hasShield = false; state.events.push({ type: 'break', x: target.x, z: target.z }); }
        } else if (target === state.player) {
            state.health = Math.max(0, state.health - (baton ? difficulty.playerBaton : difficulty.playerSpray));
            state.damageFlash = 0.22;
            if (baton) energy = deliver(e, state.player, dx, dz, 'baton'); else state.sprayed = 4;
        } else {
            target.health = Math.max(0, target.health - (baton ? difficulty.baton : difficulty.spray));
            target.morale = Math.max(0, target.morale - (baton ? 0.15 : 0.35));
            if (baton) { energy = deliver(e, target, dx, dz, 'baton'); target.stun = 0.5; } else target.sprayed = 4;
            if (target.health === 0) state.events.push({ type: 'down', x: target.x, z: target.z, energy: 30, material: 'body' });
        }
        if (!baton) state.effects.push({ type: 'spray', x: e.x, z: e.z, tx: target.x, tz: target.z, life: 0.35, span: 0.35 });
        blow(state, e.tool, e.x, e.z, energy, baton ? 'baton' : 'air', { tx: target.x, tz: target.z });
    }
}

/** What every person in the crowd wants this step; steering works out how they move. */
function planCrowd(state, difficulty, dt, agents, bodies, fields) {
    if (embodied(state) && state.health > 0) bodies.push(state.player);
    const officers = state.enemies.filter(alive);
    for (const e of officers) bodies.push(e);
    const down = state.companions.filter(c => c.health <= 0 && !c.helped && !c.killed);
    const nav = state.nav;
    for (const c of state.companions) {
        c.attacking = Math.max(0, c.attacking - dt);
        c.sprayed = Math.max(0, c.sprayed - dt);
        c.stun = Math.max(0, c.stun - dt);
        c.step = Math.max(0, (c.step ?? 0) - dt * 1.8);
        c.surge = Math.max(0, c.surge - dt);
        c.suppression = Math.max(0, (c.suppression ?? 0) - dt * 0.65);
        c.pushing = pushingNow(c);
        if (c.health <= 0) c.tipped = false;
        c.cooldown -= dt;
        c.moving = false;
        let goal = null, route = null, speed = c.speed;
        if (c.health <= 0) {
            if (c.killed) continue;
            if (!c.helped) { c.downFor += dt; if (c.downFor > 8) c.helped = true; bodies.push(c); continue; }
            if (c.resting) { bodies.push(c); continue; }
            if (Math.hypot(c.x - state.rally.x, c.z - state.rally.z) < 5 + c.id % 4) { c.resting = true; bodies.push(c); continue; }
            goal = state.rally; route = fields.rally; speed = 1.5;
        } else {
            if (state.elapsed < c.delay) { bodies.push(c); continue; }
            const gassed = inGas(state, c);
            if (gassed) {
                c.health = Math.max(0, c.health - difficulty.gas * dt);
                c.morale = Math.max(0, c.morale - 0.18 * dt);
                if (c.health === 0) { state.events.push({ type: 'down', x: c.x, z: c.z }); bodies.push(c); continue; }
            } else {
                const base = baseMorale[c.temperament];
                c.morale += Math.sign(base - c.morale) * Math.min(Math.abs(base - c.morale), 0.08 * dt);
            }
            if ((c.retreatingNear ?? 0) >= 3 && c.temperament !== 'pusher') c.morale = Math.max(0, c.morale - 0.12 * dt);
            else if ((c.surgingNear ?? 0) >= 2 && !gassed && c.temperament !== 'bystander') {
                c.morale = Math.min(1, c.morale + 0.1 * dt);
                if (c.surge <= 0 && c.morale > 0.65) c.surge = 1.6;
            }
            const share = (c.peers ?? 0) >= 3 ? (c.activeNear ?? 0) / c.peers : 0;
            c.tipped = !c.pushing && share >= c.threshold;
            if (c.tipped && !gassed && c.temperament === 'follower') c.morale = Math.min(0.85, c.morale + 0.1 * dt);
            if (!c.retreating) c.health = Math.min(30, c.health + 0.5 * dt);
            if (c.morale < 0.25 || c.health < 6) c.retreating = true;
            else if (c.morale > 0.55 && c.health > 16) c.retreating = false;
            // The nearest officer on their feet, and whether anyone is lying hurt for a medic to reach.
            let near = null, nearest = Infinity;
            for (const e of officers) {
                const d = (e.x - c.x) ** 2 + (e.z - c.z) ** 2;
                if (d < nearest) { nearest = d; near = e; }
            }
            nearest = near ? Math.sqrt(nearest) : Infinity;
            c.nearX = near?.x; c.nearZ = near?.z;
            const patient = c.temperament === 'medic' && !c.retreating ? down.reduce((best, d) => {
                const distance = Math.hypot(d.x - c.x, d.z - c.z);
                if (distance >= 14) return best;
                const score = distance + (inGas(state, d) ? 3.5 : 0) - ((d.harm?.hits ?? 0) * 1.2 + Math.min(2, d.downFor * 0.25));
                return !best || score < best.score ? { actor: d, distance, score } : best;
            }, null) : null;
            const charging = c.temperament === 'pusher' || (c.temperament === 'follower' && c.morale > 0.7);
            const standoff = c.temperament === 'follower' || c.tipped ? 5 + c.id % 3 * 0.7 : c.temperament === 'medic' ? 7 : 13 + c.id % 6;
            let mill = false;
            if (c.stun > 0) goal = null;
            else if (c.retreating) {
                goal = state.rally; route = fields.rally;
                if (Math.hypot(c.x - goal.x, c.z - goal.z) < 4) goal = null;
            } else if (patient && clearLine(c.x, c.z, patient.actor.x, patient.actor.z)) {
                if (patient.distance < 1.6) { patient.actor.helped = true; c.escortUntil = state.elapsed + 2; c.escortTarget = patient.actor; }
                else goal = patient.actor;
            } else if (c.temperament === 'medic' && (c.escortUntil ?? 0) > state.elapsed && c.escortTarget && !c.escortTarget.resting) {
                goal = { x: c.escortTarget.x - 0.8, z: c.escortTarget.z + 0.6 }; speed = 1.6;
            } else if (near && charging && nearest < CHARGE_RANGE) {
                goal = near; route = fields.police;
            } else if (near && nearest < standoff - 2 && c.temperament !== 'pusher') {
                goal = state.rally; route = fields.rally; speed *= 0.9;
            } else if (near && nearest < CHARGE_RANGE && nearest > standoff && c.temperament !== 'bystander') {
                goal = near; route = fields.police;
            } else mill = true;
            if (mill) {
                if (!c.milling) { c.milling = true; c.anchorX = c.x; c.anchorZ = c.z; }
                goal = { x: c.anchorX + Math.sin(state.elapsed * 0.31 + c.id * 1.9) * 2.2, z: c.anchorZ + Math.cos(state.elapsed * 0.27 + c.id * 0.7) * 1.6 };
                route = null; speed = 1.1;
                if (!walkable(goal.x, goal.z)) goal = null;
            } else c.milling = false;
            if (gassed) speed *= 0.7;
            if (c.sprayed > 0) speed *= 0.5;
            if (c.surge > 0) speed *= 1.25;
            speed /= 1 + 0.18 * Math.max(0, c.crowding - 2);
            const slope = groundSlope(c.x, c.z);
            if (slope > 0.06) speed /= 1 + 2.6 * Math.min(1.4, slope);
            if (inSmoke(state, c)) speed *= 0.65;
        }
        if (goal) {
            c.routeWait -= dt;
            if (!route) { c.targetX = goal.x; c.targetZ = goal.z; }
            else if (c.routeWait <= 0 || Math.hypot(c.targetX - c.x, c.targetZ - c.z) < 0.4) {
                const step = nav.route(c, route, goal);
                if (step) { c.targetX = step.x; c.targetZ = step.z; } else { c.targetX = c.x; c.targetZ = c.z; speed = 0; }
                c.routeWait = 0.2;
            }
        } else { c.targetX = c.x; c.targetZ = c.z; speed = 0; }
        agents.push({ id: c.id, x: c.x, z: c.z, targetX: c.targetX, targetZ: c.targetZ, speed, mass: massOf(c), temperament: c.temperament, actor: c });
    }
}

function stepCrowd(state, difficulty, dt, fields) {
    const steering = steeringOf(state);
    const agents = [], bodies = [];
    planCrowd(state, difficulty, dt, agents, bodies, fields);
    steering.step(agents, bodies, dt);
    for (const agent of agents) {
        const actor = agent.actor, fromX = actor.x, fromZ = actor.z;
        relocate(state, actor, agent.nextX, agent.nextZ, false);
        const dx = actor.x - fromX, dz = actor.z - fromZ, moved = Math.hypot(dx, dz);
        if (moved < Math.hypot(agent.nextX - fromX, agent.nextZ - fromZ) * 0.5) steering.stop(actor.id);
        actor.crowding = agent.crowding;
        actor.density = agent.density ?? 0;
        actor.retreatingNear = agent.retreatingNear ?? 0;
        actor.surgingNear = agent.surgingNear ?? 0;
        actor.activeNear = agent.activeNear ?? 0;
        actor.peers = agent.peers ?? 0;
        actor.moving = moved > 0.3 * dt;
        actor.vx = dt > 0 ? dx / dt : 0; actor.vz = dt > 0 ? dz / dt : 0;
        if (moved > 0.6 * dt) actor.heading = Math.atan2(-dx, -dz);
        else if (actor.health > 0 && !actor.retreating) {
            actor.heading = actor.nearX === undefined ? Math.PI : Math.atan2(-(actor.nearX - actor.x), -(actor.nearZ - actor.z));
        }
    }
    stepContacts(state, dt);
}

/** The crowd leans on whoever is in reach: a shield takes it first, otherwise it wears the officer down. */
function crowdBlows(state, difficulty) {
    for (const c of state.companions) {
        if (c.health <= 0 || c.cooldown > 0 || c.retreating || c.stun > 0) continue;
        if (c.temperament !== 'pusher' && !(c.temperament === 'follower' && c.morale > 0.7)) continue;
        let target = null, nearest = 1.9;
        for (const e of state.enemies) {
            if (e.health <= 0) continue;
            const d = Math.hypot(e.x - c.x, e.z - c.z);
            if (d < nearest && d > 0.01) { nearest = d; target = e; }
        }
        if (!target) { c.cooldown = 0.2; continue; }
        if (blocksWithShield(target, c.x, c.z)) {
            target.shieldHp = (target.shieldHp ?? 8) - 1;
            state.events.push({ type: 'impact', x: target.x, z: target.z, material: 'metal', energy: 110 });
            if (target.shieldHp <= 0) { target.hasShield = false; state.events.push({ type: 'break', x: target.x, z: target.z }); }
        } else {
            target.health = Math.max(0, target.health - difficulty.wear * CROWD_BLOW);
            if (target.health === 0) state.events.push({ type: 'down', x: target.x, z: target.z, energy: 30, material: 'body' });
        }
        c.attacking = 0.18;
        c.cooldown = (1.8 + c.id % 5 * 0.2) * (ledNow(state) ? 1 : UNLED_SLOWDOWN);
        state.events.push({ type: 'shove', x: c.x, z: c.z });
    }
}

/** Whether the raider has acted lately (fired, shoved, thrown, moved). The crowd takes its lead from them. */
function trackLead(state) {
    const p = state.player, last = state.lead ?? (state.lead = { pushes: state.pushes ?? 0, grenades: state.playerGrenades, smoke: state.playerSmoke, x: p.x, z: p.z, at: -Infinity });
    const acted = (state.pushes ?? 0) !== last.pushes || state.playerGrenades !== last.grenades || state.playerSmoke !== last.smoke || Math.hypot(p.x - last.x, p.z - last.z) > 0.04;
    last.pushes = state.pushes ?? 0; last.grenades = state.playerGrenades; last.smoke = state.playerSmoke; last.x = p.x; last.z = p.z;
    if (acted && state.role === 'raider' && state.health > 0) last.at = state.elapsed;
}
const ledNow = state => state.lead && state.elapsed - state.lead.at < LEAD_HOLD;

function finish(state, outcome) {
    state.outcome = outcome;
    state.status = outcome === 'repelled' ? 'completed' : 'failed';
}

/** One step of a courtyard attempt. Mirrors world.js advance(): the same prelude, the same body rules. */
export function advanceCourtyard(state, input, seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) throw new RangeError('Invalid time step.');
    const x = input.x ?? 0, z = input.z ?? 0;
    if (!Number.isFinite(x) || !Number.isFinite(z)) throw new TypeError('Invalid movement input.');
    if (state.status !== 'active') return;
    // Fixed steps, whatever the display does: the crowd, the police and the waves play out the same at
    // 30, 60 or 144 frames a second (a frame-rate-dependent sim won a tuned fight at 60 that it lost at 30).
    state.stepClock = Math.min((state.stepClock ?? 0) + seconds, MAX_STEPS * STEP);
    if (state.stepClock < STEP - 1e-6) return;
    state.events.length = 0;
    while (state.stepClock >= STEP - 1e-6 && state.status === 'active') {
        state.stepClock = Math.max(0, state.stepClock - STEP);
        step(state, x, z, input.sprint, STEP);
    }
}

function step(state, x, z, sprint, dt) {
    const difficulty = COURTYARD_DIFFICULTY[state.difficulty];
    state.elapsed += dt;
    state.cooldown = Math.max(0, state.cooldown - dt);
    state.damageFlash = Math.max(0, state.damageFlash - dt);
    state.playerPush = Math.max(0, state.playerPush - dt);
    state.sprayed = Math.max(0, state.sprayed - dt);
    state.flashed = Math.max(0, state.flashed - dt);
    state.mgHeat = Math.max(0, (state.mgHeat ?? 0) - dt * 0.7);
    stepHarm(state, dt);

    if (embodied(state) && state.health > 0) {
        const magnitude = Math.max(1, Math.hypot(x, z));
        const climb = 1 / (1 + 2.6 * Math.min(1.4, groundSlope(state.player.x, state.player.z)));
        const speed = (sprint ? 8 : 5) * (state.sprayed > 0 ? 0.6 : 1) * climb;
        const fromX = state.player.x, fromZ = state.player.z;
        relocate(state, state.player, fromX + x / magnitude * speed * dt, fromZ + z / magnitude * speed * dt, false);
        state.player.vx = dt > 0 ? (state.player.x - fromX) / dt : 0;
        state.player.vz = dt > 0 ? (state.player.z - fromZ) / dt : 0;
        state.gassed = state.role === 'raider' && inGas(state, state.player);
        if (state.gassed) {
            state.health = Math.max(0, state.health - difficulty.playerGas * dt);
            state.damageFlash = Math.max(state.damageFlash, 0.1);
        }
    }

    for (const effect of state.effects) effect.life -= dt;
    state.effects = state.effects.filter(effect => effect.life > 0);
    const fields = refreshFields(state, state.elapsed <= dt * 1.5);
    trackLead(state);
    runWaves(state, difficulty, dt);
    describeWaves(state);
    updatePolice(state, difficulty, dt, fields);
    stepCrowd(state, difficulty, dt, fields);
    stepGrenades(state, dt);
    stepShots(state, difficulty, dt);
    crowdBlows(state, difficulty);

    if (state.role === 'raider' && state.health === 0) { finish(state, 'overcome'); return; }
    if (state.lines.length === WAVE_COUNT && state.lines.every(l => l.state === 'broken')) { finish(state, 'repelled'); return; }
    if (!state.companions.some(alive) && (state.role === 'observer' || state.health === 0)) finish(state, 'dispersed');
}
