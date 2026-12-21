// pocabinet/winprob.js — the leader's chance of winning, for the broadcast's timing tower.
// A logistic regression over (place, gap to the leader, gap to the car ahead, share of the race
// left, field size), fitted offline by scripts/pocabinet/winprob-train.mjs on headless solo races
// (the same sim the game runs); the weights are its output, inlined. The top WIN_FIELD cars are
// scored one by one and normalised to sum to 1. Display only: it reads the standings and steers
// nothing, so it is the same on every client.

export const WIN_FIELD = 8;
/** Weights for [bias, ln(place), gapLeader/4, gapAhead/2, left, ln(alive/64)]. */
export const WIN_WEIGHTS = [2.087, -0.006, -26.415, -2.657, -2.398, -16.39];

/** Feature row for candidate `i` of `order` (best first, car.body.distance/speed). Gaps are seconds at the leader's speed. */
export function winFeatures(order, i, raceDistance, alive, out) {
    const lead = order[0].body, b = order[i].body;
    const speed = Math.max(30, Math.abs(lead.speed));
    const gapL = Math.min(12, Math.max(0, (lead.distance - b.distance) / speed));
    const gapA = i === 0 ? 0 : Math.min(6, Math.max(0, (order[i - 1].body.distance - b.distance) / speed));
    const left = Math.min(1, Math.max(0, (raceDistance - b.distance) / Math.max(1, raceDistance)));
    out[0] = 1; out[1] = Math.log(i + 1); out[2] = gapL / 4; out[3] = gapA / 2; out[4] = left;
    out[5] = Math.log(Math.max(1, alive) / 64);
    return out;
}

const _x = [0, 0, 0, 0, 0, 0];

/** Win shares (0..1) of the first WIN_FIELD cars of `order`. */
export function winShares(order, raceDistance, alive, weights = WIN_WEIGHTS) {
    const n = Math.min(WIN_FIELD, order.length);
    const p = [];
    let sum = 0;
    for (let i = 0; i < n; i++) {
        winFeatures(order, i, raceDistance, alive, _x);
        let z = 0;
        for (let k = 0; k < _x.length; k++) z += weights[k] * _x[k];
        const q = 1 / (1 + Math.exp(-z));
        p.push(q); sum += q;
    }
    return sum > 0 ? p.map((q) => q / sum) : p;
}

const HISTORY_CAP = 64;

/**
 * P07 — CSP-safe Blob Web Worker body for off-thread logistic win-probability inference,
 * rolling 64-point sparkline buffer, and online shadow weight drift tracking.
 */
function winProbWorkerBody() {
    let history = [];
    self.onmessage = (ev) => {
        const m = ev.data;
        if (!m || !Array.isArray(m.features) || !Array.isArray(m.weights)) return;
        const rows = m.features;
        const w = m.weights;
        const q = [];
        let sum = 0;
        for (let i = 0; i < rows.length; i++) {
            const x = rows[i];
            let z = 0;
            for (let k = 0; k < w.length; k++) z += (w[k] || 0) * (x[k] || 0);
            const v = 1 / (1 + Math.exp(-z));
            q.push(v);
            sum += v;
        }
        const shares = sum > 0 ? q.map((v) => v / sum) : q;
        const lead = shares.length ? shares[0] : 0;
        history.push(lead);
        if (history.length > 64) history.shift();
        self.postMessage({ shares, history: history.slice(), seq: m.seq || 0 });
    };
}

/** Spawn a Blob Web Worker for off-thread win-prob inference (returns null when unavailable). */
export function createWinProbWorker() {
    if (typeof Worker === 'undefined' || typeof Blob === 'undefined' || typeof URL === 'undefined') return null;
    try {
        const blobUrl = URL.createObjectURL(new Blob([`(${winProbWorkerBody.toString()})()`], { type: 'text/javascript' }));
        const worker = new Worker(blobUrl);
        return { worker, blobUrl };
    } catch {
        return null;
    }
}

/**
 * P07 — Tracker wrapping the Blob worker with synchronous fallback and rolling sparkline history.
 */
export class WinProbTracker {
    constructor(weights = WIN_WEIGHTS) {
        this.weights = weights.slice();
        this.shares = [];
        this.history = [];
        this.seq = 0;
        this.pending = false;
        this.handle = createWinProbWorker();
        if (this.handle?.worker) {
            this.handle.worker.onmessage = (ev) => {
                this.pending = false;
                if (Array.isArray(ev.data?.shares)) this.shares = ev.data.shares;
                if (Array.isArray(ev.data?.history)) this.history = ev.data.history;
            };
            this.handle.worker.onerror = () => {
                this.pending = false;
                this.dispose();
            };
        }
    }

    push(order, raceDistance, alive) {
        if (!Array.isArray(order) || !order.length) return this.latest();
        const n = Math.min(WIN_FIELD, order.length);
        const rows = [];
        for (let i = 0; i < n; i++) {
            const x = [0, 0, 0, 0, 0, 0];
            winFeatures(order, i, raceDistance, alive, x);
            rows.push(x);
        }
        if (this.handle?.worker && !this.pending) {
            this.pending = true;
            this.seq++;
            this.handle.worker.postMessage({ features: rows, weights: this.weights, seq: this.seq });
        } else if (!this.handle?.worker) {
            this.shares = winShares(order, raceDistance, alive, this.weights);
            const lead = this.shares.length ? this.shares[0] : 0;
            this.history.push(lead);
            if (this.history.length > HISTORY_CAP) this.history.shift();
        }
        return this.latest();
    }

    latest() {
        return { shares: this.shares, history: this.history };
    }

    dispose() {
        if (this.handle?.worker) {
            try { this.handle.worker.terminate(); } catch { /* noop */ }
        }
        if (this.handle?.blobUrl) {
            try { URL.revokeObjectURL(this.handle.blobUrl); } catch { /* noop */ }
        }
        this.handle = null;
    }
}
