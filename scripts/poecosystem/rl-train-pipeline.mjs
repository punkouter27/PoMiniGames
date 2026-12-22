#!/usr/bin/env node
// #17 Offline PoEcosystem RL Training & Quantized Export Pipeline.
// Runs deterministic headless rollouts -> Evolution Strategies optimization ->
// INT8 .qmlp serialization -> Azure Monitor / Azure ML-compatible JSON metrics report.
// Usage: node scripts/poecosystem/rl-train-pipeline.mjs [--quick] [--gens 5] [--out path.qmlp]
import fs from 'node:fs';
import { createBrowserRlLab } from '../../src/PoMiniGames.Client/wwwroot/js/poecosystem/host/rlLab.js';

const args = process.argv.slice(2);
const quick = args.includes('--quick');
const gensIdx = args.indexOf('--gens');
const gens = quick ? 2 : (gensIdx >= 0 ? Math.max(1, Number(args[gensIdx + 1]) || 4) : 4);
const outIdx = args.indexOf('--out');
const outPath = outIdx >= 0 ? args[outIdx + 1] : null;

const lab = createBrowserRlLab();
let last = null;
for (let g = 0; g < gens; g++) {
  last = lab.evolveGeneration({ candidates: quick ? 4 : 8, sigma: 8 });
}

if (outPath && last?.bytes) {
  fs.writeFileSync(outPath, Buffer.from(last.bytes));
}

const report = {
  pipeline: 'poecosystem-rl-es-int8',
  azureMonitorSchema: 'poecosystem.rl.metrics.v1',
  timestampUtc: new Date().toISOString(),
  generations: last?.generation ?? 0,
  policyId: last?.policyId ?? 'eco-int8-v1',
  baselineReward: last?.baselineReward ?? 0,
  bestReward: last?.bestReward ?? 0,
  deltaPct: last?.deltaPct ?? 0,
  byteSize: last?.bytes?.byteLength ?? 0,
  wroteArtifact: Boolean(outPath),
};

console.log(JSON.stringify(report, null, 2));
