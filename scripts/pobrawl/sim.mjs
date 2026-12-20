// scripts/pobrawl/sim.mjs — headless 1-D PoBrawl fights plus a population of "human" bots, shared by
// train-intent.mjs (labelled samples) and tune-rungs.mjs (win rates).
//
// The fight loop is the same minimal one scripts/dev/selfplay-brawl.mjs uses (ai.js, constants.js and
// energy.js are the real engine rules; the ring is one dimension, no knockdowns). Read its header for
// the limits. This copy adds what the two new tools need: an `onAction(fighter, name, t)` hook when a
// scripted player starts an action, and bots with distinct habits to stand in for people.
import { fileURLToPath } from 'node:url';

const js = (name) => new URL(`../../src/PoMiniGames.Client/wwwroot/js/pobrawl/${name}`, import.meta.url);
export const jsPath = (name) => fileURLToPath(js(name));
export const { AiController, applyRungTuning, rungParams } = await import(js('ai.js'));
export const { RandomGenerator } = await import(js('rng.js'));
const { ATTACKS, GRAB, MAX_HP, HITSTUN, TIME_LIMIT, SIM_DT } = await import(js('constants.js'));
const { tickEnergy, drainCharge, paySwing, canAttack, chargeMultiplier } = await import(js('energy.js'));
const { KNOCKDOWN, addDaze, decayDaze, isKnockdown, isFloored, shouldRise } = await import(js('knockdown.js'));
export { MAX_HP, TIME_LIMIT, SIM_DT };

const HALF = 5.2;
const KICK_RANGE = ATTACKS.kick.reach + 0.3;
const LUNGE = 0.3;
const WALK = 2.4, BACK = 1.9, KNOCK = 0.3, BLOCK_STUN = 0.5;

function makeFighter(x, ctrl) {
  return { x, ctrl, hp: MAX_HP, state: 'idle', stateT: 0, energy: 1, gassed: false, chargeAmt: 0,
    chargeName: null, atk: null, mul: 1, hit: false, blockStunT: 0, dealt: 0,
    daze: 0, dazeImmuneUntil: -99, armWear: 0, downT: 0 };
}
const swinging = (f) => f.state === 'punch' || f.state === 'kick' || f.state === 'grab';

export function makeCtx(f, o, clock, dt) {
  const dir = Math.sign(o.x - f.x) || 1;
  const back = dir > 0 ? f.x + HALF : HALF - f.x;
  const a = swinging(o) ? o.atk : null;
  return {
    dt, distance: Math.abs(o.x - f.x), kickRange: KICK_RANGE,
    backRoom: back, sideRoomPos: 5, sideRoomNeg: 5, ropeDist: HALF - Math.abs(f.x),
    selfHp: f.hp / MAX_HP, opponentHp: o.hp / MAX_HP, clock, timeLimit: TIME_LIMIT,
    opponentSwingLeft: a ? Math.max(0, a.windup + a.active - o.stateT) : 0,
    opponentCharging: o.state === 'charge', opponentChargeT: o.state === 'charge' ? o.stateT : 0,
    opponentBlockStun: o.blockStunT,
    opponentHitstunLeft: o.state === 'hitstun' ? Math.max(0, HITSTUN - o.stateT) : 0,
    selfState: f.state, selfCharge: f.state === 'charge' ? f.chargeAmt : 0,
    canSuper: false, superMeterFull: false, towardX: dir,
    opponentWindup: o.state === 'charge' || (!!a && o.stateT < a.windup),
    opponentActive: !!a && o.stateT >= a.windup && o.stateT <= a.windup + a.active,
    opponentRecover: !!a && o.stateT > a.windup + a.active,
    opponentState: o.state, ownAttacks: ATTACKS,
    selfExhausted: f.gassed, selfEnergy: f.energy, opponentExhausted: o.gassed,
    opponentFloored: isFloored(o.state), opponentRiseIn: o.state === 'down' ? Math.max(0, KNOCKDOWN.downMin - o.downT) : 0,
    selfDownT: f.state === 'down' ? f.downT : 0, grabReach: GRAB.reach,
  };
}

function startSwing(f, name, mul) {
  f.state = name; f.stateT = 0; f.atk = ATTACKS[name]; f.mul = mul; f.hit = false;
  paySwing(f, f.atk.energyMul);
}

function applyIntent(f, o, intent, dt, clock) {
  f.stateT += dt;
  if (f.blockStunT > 0) f.blockStunT = Math.max(0, f.blockStunT - dt);
  if (f.daze > 0 && f.state !== 'down') f.daze = decayDaze(f.daze, dt);
  const movable = f.state === 'idle' || f.state === 'block';
  if (f.state === 'down') {
    f.downT += dt;
    const wants = !!(intent.move || intent.side || intent.punch || intent.kick || intent.block);
    if (shouldRise(f.downT, wants)) { f.state = 'getup'; f.stateT = 0; }
    return;
  }
  if (f.state === 'getup') {
    if (f.stateT >= KNOCKDOWN.getup) {
      f.state = 'idle'; f.stateT = 0; f.downT = 0; f.daze = 0;
      f.dazeImmuneUntil = clock + KNOCKDOWN.immunity;
    }
    return;
  }
  if (f.state === 'hitstun') {
    if (f.stateT >= HITSTUN) { f.state = 'idle'; f.stateT = 0; }
  } else if (f.state === 'grab') {
    const end = GRAB.windup + GRAB.active + (f.hit ? GRAB.recover : GRAB.whiff);
    if (f.stateT >= end && f.blockStunT <= 0) { f.state = 'idle'; f.stateT = 0; }
  } else if (swinging(f)) {
    const a = f.atk, end = a.windup + a.active + a.recover, t = f.stateT;
    if (f.state === 'punch' && intent.kick && canAttack(f) && t >= a.cancelInto.kick) startSwing(f, 'kick', 1);
    else if (intent.block && t >= a.cancelInto.block) { f.state = 'block'; f.stateT = 0; }
    else if (t >= end && f.blockStunT <= 0) { f.state = 'idle'; f.stateT = 0; }
  } else if (f.state === 'charge') {
    drainCharge(f, dt);
    if (!intent[f.chargeName + 'Held'] || f.chargeAmt >= 1 || f.energy <= 0) {
      const name = f.chargeName, mul = chargeMultiplier(f.chargeAmt);
      f.chargeAmt = 0; f.chargeName = null;
      startSwing(f, name, mul);
    }
  } else if (f.blockStunT <= 0) {
    if (intent.grab && canAttack(f)) {
      f.state = 'grab'; f.stateT = 0; f.atk = GRAB; f.mul = 1; f.hit = false;
      paySwing(f, GRAB.energyMul);
    } else if ((intent.punch || intent.kick) && canAttack(f)) {
      const name = intent.punch ? 'punch' : 'kick';
      if (intent[name + 'Held']) { f.state = 'charge'; f.stateT = 0; f.chargeName = name; f.chargeAmt = 0; }
      else startSwing(f, name, 1);
    } else {
      const want = intent.block ? 'block' : 'idle';
      if (f.state !== want) { f.state = want; f.stateT = 0; }
    }
  }
  if (movable && f.state !== 'charge' && !swinging(f)) {
    const v = intent.move > 0 ? WALK : intent.move < 0 ? BACK : 0;
    const dir = Math.sign(o.x - f.x) || 1;
    f.x += dir * Math.sign(intent.move || 0) * v * dt * (f.state === 'block' ? 0.5 : 1);
  }
  f.x = Math.max(-HALF, Math.min(HALF, f.x));
  tickEnergy(f, dt);
}

function resolveHit(f, o, clock) {
  if (!swinging(f) || f.hit || isFloored(o.state)) return;
  const a = f.atk;
  if (f.stateT < a.windup || f.stateT > a.windup + a.active) return;
  if (Math.abs(o.x - f.x) > a.reach + LUNGE) return;
  if (f.state === 'grab') {
    if (o.state !== 'idle' && o.state !== 'block' && o.state !== 'taunt') return;
    f.hit = true;
    const dmg = Math.min(GRAB.dmg, Math.max(0, o.hp - 1));
    o.hp = Math.max(1, o.hp - dmg);
    f.dealt += dmg;
    if (clock >= o.dazeImmuneUntil) o.daze = addDaze(o.daze, GRAB.daze, 1);
    o.state = isKnockdown(o.daze, clock, o.dazeImmuneUntil) ? 'down' : 'hitstun';
    o.stateT = 0; o.downT = 0; o.chargeAmt = 0; o.chargeName = null;
    o.x = Math.max(-HALF, Math.min(HALF, o.x + Math.sign(o.x - f.x || 1) * KNOCK * 2));
    o.ctrl.notifyHit?.();
    return;
  }
  f.hit = true;
  if (o.state === 'block') {
    f.blockStunT = BLOCK_STUN;
    o.armWear = Math.min(100, o.armWear + a.dmg * f.mul * 0.3);
    if (o.armWear >= 70) { o.hp = Math.max(0, o.hp - a.dmg * f.mul * 0.12); } // guard wear leak
    return;
  }
  const dmg = a.dmg * f.mul;
  o.hp = Math.max(0, o.hp - dmg);
  f.dealt += dmg;
  if (clock >= o.dazeImmuneUntil) o.daze = addDaze(o.daze, dmg, 1);
  if (o.hp > 0 && isKnockdown(o.daze, clock, o.dazeImmuneUntil)) {
    o.state = 'down'; o.downT = 0;
  } else {
    o.state = 'hitstun';
  }
  o.stateT = 0; o.chargeAmt = 0; o.chargeName = null;
  o.x += Math.sign(o.x - f.x || 1) * KNOCK;
  o.x = Math.max(-HALF, Math.min(HALF, o.x));
  o.ctrl.notifyHit?.();
}

/**
 * One round, A (index 0) against B. Returns { res (1 A / 0 B / .5), ko, secs, hpA, hpB }.
 * hooks.onTick(A, B, clock, ctxA, ctxB) runs before intents are read; hooks.onAction(fighter, name, clock)
 * fires when a fighter starts jab/cross/kick/guard/taunt/grab.
 */
export function fight(ca, cb, flip, hooks = {}) {
  const A = makeFighter(flip ? 1.2 : -1.2, ca);
  const B = makeFighter(flip ? -1.2 : 1.2, cb);
  const dt = SIM_DT;
  let clock = 0;
  const last = new Map([[A, { punchAt: -9, state: 'idle' }], [B, { punchAt: -9, state: 'idle' }]]);
  const watch = (f, o, intent) => {
    if (!hooks.onAction) return;
    const m = last.get(f);
    let name = null;
    if (f.state !== m.state) {
      if (f.state === 'punch') { name = clock - m.punchAt < 0.7 ? 'cross' : 'jab'; m.punchAt = clock; }
      else if (f.state === 'kick' && m.state !== 'punch') name = 'kick';
      else if (f.state === 'block') name = 'guard';
      m.state = f.state;
    }
    if (!name && f.state === 'idle') {
      if (intent.taunt) name = 'taunt';
      else if (intent.grab && Math.abs(o.x - f.x) < 1.3) name = 'grab';
    }
    if (name) hooks.onAction(f, name, clock);
  };
  while (clock < TIME_LIMIT && A.hp > 0 && B.hp > 0) {
    const xa = makeCtx(A, B, clock, dt), xb = makeCtx(B, A, clock, dt);
    hooks.onTick?.(A, B, clock, xa, xb);
    const ia = A.ctrl.update(xa);
    const ib = B.ctrl.update(xb);
    applyIntent(A, B, ia, dt, clock);
    applyIntent(B, A, ib, dt, clock);
    resolveHit(A, B, clock);
    resolveHit(B, A, clock);
    watch(A, B, ia); watch(B, A, ib);
    clock += dt;
  }
  const res = A.hp > B.hp ? 1 : A.hp < B.hp ? 0 : 0.5;
  return { res, ko: A.hp <= 0 || B.hp <= 0, secs: clock, hpA: A.hp, hpB: B.hp };
}

// ── scripted players ──────────────────────────────────────────────────────────
// A Bot decides at `rate` Hz what to do from a weight table, with reactive guarding, optional fixed
// patterns (so the n-gram predictor has something to learn) and a distance habit. Parameters are the
// "style"; ARCHETYPES gives the spread of styles a population of people might have.
export class Bot {
  constructor(seed, style) {
    this.rng = new RandomGenerator(seed);
    this.s = style;
    this.t = 0; this.next = 0.3; this.guardUntil = 0; this.patI = 0;
    this.tauntUntil = 0;
  }
  update(ctx) {
    const { rng, s } = this;
    this.t += ctx.dt;
    const out = { move: 0, side: 0, punch: false, kick: false, block: false, taunt: false, grab: false };
    const d = ctx.distance;
    // Reactive guard to a visible wind-up, with a human reaction lag folded into the probability.
    if (this.t >= this.guardUntil && ctx.opponentWindup && ctx.selfState === 'idle' && rng.random() < s.react * ctx.dt * 12) {
      this.guardUntil = this.t + 0.3 + rng.random() * 0.4;
    }
    if (this.t < this.guardUntil) { out.block = true; return out; }
    if (ctx.selfState !== 'idle') return out;
    if (this.t < this.tauntUntil) return out;
    out.move = d > s.range ? 1 : d < s.range * 0.55 && rng.random() < s.retreat ? -1 : 0;
    if (d > s.range + 0.25) return out;
    if (this.t < this.next) return out;
    this.next = this.t + (1 / s.rate) * (0.6 + rng.random() * 0.8);
    const w = s.w;
    let pick;
    if (s.pattern) pick = s.pattern[this.patI++ % s.pattern.length];
    else {
      const total = w.jab + w.cross + w.kick + w.guard + w.taunt + w.grab;
      let r = rng.random() * total;
      pick = 'grab';
      for (const k of ['jab', 'cross', 'kick', 'guard', 'taunt', 'grab']) { if ((r -= w[k]) < 0) { pick = k; break; } }
    }
    if (pick === 'jab') out.punch = true;
    else if (pick === 'cross') { out.punch = true; this.next = this.t + 0.18; }
    else if (pick === 'kick') out.kick = true;
    else if (pick === 'guard') { this.guardUntil = this.t + 0.35 + rng.random() * 0.5; out.block = true; }
    else if (pick === 'taunt') { out.taunt = true; this.tauntUntil = this.t + 0.5; }
    else out.grab = true;
    return out;
  }
  notifyHit() { this.guardUntil = 0; }
}

const W = (jab, cross, kick, guard, taunt, grab) => ({ jab, cross, kick, guard, taunt, grab });
export const ARCHETYPES = [
  { name: 'masher',  range: 1.35, rate: 5,   react: 0.0, retreat: 0,   w: W(6, 4, 0.3, 0, 0, 0) },
  { name: 'turtle',  range: 1.3,  rate: 1.6, react: 0.9, retreat: 0.3, w: W(2, 1, 1, 6, 0, 0.4) },
  { name: 'kicker',  range: 1.7,  rate: 2.2, react: 0.5, retreat: 0.5, w: W(1, 0.5, 6, 1, 0.1, 0) },
  { name: 'boxer',   range: 1.25, rate: 2.8, react: 0.6, retreat: 0.2, w: W(4, 4, 0.6, 2, 0, 0.2) },
  { name: 'showman', range: 1.3,  rate: 1.4, react: 0.3, retreat: 0.1, w: W(2, 1, 1, 0.5, 3, 0.3) },
  { name: 'combo',   range: 1.3,  rate: 2.4, react: 0.4, retreat: 0.1, w: W(1, 1, 1, 0.5, 0, 0), pattern: ['jab', 'cross', 'kick', 'guard'] },
  { name: 'loop2',   range: 1.3,  rate: 2.6, react: 0.5, retreat: 0.2, w: W(1, 1, 1, 1, 0, 0), pattern: ['jab', 'jab', 'kick'] },
  { name: 'mixed',   range: 1.4,  rate: 2.0, react: 0.5, retreat: 0.3, w: W(2, 2, 2, 2, 0.4, 0.3) },
];

/** A style drawn around an archetype (weights and habits jittered) so no two fights look alike. */
export function randomStyle(rng) {
  const base = rng.choice(ARCHETYPES);
  const j = (v, a = 0.35) => Math.max(0, v * (1 + (rng.random() * 2 - 1) * a));
  const w = {};
  for (const k of Object.keys(base.w)) w[k] = j(base.w[k], 0.5) + 0.02;
  return { ...base, range: j(base.range, 0.1), rate: j(base.rate), react: Math.min(1, j(base.react)),
    retreat: Math.min(1, j(base.retreat)), w };
}

export function makeCpu(level, seed, char = null) {
  return new AiController(level, new RandomGenerator(seed), char, { profile: null });
}
