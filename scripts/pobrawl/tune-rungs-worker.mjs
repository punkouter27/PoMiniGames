// scripts/pobrawl/tune-rungs-worker.mjs — Node worker_threads shard evaluator for tune-rungs.mjs.
import { parentPort, workerData } from 'node:worker_threads';
import { makeCpu, fight, applyRungTuning } from './sim.mjs';
import { Clone, PROFILES } from './cloneNet.mjs';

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
