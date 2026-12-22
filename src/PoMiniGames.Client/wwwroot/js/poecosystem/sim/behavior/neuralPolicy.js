// neuralPolicy.js — #14 Local browser-only INT8 quantized micro-policy for PoEcosystem.
// Zero server AI, zero unsafe-eval, < 4 KB serialized binary (.qmlp).
// Supplements classic utility scoring in 'classic' | 'neural' | 'hybrid' modes and supports
// hot-swapping weights from the in-browser RL Lab (host/rlLab.js) or offline trainer.
import { QuantizedMlpPolicy, encodeInt8Policy, decodeInt8Policy } from '../../../platform/ai/onnxPolicyRunner.js';

export const POLICY_MODES = Object.freeze(['classic', 'neural', 'hybrid']);
export const POLICY_OUTPUT_LABELS = Object.freeze(['Flee', 'Hunt', 'Eat', 'Drink', 'Rest', 'Wander']);

// 10 inputs: [hunger, thirst, health, threatNear, preyNear, foodNear, waterNear, smoke, flood, stamina]
// 12 hidden (tanh) -> 6 outputs (linear deltas for FLEE, HUNT, EAT, DRINK, REST, WANDER)
const IN_DIM = 10;
const HID_DIM = 12;
const OUT_DIM = 6;

function buildDefaultSpec() {
  // Hand-seeded ecological prior matching biological intuition (quantized to Int8).
  const w1 = new Float32Array(IN_DIM * HID_DIM);
  const b1 = new Float32Array(HID_DIM);
  const w2 = new Float32Array(HID_DIM * OUT_DIM);
  const b2 = new Float32Array(OUT_DIM);

  const setW1 = (h, i, v) => { w1[h * IN_DIM + i] = v; };
  const setW2 = (o, h, v) => { w2[o * HID_DIM + h] = v; };

  // Hidden neurons encode ecological situations:
  setW1(0, 3, 1.4); setW1(0, 7, 1.1); setW1(0, 8, 1.0); // danger (threat/smoke/flood)
  setW1(1, 0, 1.2); setW1(1, 4, 1.0); setW1(1, 9, 0.5); // hunt opportunity
  setW1(2, 0, 1.3); setW1(2, 5, 0.9);                   // forage drive
  setW1(3, 1, 1.4); setW1(3, 6, 0.9);                   // thirst drive
  setW1(4, 2, -1.1); setW1(4, 9, -1.2);                 // exhaustion / injury
  setW1(5, 0, -0.6); setW1(5, 1, -0.6); setW1(5, 2, 0.5); // calm/explore
  // Cross-terms for emergent juking / balancing
  setW1(6, 3, 0.7); setW1(6, 9, -0.8);                  // tired while threatened
  setW1(7, 0, 0.8); setW1(7, 3, -0.9);                  // hungry and safe
  setW1(8, 1, 0.9); setW1(8, 3, -0.7);                  // thirsty and safe
  setW1(9, 7, 0.8); setW1(9, 4, -0.5);                  // smoky avoidance
  setW1(10, 8, 0.9); setW1(10, 6, -0.3);                // flooded avoidance
  setW1(11, 2, 0.7); setW1(11, 9, 0.6);                 // vigorous

  // Output 0: FLEE
  setW2(0, 0, 1.15); setW2(0, 9, 0.45); setW2(0, 10, 0.40); setW2(0, 6, 0.30);
  // Output 1: HUNT
  setW2(1, 1, 0.95); setW2(1, 11, 0.35); setW2(1, 4, -0.55); setW2(1, 0, -0.45);
  // Output 2: EAT
  setW2(2, 2, 1.0); setW2(2, 7, 0.5); setW2(2, 0, -0.35);
  // Output 3: DRINK
  setW2(3, 3, 1.05); setW2(3, 8, 0.45); setW2(3, 0, -0.3);
  // Output 4: REST
  setW2(4, 4, 1.0); setW2(4, 6, 0.35); setW2(4, 11, -0.3);
  // Output 5: WANDER
  setW2(5, 5, 0.65); setW2(5, 11, 0.25); setW2(5, 0, -0.45);

  const quantize = (arr) => {
    let maxAbs = 0;
    for (let i = 0; i < arr.length; i++) maxAbs = Math.max(maxAbs, Math.abs(arr[i]));
    const scale = maxAbs > 0 ? maxAbs / 127 : 1;
    const q = new Int8Array(arr.length);
    for (let i = 0; i < arr.length; i++) q[i] = Math.max(-127, Math.min(127, Math.round(arr[i] / scale)));
    return { weights: q, scale };
  };

  const q1 = quantize(w1);
  const q2 = quantize(w2);
  return {
    id: 'eco-int8-v1',
    layers: [
      { inDim: IN_DIM, outDim: HID_DIM, weights: q1.weights, scale: q1.scale, bias: b1, activation: 'tanh' },
      { inDim: HID_DIM, outDim: OUT_DIM, weights: q2.weights, scale: q2.scale, bias: b2, activation: 'linear' },
    ],
  };
}

export const DEFAULT_POLICY_SPEC = buildDefaultSpec();

function softmax(logits, out) {
  let max = -Infinity;
  for (let i = 0; i < logits.length; i++) if (logits[i] > max) max = logits[i];
  let sum = 0;
  for (let i = 0; i < logits.length; i++) {
    const v = Math.exp(logits[i] - max);
    out[i] = v;
    sum += v;
  }
  const inv = sum > 0 ? 1 / sum : 1 / logits.length;
  for (let i = 0; i < logits.length; i++) out[i] *= inv;
  return out;
}

/**
 * Create a browser-local neural policy controller with hot-swappable INT8 weights.
 */
export function createNeuralPolicyController({ mode = 'hybrid', spec = DEFAULT_POLICY_SPEC } = {}) {
  let currentMode = POLICY_MODES.includes(mode) ? mode : 'hybrid';
  let currentSpec = spec;
  let policyId = spec?.id ?? 'eco-int8-v1';
  let runner = new QuantizedMlpPolicy(spec);
  const obsBuf = new Float32Array(IN_DIM);
  const deltasBuf = new Float32Array(OUT_DIM);
  const probsBuf = new Float32Array(OUT_DIM);
  let bytesCache = encodeInt8Policy(spec);

  function setMode(nextMode) {
    if (POLICY_MODES.includes(nextMode)) currentMode = nextMode;
    return currentMode;
  }

  function hotSwap(specOrBytes) {
    if (specOrBytes instanceof ArrayBuffer || ArrayBuffer.isView(specOrBytes)) {
      const buf = specOrBytes instanceof ArrayBuffer
        ? specOrBytes
        : specOrBytes.buffer.slice(specOrBytes.byteOffset, specOrBytes.byteOffset + specOrBytes.byteLength);
      const decoded = decodeInt8Policy(buf);
      currentSpec = { id: 'custom-qmlp', ...decoded };
      runner = new QuantizedMlpPolicy(currentSpec);
      bytesCache = buf;
      policyId = currentSpec.id;
    } else if (specOrBytes && Array.isArray(specOrBytes.layers)) {
      currentSpec = specOrBytes;
      runner = new QuantizedMlpPolicy(specOrBytes);
      bytesCache = encodeInt8Policy(specOrBytes);
      policyId = specOrBytes.id ?? 'custom-int8';
    }
    return getMetadata();
  }

  /**
   * Evaluate observation vector or object. Returns { deltas: Float32Array(6), probs: Float32Array(6) }.
   */
  function evaluate(obs) {
    if (ArrayBuffer.isView(obs) || Array.isArray(obs)) {
      for (let i = 0; i < IN_DIM; i++) obsBuf[i] = obs[i] ?? 0;
    } else {
      obsBuf[0] = obs?.hunger ?? 0;
      obsBuf[1] = obs?.thirst ?? 0;
      obsBuf[2] = obs?.health ?? 1;
      obsBuf[3] = obs?.threatNear ?? 0;
      obsBuf[4] = obs?.preyNear ?? 0;
      obsBuf[5] = obs?.foodNear ?? 0;
      obsBuf[6] = obs?.waterNear ?? 0;
      obsBuf[7] = obs?.smoke ?? 0;
      obsBuf[8] = obs?.flood ?? 0;
      obsBuf[9] = obs?.stamina ?? 1;
    }
    const raw = runner.infer(obsBuf);
    const scale = currentMode === 'classic' ? 0 : currentMode === 'neural' ? 0.45 : 0.22;
    for (let i = 0; i < OUT_DIM; i++) {
      deltasBuf[i] = Math.max(-0.5, Math.min(0.5, Math.tanh(raw[i]) * scale));
    }
    softmax(raw, probsBuf);
    return { deltas: deltasBuf, probs: probsBuf };
  }

  function getMetadata() {
    return {
      mode: currentMode,
      policyId,
      byteSize: bytesCache.byteLength,
      inDim: IN_DIM,
      hidDim: HID_DIM,
      outDim: OUT_DIM,
    };
  }

  return {
    get mode() { return currentMode; },
    get policyId() { return policyId; },
    get spec() { return currentSpec; },
    setMode,
    hotSwap,
    evaluate,
    exportBytes: () => bytesCache.slice(0),
    getMetadata,
  };
}
