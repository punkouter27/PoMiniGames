// scripts/pobrawl/cloneNet.mjs — shared INT8 .qmlp cloned-player helper for tune-rungs & worker.
import { readFileSync } from 'node:fs';
import { Bot } from './sim.mjs';
import { decodeInt8Policy, QuantizedMlpPolicy } from '../../src/PoMiniGames.Client/wwwroot/js/platform/ai/onnxPolicyRunner.js';

const qmlpBytes = readFileSync(new URL('../../src/PoMiniGames.Client/wwwroot/models/pobrawl/intent-v1.qmlp', import.meta.url));
const qmlpBuffer = qmlpBytes.buffer.slice(qmlpBytes.byteOffset, qmlpBytes.byteOffset + qmlpBytes.byteLength);
const policy = new QuantizedMlpPolicy(decodeInt8Policy(qmlpBuffer));
const probs = new Float64Array(6);

export const PROFILES = [
  { range: 1.3, rate: 1.8, react: 0.25, retreat: 0.2 },   // slow guard
  { range: 1.3, rate: 2.4, react: 0.5, retreat: 0.2 },    // average
  { range: 1.3, rate: 3.0, react: 0.85, retreat: 0.2 },   // sharp
];

const features = (c) => [
  Math.min(1, c.distance / 5), c.selfHp, c.opponentHp, c.opponentExhausted ? 0.1 : 1,
  c.opponentState === 'block' ? 1 : 0, c.opponentRecover ? 1 : 0,
  Math.min(1, c.backRoom / 5), Math.min(1, c.clock / Math.max(1, c.timeLimit)),
];

/** Evaluates softmax action probabilities from the quantized INT8 intent-v1.qmlp model. */
export function evalIntentProbs(ctx) {
  const logits = policy.infer(features(ctx));
  let max = -Infinity;
  for (let k = 0; k < 6; k++) if (logits[k] > max) max = logits[k];
  let sum = 0;
  for (let k = 0; k < 6; k++) { probs[k] = Math.exp(logits[k] - max); sum += probs[k]; }
  for (let k = 0; k < 6; k++) probs[k] /= sum || 1;
  return probs;
}

export class Clone extends Bot {
  constructor(seed, profile) {
    super(seed, { ...profile, name: 'clone', w: { jab: 1, cross: 1, kick: 1, guard: 1, taunt: 0, grab: 0 } });
    this.cpu = null;
  }

  update(ctx) {
    if (this.cpu) {
      const p = evalIntentProbs(this.cpu);
      const w = this.s.w;
      w.jab = p[0]; w.cross = p[1]; w.kick = p[2]; w.grab = p[3] * 0.2; w.guard = p[4]; w.taunt = p[5] * 0.3;
    }
    return super.update(ctx);
  }
}
