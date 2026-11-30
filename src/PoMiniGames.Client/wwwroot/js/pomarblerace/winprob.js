// winprob.js — the chance each of the leading marbles wins the race, for the standings tower.
// A logistic regression over (place, gap to the leader, gap to the marble ahead, share of the
// course left, field size), fitted offline by scripts/pomarblerace/winprob-train.mjs on full
// headless races; the weights below are its output, inlined. Each of the top WIN_FIELD
// candidates is scored on its own, so the number is a calibrated chance (a 100-marble race is
// close to a lottery until the last stretch: the winner is often not in the top eight yet).
// Pure read of the standings: it steers and times nothing.

export const WIN_FIELD = 8;
/** Weights for [bias, ln(place), gapLeader/4, gapAhead/2, left, ln(alive/100)]. */
export const WIN_WEIGHTS = [-0.333, -1.152, -0.6, 0.34, -1.982, 0];

/** Feature row for the candidate at `i` in `order` (best first). Gaps are seconds at the leader's speed. */
export function winFeatures(order, i, finishS, alive, out) {
  const lead = order[0], m = order[i];
  const speed = Math.max(18, lead.speed || 0);
  const gapL = Math.min(12, Math.max(0, (lead.s - m.s) / speed));
  const gapA = i === 0 ? 0 : Math.min(6, Math.max(0, (order[i - 1].s - m.s) / speed));
  const left = Math.min(1, Math.max(0, (finishS - m.s) / Math.max(1, finishS)));
  out[0] = 1; out[1] = Math.log(i + 1); out[2] = gapL / 4; out[3] = gapA / 2; out[4] = left;
  out[5] = Math.log(Math.max(1, alive) / 100);
  return out;
}

const _x = new Array(6).fill(0);

/** Win chances (0..1) of the first WIN_FIELD entries of `order`; `weights` default to the fitted ones. */
export function winChances(order, finishS, alive, weights = WIN_WEIGHTS) {
  const n = Math.min(WIN_FIELD, order.length);
  const p = [];
  for (let i = 0; i < n; i++) {
    winFeatures(order, i, finishS, alive, _x);
    let z = 0;
    for (let k = 0; k < _x.length; k++) z += weights[k] * _x[k];
    p.push(1 / (1 + Math.exp(-z)));
  }
  return p;
}
