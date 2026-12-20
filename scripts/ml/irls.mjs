// scripts/ml/irls.mjs — Shared L2-regularized Newton/IRLS logistic regression solver.
// Eliminates duplicated Gauss elimination & seed-holdout code between MarbleRace and PoCabinet trainers.

const sig = (z) => 1 / (1 + Math.exp(-z));

export function dot(x, w) {
    let s = 0;
    for (let i = 0; i < w.length; i++) s += (x[i] ?? 0) * w[i];
    return s;
}

export function logLoss(samples, w) {
    if (samples.length === 0) return 0;
    let sum = 0;
    for (const s of samples) {
        const p = Math.min(1 - 1e-6, Math.max(1e-6, sig(dot(s.x, w))));
        sum -= s.y ? Math.log(p) : Math.log(1 - p);
    }
    return sum / samples.length;
}

export function brierScore(samples, w) {
    if (samples.length === 0) return 0;
    let sum = 0;
    for (const s of samples) {
        const d = sig(dot(s.x, w)) - s.y;
        sum += d * d;
    }
    return sum / samples.length;
}

export function baseRateLoss(samples) {
    if (samples.length === 0) return 0;
    const m = Math.min(1 - 1e-6, Math.max(1e-6, samples.reduce((a, s) => a + s.y, 0) / samples.length));
    return -(m * Math.log(m) + (1 - m) * Math.log(1 - m));
}

export function splitBySeed(samples, holdoutMod = 4, holdoutRem = 3) {
    const seeds = [...new Set(samples.map((s) => s.seed))].sort((a, b) => a - b);
    const testSeeds = new Set(seeds.filter((_, i) => i % holdoutMod === holdoutRem));
    return {
        seeds,
        train: samples.filter((s) => !testSeeds.has(s.seed)),
        test: samples.filter((s) => testSeeds.has(s.seed)),
    };
}

/**
 * Fits L2-regularized logistic regression via damped Newton/IRLS.
 * @param {Array<{x:number[], y:number}>} trainSamples
 * @param {{dim?:number, l2?:number, iterations?:number, skipInterceptPenalty?:boolean}} [opts]
 */
export function fitLogisticIrls(trainSamples, opts = {}) {
    const D = opts.dim ?? trainSamples[0]?.x?.length ?? 6;
    const L2 = opts.l2 ?? 1.0;
    const iterations = opts.iterations ?? 40;
    const startPenalty = opts.skipInterceptPenalty === false ? 0 : 1;
    const w = new Array(D).fill(0);

    for (let it = 0; it < iterations; it++) {
        const gr = new Array(D).fill(0);
        const H = Array.from({ length: D }, () => new Array(D).fill(0));
        for (const s of trainSamples) {
            const p = sig(dot(s.x, w));
            const r = p * (1 - p);
            for (let a = 0; a < D; a++) {
                gr[a] += (p - s.y) * s.x[a];
                for (let b = 0; b < D; b++) H[a][b] += r * s.x[a] * s.x[b];
            }
        }
        for (let a = startPenalty; a < D; a++) {
            gr[a] += L2 * w[a];
            H[a][a] += L2;
        }
        for (let a = 0; a < D; a++) H[a][a] += 1e-6;

        // Solve H * step = gr via Gaussian elimination with partial pivoting
        const A = H.map((row, a) => [...row, gr[a]]);
        for (let c = 0; c < D; c++) {
            let p = c;
            for (let r = c + 1; r < D; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
            [A[c], A[p]] = [A[p], A[c]];
            for (let r = 0; r < D; r++) {
                if (r === c) continue;
                const f = A[r][c] / A[c][c];
                for (let k = c; k <= D; k++) A[r][k] -= f * A[c][k];
            }
        }
        let maxDelta = 0;
        for (let a = 0; a < D; a++) {
            const delta = A[a][D] / A[a][a];
            w[a] -= delta;
            if (Math.abs(delta) > maxDelta) maxDelta = Math.abs(delta);
        }
        if (maxDelta < 1e-7) break;
    }
    return w;
}
