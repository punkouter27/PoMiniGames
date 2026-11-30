// train-aim.mjs — trains the PoVoxelStrike spitter aim MLP offline and writes
// src/PoMiniGames.Client/wwwroot/js/povoxelstrike/aimWeights.js.
//
//   node scripts/povoxelstrike/train-aim.mjs [--out <file>] [--seed 7] [--traces 3000] [--epochs 40]
//
// Data: synthetic player-motion traces that mimic game.js _move(): horizontal velocity is
// COMMANDED (WALK 9 / RUN 16 m/s, instant on the ground, 0.18 per 60 Hz frame in the air),
// jump take-off 5.8 m/s under 9.81 gravity with a 0.3 s cooldown. Patterns: strafe (A/D flips),
// zig-zag, stop-start, straight with a mouse-turn arc, each optionally with jumps.
// Same feature layout / forward pass as aim.js (imported, so they cannot drift).
// Plain Adam + hand backprop; no dependencies. Deterministic per seed.

import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  AIM_HIST, AIM_SAMPLE_DT, AIM_IN, AIM_HIDDEN, AIM_OUT, AIM_WEIGHT_COUNT, OUT_NORM, VNORM, TF_NORM,
  featurize, forward,
} from '../../src/PoMiniGames.Client/wwwroot/js/povoxelstrike/aim.js';

const args = Object.fromEntries(process.argv.slice(2).reduce((a, v, i, all) => {
  if (v.startsWith('--')) a.push([v.slice(2), all[i + 1]]);
  return a;
}, []));
const SEED = Number(args.seed ?? 7);
const TRACES = Number(args.traces ?? 3000);
const EPOCHS = Number(args.epochs ?? 40);
const OUT = args.out ?? fileURLToPath(new URL(
  '../../src/PoMiniGames.Client/wwwroot/js/povoxelstrike/aimWeights.js', import.meta.url));

function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6D2B79F5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = rng(SEED);
const U = (a, b) => a + (b - a) * rand();

const WALK = 9, RUN = 16, JUMP = 5.8, G = 9.81, JUMP_CD = 0.3;
const SUB = 0.0125, PER_SAMPLE = Math.round(AIM_SAMPLE_DT / SUB);
const MODE_COUNT = 4; // strafe, zigzag, stopstart, arc

/** One trace: positions every AIM_SAMPLE_DT. */
function makeTrace(seconds) {
  const n = Math.floor(seconds / AIM_SAMPLE_DT);
  const xs = new Float32Array(n), ys = new Float32Array(n), zs = new Float32Array(n);
  const modes = new Uint8Array(n);
  let x = 0, y = 0, z = 0, vx = 0, vz = 0, vy = 0, ground = true, jumpCd = 0;
  let mode = 0, segLeft = 0, psi = U(0, 6.28), speed = WALK, sign = 1, flipIn = 0, moving = true, phaseLeft = 0;
  let jumpy = false, nextJump = 1, omega = 0;
  for (let i = 0; i < n; i++) {
    for (let s = 0; s < PER_SAMPLE; s++) {
      if (segLeft <= 0) {
        segLeft = U(3, 8); mode = Math.floor(rand() * MODE_COUNT);
        speed = rand() < 0.5 ? WALK : RUN; jumpy = rand() < 0.4; psi = U(0, 6.28);
        omega = U(-0.9, 0.9); flipIn = 0; phaseLeft = 0; moving = true;
      }
      segLeft -= SUB; flipIn -= SUB; phaseLeft -= SUB; nextJump -= SUB; jumpCd -= SUB;
      let heading = psi, go = true;
      if (mode === 0) {
        if (flipIn <= 0) { sign = -sign; flipIn = U(0.4, 2.5); }
        heading = psi + sign * Math.PI / 2;
      } else if (mode === 1) {
        if (flipIn <= 0) { sign = -sign; flipIn = U(0.2, 0.8); }
        heading = psi + sign * 0.8;
      } else if (mode === 2) {
        if (phaseLeft <= 0) {
          moving = !moving; phaseLeft = moving ? U(0.5, 3) : U(0.3, 2);
          if (moving) psi += U(-1.5, 1.5);
        }
        go = moving;
      } else {
        psi += omega * SUB;
      }
      if (jumpy && nextJump <= 0 && ground && jumpCd <= 0) { vy = JUMP; jumpCd = JUMP_CD; nextJump = U(0.8, 3); }
      const wx = go ? Math.sin(heading) * speed : 0, wz = go ? Math.cos(heading) * speed : 0;
      if (ground) {
        vx = wx; vz = wz; // on the ground the command wins outright (and nothing held = stop)
      } else if (go) {
        const c = 1 - Math.pow(1 - 0.18, SUB * 60);
        vx += (wx - vx) * c; vz += (wz - vz) * c;
      }
      vy -= G * SUB; y += vy * SUB; x += vx * SUB; z += vz * SUB;
      if (y <= 0) { y = 0; vy = 0; ground = true; } else ground = false;
    }
    xs[i] = x; ys[i] = y; zs[i] = z; modes[i] = mode;
  }
  return { x: xs, y: ys, z: zs, modes };
}

/** Displacement over tf from index i (linear interpolation between samples). */
function futureDisp(t, i, tf) {
  const f = tf / AIM_SAMPLE_DT, j = Math.floor(f), r = f - j;
  const at = (a) => a[i + j] * (1 - r) + a[Math.min(a.length - 1, i + j + 1)] * r;
  return [at(t.x) - t.x[i], at(t.y) - t.y[i], at(t.z) - t.z[i]];
}

function makeSet(traces, perTrace) {
  const X = [], Y = [], M = [], LIN = [];
  const vx = new Float32Array(AIM_HIST), vy = new Float32Array(AIM_HIST), vz = new Float32Array(AIM_HIST);
  for (let k = 0; k < traces; k++) {
    const t = makeTrace(20);
    for (let s = 0; s < perTrace; s++) {
      const tf = U(0.25, 1.7), need = Math.ceil(tf / AIM_SAMPLE_DT) + 2;
      const i = AIM_HIST + Math.floor(rand() * (t.x.length - AIM_HIST - need));
      for (let h = 0; h < AIM_HIST; h++) {
        const a = i - AIM_HIST + 1 + h;
        vx[h] = (t.x[a] - t.x[a - 1]) / AIM_SAMPLE_DT;
        vy[h] = (t.y[a] - t.y[a - 1]) / AIM_SAMPLE_DT;
        vz[h] = (t.z[a] - t.z[a - 1]) / AIM_SAMPLE_DT;
      }
      const d = futureDisp(t, i, tf);
      X.push(featurize(vx, vy, vz, tf));
      Y.push(Float32Array.from(d, (v) => v / OUT_NORM));
      M.push(t.modes[i]);
      // Linear-lead baseline, same as AimPredictor's fallback (last 3 samples).
      const lx = (vx[7] + vx[8] + vx[9]) / 3 * tf, lz = (vz[7] + vz[8] + vz[9]) / 3 * tf;
      LIN.push([lx / OUT_NORM, 0, lz / OUT_NORM]);
    }
  }
  return { X, Y, M, LIN };
}

console.log(`generating ${TRACES} traces (seed ${SEED})`);
const train = makeSet(TRACES, 80);
const test = makeSet(Math.max(100, Math.floor(TRACES / 10)), 80);

// ── Adam on a 31-16-3 tanh net, MSE ──
const P = AIM_WEIGHT_COUNT;
const w = new Float32Array(P);
for (let h = 0; h < AIM_HIDDEN; h++) {
  for (let i = 0; i < AIM_IN; i++) w[h * AIM_IN + i] = (rand() - 0.5) * 2 * Math.sqrt(1 / AIM_IN);
}
const w2o = AIM_HIDDEN * AIM_IN + AIM_HIDDEN;
for (let k = 0; k < AIM_OUT * AIM_HIDDEN; k++) w[w2o + k] = (rand() - 0.5) * 2 * Math.sqrt(1 / AIM_HIDDEN);
const m1 = new Float32Array(P), m2 = new Float32Array(P), g = new Float32Array(P);
const hid = new Float32Array(AIM_HIDDEN), out = new Float32Array(AIM_OUT), dh = new Float32Array(AIM_HIDDEN);
const order = Array.from({ length: train.X.length }, (_, i) => i);
const BATCH = 128;
let step = 0;
for (let ep = 0; ep < EPOCHS; ep++) {
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  const lr = 0.003 * (1 - ep / EPOCHS * 0.9);
  let loss = 0;
  for (let b = 0; b + BATCH <= order.length; b += BATCH) {
    g.fill(0);
    for (let q = 0; q < BATCH; q++) {
      const x = train.X[order[b + q]], y = train.Y[order[b + q]];
      forward(w, x, out, hid);
      dh.fill(0);
      for (let k = 0; k < AIM_OUT; k++) {
        const e = out[k] - y[k];
        loss += e * e;
        const de = 2 * e / BATCH;
        g[w2o + AIM_OUT * AIM_HIDDEN + k] += de;
        for (let h = 0; h < AIM_HIDDEN; h++) {
          g[w2o + k * AIM_HIDDEN + h] += de * hid[h];
          dh[h] += de * w[w2o + k * AIM_HIDDEN + h];
        }
      }
      for (let h = 0; h < AIM_HIDDEN; h++) {
        const dz = dh[h] * (1 - hid[h] * hid[h]);
        g[AIM_HIDDEN * AIM_IN + h] += dz;
        for (let i = 0; i < AIM_IN; i++) g[h * AIM_IN + i] += dz * x[i];
      }
    }
    step++;
    const c1 = 1 - 0.9 ** step, c2 = 1 - 0.999 ** step;
    for (let p = 0; p < P; p++) {
      m1[p] = 0.9 * m1[p] + 0.1 * g[p];
      m2[p] = 0.999 * m2[p] + 0.001 * g[p] * g[p];
      w[p] -= lr * (m1[p] / c1) / (Math.sqrt(m2[p] / c2) + 1e-8);
    }
  }
  if (ep % 5 === 0 || ep === EPOCHS - 1) {
    console.log(`epoch ${ep} train rmse ${(Math.sqrt(loss / order.length / 3) * OUT_NORM).toFixed(3)} m`);
  }
}

// ── Evaluate: horizontal error in metres, net vs linear lead vs no lead ──
const names = ['strafe', 'zigzag', 'stopstart', 'arc'];
const acc = { net: [0, 0, 0, 0], lin: [0, 0, 0, 0], none: [0, 0, 0, 0], n: [0, 0, 0, 0] };
for (let i = 0; i < test.X.length; i++) {
  forward(w, test.X[i], out, hid);
  const y = test.Y[i], m = test.M[i];
  const e = (p) => Math.hypot(p[0] - y[0], p[2] - y[2]) * OUT_NORM;
  acc.net[m] += e(out) ** 2; acc.lin[m] += e(test.LIN[i]) ** 2; acc.none[m] += e([0, 0, 0]) ** 2; acc.n[m]++;
}
const report = {};
for (let m = 0; m < MODE_COUNT; m++) {
  const r = (a) => +Math.sqrt(a[m] / acc.n[m]).toFixed(2);
  report[names[m]] = { net: r(acc.net), linearLead: r(acc.lin), noLead: r(acc.none) };
}
console.log('held-out horizontal RMSE (m):', JSON.stringify(report));

const body = Array.from(w, (v) => +v.toFixed(5)).join(',');
writeFileSync(OUT, `// Generated by scripts/povoxelstrike/train-aim.mjs (seed ${SEED}, ${TRACES} traces, ${EPOCHS} epochs). Do not edit.
// Layout: W1[${AIM_HIDDEN}x${AIM_IN}], b1[${AIM_HIDDEN}], W2[${AIM_OUT}x${AIM_HIDDEN}], b2[${AIM_OUT}]; see aim.js.
// Held-out horizontal RMSE in metres (net / linear lead / no lead): ${JSON.stringify(report)}
export const AIM_WEIGHTS = new Float32Array([${body}]);
`);
console.log('wrote', OUT, `(VNORM ${VNORM}, TF_NORM ${TF_NORM})`);
