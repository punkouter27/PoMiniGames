// scripts/ml/quantizeInt8.mjs — Symmetric per-layer INT8 quantizer for PoMiniGames policies.
// Produces `.qmlp` binary buffers decoded directly by onnxPolicyRunner.js (decodeInt8Policy),
// shrinking model payloads by ~4x to protect Azure F1 331 MB/day bandwidth budgets.

import { encodeInt8Policy, decodeInt8Policy } from '../../src/PoMiniGames.Client/wwwroot/js/platform/ai/onnxPolicyRunner.js';

export { encodeInt8Policy, decodeInt8Policy };

/**
 * Quantizes an FP32 MLP spec to symmetric per-layer INT8 weights and reports error metrics.
 */
export function quantizeMlpToInt8(fp32Spec) {
    let fp32Bytes = 0;
    let sqErr = 0;
    let absErr = 0;
    let totalWeights = 0;

    const qLayers = fp32Spec.layers.map((l) => {
        const wLen = l.weights.length;
        fp32Bytes += wLen * 4 + l.bias.length * 4;
        let maxAbs = 0;
        for (let i = 0; i < wLen; i++) {
            const a = Math.abs(l.weights[i]);
            if (a > maxAbs) maxAbs = a;
        }
        const scale = maxAbs > 0 ? maxAbs / 127 : 1 / 127;
        const weights = new Int8Array(wLen);
        for (let i = 0; i < wLen; i++) {
            const q = Math.max(-127, Math.min(127, Math.round(l.weights[i] / scale)));
            weights[i] = q;
            const err = l.weights[i] - q * scale;
            sqErr += err * err;
            absErr += Math.abs(err);
        }
        totalWeights += wLen;
        return {
            inDim: l.inDim,
            outDim: l.outDim,
            weights,
            scale,
            bias: Float32Array.from(l.bias),
            activation: l.activation ?? 'linear',
        };
    });

    const quantizedSpec = { layers: qLayers };
    const binary = encodeInt8Policy(quantizedSpec);

    return {
        spec: quantizedSpec,
        binary,
        stats: {
            fp32Bytes,
            int8Bytes: binary.byteLength,
            compressionRatio: fp32Bytes / Math.max(1, binary.byteLength),
            rmse: Math.sqrt(sqErr / Math.max(1, totalWeights)),
            mae: absErr / Math.max(1, totalWeights),
        },
    };
}
