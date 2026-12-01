// Section 3F: Memory Structures (Items 16–17)
// Per-frame main-thread caps: #16 <= 35 us, #17 <= 25 us.

export const MEMORY_CAPS_US = Object.freeze({
    episodicWorkingMemory: 35,
    opponentHabitSketch: 25,
});

/**
 * Item 16: Fixed-capacity 16-slot episodic spatial & opponent working memory
 * with zero-allocation overwrite and exponential confidence decay (tau = 4.0 s).
 */
export class EpisodicWorkingMemory {
    constructor(capacity = 16, decayTauSec = 4.0) {
        this.capacity = capacity;
        this.decayTauSec = decayTauSec;
        this.slots = Array.from({ length: capacity }, () => ({
            active: false,
            entityId: '',
            kind: '',
            x: 0,
            z: 0,
            seenAtSec: 0,
            confidence: 0,
        }));
        this.writeCursor = 0;
    }

    remember(entityId, kind, x, z, nowSec) {
        // Update existing slot if present, else overwrite ring cursor
        let slot = this.slots.find((s) => s.active && s.entityId === entityId);
        if (!slot) {
            slot = this.slots[this.writeCursor];
            this.writeCursor = (this.writeCursor + 1) % this.capacity;
        }
        slot.active = true;
        slot.entityId = entityId;
        slot.kind = kind;
        slot.x = x;
        slot.z = z;
        slot.seenAtSec = nowSec;
        slot.confidence = 1.0;
        return slot;
    }

    query(entityId, nowSec) {
        const slot = this.slots.find((s) => s.active && s.entityId === entityId);
        if (!slot) return null;
        const age = Math.max(0, nowSec - slot.seenAtSec);
        const confidence = Math.exp(-age / this.decayTauSec);
        return { entityId: slot.entityId, kind: slot.kind, x: slot.x, z: slot.z, confidence, age };
    }
}

/**
 * Item 17: Online opponent habit & move-frequency EWMA sketch (in-match only; zero PII).
 */
export class OpponentHabitSketch {
    constructor(alpha = 0.22) {
        this.alpha = alpha;
        this.habits = new Map();
    }

    observe(habitKey, occurred = 1) {
        const prev = this.habits.get(habitKey) ?? 0;
        const next = prev * (1 - this.alpha) + (occurred ? 1 : 0) * this.alpha;
        this.habits.set(habitKey, next);
        return next;
    }

    probability(habitKey) {
        return this.habits.get(habitKey) ?? 0;
    }

    dominantHabit() {
        let bestKey = null;
        let bestVal = 0;
        for (const [k, v] of this.habits) {
            if (v > bestVal) {
                bestVal = v;
                bestKey = k;
            }
        }
        return bestKey ? { habit: bestKey, rate: bestVal } : null;
    }

    reset() {
        this.habits.clear();
    }
}
