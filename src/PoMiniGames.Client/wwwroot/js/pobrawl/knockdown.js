// knockdown.js — the knockdown and the get-up game, as pure rules. fighterTick.js
// and hitResolution.js apply them to the live fighters; tests/pobrawl-core.test.mjs
// runs them alone.
//
// DAZE is a short-lived pool of "how hard have you just been hit". Every landed
// hit adds its damage; it drains quickly. Fill it and the fighter goes down — so
// one well-charged shot does it, and so does a tight string, but pecking away
// with a jab every second never will.
//
// On the canvas the fighter cannot be hit. After DOWN_MIN they may rise whenever
// they like, up to DOWN_MAX, and HOW they rise is the game:
//   • plain rise     — any button; back on the feet, guard down
//   • roll           — a direction held as they rise: the body rolls that way
//   • rise guarding  — block held as the rise ends: the guard goes up that
//                      instant, so a strike timed to meet it is a PERFECT guard
//   • wake-up strike — punch or kick pressed on the way up: it swings as soon
//                      as the feet are under them
// The fighter standing over them picks a timing; the one on the floor picks an
// answer. Neither is safe: a coil timed on the rise eats a perfect guard or a
// roll, and a wake-up strike eats a waiting guard.

export const KNOCKDOWN = Object.freeze({
  /** Daze at which a fighter drops (before body-damage scaling). */
  dazeAt: 30,
  /** Daze drained per second. */
  decayPerSec: 8,
  /** Earliest a downed fighter may rise, and when they are stood up regardless. */
  downMin: 0.7,
  downMax: 2.0,
  /** Seconds from starting to rise to standing. Hurt legs add to it (regionEffect). */
  getup: 0.45,
  /** After standing, daze cannot build for this long: no knockdown loops. */
  immunity: 1.6,
  /** Impulse of a get-up roll (m/s; knockback decays it, so about 1.2 m). */
  rollImpulse: 9.5,
  /** Extra slide the knockdown blow itself adds, scaled by mass ratio. */
  slide: 3.5,
});

/**
 * Daze after `dt` seconds of nobody hitting you.
 */
export function decayDaze(daze, dt) {
  return Math.max(0, daze - KNOCKDOWN.decayPerSec * dt);
}

/**
 * Daze after a landed hit. `dazeMul` is the defender's own head damage
 * (combat.js regionEffect): a rattled head goes down sooner.
 */
export function addDaze(daze, dmg, dazeMul = 1) {
  if (!Number.isFinite(dmg) || dmg <= 0) return daze;
  return daze + dmg * dazeMul;
}

/** Does this much daze put the fighter on the canvas? Never inside the immunity window. */
export function isKnockdown(daze, now, immuneUntil = -Infinity) {
  return now >= immuneUntil && daze >= KNOCKDOWN.dazeAt;
}

/** May a downed fighter start to rise? `wants` = any input; DOWN_MAX stands them up anyway. */
export function shouldRise(downT, wants) {
  return downT >= KNOCKDOWN.downMax || (wants && downT >= KNOCKDOWN.downMin);
}

/**
 * The get-up option an intent asks for, read on the tick the fighter starts to rise.
 * @returns {{ roll: {move:number, side:number}|null, strike: 'punch'|'kick'|null }}
 */
export function getUpChoice(intent) {
  const move = Math.sign(intent?.move || 0);
  const side = Math.sign(intent?.side || 0);
  return {
    roll: move || side ? { move, side } : null,
    strike: intent?.punch ? 'punch' : intent?.kick ? 'kick' : null,
  };
}

/** True while a fighter is on the canvas or rising: they cannot be hit or steer. */
export function isFloored(state) {
  return state === 'down' || state === 'getup';
}

// ── The referee's count ──────────────────────────────────────────────────
// Every knockdown outside the training room and online is counted over like a real bout:
// one number a second up to ten. Whether the fighter beats it is settled by the blow that
// put them there: a string of light shots that tipped the daze over leaves them shaken but
// able to rise, a full haymaker usually keeps them down. Across a fight that comes out at
// about half. Counted out is a KO, and a KO ends the whole match (rounds.js).
export const COUNT = Object.freeze({
  /** Seconds between numbers. */
  step: 1.0,
  /** The number that ends it. */
  max: 10,
  /** Knockdowns in one round that trigger an automatic TKO wave-off. */
  tkoKnockdowns: 3,
  /** A knockdown blow this light (damage) or lighter is always beaten. */
  softDmg: 10,
  /** A knockdown blow this heavy or heavier always stays down. */
  hardDmg: 40,
  /** Earliest and latest number a fighter who beats the count rises on. */
  riseFrom: 3,
  riseTo: 8,
});

/**
 * Odds the downed fighter beats the count, from the blow damage and optional
 * cumulative fatigue context (`roundKnockdowns`, `hpRatio`, `headDmg`, `legDmg`).
 */
export function riseOdds(blowDmg, ctx = {}) {
  const d = Number(blowDmg);
  const base = Number.isFinite(d)
    ? Math.max(0, Math.min(1, (COUNT.hardDmg - d) / (COUNT.hardDmg - COUNT.softDmg)))
    : 0.5;
  const kdPenalty = Math.max(0, ctx.roundKnockdowns || 0) * 0.22;
  const hpRatio = Math.max(0, Math.min(1, ctx.hpRatio ?? 1));
  const hpPenalty = (1 - hpRatio) * 0.22;
  const wearPenalty = (Math.max(0, ctx.headDmg || 0) + Math.max(0, ctx.legDmg || 0)) * 0.0015;
  return Math.max(0, Math.min(1, base - kdPenalty - hpPenalty - wearPenalty));
}

/**
 * Settle the count the moment the fighter drops: the number they rise on, or null when
 * they will be counted out. `rand` is Math.random unless a test or a replay supplies one.
 */
export function planCount(blowDmg, rand = Math.random, ctx = {}) {
  if (rand() >= riseOdds(blowDmg, ctx)) return null;
  return COUNT.riseFrom + Math.floor(rand() * (COUNT.riseTo - COUNT.riseFrom + 1));
}

/**
 * Plan a dramatic count with optional false-start collapse ("Bambi legs") on heavy or
 * repeat knockdowns. Returns `{ riseAt: number|null, stumbleAt: number|null }`.
 */
export function planDramaticCount(blowDmg, rand = Math.random, ctx = {}) {
  const riseAt = planCount(blowDmg, rand, ctx);
  const heavy = (Number(blowDmg) || 0) >= 22 || (ctx.roundKnockdowns || 0) >= 1;
  let stumbleAt = null;
  if (heavy && rand() < 0.65) {
    stumbleAt = Math.min(6, Math.max(3, (riseAt ?? 8) - 2));
    if (riseAt !== null && stumbleAt >= riseAt) stumbleAt = null;
  }
  return { riseAt, stumbleAt };
}

/** Create interactive get-up balance/rhythm struggle state for a downed human fighter. */
export function createGetUpStruggle(blowDmg = 20, ctx = {}) {
  const d = Math.max(0, Number(blowDmg) || 0);
  const kds = Math.max(0, ctx.roundKnockdowns || 0);
  const hpRatio = Math.max(0, Math.min(1, ctx.hpRatio ?? 1));
  const sweetWidth = Math.max(0.12, Math.min(0.34,
    0.32 - (d / 80) * 0.12 - kds * 0.05 - (1 - hpRatio) * 0.06));
  return {
    effort: 0.12,
    phase: 0,
    cursor: 0.5,
    speed: 1.35 + kds * 0.22,
    sweetWidth,
    cooldown: 0,
    lastHit: '',
    ready: false,
  };
}

/** Advance interactive get-up meter by `dt` and handle a rising-edge button press. */
export function stepGetUpEffort(struggle, dt, pressedEdge = false) {
  if (!struggle) return { effort: 1, cursor: 0.5, sweetWidth: 0.3, lastHit: '', ready: true };
  struggle.phase += dt * struggle.speed * Math.PI;
  struggle.cursor = 0.5 + 0.5 * Math.sin(struggle.phase);
  struggle.cooldown = Math.max(0, (struggle.cooldown || 0) - dt);
  struggle.effort = Math.max(0, struggle.effort - dt * 0.055);
  struggle.lastHit = '';
  if (pressedEdge && struggle.cooldown <= 0) {
    struggle.cooldown = 0.18;
    const dist = Math.abs(struggle.cursor - 0.5);
    if (dist <= struggle.sweetWidth * 0.5) {
      struggle.effort = Math.min(1, struggle.effort + 0.34);
      struggle.lastHit = 'good';
    } else if (dist <= struggle.sweetWidth * 1.15) {
      struggle.effort = Math.min(1, struggle.effort + 0.12);
      struggle.lastHit = 'ok';
    } else {
      struggle.effort = Math.max(0, struggle.effort - 0.08);
      struggle.lastHit = 'slip';
    }
  }
  struggle.ready = struggle.effort >= 1;
  return struggle;
}

/** Groggy "wobbly legs" duration after beating a late count (0 for counts 1–4, up to 2.5 s). */
export function groggyDuration(countBeat) {
  const n = Math.max(0, Number(countBeat) || 0);
  if (n <= 4) return 0;
  return Math.min(2.5, (n - 4) * 0.48);
}
