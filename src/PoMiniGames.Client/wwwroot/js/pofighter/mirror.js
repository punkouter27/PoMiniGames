// pofighter/mirror.js — the Mirror CPU's memory: what the human chose, in which situation.
//
// During a fight with a human, every action CHOICE is logged as (situation features → chosen
// action). Samples live in a ring buffer (the last CAP of them, one byte per feature) in
// localStorage. At match end a multinomial logistic regression is fitted to them (in a Web
// Worker, mirrorWorker.js; a few ms) and its weights stored. Once MIN_SAMPLES exist, the arcade
// ladder's final opponent plays its own choices from those weights (blended with the normal
// CPU, versus.js think()), so it fights with the player's cloned habits. Nothing leaves the
// browser, and it only ever picks among the moves every fighter has.
//
// The features (all 0..1; versus.js fillFeatures writes them from the chooser's point of view):
//   0 distance · 1 in punch reach · 2 in kick reach · 3 own hp · 4 foe hp · 5 foe attacking
//   6 foe crouching · 7 foe airborne · 8 room behind (near a wall = 0) · 9 clock · 10 bias
//   11..17 the chooser's previous action (one-hot over the 7 symbols of predictor.js)

import { SYMBOLS } from './predictor.js';

export const NF = 18;
export const NC = SYMBOLS;
export const CAP = 400;
export const MIN_SAMPLES = 150;
const ROW = NF + 1;   // features, then the label
const SAMPLES_KEY = 'pominigames:pofighter:mirror';
const WEIGHTS_KEY = 'pominigames:pofighter:mirror-w';

/** Multinomial logistic regression by full-batch gradient descent. data: n rows of NF bytes + label. */
export function fit(data, n, { epochs = 120, lr = 1.2, l2 = 0.002 } = {}) {
    const w = new Float32Array(NC * NF), grad = new Float32Array(NC * NF), p = new Float32Array(NC);
    for (let ep = 0; ep < epochs; ep++) {
        grad.fill(0);
        for (let s = 0; s < n; s++) {
            const o = s * ROW;
            let max = -Infinity;
            for (let c = 0; c < NC; c++) {
                let z = 0;
                for (let k = 0; k < NF; k++) z += w[c * NF + k] * data[o + k] / 255;
                p[c] = z;
                if (z > max) max = z;
            }
            let sum = 0;
            for (let c = 0; c < NC; c++) { p[c] = Math.exp(p[c] - max); sum += p[c]; }
            const y = data[o + NF];
            for (let c = 0; c < NC; c++) {
                const err = p[c] / sum - (c === y ? 1 : 0);
                for (let k = 0; k < NF; k++) grad[c * NF + k] += err * data[o + k] / 255;
            }
        }
        for (let i = 0; i < w.length; i++) w[i] -= lr * (grad[i] / n + l2 * w[i]);
    }
    return w;
}

const logits = new Float32Array(NC);
/** Draws an action from the weights' distribution for `feat` (a Float32Array of NF, 0..1). No allocation. */
export function sample(w, feat, rand, temperature = 0.8) {
    let max = -Infinity;
    for (let c = 0; c < NC; c++) {
        let z = 0;
        for (let k = 0; k < NF; k++) z += w[c * NF + k] * feat[k];
        logits[c] = z / temperature;
        if (logits[c] > max) max = logits[c];
    }
    let sum = 0;
    for (let c = 0; c < NC; c++) { logits[c] = Math.exp(logits[c] - max); sum += logits[c]; }
    let r = rand() * sum;
    for (let c = 0; c < NC; c++) { r -= logits[c]; if (r <= 0) return c; }
    return NC - 1;
}

const toB64 = bytes => { let s = ''; for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]); return btoa(s); };
const fromB64 = text => Uint8Array.from(atob(text), c => c.charCodeAt(0));

/** The ring of logged choices. Loads what an earlier match left; save() writes it back. */
export function createLog() {
    const data = new Uint8Array(CAP * ROW);
    let n = 0, head = 0;
    try {
        const v = JSON.parse(localStorage.getItem(SAMPLES_KEY) ?? 'null');
        if (v?.v === 1 && typeof v.d === 'string') {
            const bytes = fromB64(v.d);
            if (bytes.length % ROW === 0 && bytes.length <= data.length) {
                data.set(bytes);
                n = bytes.length / ROW;
                head = (v.h | 0) % CAP;
            }
        }
    } catch { /* blocked or corrupt: start empty */ }
    return {
        get size() { return n; },
        /** One choice: feat is a Float32Array of NF (0..1), label the chosen symbol. */
        add(feat, label) {
            const o = head * ROW;
            for (let k = 0; k < NF; k++) data[o + k] = Math.round(Math.min(1, Math.max(0, feat[k])) * 255);
            data[o + NF] = label;
            head = (head + 1) % CAP;
            if (n < CAP) n++;
        },
        /** A copy of the samples, oldest first (a worker takes the buffer). */
        snapshot() {
            const out = new Uint8Array(n * ROW);
            const start = n < CAP ? 0 : head;
            for (let i = 0; i < n; i++) {
                const r = (start + i) % CAP;
                out.set(data.subarray(r * ROW, (r + 1) * ROW), i * ROW);
            }
            return out;
        },
        save() {
            // Stored in ring order with the head, so the next load continues the same ring.
            try {
                localStorage.setItem(SAMPLES_KEY, JSON.stringify({ v: 1, h: head, d: toB64(data.subarray(0, n * ROW)) }));
            } catch { /* storage unavailable or full */ }
        },
    };
}

/** The stored weights once enough choices were fitted, else null. */
export function loadWeights() {
    try {
        const v = JSON.parse(localStorage.getItem(WEIGHTS_KEY) ?? 'null');
        if (v?.v === 1 && v.n >= MIN_SAMPLES && Array.isArray(v.w) && v.w.length === NC * NF) return Float32Array.from(v.w);
    } catch { /* blocked or corrupt */ }
    return null;
}

function storeWeights(w, n) {
    try {
        localStorage.setItem(WEIGHTS_KEY, JSON.stringify({ v: 1, n, w: Array.from(w, x => Math.round(x * 1000) / 1000) }));
    } catch { /* storage unavailable */ }
}

/** At match end: save the log, then fit in a worker (on this thread when no worker can start). */
export function fitAndStore(log) {
    log.save();
    const n = log.size;
    if (n < MIN_SAMPLES) return Promise.resolve(false);
    const snap = log.snapshot();
    return new Promise(resolve => {
        const local = () => { storeWeights(fit(snap, n), n); resolve(true); };
        let worker = null;
        try { worker = new Worker(new URL('./mirrorWorker.js', import.meta.url), { type: 'module' }); } catch { /* no worker */ }
        if (!worker) { local(); return; }
        worker.onmessage = e => { worker.terminate(); storeWeights(e.data, n); resolve(true); };
        worker.onerror = () => { worker.terminate(); local(); };
        worker.postMessage({ data: snap.slice().buffer, n });
    });
}
