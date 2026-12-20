// policyWorker.js — Dedicated ES-module Web Worker hosting QuantizedMlpPolicy (.qmlp INT8 binary).
// Runs local browser AI/RL inference off the main thread with zero 'unsafe-eval' and zero server AI.

import { QuantizedMlpPolicy, decodeInt8Policy } from './onnxPolicyRunner.js';

let policy = null;

self.onmessage = (e) => {
    const msg = e.data;
    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'load') {
        try {
            const spec = msg.buffer ? decodeInt8Policy(msg.buffer) : msg.spec;
            policy = new QuantizedMlpPolicy(spec);
            self.postMessage({ type: 'ready', layers: policy.layers.length });
        } catch (err) {
            self.postMessage({ type: 'error', message: err?.message || String(err) });
        }
        return;
    }

    if (msg.type === 'infer' && policy) {
        const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
        const actions = policy.infer(msg.obs);
        const inferUs = ((typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0) * 1000;
        self.postMessage({ type: 'action', tick: msg.tick, actions, inferUs }, [actions.buffer]);
    }
};
