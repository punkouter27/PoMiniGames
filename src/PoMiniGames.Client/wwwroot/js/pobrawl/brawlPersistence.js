// PoBrawl Section 5B: Structured Persistence & Elo Tracking (3 Deliverables)
// 4. Versioned JSON storage (explicit schema_version) for match history, per-agent stats
//    (wins, losses, streaks, damage/score deltas), and Elo ratings (base 1200, K=32).
// 5. Atomic write-and-swap persistence with backup rotation and automatic fallback recovery
//    on missing or corrupted save data.
// 6. Deterministic Elo calculation and schema migration utilities.

export const BRAWL_SCHEMA_VERSION = 2;
export const BASE_ELO = 1200;
export const DEFAULT_K_FACTOR = 32;
export const MIN_ELO = 100;
export const MAX_ELO = 3000;

/**
 * Deliverable 6a: Deterministic Elo calculation (base 1200, K=32, bounded [100, 3000]).
 * @param {number} ratingA
 * @param {number} ratingB
 * @param {number} scoreA 1 = A win, 0.5 = draw, 0 = A loss
 * @param {number} kFactor
 */
export function calculateElo(ratingA, ratingB, scoreA, kFactor = DEFAULT_K_FACTOR) {
    const rA = Math.max(MIN_ELO, Math.min(MAX_ELO, Number.isFinite(ratingA) ? ratingA : BASE_ELO));
    const rB = Math.max(MIN_ELO, Math.min(MAX_ELO, Number.isFinite(ratingB) ? ratingB : BASE_ELO));
    const sA = Math.max(0, Math.min(1, Number.isFinite(scoreA) ? scoreA : 0.5));
    const sB = 1 - sA;

    const expA = 1 / (1 + Math.pow(10, (rB - rA) / 400));
    const expB = 1 - expA;

    const deltaA = Math.round(kFactor * (sA - expA));
    const deltaB = Math.round(kFactor * (sB - expB));

    return {
        newA: Math.max(MIN_ELO, Math.min(MAX_ELO, rA + deltaA)),
        newB: Math.max(MIN_ELO, Math.min(MAX_ELO, rB + deltaB)),
        deltaA,
        deltaB,
        expectedA: expA,
    };
}

export function createEmptySave() {
    return {
        schema_version: BRAWL_SCHEMA_VERSION,
        updatedAt: new Date().toISOString(),
        agents: {},
        matchHistory: [],
    };
}

/**
 * Deliverable 6b: Deterministic schema migration utility (v1 -> v2, plus malformed recovery).
 */
export function migrateBrawlSave(raw) {
    if (!raw || typeof raw !== 'object') {
        return createEmptySave();
    }
    const ver = Number(raw.schema_version ?? raw.version ?? 0);
    if (ver === BRAWL_SCHEMA_VERSION && raw.agents && Array.isArray(raw.matchHistory)) {
        return raw;
    }

    // v1 -> v2 migration: normalize flat elo map into structured per-agent stats
    const migrated = createEmptySave();
    const srcRatings = raw.ratings || raw.elos || raw.agents || {};
    for (const [id, val] of Object.entries(srcRatings)) {
        if (typeof val === 'number') {
            migrated.agents[id] = {
                elo: Math.max(MIN_ELO, Math.min(MAX_ELO, val)),
                wins: 0,
                losses: 0,
                draws: 0,
                streak: 0,
                bestStreak: 0,
                damageDelta: 0,
                scoreDelta: 0,
            };
        } else if (val && typeof val === 'object') {
            migrated.agents[id] = {
                elo: Math.max(MIN_ELO, Math.min(MAX_ELO, Number(val.elo ?? BASE_ELO))),
                wins: Number(val.wins ?? 0),
                losses: Number(val.losses ?? 0),
                draws: Number(val.draws ?? 0),
                streak: Number(val.streak ?? 0),
                bestStreak: Number(val.bestStreak ?? 0),
                damageDelta: Number(val.damageDelta ?? 0),
                scoreDelta: Number(val.scoreDelta ?? 0),
            };
        }
    }
    if (Array.isArray(raw.matchHistory)) {
        migrated.matchHistory = raw.matchHistory.slice(-200);
    }
    return migrated;
}

function simpleChecksum(str) {
    let h = 2166136261 >>> 0;
    for (let i = 0; i < str.length; i++) {
        h ^= str.charCodeAt(i);
        h = Math.imul(h, 16777619) >>> 0;
    }
    return h.toString(16).padStart(8, '0');
}

function createMemoryStorage() {
    const map = new Map();
    return {
        getItem(k) { return map.has(k) ? map.get(k) : null; },
        setItem(k, v) { map.set(k, String(v)); },
        removeItem(k) { map.delete(k); },
    };
}

/**
 * Deliverables 4 & 5: Versioned persistence store with atomic write-and-swap,
 * automatic backup rotation (bak1 -> bak2), and corruption fallback recovery.
 */
export class BrawlPersistenceStore {
    constructor(options = {}) {
        this.storageKey = options.storageKey ?? 'pominigames:pobrawl:save';
        this.storage = options.storage ?? (typeof localStorage !== 'undefined' ? localStorage : createMemoryStorage());
        this.maxBackups = options.maxBackups ?? 2;
        this.state = this.load().state;
    }

    #wrapEnvelope(state) {
        const payload = JSON.stringify(state);
        return JSON.stringify({ checksum: simpleChecksum(payload), payload });
    }

    #parseEnvelope(rawText) {
        if (!rawText) return null;
        try {
            const env = JSON.parse(rawText);
            if (typeof env?.payload === 'string' && typeof env?.checksum === 'string') {
                if (simpleChecksum(env.payload) !== env.checksum) return null;
                return migrateBrawlSave(JSON.parse(env.payload));
            }
            // Legacy raw JSON without envelope
            return migrateBrawlSave(env);
        } catch {
            return null;
        }
    }

    /**
     * Loads primary save; falls back through rotated backups on corruption, then clean state.
     */
    load() {
        const primary = this.#parseEnvelope(this.storage.getItem(this.storageKey));
        if (primary) {
            this.state = primary;
            return { state: primary, recoveredFrom: 'primary' };
        }
        for (let b = 1; b <= this.maxBackups; b++) {
            const bak = this.#parseEnvelope(this.storage.getItem(`${this.storageKey}.bak${b}`));
            if (bak) {
                this.state = bak;
                this.save(); // heal primary from backup
                return { state: bak, recoveredFrom: `bak${b}` };
            }
        }
        const fresh = createEmptySave();
        this.state = fresh;
        return { state: fresh, recoveredFrom: 'default' };
    }

    /**
     * Atomic write-and-swap: stage into `.tmp`, verify round-trip checksum, rotate backups,
     * swap into primary key, and clear `.tmp`.
     */
    save() {
        this.state.schema_version = BRAWL_SCHEMA_VERSION;
        this.state.updatedAt = new Date().toISOString();
        const encoded = this.#wrapEnvelope(this.state);
        const tmpKey = `${this.storageKey}.tmp`;

        // 1. Write staging copy and verify integrity before touching primary
        this.storage.setItem(tmpKey, encoded);
        const verified = this.#parseEnvelope(this.storage.getItem(tmpKey));
        if (!verified) {
            this.storage.removeItem(tmpKey);
            throw new Error('BrawlPersistenceStore: atomic staging verification failed');
        }

        // 2. Rotate backups (bak2 <- bak1 <- primary)
        for (let b = this.maxBackups; b >= 2; b--) {
            const prev = this.storage.getItem(`${this.storageKey}.bak${b - 1}`);
            if (prev !== null) this.storage.setItem(`${this.storageKey}.bak${b}`, prev);
        }
        const currentPrimary = this.storage.getItem(this.storageKey);
        if (currentPrimary !== null && this.#parseEnvelope(currentPrimary)) {
            this.storage.setItem(`${this.storageKey}.bak1`, currentPrimary);
        }

        // 3. Swap staged payload into primary and clean tmp
        this.storage.setItem(this.storageKey, encoded);
        this.storage.removeItem(tmpKey);
        return true;
    }

    getAgent(agentId) {
        if (!this.state.agents[agentId]) {
            this.state.agents[agentId] = {
                elo: BASE_ELO,
                wins: 0,
                losses: 0,
                draws: 0,
                streak: 0,
                bestStreak: 0,
                damageDelta: 0,
                scoreDelta: 0,
            };
        }
        return this.state.agents[agentId];
    }

    recordMatch({ id, agentA, agentB, scoreA, damageA = 0, damageB = 0, scoreDeltaA = 0, scoreDeltaB = 0 }) {
        const a = this.getAgent(agentA);
        const b = this.getAgent(agentB);
        const eloRes = calculateElo(a.elo, b.elo, scoreA, DEFAULT_K_FACTOR);

        a.elo = eloRes.newA;
        b.elo = eloRes.newB;
        a.damageDelta += damageA - damageB;
        b.damageDelta += damageB - damageA;
        a.scoreDelta += scoreDeltaA;
        b.scoreDelta += scoreDeltaB;

        if (scoreA === 1) {
            a.wins++; a.streak = a.streak >= 0 ? a.streak + 1 : 1;
            b.losses++; b.streak = b.streak <= 0 ? b.streak - 1 : -1;
        } else if (scoreA === 0) {
            b.wins++; b.streak = b.streak >= 0 ? b.streak + 1 : 1;
            a.losses++; a.streak = a.streak <= 0 ? a.streak - 1 : -1;
        } else {
            a.draws++; b.draws++; a.streak = 0; b.streak = 0;
        }
        a.bestStreak = Math.max(a.bestStreak, a.streak);
        b.bestStreak = Math.max(b.bestStreak, b.streak);

        const entry = {
            id: id ?? `M-${Date.now()}`,
            timestamp: new Date().toISOString(),
            agentA,
            agentB,
            scoreA,
            deltaA: eloRes.deltaA,
            deltaB: eloRes.deltaB,
        };
        this.state.matchHistory.push(entry);
        if (this.state.matchHistory.length > 200) this.state.matchHistory.shift();
        this.save();
        return { entry, elo: eloRes, agentA: a, agentB: b };
    }
}
