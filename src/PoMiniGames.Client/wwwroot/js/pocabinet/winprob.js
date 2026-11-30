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
