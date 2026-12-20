// scripts/ml/trainer.mjs — Shared zero-dependency MLP trainer (AdamW + cosine LR schedule).
// Replaces duplicated Adam/backprop loops across boardai, pobrawl, and povoxelstrike trainers.

export function mulberry32(seed = 1) {
    let s = seed >>> 0;
    return () => {
        s = (s + 0x6D2B79F5) >>> 0;
        let t = Math.imul(s ^ (s >>> 15), 1 | s);
        t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function actFn(x, act) {
    if (act === 'relu') return x > 0 ? x : 0;
    if (act === 'tanh') return Math.tanh(x);
    if (act === 'sigmoid') return 1 / (1 + Math.exp(-x));
    return x;
}

function actGrad(y, x, act) {
    if (act === 'relu') return x > 0 ? 1 : 0;
    if (act === 'tanh') return 1 - y * y;
    if (act === 'sigmoid') return y * (1 - y);
    return 1;
}

export function softmax(logits) {
    let maxV = -Infinity;
    for (let i = 0; i < logits.length; i++) if (logits[i] > maxV) maxV = logits[i];
    const exps = new Float32Array(logits.length);
    let sum = 0;
    for (let i = 0; i < logits.length; i++) {
        const e = Math.exp(logits[i] - maxV);
        exps[i] = e;
        sum += e;
    }
    for (let i = 0; i < logits.length; i++) exps[i] /= sum || 1;
    return exps;
}

/**
 * Creates a He-initialized FP32 MLP spec matching QuantizedMlpPolicy.
 * @param {number[]} dims e.g. [8, 16, 6]
 * @param {string[]} activations length = dims.length - 1, e.g. ['relu', 'linear']
 * @param {number} [seed=42]
 */
export function createMlp(dims, activations = [], seed = 42) {
    const rand = mulberry32(seed);
    const layers = [];
    for (let l = 0; l < dims.length - 1; l++) {
        const inDim = dims[l];
        const outDim = dims[l + 1];
        const scale = Math.sqrt(2 / inDim);
        const weights = new Float32Array(inDim * outDim);
        for (let i = 0; i < weights.length; i++) {
            const u1 = Math.max(1e-7, rand());
            const u2 = rand();
            weights[i] = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2) * scale;
        }
        const bias = new Float32Array(outDim);
        layers.push({
            inDim,
            outDim,
            weights,
            bias,
            scale: 1.0,
            activation: activations[l] ?? (l === dims.length - 2 ? 'linear' : 'relu'),
        });
    }
    return { layers };
}

export function forwardMlp(spec, input) {
    const preActs = [];
    const acts = [Float32Array.from(input)];
    let cur = acts[0];
    for (const layer of spec.layers) {
        const pre = new Float32Array(layer.outDim);
        const post = new Float32Array(layer.outDim);
        for (let o = 0; o < layer.outDim; o++) {
            let sum = layer.bias[o];
            const row = o * layer.inDim;
            for (let i = 0; i < layer.inDim; i++) sum += cur[i] * layer.weights[row + i];
            pre[o] = sum;
            post[o] = actFn(sum, layer.activation);
        }
        preActs.push(pre);
        acts.push(post);
        cur = post;
    }
    return { output: cur, preActs, acts };
}

/**
 * Trains an MLP with AdamW + cosine LR annealing on MSE or cross-entropy loss.
 * @param {{layers:Array}} spec
 * @param {Array<{x:ArrayLike<number>, y:ArrayLike<number>|number}>} dataset
 * @param {{epochs?:number, lr?:number, weightDecay?:number, loss?:'mse'|'cross-entropy', seed?:number}} [opts]
 */
export function trainMlp(spec, dataset, opts = {}) {
    const epochs = opts.epochs ?? 40;
    const baseLr = opts.lr ?? 0.01;
    const wd = opts.weightDecay ?? 1e-4;
    const lossType = opts.loss ?? 'mse';
    const rand = mulberry32(opts.seed ?? 7);
    const beta1 = 0.9;
    const beta2 = 0.999;
    const eps = 1e-8;

    const states = spec.layers.map((l) => ({
        mw: new Float32Array(l.weights.length),
        vw: new Float32Array(l.weights.length),
        mb: new Float32Array(l.bias.length),
        vb: new Float32Array(l.bias.length),
    }));

    let step = 0;
    const history = [];
    const order = Array.from({ length: dataset.length }, (_, i) => i);

    for (let ep = 0; ep < epochs; ep++) {
        // Fisher-Yates shuffle
        for (let i = order.length - 1; i > 0; i--) {
            const j = Math.floor(rand() * (i + 1));
            [order[i], order[j]] = [order[j], order[i]];
        }
        const lr = baseLr * 0.5 * (1 + Math.cos((Math.PI * ep) / Math.max(1, epochs)));
        let totalLoss = 0;

        for (let si = 0; si < order.length; si++) {
            const sample = dataset[order[si]];
            const { output, preActs, acts } = forwardMlp(spec, sample.x);
            const outDim = output.length;
            let delta = new Float32Array(outDim);

            if (lossType === 'cross-entropy') {
                const probs = softmax(output);
                const targetIdx = typeof sample.y === 'number' ? sample.y : sample.y.indexOf(Math.max(...sample.y));
                totalLoss -= Math.log(Math.max(1e-7, probs[targetIdx] ?? 1e-7));
                for (let o = 0; o < outDim; o++) delta[o] = probs[o] - (o === targetIdx ? 1 : 0);
            } else {
                for (let o = 0; o < outDim; o++) {
                    const diff = output[o] - (sample.y[o] ?? 0);
                    totalLoss += 0.5 * diff * diff;
                    delta[o] = diff * actGrad(output[o], preActs[preActs.length - 1][o], spec.layers[spec.layers.length - 1].activation);
                }
            }

            step++;
            const bc1 = 1 - Math.pow(beta1, step);
            const bc2 = 1 - Math.pow(beta2, step);

            for (let l = spec.layers.length - 1; l >= 0; l--) {
                const layer = spec.layers[l];
                const st = states[l];
                const prevAct = acts[l];
                const nextDelta = l > 0 ? new Float32Array(layer.inDim) : null;

                for (let o = 0; o < layer.outDim; o++) {
                    const d = delta[o];
                    const row = o * layer.inDim;
                    for (let i = 0; i < layer.inDim; i++) {
                        if (nextDelta) nextDelta[i] += layer.weights[row + i] * d;
                        const g = d * prevAct[i];
                        const idx = row + i;
                        st.mw[idx] = beta1 * st.mw[idx] + (1 - beta1) * g;
                        st.vw[idx] = beta2 * st.vw[idx] + (1 - beta2) * g * g;
                        const mHat = st.mw[idx] / bc1;
                        const vHat = st.vw[idx] / bc2;
                        layer.weights[idx] -= lr * (mHat / (Math.sqrt(vHat) + eps) + wd * layer.weights[idx]);
                    }
                    st.mb[o] = beta1 * st.mb[o] + (1 - beta1) * d;
                    st.vb[o] = beta2 * st.vb[o] + (1 - beta2) * d * d;
                    const mbHat = st.mb[o] / bc1;
                    const vbHat = st.vb[o] / bc2;
                    layer.bias[o] -= lr * (mbHat / (Math.sqrt(vbHat) + eps));
                }

                if (nextDelta) {
                    const prevPre = preActs[l - 1];
                    const prevPost = acts[l];
                    const prevLayerAct = spec.layers[l - 1].activation;
                    for (let i = 0; i < layer.inDim; i++) {
                        nextDelta[i] *= actGrad(prevPost[i], prevPre[i], prevLayerAct);
                    }
                    delta = nextDelta;
                }
            }
        }
        history.push(totalLoss / Math.max(1, dataset.length));
    }
    return { spec, history, finalLoss: history[history.length - 1] ?? 0 };
}
