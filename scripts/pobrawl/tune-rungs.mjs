// scripts/pobrawl/tune-rungs.mjs — offline difficulty-ladder tuning for PoBrawl's 16 CPU rungs.
//
//   node scripts/pobrawl/tune-rungs.mjs [--budget 40] [--seeds 120] [--init 8] [--top 0.35] [--write] [--smoke]
//
// Goal: a human-win-rate curve that falls from ~85% against rung 1 to ~35% against rung 16 (linear in
// between), where the "human" is a cloned player: a scripted fighter whose action mix at every decision is
// the B1 intent net's output (models/pobrawl/intent-v1.weights.json) on the fight state, with human-ish
// reactions (sim.mjs Bot). Three skill profiles are mixed (slow / average / sharp guard).
//
// Search: one dial per rung, as in scripts/dev/selfplay-brawl.mjs (a rung's whole row of columns is the
// shipped table interpolated at a continuous position x, so the columns stay monotone). The curve x(n)
// is piecewise-linear through four control points (rungs 4, 8, 12, 16; x(1) = 1), so the search is four
// dimensional. Bayesian optimisation: a Gaussian process (RBF kernel, plain-JS Cholesky) over the control
// points, expected improvement picked from random + local candidates, common random numbers (the same
// fight seeds every evaluation) so scores are comparable. The best point is re-scored on fresh seeds
// ("validation") before anything is written.
//
// --write puts the rows in pobrawl/rungTuning.json (a PROPOSAL, applyRungTuning is not wired to it) only
// when the validated curve is sane: closer to the target than the shipped table, monotone within noise,
// every column monotone across rungs. Without it the report is printed and nothing is written.
//
// LIMITS: the 1-D sim (see selfplay-brawl.mjs) has no knockdowns, throws or supers, and the human clone
// is a policy, not a person. Read the curve as relative. The ONNX blend at rung >= 10 (ai.js) is not in
// the headless run (no fetch of the model in Node), so top-rung numbers are for the n-gram-only CPU.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Bot, makeCpu, fight, RandomGenerator, applyRungTuning, rungParams } from './sim.mjs';
import { runParallelSeedSweep } from '../ml/parallelSweep.mjs';
import { StagedCurriculumManager } from '../../src/PoMiniGames.Client/wwwroot/js/platform/ai/asyncInferenceAndRl.js';

const args = process.argv.slice(2);
const flag = (k) => args.includes(`--${k}`);
const opt = (k, d) => { const i = args.indexOf(`--${k}`); return i >= 0 ? +args[i + 1] : d; };
const SMOKE = flag('smoke');
const BUDGET = SMOKE ? 4 : opt('budget', 40);
const INIT = SMOKE ? 3 : opt('init', 8);
const SEEDS = SMOKE ? 24 : opt('seeds', 120);
const WORKERS = opt('workers', 1);
const WORKER_URL = new URL('./tune-rungs-worker.mjs', import.meta.url);
const TOP = opt('top', 0.35), HIGH = 0.85;
const RUNGS = [1, 2, 3, 5, 7, 9, 11, 13, 14, 15, 16];   // rungs scored each evaluation
const target = (n) => HIGH + (TOP - HIGH) * (n - 1) / 15;
const CONTROL = [1, 3, 5, 7, 9, 11, 13, 16];

// ── the cloned player ─────────────────────────────────────────────────────────
const W = JSON.parse(readFileSync(new URL('../../src/PoMiniGames.Client/wwwroot/models/pobrawl/intent-v1.weights.json', import.meta.url), 'utf8'));
const hid = new Float64Array(16), out = new Float64Array(6);
function net(x) {   // 8 -> 16 -> 6, softmax (the same net as intent-v1.onnx)
  for (let j = 0; j < 16; j++) { let s = W.b1[j]; for (let i = 0; i < 8; i++) s += W.w1[j][i] * x[i]; hid[j] = s > 0 ? s : 0; }
  let max = -Infinity;
  for (let k = 0; k < 6; k++) { let s = W.b2[k]; for (let j = 0; j < 16; j++) s += W.w2[k][j] * hid[j]; out[k] = s; if (s > max) max = s; }
  let sum = 0;
  for (let k = 0; k < 6; k++) { out[k] = Math.exp(out[k] - max); sum += out[k]; }
  for (let k = 0; k < 6; k++) out[k] /= sum;
  return out;
}
const features = (c) => [Math.min(1, c.distance / 5), c.selfHp, c.opponentHp, c.opponentExhausted ? 0.1 : 1,
  c.opponentState === 'block' ? 1 : 0, c.opponentRecover ? 1 : 0, Math.min(1, c.backRoom / 5), Math.min(1, c.clock / Math.max(1, c.timeLimit))];

const PROFILES = [
  { range: 1.3, rate: 1.8, react: 0.25, retreat: 0.2 },   // slow guard
  { range: 1.3, rate: 2.4, react: 0.5, retreat: 0.2 },    // average
  { range: 1.3, rate: 3.0, react: 0.85, retreat: 0.2 },   // sharp
];
class Clone extends Bot {
  constructor(seed, profile) { super(seed, { ...profile, name: 'clone', w: { jab: 1, cross: 1, kick: 1, guard: 1, taunt: 0, grab: 0 } }); this.cpu = null; }
  update(ctx) {
    if (this.cpu) {
      const p = net(features(this.cpu)), w = this.s.w;
      w.jab = p[0]; w.cross = p[1]; w.kick = p[2]; w.grab = p[3] * 0.2; w.guard = p[4]; w.taunt = p[5] * 0.3;
    }
    return super.update(ctx);
  }
}

// ── rung dials (as selfplay-brawl.mjs) ────────────────────────────────────────
const COLS = ['reactionMs', 'blockP', 'baitP', 'punishP', 'aggro', 'comboP', 'chargeP', 'punishGas', 'maxCharge'];
const CLAMP = { reactionMs: [60, 700], blockP: [0, 0.99], baitP: [0, 0.5], punishP: [0, 0.99], aggro: [0.2, 1.5],
  comboP: [0, 0.95], chargeP: [0, 0.7], punishGas: [0, 0.99], maxCharge: [0, 1] };
function rowAt(x) {
  applyRungTuning({});
  const i = Math.max(1, Math.min(15, Math.floor(x)));   // x < 1 and x > 16 extrapolate the table
  const lo = rungParams(i), hi = rungParams(i + 1), f = x - i;
  const row = {};
  for (const c of COLS) row[c] = +Math.max(CLAMP[c][0], Math.min(CLAMP[c][1], lo[c] + (hi[c] - lo[c]) * f)).toFixed(3);
  row.reactionMs = Math.round(row.reactionMs);
  return row;
}
/**
 * theta = [x at rung 1, then the climb from each control rung to the next]: climbs are >= 0, so the dial
 * never decreases; linear between control rungs. x < 1 or > 16 extrapolates the shipped table.
 */
function dials(theta) {
  const xs = new Array(17).fill(0);
  const pts = [];
  let x = 0;
  CONTROL.forEach((r, i) => { x += theta[i]; pts.push([r, x]); });
  for (let n = 1; n <= 16; n++) {
    let k = 1;
    while (k < pts.length - 1 && n > pts[k][0]) k++;
    const [r0, x0] = pts[k - 1], [r1, x1] = pts[k];
    xs[n] = x0 + (x1 - x0) * (n - r0) / (r1 - r0);
  }
  return xs;
}
const tuningFor = (theta) => {
  const xs = dials(theta), t = {};
  for (let n = 1; n <= 16; n++) t[n] = rowAt(xs[n]);
  return t;
};

// ── scoring ───────────────────────────────────────────────────────────────────
/** Human (clone) win rate against each of RUNGS, `seeds` fights each, sides alternating. */
async function curve(tuning, seeds, seedBase) {
  if (WORKERS > 1) {
    const idx = Array.from({ length: seeds }, (_, s) => s);
    const wins = [];
    for (const rung of RUNGS) {
      const parts = await runParallelSeedSweep(WORKER_URL, idx, { workers: WORKERS, payload: { rung, tuning, seedBase } });
      wins.push(parts.reduce((a, b) => a + b, 0) / seeds);
    }
    return wins;
  }
  applyRungTuning(tuning);
  const wins = [];
  for (const rung of RUNGS) {
    let pts = 0;
    for (let s = 0; s < seeds; s++) {
      const seed = seedBase + s;
      const cpu = makeCpu(rung, seed * 3 + 1);
      const human = new Clone(seed * 3 + 2, PROFILES[s % PROFILES.length]);
      const flip = s % 2 === 1;
      const r = fight(cpu, human, flip, { onTick: (A, B, clock, xa) => { human.cpu = xa; } });
      pts += 1 - r.res;           // fight() scores the CPU (A); the human is B
      cpu.dispose?.();
    }
    wins.push(pts / seeds);
  }
  applyRungTuning({});
  return wins;
}
const loss = (wins) => wins.reduce((s, w, i) => s + (w - target(RUNGS[i])) ** 2, 0) / wins.length;
const rms = (wins) => Math.sqrt(loss(wins));

// ── Gaussian process + expected improvement ──────────────────────────────────
const LO = 0, HI = 8, DIM = CONTROL.length;
const norm = (t) => t.map((v) => (v - LO) / (HI - LO));
const denorm = (u) => u.map((v) => LO + v * (HI - LO));
const kern = (a, b, ls) => { let d = 0; for (let i = 0; i < a.length; i++) d += (a[i] - b[i]) ** 2; return Math.exp(-d / (2 * ls * ls)); };
function cholesky(K) {
  const n = K.length, L = Array.from({ length: n }, () => new Float64Array(n));
  for (let i = 0; i < n; i++) for (let j = 0; j <= i; j++) {
    let s = K[i][j];
    for (let k = 0; k < j; k++) s -= L[i][k] * L[j][k];
    L[i][j] = i === j ? Math.sqrt(Math.max(s, 1e-10)) : s / L[j][j];
  }
  return L;
}
const solveL = (L, b) => { const y = new Float64Array(b.length); for (let i = 0; i < b.length; i++) { let s = b[i]; for (let k = 0; k < i; k++) s -= L[i][k] * y[k]; y[i] = s / L[i][i]; } return y; };
const solveLT = (L, y) => { const x = new Float64Array(y.length); for (let i = y.length - 1; i >= 0; i--) { let s = y[i]; for (let k = i + 1; k < y.length; k++) s -= L[k][i] * x[k]; x[i] = s / L[i][i]; } return x; };
const erf = (x) => { const t = 1 / (1 + 0.3275911 * Math.abs(x)); const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x); return x >= 0 ? y : -y; };
const Phi = (z) => 0.5 * (1 + erf(z / Math.SQRT2)), phi = (z) => Math.exp(-0.5 * z * z) / Math.sqrt(2 * Math.PI);

function fitGp(U, y) {
  const mean = y.reduce((a, b) => a + b, 0) / y.length;
  const sd = Math.sqrt(y.reduce((a, b) => a + (b - mean) ** 2, 0) / y.length) || 1;
  const z = y.map((v) => (v - mean) / sd);
  const ls = 0.35, noise = 0.05;
  const K = U.map((a, i) => U.map((b, j) => kern(a, b, ls) + (i === j ? noise : 0)));
  const L = cholesky(K);
  const alpha = solveLT(L, solveL(L, z));
  return {
    predict(u) {
      const k = U.map((a) => kern(a, u, ls));
      let mu = 0;
      for (let i = 0; i < k.length; i++) mu += k[i] * alpha[i];
      const v = solveL(L, k);
      let s2 = 1; for (let i = 0; i < v.length; i++) s2 -= v[i] * v[i];
      return { mu: mu * sd + mean, sigma: Math.sqrt(Math.max(s2, 1e-9)) * sd };
    },
  };
}
function nextPoint(U, y, rng) {
  const gp = fitGp(U, y);
  const best = Math.min(...y), bestU = U[y.indexOf(best)];
  let pick = null, bestEi = -1;
  for (let c = 0; c < 1500; c++) {
    const u = c < 1000 ? Array.from({ length: DIM }, () => rng.random())
      : bestU.map((v) => Math.min(1, Math.max(0, v + (rng.random() - 0.5) * 0.2)));
    const { mu, sigma } = gp.predict(u);
    const zz = (best - mu) / sigma;
    const ei = (best - mu) * Phi(zz) + sigma * phi(zz);
    if (ei > bestEi) { bestEi = ei; pick = u; }
  }
  return pick;
}

// ── run ───────────────────────────────────────────────────────────────────────
const fmt = (w) => w.map((v, i) => `${RUNGS[i]}:${(v * 100).toFixed(0)}`).join('  ');
const t0 = Date.now();
console.log(`target: ${(HIGH * 100).toFixed(0)}% at rung 1 falling to ${(TOP * 100).toFixed(0)}% at rung 16; scoring rungs ${RUNGS.join(',')}; ${SEEDS} fights per rung`);
const shipped = await curve({}, SEEDS, 1000);
console.log(`shipped table      rms ${rms(shipped).toFixed(3)}   ${fmt(shipped)}`);

const rng = new RandomGenerator(12345);
const shippedTheta = CONTROL.map((r, i) => (i === 0 ? 1 : r - CONTROL[i - 1]));   // x(n) = n
const U = [norm(shippedTheta)], Y = [loss(shipped)];
let evals = 1;
const evalTheta = async (theta) => { const w = await curve(tuningFor(theta), SEEDS, 1000); evals++; return w; };
for (let i = 0; i < INIT + BUDGET; i++) {
  const u = i < INIT
    ? Array.from({ length: DIM }, (_, d) => Math.min(1, Math.max(0, (shippedTheta[d] * (0.2 + rng.random() * 1.8) - LO) / (HI - LO))))
    : nextPoint(U, Y, rng);
  const theta = denorm(u);
  const w = await evalTheta(theta);
  U.push(u); Y.push(loss(w));
  if (i % 5 === 0 || i === INIT + BUDGET - 1) console.log(`eval ${String(i + 1).padStart(3)}  rms ${Math.sqrt(loss(w)).toFixed(3)}  best ${Math.sqrt(Math.min(...Y)).toFixed(3)}  (${((Date.now() - t0) / 1000).toFixed(0)} s)`);
}
const bestI = Y.indexOf(Math.min(...Y));
const bestTheta = denorm(U[bestI]);
const bestDials = dials(bestTheta);
console.log('best dial per rung', bestDials.slice(1).map((x) => +x.toFixed(2)).join(' '));

// validation on fresh seeds, both tables
const VAL_SEEDS = SMOKE ? 24 : Math.max(200, SEEDS);
const tuned = tuningFor(bestTheta);
const vShipped = await curve({}, VAL_SEEDS, 50000);
const vTuned = await curve(tuned, VAL_SEEDS, 50000);
console.log(`\nvalidation, ${VAL_SEEDS} fresh fights per rung (human win %)`);
console.log(`target             ${RUNGS.map((r) => `${r}:${(target(r) * 100).toFixed(0)}`).join('  ')}`);
console.log(`shipped  rms ${rms(vShipped).toFixed(3)}   ${fmt(vShipped)}`);
console.log(`tuned    rms ${rms(vTuned).toFixed(3)}   ${fmt(vTuned)}`);

// sanity: closer to target, curve falls (within noise), every column monotone across rungs
const noise = 1.5 / Math.sqrt(VAL_SEEDS);
const falling = vTuned.every((w, i) => i === 0 || w <= vTuned[i - 1] + noise);
const monotone = COLS.every((c) => {
  for (let n = 2; n <= 16; n++) {
    const d = tuned[n][c] - tuned[n - 1][c];
    if (c === 'reactionMs' ? d > 0 : d < 0) return false;
  }
  return true;
});
const better = rms(vTuned) < rms(vShipped) * 0.9;
const smooth = vTuned.every((w, i) => i === 0 || (vTuned[i - 1] - w) / (RUNGS[i] - RUNGS[i - 1]) < 0.12);
const sane = better && smooth && falling && monotone && vTuned[0] > 0.6 && vTuned.at(-1) < 0.6;
const curriculum = new StagedCurriculumManager(3);
const gate = curriculum.evaluatePromotion({ candidateAvgPlace: rms(vTuned) < rms(vShipped) ? 1 : 4, incumbentAvgPlace: 2, winRate: better ? 0.6 : 0.45 });
console.log(`\nchecks: closer to target ${better}, curve falling ${falling}, no cliff ${smooth}, columns monotone ${monotone} -> ${sane ? 'SANE' : 'NOT sane'} | curriculum stage ${gate.stage} (${gate.rung}, promoted: ${gate.promoted})   (${evals} evaluations, ${((Date.now() - t0) / 1000).toFixed(0)} s)`);

if (flag('write')) {
  if (!sane || SMOKE) console.log(SMOKE ? '--write ignored in --smoke' : 'not writing: results are not sane');
  else {
    const file = fileURLToPath(new URL('../../src/PoMiniGames.Client/wwwroot/js/pobrawl/rungTuning.json', import.meta.url));
    const old = JSON.parse(readFileSync(file, 'utf8'));
    writeFileSync(file, JSON.stringify({
      note: 'Written by scripts/pobrawl/tune-rungs.mjs (Bayesian optimisation against a cloned-player bot toward a falling human-win curve). '
        + 'applyRungTuning(rungs) overrides ai.js LEVELS; this is a PROPOSAL, not baked in. 1-D headless sim: read as relative. '
        + 'The previous bisection proposal (selfplay-brawl.mjs --tune) is under "previous".',
      method: 'tune-rungs.mjs',
      target: { rung1: HIGH, rung16: TOP },
      humanWin: { rungs: RUNGS, shipped: vShipped.map((v) => +v.toFixed(3)), tuned: vTuned.map((v) => +v.toFixed(3)), fights: VAL_SEEDS },
      dials: bestDials.slice(1).map((x) => +x.toFixed(3)),
      rungs: tuned,
      previous: old.method ? old.previous : { note: old.note, seeds: old.seeds, chars: old.chars, shipped: old.shipped, proposal: old.proposal, rungs: old.rungs },
    }, null, 2) + '\n');
    console.log(`wrote ${file}`);
  }
}
