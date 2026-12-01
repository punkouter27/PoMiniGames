// Section 3B: Utility Selection (Items 4–6)
// Per-frame main-thread caps: #4 <= 70 us, #5 <= 50 us, #6 <= 40 us.

export const UTILITY_CAPS_US = Object.freeze({
    responseCurveScorer: 70,
    ffaTargetEvaluator: 50,
    marketBidEngine: 40,
});

export function evalResponseCurve(x, kind = 'quadratic', k = 2.0) {
    const t = Math.max(0, Math.min(1, Number(x) || 0));
    if (kind === 'logistic') return 1 / (1 + Math.exp(-k * (t - 0.5) * 6));
    if (kind === 'inverse') return 1 - Math.pow(t, k);
    return Math.pow(t, k); // quadratic / power
}

/**
 * Item 4: Response-curve multi-objective utility scorer with +0.12 inertia hysteresis.
 */
export class ResponseCurveUtilityScorer {
    constructor(hysteresisBonus = 0.12) {
        this.hysteresisBonus = hysteresisBonus;
        this.currentAction = null;
    }

    select(candidates) {
        let best = null;
        let bestScore = -Infinity;
        for (const c of candidates) {
            let score = 0;
            let weightSum = 0;
            for (const f of c.factors) {
                const w = f.weight ?? 1;
                score += evalResponseCurve(f.value, f.curve, f.k) * w;
                weightSum += w;
            }
            const normalized = weightSum > 0 ? score / weightSum : 0;
            const total = normalized + (c.id === this.currentAction ? this.hysteresisBonus : 0);
            if (total > bestScore) {
                bestScore = total;
                best = { id: c.id, score: total, baseScore: normalized };
            }
        }
        if (best) this.currentAction = best.id;
        return best;
    }
}

/**
 * Item 5: FFA target-selection & grudge-weighted utility evaluator (8-fighter ring).
 */
export class FfaTargetUtilityEvaluator {
    constructor(options = {}) {
        this.grudgeDecaySec = options.grudgeDecaySec ?? 5.0;
        this.grudges = new Map();
    }

    recordHitFrom(attackerId, damage, nowSec) {
        const prev = this.grudges.get(attackerId)?.weight ?? 0;
        this.grudges.set(attackerId, { weight: Math.min(1.5, prev + damage * 0.02), atSec: nowSec });
    }

    pickTarget(self, rivals, { nowSec = 0, ringRadius = 6.0 } = {}) {
        let best = null;
        let bestScore = -Infinity;
        for (const r of rivals) {
            if (!r || r.id === self.id || r.eliminated) continue;
            const dist = Math.hypot(r.x - self.x, r.z - self.z);
            const proxScore = Math.max(0, 1 - dist / Math.max(1, ringRadius * 2));
            const hurtScore = 1 - Math.max(0, Math.min(1, r.hpRatio ?? 1));
            const rearBonus = r.facingAway ? 0.25 : 0;
            const edgeDanger = Math.hypot(r.x, r.z) / Math.max(1, ringRadius);

            let grudge = 0;
            const g = this.grudges.get(r.id);
            if (g) {
                grudge = g.weight * Math.exp(-Math.max(0, nowSec - g.atSec) / this.grudgeDecaySec);
            }

            const total = proxScore * 0.4 + hurtScore * 0.35 + rearBonus + edgeDanger * 0.15 + grudge * 0.35;
            if (total > bestScore) {
                bestScore = total;
                best = { id: r.id, score: total, grudge };
            }
        }
        return best;
    }
}

/**
 * Item 6: Economic market-bid & plot-claim utility engine for PoMule.
 * Strictly enforces zero illegal overdrafts.
 */
export class MarketBidUtilityEngine {
    scorePlot(plot, inventory = {}) {
        const foodNeed = Math.max(0.2, 1.5 - (inventory.food ?? 0) * 0.25);
        const energyNeed = Math.max(0.2, 1.5 - (inventory.energy ?? 0) * 0.25);
        const oreValue = (plot.mountains ?? 0) * 0.45 + (plot.crystite ?? 0) * 0.85;
        return (plot.river ? 1.2 * foodNeed : 0.4 * foodNeed) + (plot.plains ? 0.9 * energyNeed : 0.3) + oreValue;
    }

    computeBidCeiling({ cash = 0, commodityPrice = 50, shortageRatio = 0.5, month = 1 } = {}) {
        const safeCash = Math.max(0, Math.floor(cash));
        const lateGameMult = 0.85 + (Math.min(12, Math.max(1, month)) / 12) * 0.4;
        const desired = Math.round(commodityPrice * (0.8 + Math.max(0, Math.min(1, shortageRatio)) * 0.7) * lateGameMult);
        // Hard physical/domain constraint: never bid more than available cash
        return Math.min(safeCash, Math.max(0, desired));
    }
}
