// scripts/pobrawl/train-intent.mjs — trains the 8 -> 16 -> 6 intent net behind onnxPredictor.js and writes
//   src/PoMiniGames.Client/wwwroot/models/pobrawl/intent-v1.onnx          (the model, ~1.2 KB)
//   src/PoMiniGames.Client/wwwroot/models/pobrawl/intent-v1.weights.json  (same weights, plain-JS fallback)
//
//   node scripts/pobrawl/train-intent.mjs [--fights 500] [--epochs 80] [--seed 1] [--dry]
//
// Data: scripted "players" (sim.mjs bots, eight styles with jittered habits) fight the real CPU at a random
// rung in the headless 1-D loop. Every 0.1 s the CPU's view of the fight is turned into the features
// onnxPredictor.js extracts at runtime (same function, imported), and labelled with the NEXT action the
// player starts within 1 s: jab, cross (a punch within 0.7 s of the last), kick, grab, guard or taunt.
// Training is plain-JS Adam on softmax cross-entropy. The ONNX ModelProto is encoded by hand (protobuf
// wire format), Gemm(transB) / Relu / Gemm(transB) / Softmax at opset 13, then loaded with onnxruntime-node
// and compared against the JS forward pass. Needs nothing from Python.
import { writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { RandomGenerator, Bot, randomStyle, makeCpu, fight, jsPath } from './sim.mjs';

const { extractIntentFeatures, ACTIONS, mlp } = await import(new URL(`file:///${jsPath('onnxPredictor.js').replace(/\\/g, '/')}`));

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(`--${k}`); return i >= 0 ? +args[i + 1] : d; };
const FIGHTS = opt('fights', 500), EPOCHS = opt('epochs', 80), SEED = opt('seed', 1);
const dry = args.includes('--dry');
const IN = 8, HID = 16, OUT = ACTIONS.length;
const SAMPLE_EVERY = 6, HORIZON = 1.0;

// ── data ──────────────────────────────────────────────────────────────────────
function collect() {
  const rng = new RandomGenerator(SEED * 7919);
  const X = [], Y = [];
  for (let n = 0; n < FIGHTS; n++) {
    const rung = 1 + Math.floor(rng.random() * 16);
    const style = randomStyle(rng);
    const cpu = makeCpu(rung, 1000 + n), bot = new Bot(5000 + n, style);
    const flip = n % 2 === 1;
    let tick = 0;
    let pending = [];
    fight(cpu, bot, flip, {
      onTick: (A, B, clock, xa) => {
        if (tick++ % SAMPLE_EVERY === 0) pending.push({ t: clock, x: extractIntentFeatures(xa) });
        if (pending.length && clock - pending[0].t > HORIZON) pending = pending.filter((p) => clock - p.t <= HORIZON);
      },
      onAction: (f, name, clock) => {
        if (f.ctrl !== bot) return;
        const y = ACTIONS.indexOf(name);
        for (const p of pending) { X.push(p.x); Y.push(y); }
        pending = [];
      },
    });
    cpu.dispose?.();
  }
  return { X, Y };
}

// ── training ──────────────────────────────────────────────────────────────────
function initParams(rng) {
  const he = (fanIn) => Math.sqrt(2 / fanIn);
  const gauss = () => { let u = 0; while (u === 0) u = rng.random(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rng.random()); };
  return {
    w1: Float64Array.from({ length: HID * IN }, () => gauss() * he(IN)), b1: new Float64Array(HID),
    w2: Float64Array.from({ length: OUT * HID }, () => gauss() * he(HID)), b2: new Float64Array(OUT),
  };
}

function forward(p, x, h, z) {
  for (let j = 0; j < HID; j++) {
    let s = p.b1[j];
    for (let i = 0; i < IN; i++) s += p.w1[j * IN + i] * x[i];
    h[j] = s > 0 ? s : 0;
  }
  let max = -Infinity;
  for (let k = 0; k < OUT; k++) {
    let s = p.b2[k];
    for (let j = 0; j < HID; j++) s += p.w2[k * HID + j] * h[j];
    z[k] = s;
    if (s > max) max = s;
  }
  let sum = 0;
  for (let k = 0; k < OUT; k++) { z[k] = Math.exp(z[k] - max); sum += z[k]; }
  for (let k = 0; k < OUT; k++) z[k] /= sum;
}

function evaluate(p, X, Y) {
  const h = new Float64Array(HID), z = new Float64Array(OUT);
  let loss = 0, hit = 0;
  for (let n = 0; n < X.length; n++) {
    forward(p, X[n], h, z);
    loss -= Math.log(Math.max(1e-9, z[Y[n]]));
    let best = 0;
    for (let k = 1; k < OUT; k++) if (z[k] > z[best]) best = k;
    if (best === Y[n]) hit++;
  }
  return { loss: loss / X.length, acc: hit / X.length };
}

function train(X, Y, rng) {
  const idx = rng.shuffle(X.map((_, i) => i));
  const cut = Math.floor(idx.length * 0.85);
  const tr = idx.slice(0, cut), va = idx.slice(cut);
  const Xv = va.map((i) => X[i]), Yv = va.map((i) => Y[i]);
  const p = initParams(rng);
  const keys = ['w1', 'b1', 'w2', 'b2'];
  const m = {}, v = {}, g = {};
  for (const k of keys) { m[k] = new Float64Array(p[k].length); v[k] = new Float64Array(p[k].length); g[k] = new Float64Array(p[k].length); }
  const h = new Float64Array(HID), z = new Float64Array(OUT), dh = new Float64Array(HID);
  const B = 128, lr = 0.01, l2 = 1e-4;
  let step = 0, best = { loss: Infinity, p: null };
  for (let ep = 0; ep < EPOCHS; ep++) {
    const order = rng.shuffle(tr);
    for (let s = 0; s < order.length; s += B) {
      const batch = order.slice(s, s + B);
      for (const k of keys) g[k].fill(0);
      for (const n of batch) {
        const x = X[n];
        forward(p, x, h, z);
        z[Y[n]] -= 1;                       // dL/dlogits = softmax - onehot
        dh.fill(0);
        for (let k = 0; k < OUT; k++) {
          g.b2[k] += z[k];
          for (let j = 0; j < HID; j++) { g.w2[k * HID + j] += z[k] * h[j]; dh[j] += z[k] * p.w2[k * HID + j]; }
        }
        for (let j = 0; j < HID; j++) {
          if (h[j] <= 0) continue;
          g.b1[j] += dh[j];
          for (let i = 0; i < IN; i++) g.w1[j * IN + i] += dh[j] * x[i];
        }
      }
      step++;
      const c1 = 1 - 0.9 ** step, c2 = 1 - 0.999 ** step;
      for (const k of keys) {
        for (let i = 0; i < p[k].length; i++) {
          const gi = g[k][i] / batch.length + (k[0] === 'w' ? l2 * p[k][i] : 0);
          m[k][i] = 0.9 * m[k][i] + 0.1 * gi;
          v[k][i] = 0.999 * v[k][i] + 0.001 * gi * gi;
          p[k][i] -= lr * (m[k][i] / c1) / (Math.sqrt(v[k][i] / c2) + 1e-8);
        }
      }
    }
    const ev = evaluate(p, Xv, Yv);
    if (ev.loss < best.loss) best = { loss: ev.loss, acc: ev.acc, ep, p: Object.fromEntries(keys.map((k) => [k, Float64Array.from(p[k])])) };
    if (ep % 10 === 0 || ep === EPOCHS - 1) console.log(`epoch ${String(ep).padStart(3)}  val loss ${ev.loss.toFixed(4)}  acc ${(ev.acc * 100).toFixed(1)}%`);
  }
  return { p: best.p, val: best, Xv, Yv };
}

// ── ONNX encoding (protobuf wire format, only what this graph needs) ──────────
const varint = (n) => { const o = []; while (n > 127) { o.push((n & 127) | 128); n = Math.floor(n / 128); } o.push(n); return o; };
const tag = (f, w) => varint((f << 3) | w);
const vint = (f, n) => [...tag(f, 0), ...varint(n)];
const lenf = (f, bytes) => [...tag(f, 2), ...varint(bytes.length), ...bytes];
const str = (f, s) => lenf(f, [...Buffer.from(s, 'utf8')]);
const msg = (f, bytes) => lenf(f, bytes);

function tensor(name, dims, floats) {
  const raw = Buffer.alloc(floats.length * 4);
  floats.forEach((v, i) => raw.writeFloatLE(v, i * 4));
  return [...dims.flatMap((d) => vint(1, d)), ...vint(2, 1), ...str(8, name), ...lenf(9, [...raw])];
}
const attrInt = (name, i) => [...str(1, name), ...vint(20, 2), ...vint(3, i)];
const node = (op, ins, outs, name, attrs = []) => [
  ...ins.flatMap((s) => str(1, s)), ...outs.flatMap((s) => str(2, s)), ...str(3, name), ...str(4, op),
  ...attrs.flatMap((a) => msg(5, a)),
];
const valueInfo = (name, dims) => {
  const shape = dims.flatMap((d) => msg(1, typeof d === 'number' ? vint(1, d) : str(2, d)));
  const tensorType = [...vint(1, 1), ...msg(2, shape)];
  return [...str(1, name), ...msg(2, msg(1, tensorType))];
};

function encodeOnnx(p) {
  const graph = [
    ...msg(1, node('Gemm', ['features', 'w1', 'b1'], ['h_pre'], 'fc1', [attrInt('transB', 1)])),
    ...msg(1, node('Relu', ['h_pre'], ['h'], 'relu1')),
    ...msg(1, node('Gemm', ['h', 'w2', 'b2'], ['logits'], 'fc2', [attrInt('transB', 1)])),
    ...msg(1, node('Softmax', ['logits'], ['probs'], 'softmax', [attrInt('axis', 1)])),
    ...str(2, 'pobrawl_intent_v1'),
    ...msg(5, tensor('w1', [HID, IN], p.w1)),
    ...msg(5, tensor('b1', [HID], p.b1)),
    ...msg(5, tensor('w2', [OUT, HID], p.w2)),
    ...msg(5, tensor('b2', [OUT], p.b2)),
    ...msg(11, valueInfo('features', ['N', IN])),
    ...msg(12, valueInfo('probs', ['N', OUT])),
  ];
  return Buffer.from([
    ...vint(1, 8),                          // ir_version 8
    ...str(2, 'pobrawl-train-intent'),      // producer_name
    ...msg(7, graph),
    ...msg(8, [...str(1, ''), ...vint(2, 13)]),   // opset_import { domain "", version 13 }
  ]);
}

// ── main ──────────────────────────────────────────────────────────────────────
const t0 = Date.now();
console.log(`simulating ${FIGHTS} fights...`);
const { X, Y } = collect();
const counts = ACTIONS.map((_, k) => Y.filter((y) => y === k).length);
console.log(`${X.length} labelled samples in ${((Date.now() - t0) / 1000).toFixed(0)} s; class counts`,
  Object.fromEntries(ACTIONS.map((a, k) => [a, counts[k]])));
const rng = new RandomGenerator(SEED);
const { p, val, Xv, Yv } = train(X, Y, rng);
const majority = Math.max(...counts) / X.length;
console.log(`best epoch ${val.ep}: val loss ${val.loss.toFixed(4)}, accuracy ${(val.acc * 100).toFixed(1)}% (always-majority ${(majority * 100).toFixed(1)}%)`);

const f32 = (a) => Array.from(a, (v) => Math.fround(v));
const q = { w1: f32(p.w1), b1: f32(p.b1), w2: f32(p.w2), b2: f32(p.b2) };
const model = encodeOnnx(q);
const rows = (flat, r, c) => Array.from({ length: r }, (_, i) => flat.slice(i * c, (i + 1) * c).map((v) => +v.toPrecision(7)));
const weights = { actions: ACTIONS, w1: rows(q.w1, HID, IN), b1: q.b1.map((v) => +v.toPrecision(7)),
  w2: rows(q.w2, OUT, HID), b2: q.b2.map((v) => +v.toPrecision(7)),
  note: 'Written by scripts/pobrawl/train-intent.mjs; same net as intent-v1.onnx.' };

// verify with onnxruntime-node, and against the plain-JS forward pass the page uses without ORT
const require = createRequire(new URL('../package.json', import.meta.url));
const ort = require('onnxruntime-node');
const session = await ort.InferenceSession.create(new Uint8Array(model));
console.log('onnx inputs', session.inputNames, 'outputs', session.outputNames);
const js = mlp(weights);
let maxDiff = 0, sumOk = true;
for (const x of Xv.slice(0, 500)) {
  const out = await session.run({ [session.inputNames[0]]: new ort.Tensor('float32', Float32Array.from(x), [1, IN]) });
  const o = out[session.outputNames[0]];
  if (o.dims.join() !== `1,${OUT}`) throw new Error(`bad output shape ${o.dims}`);
  const a = o.data, b = await js(x);
  let s = 0;
  for (let k = 0; k < OUT; k++) { maxDiff = Math.max(maxDiff, Math.abs(a[k] - b[k])); s += a[k]; }
  if (Math.abs(s - 1) > 1e-4) sumOk = false;
}
console.log(`onnxruntime-node vs JS forward: max |diff| ${maxDiff.toExponential(2)}; probabilities sum to 1: ${sumOk}`);
if (maxDiff > 1e-4 || !sumOk) throw new Error('ONNX model does not match the JS forward pass');
console.log(`model ${model.length} bytes`);

if (dry) { console.log('--dry: nothing written'); process.exit(0); }
const dir = fileURLToPath(new URL('../../src/PoMiniGames.Client/wwwroot/models/pobrawl/', import.meta.url));
mkdirSync(dir, { recursive: true });
writeFileSync(dir + 'intent-v1.onnx', model);
writeFileSync(dir + 'intent-v1.weights.json', JSON.stringify(weights));
console.log(`wrote ${dir}intent-v1.onnx and intent-v1.weights.json`);
