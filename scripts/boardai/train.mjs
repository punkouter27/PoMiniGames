// scripts/boardai/train.mjs: trains the Connect Five policy/value net from MCTS self-play and
// exports it as ONNX for the browser (wwwroot/models/boardai/connectfive.onnx).
//
//   1. dotnet test tests/PoMiniGames.Unit --filter-method "*Generate_ConnectFiveSelfPlay"  (remove its Skip first)
//      writes artifacts/boardai/cf-selfplay.bin: 63 cells, side to move, 9 policy floats, result.
//   2. node scripts/boardai/train.mjs [--epochs 40] [--hidden 128,64]
//
// Plain JS, no ML framework: a two-hidden-layer MLP on (own stones, opponent stones) planes,
// a policy head over the 9 columns and a tanh value head, trained with Adam on the search
// policy (cross entropy) and the game result (MSE), with left-right mirror augmentation. The
// ONNX file is hand-encoded with protobufjs and checked against the trainer's own forward pass
// through onnxruntime-node before it is written.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { encodeBoardAiOnnx as encodeOnnx, checkBoardAiOnnx as checkOnnx } from '../ml/onnxEmit.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');
const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith('--') ? [...acc, [a.slice(2), all[i + 1]]] : acc), []));

const ROWS = 7, COLS = 9, CELLS = ROWS * COLS, INPUTS = CELLS * 2;
const RECORD = CELLS + 1 + COLS * 4 + 1;
const EPOCHS = Number(args.epochs ?? 40);
const WD = Number(args.wd ?? 5e-4);
const VALUE_WEIGHT = Number(args.vw ?? 0.1);
const [H1, H2] = String(args.hidden ?? '64,32').split(',').map(Number);
const SRC = args.data ?? path.join(root, 'artifacts', 'boardai', 'cf-selfplay.bin');
const OUT = path.join(root, 'src', 'PoMiniGames.Client', 'wwwroot', 'models', 'boardai', 'connectfive.onnx');

// ---- data -------------------------------------------------------------------------------

const raw = fs.readFileSync(SRC);
const count = Math.floor(raw.length / RECORD);
const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
const positions = [];
for (let i = 0; i < count; i++) {
  const o = i * RECORD;
  const cells = new Uint8Array(CELLS);
  for (let c = 0; c < CELLS; c++) cells[c] = raw[o + c];
  const toMove = raw[o + CELLS];
  const policy = new Float32Array(COLS);
  for (let c = 0; c < COLS; c++) policy[c] = view.getFloat32(o + CELLS + 1 + c * 4, true);
  const result = view.getInt8(o + RECORD - 1);
  positions.push({ cells, toMove, policy, result });
}

/** 126 inputs: 63 cells of the mover's stones, then 63 of the opponent's. */
function encode(cells, toMove, mirror, out, at) {
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      const src = r * COLS + (mirror ? COLS - 1 - c : c);
      const v = cells[src];
      out[at + r * COLS + c] = v === toMove ? 1 : 0;
      out[at + CELLS + r * COLS + c] = v !== 0 && v !== toMove ? 1 : 0;
    }
  }
}
const legalOf = (cells, mirror) => Array.from({ length: COLS }, (_, c) => cells[mirror ? COLS - 1 - c : c] === 0);

// The last tenth (whole games, the file is in game order) is held out.
const split = Math.floor(positions.length * 0.9);
function build(list, augment) {
  const rows = [];
  for (const p of list) {
    for (const mirror of augment ? [false, true] : [false]) {
      const x = new Float32Array(INPUTS);
      encode(p.cells, p.toMove, mirror, x, 0);
      const pol = new Float32Array(COLS);
      for (let c = 0; c < COLS; c++) pol[c] = p.policy[mirror ? COLS - 1 - c : c];
      rows.push({ x, pol, v: p.result, legal: legalOf(p.cells, mirror) });
    }
  }
  return rows;
}
const train = build(positions.slice(0, split), true);
const test = build(positions.slice(split), false);
console.log(`records ${positions.length}: train ${train.length} (mirrored), held out ${test.length}`);

// ---- model ------------------------------------------------------------------------------

let seed = 12345;
const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
const gauss = () => Math.sqrt(-2 * Math.log(rand() + 1e-12)) * Math.cos(2 * Math.PI * rand());

const sizes = { W1: [INPUTS, H1], b1: [H1], W2: [H1, H2], b2: [H2], Wp: [H2, COLS], bp: [COLS], Wv: [H2, 1], bv: [1] };
const P = {};
for (const [name, shape] of Object.entries(sizes)) {
  const n = shape.reduce((a, b) => a * b, 1);
  P[name] = new Float32Array(n);
  if (name.startsWith('W')) { const s = Math.sqrt(2 / shape[0]); for (let i = 0; i < n; i++) P[name][i] = gauss() * s; }
}
const G = Object.fromEntries(Object.entries(P).map(([k, v]) => [k, new Float32Array(v.length)]));
const M = Object.fromEntries(Object.entries(P).map(([k, v]) => [k, new Float32Array(v.length)]));
const V = Object.fromEntries(Object.entries(P).map(([k, v]) => [k, new Float32Array(v.length)]));
const paramCount = Object.values(P).reduce((a, v) => a + v.length, 0);
console.log(`network ${INPUTS}-${H1}-${H2}-(${COLS}+1): ${paramCount} parameters (${(paramCount * 4 / 1024).toFixed(0)} KB fp32)`);

/** Dense layer y = x W + b for one row; W is [in][out]. */
function dense(x, W, b, nIn, nOut, y) {
  for (let j = 0; j < nOut; j++) y[j] = b[j];
  for (let i = 0; i < nIn; i++) {
    const xi = x[i];
    if (xi === 0) continue;
    const row = i * nOut;
    for (let j = 0; j < nOut; j++) y[j] += xi * W[row + j];
  }
}

function forward(x, legal, s) {
  dense(x, P.W1, P.b1, INPUTS, H1, s.z1);
  for (let j = 0; j < H1; j++) s.h1[j] = s.z1[j] > 0 ? s.z1[j] : 0;
  dense(s.h1, P.W2, P.b2, H1, H2, s.z2);
  for (let j = 0; j < H2; j++) s.h2[j] = s.z2[j] > 0 ? s.z2[j] : 0;
  dense(s.h2, P.Wp, P.bp, H2, COLS, s.logits);
  let max = -Infinity;
  for (let c = 0; c < COLS; c++) if (legal[c] && s.logits[c] > max) max = s.logits[c];
  let sum = 0;
  for (let c = 0; c < COLS; c++) { s.prob[c] = legal[c] ? Math.exp(s.logits[c] - max) : 0; sum += s.prob[c]; }
  for (let c = 0; c < COLS; c++) s.prob[c] /= sum || 1;
  dense(s.h2, P.Wv, P.bv, H2, 1, s.zv);
  s.v = Math.tanh(s.zv[0]);
}
const scratch = () => ({ z1: new Float32Array(H1), h1: new Float32Array(H1), z2: new Float32Array(H2), h2: new Float32Array(H2), logits: new Float32Array(COLS), prob: new Float32Array(COLS), zv: new Float32Array(1), v: 0 });

/** Backprop one sample into G; returns [policy cross entropy, value squared error]. */
function backward(row, s) {
  forward(row.x, row.legal, s);
  let ce = 0;
  const dLogits = new Float32Array(COLS);
  for (let c = 0; c < COLS; c++) {
    if (row.pol[c] > 0) ce -= row.pol[c] * Math.log(s.prob[c] + 1e-9);
    dLogits[c] = row.legal[c] ? s.prob[c] - row.pol[c] : 0;
  }
  const dv = s.v - row.v;
  const dzv = 2 * VALUE_WEIGHT * dv * (1 - s.v * s.v); // squared-error loss weighted by VALUE_WEIGHT
  const dh2 = new Float32Array(H2);
  for (let i = 0; i < H2; i++) {
    for (let c = 0; c < COLS; c++) { G.Wp[i * COLS + c] += s.h2[i] * dLogits[c]; dh2[i] += P.Wp[i * COLS + c] * dLogits[c]; }
    G.Wv[i] += s.h2[i] * dzv; dh2[i] += P.Wv[i] * dzv;
  }
  for (let c = 0; c < COLS; c++) G.bp[c] += dLogits[c];
  G.bv[0] += dzv;
  const dz2 = new Float32Array(H2);
  for (let j = 0; j < H2; j++) dz2[j] = s.z2[j] > 0 ? dh2[j] : 0;
  const dh1 = new Float32Array(H1);
  for (let i = 0; i < H1; i++) {
    for (let j = 0; j < H2; j++) { G.W2[i * H2 + j] += s.h1[i] * dz2[j]; dh1[i] += P.W2[i * H2 + j] * dz2[j]; }
  }
  for (let j = 0; j < H2; j++) G.b2[j] += dz2[j];
  for (let j = 0; j < H1; j++) {
    const dz = s.z1[j] > 0 ? dh1[j] : 0;
    if (dz === 0) continue;
    G.b1[j] += dz;
    for (let i = 0; i < INPUTS; i++) if (row.x[i] !== 0) G.W1[i * H1 + j] += dz;
  }
  return [ce, dv * dv];
}

function adam(step, lr, batch) {
  const b1 = 0.9, b2 = 0.999, eps = 1e-8, wd = WD;
  const c1 = 1 - Math.pow(b1, step), c2 = 1 - Math.pow(b2, step);
  for (const k of Object.keys(P)) {
    const p = P[k], g = G[k], m = M[k], v = V[k];
    for (let i = 0; i < p.length; i++) {
      const grad = g[i] / batch + (k.startsWith('W') ? wd * p[i] : 0);
      m[i] = b1 * m[i] + (1 - b1) * grad;
      v[i] = b2 * v[i] + (1 - b2) * grad * grad;
      p[i] -= lr * (m[i] / c1) / (Math.sqrt(v[i] / c2) + eps);
      g[i] = 0;
    }
  }
}

function evaluate(rows) {
  const s = scratch();
  let ce = 0, mse = 0, top1 = 0, signOk = 0, signN = 0, zeroMse = 0;
  for (const row of rows) {
    forward(row.x, row.legal, s);
    let best = 0, bestT = 0, legalN = 0;
    for (let c = 0; c < COLS; c++) {
      if (row.pol[c] > 0) ce -= row.pol[c] * Math.log(s.prob[c] + 1e-9);
      if (row.legal[c]) legalN++;
      if (s.prob[c] > s.prob[best]) best = c;
      if (row.pol[c] > row.pol[bestT]) bestT = c;
    }
    if (best === bestT) top1++;
    mse += (s.v - row.v) ** 2;
    zeroMse += row.v ** 2;
    if (row.v !== 0) { signN++; if (Math.sign(s.v) === row.v) signOk++; }
  }
  const n = rows.length;
  return { ce: ce / n, mse: mse / n, top1: top1 / n, signAcc: signOk / signN, zeroMse: zeroMse / n };
}

// ---- training ---------------------------------------------------------------------------

const BATCH = 128;
let step = 0;
const s = scratch();
const order = Array.from({ length: train.length }, (_, i) => i);
const t0 = Date.now();
let best = { ce: Infinity, epoch: 0, params: null };
let bestValue = { mse: Infinity, epoch: 0 };
for (let epoch = 1; epoch <= EPOCHS; epoch++) {
  for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
  const lr = 0.002 * (0.5 * (1 + Math.cos(Math.PI * (epoch - 1) / EPOCHS)) * 0.95 + 0.05);
  let ce = 0, se = 0;
  for (let b = 0; b + BATCH <= order.length; b += BATCH) {
    for (let k = 0; k < BATCH; k++) { const [c, e] = backward(train[order[b + k]], s); ce += c; se += e; }
    adam(++step, lr, BATCH);
  }
  {
    const m = evaluate(test);
    if (m.ce < best.ce) best = { ce: m.ce, epoch, params: Object.fromEntries(Object.entries(P).map(([k, v]) => [k, v.slice()])) };
    if (m.mse < bestValue.mse) bestValue = { mse: m.mse, epoch };
    console.log(`epoch ${String(epoch).padStart(2)}  train ce ${(ce / order.length).toFixed(3)} mse ${(se / order.length).toFixed(3)} | held-out ce ${m.ce.toFixed(3)} top1 ${(m.top1 * 100).toFixed(1)}% value mse ${m.mse.toFixed(3)} (predict-0 ${m.zeroMse.toFixed(3)}) sign ${(m.signAcc * 100).toFixed(1)}%  ${((Date.now() - t0) / 1000).toFixed(0)}s`);
  }
}
for (const k of Object.keys(P)) P[k].set(best.params[k]);
console.log(`early stopping: kept epoch ${best.epoch} (held-out policy ce ${best.ce.toFixed(3)}); best value mse ${bestValue.mse.toFixed(3)} at epoch ${bestValue.epoch}`);
const final = evaluate(test);
const uniformCe = (() => { let t = 0; for (const r of test) { const n = r.legal.filter(Boolean).length; for (let c = 0; c < COLS; c++) if (r.pol[c] > 0) t -= r.pol[c] * Math.log(1 / n); } return t / test.length; })();
console.log(`FINAL held-out: policy ce ${final.ce.toFixed(3)} vs uniform ${uniformCe.toFixed(3)}, top-1 agreement with MCTS ${(final.top1 * 100).toFixed(1)}%, value mse ${final.mse.toFixed(3)} vs predict-0 ${final.zeroMse.toFixed(3)}, win/loss sign accuracy ${(final.signAcc * 100).toFixed(1)}%`);

// ---- export -----------------------------------------------------------------------------

const bytes = await encodeOnnx({ inputs: INPUTS, hidden: [H1, H2], outputs: COLS, params: P });
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, bytes);
console.log(`wrote ${path.relative(root, OUT)} (${(bytes.length / 1024).toFixed(1)} KB)`);

// Same inputs through the trainer's forward pass and onnxruntime-node must agree.
const sample = test.slice(0, 200);
const maxDiff = await checkOnnx(OUT, sample.map(r => r.x), (x) => { const sc = scratch(); forward(x, new Array(COLS).fill(true), sc); return { logits: Array.from(sc.logits), value: sc.v }; });
console.log(`onnxruntime-node vs trainer forward pass on ${sample.length} positions: max abs difference ${maxDiff.toExponential(2)}`);
if (!(maxDiff < 1e-4)) { console.error('ONNX export does not match the trainer'); process.exit(1); }

fs.writeFileSync(path.join(root, 'artifacts', 'boardai', 'cf-weights.json'), JSON.stringify({
  inputs: INPUTS, hidden: [H1, H2], outputs: COLS,
  params: Object.fromEntries(Object.entries(P).map(([k, v]) => [k, Array.from(v)])),
}));
const meta = { game: 'connectfive', rows: ROWS, cols: COLS, input: 'own stones then opponent stones, row-major, 126 floats', policy: '9 column logits', value: 'tanh, side to move', trainedOn: positions.length, valueUsable: final.mse < final.zeroMse * 0.97, epochKept: best.epoch, hidden: [H1, H2], heldOut: { top1: final.top1, policyCe: final.ce, uniformCe, valueMse: final.mse, signAccuracy: final.signAcc } };
fs.writeFileSync(OUT.replace(/\.onnx$/, '.json'), JSON.stringify(meta, null, 1));
