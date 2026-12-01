// Section 3D: Search & Prediction (Items 10–12)
// Per-frame main-thread caps: #10 <= 120 us, #11 <= 35 us, #12 <= 80 us.

export const SEARCH_CAPS_US = Object.freeze({
    timeSlicedMcts: 120,
    ballisticIntercept: 35,
    trajectoryRollout: 80,
});

/**
 * Item 10: Budgeted time-sliced PUCT MCTS with learned policy priors.
 */
export class TimeSlicedMcts {
    constructor(options = {}) {
        this.cPuct = options.cPuct ?? 1.4;
        this.maxIterationsPerSlice = options.maxIterationsPerSlice ?? 48;
    }

    search(legalMoves, priorFn, valueFn, iterations = this.maxIterationsPerSlice) {
        if (!legalMoves || legalMoves.length === 0) return { move: null, visits: 0 };
        const priors = priorFn ? priorFn(legalMoves) : legalMoves.map(() => 1 / legalMoves.length);
        const stats = legalMoves.map((move, i) => ({
            move,
            prior: Math.max(0.01, priors[i] ?? (1 / legalMoves.length)),
            visits: 0,
            valueSum: 0,
        }));

        const budget = Math.min(iterations, this.maxIterationsPerSlice);
        for (let iter = 1; iter <= budget; iter++) {
            const sqrtN = Math.sqrt(iter);
            let bestIdx = 0;
            let bestUcb = -Infinity;
            for (let i = 0; i < stats.length; i++) {
                const s = stats[i];
                const q = s.visits > 0 ? s.valueSum / s.visits : 0;
                const u = this.cPuct * s.prior * (sqrtN / (1 + s.visits));
                if (q + u > bestUcb) {
                    bestUcb = q + u;
                    bestIdx = i;
                }
            }
            const chosen = stats[bestIdx];
            const val = valueFn ? valueFn(chosen.move, iter) : 0;
            chosen.visits++;
            chosen.valueSum += val;
        }

        stats.sort((a, b) => b.visits - a.visits);
        return { move: stats[0].move, visits: stats[0].visits, stats };
    }
}

/**
 * Item 11: Constant-velocity / ballistic intercept & lead-aim predictor
 * clamped to physical elevation/arc limits.
 */
export class BallisticInterceptPredictor {
    constructor(options = {}) {
        this.minPitchRad = options.minPitchRad ?? -0.45;
        this.maxPitchRad = options.maxPitchRad ?? 0.65;
    }

    solve(shooterPos, targetPos, targetVel, projectileSpeed = 40) {
        const dx = targetPos.x - shooterPos.x;
        const dy = targetPos.y - shooterPos.y;
        const dz = targetPos.z - shooterPos.z;
        const vx = targetVel.x ?? 0;
        const vy = targetVel.y ?? 0;
        const vz = targetVel.z ?? 0;

        const a = vx * vx + vy * vy + vz * vz - projectileSpeed * projectileSpeed;
        const b = 2 * (dx * vx + dy * vy + dz * vz);
        const c = dx * dx + dy * dy + dz * dz;

        let t = 0;
        if (Math.abs(a) < 1e-6) {
            t = b < 0 ? -c / b : Math.sqrt(c) / Math.max(1, projectileSpeed);
        } else {
            const disc = b * b - 4 * a * c;
            if (disc >= 0) {
                const s = Math.sqrt(disc);
                const t1 = (-b - s) / (2 * a);
                const t2 = (-b + s) / (2 * a);
                t = Math.min(t1 > 0 ? t1 : Infinity, t2 > 0 ? t2 : Infinity);
                if (!Number.isFinite(t)) t = Math.sqrt(c) / Math.max(1, projectileSpeed);
            } else {
                t = Math.sqrt(c) / Math.max(1, projectileSpeed);
            }
        }
        t = Math.max(0, Math.min(3.0, t));
        const aimX = targetPos.x + vx * t;
        const aimY = targetPos.y + vy * t;
        const aimZ = targetPos.z + vz * t;
        const horiz = Math.max(0.01, Math.hypot(aimX - shooterPos.x, aimZ - shooterPos.z));
        const pitch = Math.max(this.minPitchRad, Math.min(this.maxPitchRad, Math.atan2(aimY - shooterPos.y, horiz)));
        const yaw = Math.atan2(aimX - shooterPos.x, aimZ - shooterPos.z);

        return { timeSec: t, aimPoint: { x: aimX, y: aimY, z: aimZ }, yaw, pitch };
    }
}

/**
 * Item 12: Short-horizon overtake & collision-avoidance trajectory rollout
 * (4 candidate arcs x 6 steps over a 1.2 s horizon).
 */
export class TrajectoryRolloutEvaluator {
    constructor() {
        this.candidates = [
            { id: 'left', offset: -0.7 },
            { id: 'hold', offset: 0.0 },
            { id: 'right', offset: 0.7 },
            { id: 'joker', offset: -1.1 },
        ];
        this.steps = 6;
        this.horizonSec = 1.2;
    }

    evaluate({ lateral = 0, speed = 20, obstacles = [], jokerAvailable = false } = {}) {
        const dt = this.horizonSec / this.steps;
        let best = null;
        let bestScore = -Infinity;

        for (const cand of this.candidates) {
            if (cand.id === 'joker' && !jokerAvailable) continue;
            let lat = lateral;
            let score = cand.id === 'joker' ? 2.5 : 0;
            let collision = false;

            for (let s = 1; s <= this.steps; s++) {
                const t = s * dt;
                lat += (cand.offset - lat) * 0.35;
                const fwd = speed * t;
                score += fwd * 0.05 - Math.abs(cand.offset - lateral) * 0.12;

                for (const ob of obstacles) {
                    const obFwd = ob.dist + (ob.relSpeed ?? 0) * t;
                    const dFwd = Math.abs(obFwd - fwd);
                    const dLat = Math.abs((ob.lateral ?? 0) - lat);
                    if (dFwd < (ob.length ?? 4.5) && dLat < (ob.width ?? 0.45)) {
                        score -= 100;
                        collision = true;
                    }
                }
            }
            if (score > bestScore) {
                bestScore = score;
                best = { id: cand.id, targetLateral: cand.offset, score, collision };
            }
        }
        return best;
    }
}
