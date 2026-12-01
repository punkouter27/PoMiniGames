// Local AI/ML Inference #15: CSP-safe client-side neural policy runner
// (no 'unsafe-eval', no server AI). Supports ONNX Runtime Web (WebGPU/WASM EP)
// when available, plus a built-in zero-dependency quantized MLP/INT8 forward pass
// for <200 KB game policies (PoMarbleRace, PoRacer, PoCabinet, PoMule).

function applyActivation(x, act) {
    if (act === 'relu') return x > 0 ? x : 0;
    if (act === 'tanh') return Math.tanh(x);
    if (act === 'sigmoid') return 1 / (1 + Math.exp(-x));
    return x;
}

/**
 * Evaluates a compact quantized or FP32 multi-layer perceptron (MLP) with zero allocations
 * in the inner loop. Suitable for 60 Hz per-agent inference in the browser.
 */
export class QuantizedMlpPolicy {
    /**
     * @param {{layers: Array<{inDim:number, outDim:number, weights:Int8Array|Float32Array, scale?:number, bias:Float32Array, activation?:'relu'|'tanh'|'sigmoid'|'linear'}>}} spec
     */
    constructor(spec) {
        if (!spec || !Array.isArray(spec.layers) || spec.layers.length === 0) {
            throw new Error('QuantizedMlpPolicy requires at least one layer');
        }
        this.layers = spec.layers.map((l) => ({
            inDim: l.inDim,
            outDim: l.outDim,
            weights: l.weights,
            scale: l.scale ?? 1.0,
            bias: l.bias,
            activation: l.activation ?? 'linear',
        }));
        const maxWidth = Math.max(...this.layers.map((l) => Math.max(l.inDim, l.outDim)));
        this.#bufA = new Float32Array(maxWidth);
        this.#bufB = new Float32Array(maxWidth);
    }

    #bufA;
    #bufB;

    infer(input) {
        let src = this.#bufA;
        let dst = this.#bufB;
        const firstIn = this.layers[0].inDim;
        for (let i = 0; i < firstIn; i++) src[i] = input[i] ?? 0;

        for (let lIdx = 0; lIdx < this.layers.length; lIdx++) {
            const layer = this.layers[lIdx];
            const { inDim, outDim, weights, scale, bias, activation } = layer;
            for (let o = 0; o < outDim; o++) {
                let sum = bias[o] ?? 0;
                const rowOffset = o * inDim;
                for (let i = 0; i < inDim; i++) {
                    sum += src[i] * (weights[rowOffset + i] * scale);
                }
                dst[o] = applyActivation(sum, activation);
            }
            const tmp = src;
            src = dst;
            dst = tmp;
        }
        const finalDim = this.layers[this.layers.length - 1].outDim;
        return Float32Array.from(src.subarray(0, finalDim));
    }
}

/**
 * Unified local inference runner supporting ONNX Runtime Web sessions and
 * compact QuantizedMlpPolicy bundles.
 */
export class OnnxPolicyRunner {
    constructor(options = {}) {
        this.preferredProviders = options.executionProviders ?? ['webgpu', 'wasm'];
        this.ort = options.ort ?? null;
        this.session = null;
        this.fallbackMlp = null;
        this.backend = 'uninitialized';
    }

    async loadOnnx(modelUrlOrBytes) {
        if (!this.ort || !this.ort.InferenceSession) {
            throw new Error('ONNX Runtime Web module not provided; pass options.ort or use loadQuantizedMlp()');
        }
        this.session = await this.ort.InferenceSession.create(modelUrlOrBytes, {
            executionProviders: this.preferredProviders,
        });
        this.backend = 'onnxruntime-web';
        return this.backend;
    }

    loadQuantizedMlp(spec) {
        this.fallbackMlp = new QuantizedMlpPolicy(spec);
        this.backend = 'quantized-mlp';
        return this.backend;
    }

    async run(observation, inputName = 'obs') {
        const obs = observation instanceof Float32Array ? observation : Float32Array.from(observation);
        if (this.session && this.ort?.Tensor) {
            const tensor = new this.ort.Tensor('float32', obs, [1, obs.length]);
            const outputs = await this.session.run({ [inputName]: tensor });
            const firstKey = Object.keys(outputs)[0];
            return outputs[firstKey].data;
        }
        if (this.fallbackMlp) {
            return this.fallbackMlp.infer(obs);
        }
        throw new Error('OnnxPolicyRunner has no loaded model');
    }
}
