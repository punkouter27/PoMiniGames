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

const QMLP_MAGIC = 0x504C4D51; // "QMLP" little-endian
const ACT_TO_ID = { linear: 0, relu: 1, tanh: 2, sigmoid: 3 };
const ID_TO_ACT = ['linear', 'relu', 'tanh', 'sigmoid'];

/**
 * Encodes a quantized INT8 MLP spec into a compact binary `.qmlp` ArrayBuffer (~4x smaller than FP32).
 */
export function encodeInt8Policy(spec) {
    if (!spec || !Array.isArray(spec.layers) || spec.layers.length === 0) {
        throw new Error('encodeInt8Policy requires at least one layer');
    }
    let byteLength = 8; // magic (u32) + version (u16) + layerCount (u16)
    for (const l of spec.layers) {
        const wLen = l.inDim * l.outDim;
        const pad = (4 - (wLen % 4)) % 4;
        byteLength += 12 + wLen + pad + l.outDim * 4; // inDim(u16), outDim(u16), act(u8), pad(3), scale(f32), weights(i8), pad, bias(f32)
    }
    const buf = new ArrayBuffer(byteLength);
    const dv = new DataView(buf);
    const u8 = new Uint8Array(buf);
    dv.setUint32(0, QMLP_MAGIC, true);
    dv.setUint16(4, 1, true);
    dv.setUint16(6, spec.layers.length, true);
    let offset = 8;
    for (const l of spec.layers) {
        dv.setUint16(offset, l.inDim, true);
        dv.setUint16(offset + 2, l.outDim, true);
        dv.setUint8(offset + 4, ACT_TO_ID[l.activation ?? 'linear'] ?? 0);
        dv.setFloat32(offset + 8, l.scale ?? 1.0, true);
        offset += 12;
        const wLen = l.inDim * l.outDim;
        for (let i = 0; i < wLen; i++) {
            const v = Math.max(-127, Math.min(127, Math.round(l.weights[i] ?? 0)));
            u8[offset + i] = v & 0xFF;
        }
        offset += wLen;
        const pad = (4 - (wLen % 4)) % 4;
        offset += pad;
        for (let i = 0; i < l.outDim; i++) {
            dv.setFloat32(offset + i * 4, l.bias[i] ?? 0, true);
        }
        offset += l.outDim * 4;
    }
    return buf;
}

/**
 * Decodes a compact binary `.qmlp` ArrayBuffer back into a QuantizedMlpPolicy-compatible spec.
 */
export function decodeInt8Policy(arrayBuffer) {
    const dv = new DataView(arrayBuffer);
    if (dv.getUint32(0, true) !== QMLP_MAGIC) {
        throw new Error('Invalid QMLP binary header');
    }
    const version = dv.getUint16(4, true);
    if (version !== 1) throw new Error(`Unsupported QMLP version: ${version}`);
    const layerCount = dv.getUint16(6, true);
    let offset = 8;
    const layers = [];
    for (let li = 0; li < layerCount; li++) {
        const inDim = dv.getUint16(offset, true);
        const outDim = dv.getUint16(offset + 2, true);
        const actId = dv.getUint8(offset + 4);
        const scale = dv.getFloat32(offset + 8, true);
        offset += 12;
        const wLen = inDim * outDim;
        const weights = new Int8Array(wLen);
        for (let i = 0; i < wLen; i++) weights[i] = dv.getInt8(offset + i);
        offset += wLen;
        offset += (4 - (wLen % 4)) % 4;
        const bias = new Float32Array(outDim);
        for (let i = 0; i < outDim; i++) bias[i] = dv.getFloat32(offset + i * 4, true);
        offset += outDim * 4;
        layers.push({ inDim, outDim, weights, scale, bias, activation: ID_TO_ACT[actId] ?? 'linear' });
    }
    return { layers };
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

    loadInt8Binary(arrayBuffer) {
        const spec = decodeInt8Policy(arrayBuffer);
        this.fallbackMlp = new QuantizedMlpPolicy(spec);
        this.backend = 'quantized-int8-binary';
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
