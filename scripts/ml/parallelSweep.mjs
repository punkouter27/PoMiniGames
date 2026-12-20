// scripts/ml/parallelSweep.mjs — Multi-core Node worker_threads parallel seed evaluator.
// Accelerates offline self-play, RL curriculum gates, and benchmark sweeps 3-6x locally.

import os from 'node:os';
import { Worker } from 'node:worker_threads';

/**
 * Distributes `seeds` evenly across `workerCount` Node worker threads.
 * @param {string|URL} workerModulePath ES module handling workerData `{ seeds, payload }`
 * @param {number[]} seeds
 * @param {object} [opts]
 */
export async function runParallelSeedSweep(workerModulePath, seeds, opts = {}) {
    const workerCount = Math.max(1, Math.min(seeds.length, opts.workers ?? Math.max(1, os.cpus().length - 1)));
    const chunks = Array.from({ length: workerCount }, () => []);
    seeds.forEach((seed, idx) => chunks[idx % workerCount].push(seed));

    const results = await Promise.all(
        chunks.map((chunk) => new Promise((resolve, reject) => {
            const worker = new Worker(workerModulePath, {
                workerData: { seeds: chunk, payload: opts.payload ?? {} },
            });
            let settled = false;
            worker.once('message', (msg) => { settled = true; resolve(msg); });
            worker.once('error', (err) => { settled = true; reject(err); });
            worker.once('exit', (code) => {
                if (!settled && code !== 0) reject(new Error(`Worker exited with code ${code}`));
            });
        })),
    );
    return results.flat();
}
