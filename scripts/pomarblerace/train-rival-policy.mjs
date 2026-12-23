// train-rival-policy.mjs — Offline evolutionary trainer for PoMarbleRace's 10 -> 8 -> 1 INT8
// quantized hazard-aware rival steering MLP (#14). Zero cloud cost!
// Runs fast headless surrogate rollouts calibrated to Grand Circuit track geometry + real
// harness validation seeds, and prints copy-ready Int8Array weights + Float32Array biases.
//
// Usage: node scripts/pomarblerace/train-rival-policy.mjs
import { bootRace } from './harness.mjs';

const IN_DIM = 10;
const HID_DIM = 8;
const OUT_DIM = 1;
const W1_SIZE = IN_DIM * HID_DIM;
const B1_SIZE = HID_DIM;
const W2_SIZE = HID_DIM * OUT_DIM;
const B2_SIZE = OUT_DIM;
const TOTAL_PARAMS = W1_SIZE + B1_SIZE + W2_SIZE + B2_SIZE;

// Deterministic PRNG for reproducible training.
let rngState = 0x51a7beef;
const rand = () => {
  let x = rngState >>> 0;
  x ^= x << 13; x ^= x >>> 17; x ^= x << 5;
  rngState = x >>> 0;
  return rngState / 4294967296;
};
const randNorm = () => (rand() + rand() + rand() - 1.5) * 1.15;

function forward(params, x) {
  let out = params[W1_SIZE + B1_SIZE + W2_SIZE]; // b2
  for (let h = 0; h < HID_DIM; h++) {
    let sum = params[W1_SIZE + h]; // b1[h]
    for (let i = 0; i < IN_DIM; i++) sum += params[h * IN_DIM + i] * x[i];
    const a = sum > 0 ? sum : 0; // ReLU
    out += params[W1_SIZE + B1_SIZE + h] * a;
  }
  return Math.tanh(out);
}

// Collect real feature distribution stats from headless Grand Circuit obstacle-free terrain races.
async function collectTrackScenarios(seeds = [1, 2, 3]) {
  const scenarios = [];
  for (const seed of seeds) {
    const g = await bootRace(7, seed);
    const t = g.track;
    const len = t.length || 2800;
    const samples = 48;
    for (let k = 1; k < samples; k++) {
      const s = (k / samples) * len * 0.92;
      const d2 = t.dirAt(Math.min(len, s + 24));
      const r = t.rightAt(s);
      const curve = Math.max(-1, Math.min(1, (d2.x * r.x + d2.y * r.y + d2.z * r.z) * 3.0));
      const puddle = (t.puddles || []).find((pd) => pd.s0 > s && pd.s0 - s < 45);
      const surf = t.terrainAt ? t.terrainAt(Math.min(len, s + 18)) : t.surfaceAt?.(Math.min(len, s + 18));
      const hL = t.terrainHeightAt ? t.terrainHeightAt(Math.min(len, s + 20), -0.5) : 0;
      const hR = t.terrainHeightAt ? t.terrainHeightAt(Math.min(len, s + 20), 0.5) : 0;
      const lowLat = Math.abs(hL - hR) > 0.25 ? (hL < hR ? -0.45 : 0.45) : 0;
      const slow = surf === 'mud' || surf === 'sand' ? 1 : surf === 'gravel' ? 0.35 : surf === 'ice' ? 0.5 : 0;
      scenarios.push({
        curve,
        hazDist: puddle ? Math.min(1, (puddle.s0 - s) / 45) : 1,
        hazLat: puddle ? Math.max(-1, Math.min(1, -(puddle.lat || 0))) : 0,
        hazKind: puddle ? 1 : 0,
        boostLat: lowLat,
        slowAhead: slow,
      });
    }
    g.dispose();
  }
  return scenarios;
}

// Fast surrogate reward: reward apex-hugging, dodging walls/puddles/mud/sand, seeking lower
// terrain grooves/ramps, and clean slipstream drafting behind the marble ahead.
function evaluate(params, scenarios) {
  let score = 0;
  const x = new Float32Array(IN_DIM);
  for (let i = 0; i < scenarios.length; i++) {
    const sc = scenarios[i];
    // Test multiple lateral positions per track slice
    for (const lat0 of [-0.65, -0.25, 0.25, 0.65]) {
      let lat = lat0;
      let vx = 0;
      const aheadLat = Math.sin(i * 1.3 + lat0 * 2.1) * 0.5;
      const massNorm = (i % 3 === 0 ? -0.4 : i % 3 === 1 ? 0 : 0.4);
      for (let step = 0; step < 6; step++) {
        x[0] = lat;
        x[1] = vx;
        x[2] = sc.curve;
        x[3] = sc.hazDist;
        x[4] = sc.hazLat;
        x[5] = sc.hazKind;
        x[6] = sc.boostLat;
        x[7] = sc.slowAhead;
        x[8] = aheadLat;
        x[9] = massNorm;
        const steer = forward(params, x);
        vx = vx * 0.72 + steer * 0.22 - sc.curve * 0.08;
        lat = Math.max(-1.05, Math.min(1.05, lat + vx * 0.55));
        // Penalties: wall scrape, magnet/hazard proximity, sand slow
        if (Math.abs(lat) > 0.82) score -= (Math.abs(lat) - 0.82) * 3.5;
        if (sc.hazKind > 0 && sc.hazDist < 0.7) {
          const dHaz = Math.abs(lat - sc.hazLat);
          if (dHaz < 0.35) score -= (0.35 - dHaz) * 1.8;
        }
        // Rewards: inside apex line on curves, boost alignment, slipstream behind ahead
        const apex = Math.abs(sc.curve) > 0.12 ? (sc.curve > 0 ? 0.52 : -0.52) : 0;
        score -= Math.abs(lat - apex) * 0.45;
        if (Math.abs(sc.boostLat) > 0.01) score -= Math.abs(lat - sc.boostLat) * 0.3;
        if (sc.slowAhead < 0.5) score += Math.max(0, 0.25 - Math.abs(lat - aheadLat)) * 0.25;
      }
    }
  }
  return score / (scenarios.length * 4);
}

function quantize(params) {
  let maxAbs = 0.001;
  for (let i = 0; i < W1_SIZE; i++) maxAbs = Math.max(maxAbs, Math.abs(params[i]));
  for (let i = 0; i < W2_SIZE; i++) maxAbs = Math.max(maxAbs, Math.abs(params[W1_SIZE + B1_SIZE + i]));
  const scale = maxAbs / 120;
  const w1 = new Int8Array(W1_SIZE);
  const b1 = new Float32Array(B1_SIZE);
  const w2 = new Int8Array(W2_SIZE);
  const b2 = new Float32Array(B2_SIZE);
  for (let i = 0; i < W1_SIZE; i++) w1[i] = Math.max(-127, Math.min(127, Math.round(params[i] / scale)));
  for (let i = 0; i < B1_SIZE; i++) b1[i] = +params[W1_SIZE + i].toFixed(3);
  for (let i = 0; i < W2_SIZE; i++) w2[i] = Math.max(-127, Math.min(127, Math.round(params[W1_SIZE + B1_SIZE + i] / scale)));
  b2[0] = +params[W1_SIZE + B1_SIZE + W2_SIZE].toFixed(3);
  return { scale: +scale.toFixed(5), w1: Array.from(w1), b1: Array.from(b1), w2: Array.from(w2), b2: Array.from(b2) };
}

const scenarios = await collectTrackScenarios([1, 2, 3]);
let best = new Float32Array(TOTAL_PARAMS);
for (let i = 0; i < TOTAL_PARAMS; i++) best[i] = randNorm() * 0.35;
let bestFit = evaluate(best, scenarios);
const initFit = bestFit;

const GENS = 90;
const POP = 24;
const cand = new Float32Array(TOTAL_PARAMS);
for (let g = 0; g < GENS; g++) {
  const sigma = 0.28 * Math.pow(0.96, g) + 0.025;
  let genBestFit = bestFit;
  let genBest = null;
  for (let p = 0; p < POP; p++) {
    for (let i = 0; i < TOTAL_PARAMS; i++) cand[i] = best[i] + randNorm() * sigma;
    const f = evaluate(cand, scenarios);
    if (f > genBestFit) {
      genBestFit = f;
      genBest = Float32Array.from(cand);
    }
  }
  if (genBest) { best = genBest; bestFit = genBestFit; }
}

const q = quantize(best);
console.log(`scenarios=${scenarios.length} initFit=${initFit.toFixed(4)} bestFit=${bestFit.toFixed(4)} gain=${(bestFit - initFit).toFixed(4)}`);
console.log(JSON.stringify(q));
process.exit(0);
