// scripts/pobrawl/tune-rungs-worker.mjs — Node worker_threads shard evaluator for tune-rungs.mjs.
import { parentPort, workerData } from 'node:worker_threads';
import { readFileSync } from 'node:fs';
import { Bot, makeCpu, fight, applyRungTuning } from './sim.mjs';

const W = JSON.parse(readFileSync(new URL('../../src/PoMiniGames.Client/wwwroot/models/pobrawl/intent-v1.weights.json', import.meta.url), 'utf8'));
const hid = new Float64Array(16), out = new Float64Array(6);
function net(x) {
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
  { range: 1.3, rate: 1.8, react: 0.25, retreat: 0.2 },
  { range: 1.3, rate: 2.4, react: 0.5, retreat: 0.2 },
  { range: 1.3, rate: 3.0, react: 0.85, retreat: 0.2 },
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

const { seeds, payload } = workerData;
const { rung, tuning, seedBase } = payload;
applyRungTuning(tuning || {});
let pts = 0;
for (const s of seeds) {
  const seed = seedBase + s;
  const cpu = makeCpu(rung, seed * 3 + 1);
  const human = new Clone(seed * 3 + 2, PROFILES[s % PROFILES.length]);
  const r = fight(cpu, human, s % 2 === 1, { onTick: (A, B, clock, xa) => { human.cpu = xa; } });
  pts += 1 - r.res;
  cpu.dispose?.();
}
parentPort.postMessage([pts]);
