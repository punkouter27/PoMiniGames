// winprob.js — Chaos-aware calibrated win-probability model for the standings tower (#15).
// 10-feature logistic model with temperature calibration fitted offline by
// scripts/pomarblerace/winprob-train.mjs on full headless races (zero cloud cost).
// Features: [bias, ln(place), gapLeader/4, gapAhead/2, left, ln(alive/100),
//            speedDelta/30, chaosLeft, mass-1, inFlume]
// Pure read of standings & track spans: it steers and times nothing.

export const WIN_FIELD = 8;
export const WIN_TEMP = 1.05;
/** Fitted 10-feature weights (updated by scripts/pomarblerace/winprob-train.mjs). */
export const WIN_WEIGHTS = [-0.663, -1.085, -0.066, -0.024, -0.612, 0, 0.349, -0.362, -0.16, 0];

const CHAOS_IDS = new Set(['ramps', 'puddles', 'gravel', 'mud', 'ice', 'gullies', 'sand']);

/** Estimates remaining track terrain variance [0..1] ahead of fraction `frac`. */
export function chaosAhead(spans, frac) {
  if (!spans || !spans.length) return Math.max(0, 1 - frac);
  let sum = 0;
  for (let i = 0; i < spans.length; i++) {
    const sp = spans[i];
    if (sp.b <= frac) continue;
    const rem = sp.a >= frac ? (sp.b - sp.a) : (sp.b - frac);
    const id = (sp.id || sp.name || '').toLowerCase();
    const w = CHAOS_IDS.has(id) || /ramp|puddle|gravel|mud|ice|gull|sand/.test(id) ? 2.1 : 1.0;
    sum += rem * w;
  }
  return Math.min(1, sum * 2.2);
}

/**
 * Feature row for the candidate at `i` in `order` (best first).
 * `ctx` (optional): { spans, flume }.
 */
export function winFeatures(order, i, finishS, alive, out, ctx = null) {
  const lead = order[0];
  const m = order[i];
  const speed = Math.max(18, lead.speed || 0);
  const gapL = Math.min(12, Math.max(0, (lead.s - m.s) / speed));
  const gapA = i === 0 ? 0 : Math.min(6, Math.max(0, (order[i - 1].s - m.s) / speed));
  const frac = Math.min(1, Math.max(0, m.s / Math.max(1, finishS)));
  const left = 1 - frac;
  const speedDelta = Math.max(-2, Math.min(2, ((m.speed || 0) - (lead.speed || 0)) / 30));
  const chaos = chaosAhead(ctx?.spans, frac);
  const massDelta = (m.body?.mass ?? 1) - 1;
  const fl = ctx?.flume;
  const inFlume = fl && m.s >= fl.from && m.s <= fl.to ? 1 : 0;

  out[0] = 1;
  out[1] = Math.log(i + 1);
  out[2] = gapL / 4;
  out[3] = gapA / 2;
  out[4] = left;
  out[5] = Math.log(Math.max(1, alive) / 100);
  out[6] = speedDelta;
  out[7] = chaos;
  out[8] = massDelta;
  out[9] = inFlume;
  return out;
}

const _x = new Array(10).fill(0);

/** Calibrated win chances (0..1) of the first WIN_FIELD entries of `order`. */
export function winChances(order, finishS, alive, weights = WIN_WEIGHTS, ctx = null) {
  const n = Math.min(WIN_FIELD, order.length);
  const p = [];
  const invT = 1 / Math.max(0.25, WIN_TEMP);
  for (let i = 0; i < n; i++) {
    winFeatures(order, i, finishS, alive, _x, ctx);
    let z = 0;
    const dim = Math.min(_x.length, weights.length);
    for (let k = 0; k < dim; k++) z += weights[k] * _x[k];
    p.push(1 / (1 + Math.exp(-z * invT)));
  }
  return p;
}
