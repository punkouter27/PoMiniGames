// pobrawl/onnxPredictor.js — tiny neural intent predictor (#11): an 8 -> 16 -> 6 policy over fight
// state features, trained offline by scripts/pobrawl/train-intent.mjs.
//   - /models/pobrawl/intent-v1.onnx is the model of record (a few KB, Gemm/Relu/Gemm/Softmax). It
//     runs on ONNX Runtime Web when a page already exposes `globalThis.ort`; nothing here downloads a
//     runtime for a 1 KB net.
//   - intent-v1.weights.json carries the same weights; without ORT the forward pass runs in plain JS
//     (about 250 multiply-adds), so the path is live on every page.
//   - platform/inferQueue.js keeps it off the 60 Hz critical path: one request in flight, a 150 ms
//     cache, and the caller gets the last distribution (or null -> predictor.js n-gram) at once.
import { createInferQueue } from '../platform/inferQueue.js';
import { DoubleBufferedInferenceQueue, ConstraintActionShield } from '../platform/ai/asyncInferenceAndRl.js';
import { decodeInt8Policy, QuantizedMlpPolicy } from '../platform/ai/onnxPolicyRunner.js';

export const ACTIONS = ['jab', 'cross', 'kick', 'grab', 'guard', 'taunt'];
const DEFAULT_MODEL_URL = '/models/pobrawl/intent-v1.onnx';
const CACHE_TTL_MS = 150;

let _modelPromise = null;

/** @returns {Promise<null | ((features: Float32Array) => Promise<ArrayLike<number>>)>} */
async function loadModel(url = DEFAULT_MODEL_URL) {
  _modelPromise ??= (async () => {
    // A9: prefer compact INT8 .qmlp binary (~344 B) when running in browser.
    if (url === DEFAULT_MODEL_URL) {
      try {
        const qRes = await fetch(url.replace(/\.onnx$/, '.qmlp'));
        if (qRes.ok) {
          const policy = new QuantizedMlpPolicy(decodeInt8Policy(await qRes.arrayBuffer()));
          return async (features) => policy.infer(features);
        }
      } catch { /* fall through to ONNX / weights.json */ }
    }
    const head = await fetch(url, { method: 'HEAD' });
    if (!head.ok) return null;
    const ort = globalThis.ort;
    if (ort?.InferenceSession) {
      const providers = (typeof navigator !== 'undefined' && navigator.gpu) ? ['webgpu', 'wasm'] : ['wasm'];
      const session = await ort.InferenceSession.create(url, { executionProviders: providers });
      return async (features) => {
        const input = new ort.Tensor('float32', features, [1, 8]);
        const out = await session.run({ [session.inputNames[0]]: input });
        return out[session.outputNames[0]].data;
      };
    }
    const res = await fetch(url.replace(/\.onnx$/, '.weights.json'));
    if (!res.ok) return null;
    return mlp(await res.json());
  })().catch(() => null);
  return _modelPromise;
}

/** The same net as the ONNX graph: softmax(W2 relu(W1 x + b1) + b2), W stored [out][in]. */
export function mlp({ w1, b1, w2, b2 }) {
  const hidden = new Float32Array(b1.length);
  const out = new Float32Array(b2.length);
  return async (x) => {
    for (let j = 0; j < hidden.length; j++) {
      let s = b1[j];
      const row = w1[j];
      for (let i = 0; i < row.length; i++) s += row[i] * x[i];
      hidden[j] = s > 0 ? s : 0;
    }
    let max = -Infinity;
    for (let k = 0; k < out.length; k++) {
      let s = b2[k];
      const row = w2[k];
      for (let j = 0; j < row.length; j++) s += row[j] * hidden[j];
      out[k] = s;
      if (s > max) max = s;
    }
    let sum = 0;
    for (let k = 0; k < out.length; k++) { out[k] = Math.exp(out[k] - max); sum += out[k]; }
    for (let k = 0; k < out.length; k++) out[k] /= sum;
    return out;
  };
}

/**
 * Extract 8 normalized fight features for intent classification.
 * @param {object} ctx
 */
export function extractIntentFeatures(ctx) {
  return new Float32Array([
    Math.min(1, (ctx.distance ?? 2) / 5),
    ctx.selfHp ?? 1,
    ctx.opponentHp ?? 1,
    // fighterTick's ctx has no opponent bar, only the gassed flag.
    ctx.opponentEnergy ?? (ctx.opponentExhausted ? 0.1 : 1),
    ctx.opponentState === 'block' ? 1 : 0,
    ctx.opponentRecover ? 1 : 0,
    Math.min(1, (ctx.backRoom ?? 3) / 5),
    Math.min(1, (ctx.clock ?? 0) / Math.max(1, ctx.timeLimit ?? 60)),
  ]);
}

/** Model output (probabilities from the graph's Softmax, or logits from an older export) -> { action: p }. */
function toProbs(raw) {
  const n = ACTIONS.length;
  let sum = 0, min = Infinity, max = -Infinity;
  for (let i = 0; i < n; i++) { sum += raw[i]; if (raw[i] < min) min = raw[i]; if (raw[i] > max) max = raw[i]; }
  const probs = {};
  if (min >= 0 && Math.abs(sum - 1) < 1e-3) {
    for (let i = 0; i < n; i++) probs[ACTIONS[i]] = raw[i];
    return probs;
  }
  let total = 0;
  for (let i = 0; i < n; i++) total += Math.exp(raw[i] - max);
  for (let i = 0; i < n; i++) probs[ACTIONS[i]] = Math.exp(raw[i] - max) / (total || 1);
  return probs;
}

const _queue = createInferQueue({
  ttlMs: CACHE_TTL_MS,
  run: ({ ctx, modelUrl }) => predictIntentOnnx(ctx, modelUrl),
  fallback: null,
});

// Zero-alloc double-buffered state queue + NaN/bounds action shield (asyncInferenceAndRl.js).
const _dblQueue = new DoubleBufferedInferenceQueue({ obsDim: 8, actionDim: ACTIONS.length, maxStaleTicks: 4 });
const _shield = new ConstraintActionShield();
let _tickSeq = 0;

function sanitizeProbs(probs) {
  if (!probs) return null;
  let sum = 0;
  const out = {};
  for (const a of ACTIONS) {
    const v = Number.isFinite(probs[a]) && probs[a] > 0 ? probs[a] : 0;
    out[a] = v;
    sum += v;
  }
  if (sum <= 1e-6) return null;
  const safe = _shield.project({ steer: 0, throttle: sum }, { maxSteer: 1, surfaceGrip: 1 });
  if (!Number.isFinite(safe.throttle)) return null;
  for (const a of ACTIONS) out[a] /= sum;
  return out;
}

/**
 * Non-blocking cached read for the 60 Hz loop: returns the freshest cached distribution
 * within two cache lifetimes and kicks off a background inference if idle. Never awaits.
 */
export function pollIntentOnnx(ctx, key = 'intent', modelUrl = DEFAULT_MODEL_URL) {
  const res = sanitizeProbs(_queue.poll(key, { ctx, modelUrl }));
  if (res) {
    _dblQueue.ingest(++_tickSeq, ACTIONS.map((a) => res[a]));
  }
  return res;
}

/**
 * Predict the opponent's next action distribution. Returns null when the model is not present
 * so tactics.js uses its deterministic n-gram predictor.
 */
export async function predictIntentOnnx(ctx, modelUrl = DEFAULT_MODEL_URL) {
  const run = await loadModel(modelUrl);
  if (!run) return null;
  try {
    return toProbs(await run(extractIntentFeatures(ctx)));
  } catch {
    return null;
  }
}

export function resetOnnxPredictorCache() {
  _queue.reset();
}
