// scripts/pobrawl/train-intent.mjs — trains the 8 -> 16 -> 6 intent net behind onnxPredictor.js and writes
//   src/PoMiniGames.Client/wwwroot/models/pobrawl/intent-v1.onnx          (ONNX opset 13 via scripts/ml/onnxEmit.mjs)
//   src/PoMiniGames.Client/wwwroot/models/pobrawl/intent-v1.qmlp          (INT8 quantized via scripts/ml/quantizeInt8.mjs)
//   src/PoMiniGames.Client/wwwroot/models/pobrawl/intent-v1.weights.json  (plain-JS fallback weights)
//
//   node scripts/pobrawl/train-intent.mjs [--fights 500] [--epochs 80] [--seed 1] [--dry]
import { writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { RandomGenerator, Bot, randomStyle, makeCpu, fight, jsPath } from './sim.mjs';
import { createMlp, forwardMlp, softmax, trainMlp } from '../ml/trainer.mjs';
import { emitOnnxMlp } from '../ml/onnxEmit.mjs';
import { quantizeMlpToInt8 } from '../ml/quantizeInt8.mjs';

const { extractIntentFeatures, ACTIONS, mlp } = await import(new URL(`file:///${jsPath('onnxPredictor.js').replace(/\\/g, '/')}`));

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(`--${k}`); return i >= 0 ? +args[i + 1] : d; };
const FIGHTS = opt('fights', 500), EPOCHS = opt('epochs', 80), SEED = opt('seed', 1);
const dry = args.includes('--dry');
const IN = 8, HID = 16, OUT = ACTIONS.length;
const SAMPLE_EVERY = 6, HORIZON = 1.0;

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
      onAction: (f, name) => {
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

function evaluateSpec(spec, Xv, Yv) {
  let loss = 0, hit = 0;
  for (let n = 0; n < Xv.length; n++) {
    const probs = softmax(forwardMlp(spec, Xv[n]).output);
    loss -= Math.log(Math.max(1e-9, probs[Yv[n]]));
    let best = 0;
    for (let k = 1; k < OUT; k++) if (probs[k] > probs[best]) best = k;
    if (best === Yv[n]) hit++;
  }
  return { loss: loss / Math.max(1, Xv.length), acc: hit / Math.max(1, Xv.length) };
}

const t0 = Date.now();
console.log(`simulating ${FIGHTS} fights...`);
const { X, Y } = collect();
const counts = ACTIONS.map((_, k) => Y.filter((y) => y === k).length);
console.log(`${X.length} labelled samples in ${((Date.now() - t0) / 1000).toFixed(0)} s; class counts`,
  Object.fromEntries(ACTIONS.map((a, k) => [a, counts[k]])));

const rng = new RandomGenerator(SEED);
const idx = rng.shuffle(X.map((_, i) => i));
const cut = Math.floor(idx.length * 0.85);
const trainSet = idx.slice(0, cut).map((i) => ({ x: X[i], y: Y[i] }));
const Xv = idx.slice(cut).map((i) => X[i]);
const Yv = idx.slice(cut).map((i) => Y[i]);

const spec = createMlp([IN, HID, OUT], ['relu', 'linear'], SEED);
const { history } = trainMlp(spec, trainSet, {
  epochs: EPOCHS,
  lr: 0.008,
  weightDecay: 1e-4,
  loss: 'cross-entropy',
  seed: SEED,
});
const val = evaluateSpec(spec, Xv, Yv);
const majority = Math.max(...counts) / Math.max(1, X.length);
console.log(`final train loss ${(history.at(-1) ?? 0).toFixed(4)} | val loss ${val.loss.toFixed(4)}, accuracy ${(val.acc * 100).toFixed(1)}% (always-majority ${(majority * 100).toFixed(1)}%)`);

const model = emitOnnxMlp(spec, {
  inputName: 'features',
  outputName: 'probs',
  graphName: 'pobrawl_intent_v1',
  trailingSoftmax: true,
});
const quantized = quantizeMlpToInt8(spec);

const rows = (flat, r, c) => Array.from({ length: r }, (_, i) =>
  Array.from(flat.subarray(i * c, (i + 1) * c), (v) => +Math.fround(v).toPrecision(7)));
const weights = {
  actions: ACTIONS,
  w1: rows(spec.layers[0].weights, HID, IN),
  b1: Array.from(spec.layers[0].bias, (v) => +Math.fround(v).toPrecision(7)),
  w2: rows(spec.layers[1].weights, OUT, HID),
  b2: Array.from(spec.layers[1].bias, (v) => +Math.fround(v).toPrecision(7)),
  note: 'Written by scripts/pobrawl/train-intent.mjs using scripts/ml/{trainer,onnxEmit,quantizeInt8}.mjs.',
};

// Verify ONNX model against JS forward pass via onnxruntime-node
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
console.log(`model ${model.length} bytes | int8 .qmlp ${quantized.stats.int8Bytes} bytes (${quantized.stats.compressionRatio.toFixed(2)}x smaller, rmse ${quantized.stats.rmse.toFixed(4)})`);

if (dry) { console.log('--dry: nothing written'); process.exit(0); }
const dir = fileURLToPath(new URL('../../src/PoMiniGames.Client/wwwroot/models/pobrawl/', import.meta.url));
mkdirSync(dir, { recursive: true });
writeFileSync(dir + 'intent-v1.onnx', model);
writeFileSync(dir + 'intent-v1.qmlp', new Uint8Array(quantized.binary));
writeFileSync(dir + 'intent-v1.weights.json', JSON.stringify(weights));
console.log(`wrote ${dir}intent-v1.{onnx,qmlp,weights.json}`);
