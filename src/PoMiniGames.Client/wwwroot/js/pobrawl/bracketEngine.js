// PoBrawl Section 5A: Tournament & Match Engine (3 Deliverables)
// 1. Modular bracket scheduler (single-elimination, double-elimination, free-for-all)
//    with deterministic seeding and automatic BYE handling.
// 2. Configurable simulation speed controller (0.5x, 1x, 2x, 4x, headless fast-forward)
//    preserving fixed-timestep physics and seeded AI determinism.
// 3. Decoupled match lifecycle hooks (onMatchStart, onRoundEnd, onMatchComplete).

export const BRACKET_FORMATS = Object.freeze(['single-elimination', 'double-elimination', 'free-for-all']);
export const SIM_SPEEDS = Object.freeze([0.5, 1, 2, 4, 'headless']);

/**
 * Generates standard deterministic tournament seed pairing order for power-of-two size N
 * (e.g. N=8 -> [1, 8, 4, 5, 2, 7, 3, 6]).
 */
export function deterministicSeedOrder(bracketSize) {
    let order = [1];
    while (order.length < bracketSize) {
        const nextSize = order.length * 2;
        const expanded = [];
        for (const seed of order) {
            expanded.push(seed, nextSize + 1 - seed);
        }
        order = expanded;
    }
    return order;
}

function nextPowerOfTwo(n) {
    let p = 2;
    while (p < n) p *= 2;
    return p;
}

/**
 * Deliverable 1: Modular Bracket Scheduler supporting single-elimination,
 * double-elimination, and free-for-all formats with deterministic seeding & BYEs.
 */
export class BrawlBracketScheduler {
    constructor(entrants = [], format = 'single-elimination') {
        if (!BRACKET_FORMATS.includes(format)) {
            throw new Error(`Unsupported bracket format: ${format}`);
        }
        this.format = format;
        // Sort deterministically by Elo descending, then id ascending for tie-breaking
        this.entrants = [...entrants]
            .sort((a, b) => (b.elo ?? 1200) - (a.elo ?? 1200) || String(a.id).localeCompare(String(b.id)))
            .map((e, idx) => ({ ...e, seed: idx + 1 }));
        this.matches = [];
        this.losersMatches = [];
        this.grandFinal = null;
        this.champion = null;
        this.#buildInitialSchedule();
    }

    #buildInitialSchedule() {
        if (this.format === 'free-for-all') {
            this.matches.push({
                id: 'FFA-R1',
                round: 1,
                bracket: 'ffa',
                entrants: this.entrants.map((e) => e.id),
                winnerId: null,
                placements: null,
                status: 'pending',
            });
            return;
        }

        const size = nextPowerOfTwo(Math.max(2, this.entrants.length));
        const seedOrder = deterministicSeedOrder(size);
        const bySeed = new Map(this.entrants.map((e) => [e.seed, e]));

        let matchIdx = 1;
        for (let i = 0; i < seedOrder.length; i += 2) {
            const p1 = bySeed.get(seedOrder[i]) ?? null;
            const p2 = bySeed.get(seedOrder[i + 1]) ?? null;
            const isBye = (p1 === null) !== (p2 === null);
            const match = {
                id: `W-R1-M${matchIdx++}`,
                round: 1,
                bracket: 'winners',
                p1: p1?.id ?? null,
                p2: p2?.id ?? null,
                isBye,
                winnerId: isBye ? (p1?.id ?? p2?.id) : null,
                loserId: null,
                status: isBye ? 'bye-complete' : 'pending',
            };
            this.matches.push(match);
        }
    }

    getPendingMatches() {
        const active = [
            ...this.matches.filter((m) => m.status === 'pending'),
            ...this.losersMatches.filter((m) => m.status === 'pending'),
        ];
        if (this.grandFinal && this.grandFinal.status === 'pending') active.push(this.grandFinal);
        return active;
    }

    reportResult(matchId, winnerId, placements = null) {
        const all = [...this.matches, ...this.losersMatches, ...(this.grandFinal ? [this.grandFinal] : [])];
        const m = all.find((x) => x.id === matchId);
        if (!m) throw new Error(`Unknown matchId: ${matchId}`);

        if (this.format === 'free-for-all') {
            m.winnerId = winnerId;
            m.placements = placements ?? [winnerId];
            m.status = 'complete';
            this.champion = winnerId;
            return { champion: this.champion, match: m };
        }

        m.winnerId = winnerId;
        m.loserId = m.p1 === winnerId ? m.p2 : m.p1;
        m.status = 'complete';

        if (m === this.grandFinal) {
            this.champion = winnerId;
            return { champion: this.champion, match: m };
        }

        this.#advanceBracket(m.round, m.bracket);
        return { champion: this.champion, match: m };
    }

    #advanceBracket(round, bracket) {
        if (bracket === 'winners') {
            const roundMatches = this.matches.filter((m) => m.round === round);
            if (!roundMatches.every((m) => m.winnerId !== null)) return;

            const winners = roundMatches.map((m) => m.winnerId);
            const losers = roundMatches.map((m) => m.loserId).filter(Boolean);

            // In double-elimination, drop losers into losers bracket
            if (this.format === 'double-elimination' && losers.length > 0) {
                for (let i = 0; i < losers.length; i += 2) {
                    const a = losers[i];
                    const b = losers[i + 1] ?? null;
                    const isBye = b === null;
                    this.losersMatches.push({
                        id: `L-R${round}-M${Math.floor(i / 2) + 1}`,
                        round,
                        bracket: 'losers',
                        p1: a,
                        p2: b,
                        isBye,
                        winnerId: isBye ? a : null,
                        loserId: null,
                        status: isBye ? 'bye-complete' : 'pending',
                    });
                }
            }

            if (winners.length === 1) {
                if (this.format === 'single-elimination') {
                    this.champion = winners[0];
                } else {
                    this.#trySpawnGrandFinal(winners[0]);
                }
                return;
            }

            for (let i = 0; i < winners.length; i += 2) {
                const a = winners[i];
                const b = winners[i + 1] ?? null;
                const isBye = b === null;
                this.matches.push({
                    id: `W-R${round + 1}-M${Math.floor(i / 2) + 1}`,
                    round: round + 1,
                    bracket: 'winners',
                    p1: a,
                    p2: b,
                    isBye,
                    winnerId: isBye ? a : null,
                    loserId: null,
                    status: isBye ? 'bye-complete' : 'pending',
                });
            }
        } else if (bracket === 'losers') {
            const roundMatches = this.losersMatches.filter((m) => m.round === round);
            if (!roundMatches.every((m) => m.winnerId !== null)) return;
            const winners = roundMatches.map((m) => m.winnerId);
            if (winners.length === 1) {
                const wbFinal = this.matches[this.matches.length - 1];
                if (wbFinal?.winnerId) this.#trySpawnGrandFinal(wbFinal.winnerId);
                return;
            }
            for (let i = 0; i < winners.length; i += 2) {
                const a = winners[i];
                const b = winners[i + 1] ?? null;
                const isBye = b === null;
                this.losersMatches.push({
                    id: `L-R${round + 1}-M${Math.floor(i / 2) + 1}`,
                    round: round + 1,
                    bracket: 'losers',
                    p1: a,
                    p2: b,
                    isBye,
                    winnerId: isBye ? a : null,
                    loserId: null,
                    status: isBye ? 'bye-complete' : 'pending',
                });
            }
        }
    }

    #trySpawnGrandFinal(winnersChamp) {
        if (this.grandFinal) return;
        const pendingLosers = this.losersMatches.filter((m) => m.status === 'pending');
        if (pendingLosers.length > 0) return;
        const lastLosers = this.losersMatches[this.losersMatches.length - 1];
        const losersChamp = lastLosers?.winnerId ?? null;
        if (!losersChamp || losersChamp === winnersChamp) {
            this.champion = winnersChamp;
            return;
        }
        this.grandFinal = {
            id: 'GF-1',
            round: 99,
            bracket: 'grand-final',
            p1: winnersChamp,
            p2: losersChamp,
            isBye: false,
            winnerId: null,
            loserId: null,
            status: 'pending',
        };
    }
}

/**
 * Deliverable 2: Configurable Simulation Speed Controller (0.5x, 1x, 2x, 4x, headless).
 * Uses a fixed-timestep accumulator so physics & seeded AI remain deterministic at all speeds.
 */
export class BrawlSimSpeedController {
    constructor(fixedDt = 1 / 60) {
        this.fixedDt = fixedDt;
        this.speed = 1;
        this.accumulator = 0;
        this.totalTicks = 0;
    }

    setSpeed(mode) {
        if (!SIM_SPEEDS.includes(mode)) {
            throw new Error(`Invalid sim speed: ${mode}`);
        }
        this.speed = mode;
        return this.speed;
    }

    /**
     * Advances simulation by wall-clock frameDt scaled by speed, executing fixedDt steps.
     */
    advance(frameDt, fixedStepFn, maxStepsPerFrame = 16) {
        if (this.speed === 'headless') {
            return this.fastForward(maxStepsPerFrame, fixedStepFn);
        }
        this.accumulator += Math.min(0.1, Math.max(0, frameDt)) * this.speed;
        let steps = 0;
        while (this.accumulator >= this.fixedDt - 1e-9 && steps < maxStepsPerFrame) {
            fixedStepFn(this.fixedDt, this.totalTicks++);
            this.accumulator -= this.fixedDt;
            steps++;
        }
        return steps;
    }

    /**
     * Headless fast-forward: runs exact fixedDt ticks until stopPredicate() returns true or maxTicks reached.
     */
    fastForward(maxTicks, fixedStepFn, stopPredicate = null) {
        let steps = 0;
        while (steps < maxTicks) {
            fixedStepFn(this.fixedDt, this.totalTicks++);
            steps++;
            if (stopPredicate && stopPredicate(this.totalTicks)) break;
        }
        return steps;
    }
}

/**
 * Deliverable 3: Decoupled Match Lifecycle Hooks (onMatchStart, onRoundEnd, onMatchComplete).
 */
export class BrawlMatchLifecycle {
    constructor() {
        this.listeners = {
            onMatchStart: new Set(),
            onRoundEnd: new Set(),
            onMatchComplete: new Set(),
        };
    }

    on(hookName, handler) {
        if (!this.listeners[hookName]) throw new Error(`Unknown lifecycle hook: ${hookName}`);
        this.listeners[hookName].add(handler);
        return () => this.listeners[hookName].delete(handler);
    }

    emitMatchStart(payload) {
        for (const fn of this.listeners.onMatchStart) fn(payload);
    }

    emitRoundEnd(payload) {
        for (const fn of this.listeners.onRoundEnd) fn(payload);
    }

    emitMatchComplete(payload) {
        for (const fn of this.listeners.onMatchComplete) fn(payload);
    }
}
