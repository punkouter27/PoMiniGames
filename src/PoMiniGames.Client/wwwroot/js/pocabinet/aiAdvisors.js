// pocabinet/aiAdvisors.js
//
// Client-side AI advisors for PoCabinet (P05 path/goal braking & lane cue, P06 lightweight episodic
// rival memory ring). Pure ES module with zero Three.js dependency and zero server AI calls.
// Advisory/HUD only: never alters deterministic physics.js / PoCabinetPhysics.cs simulation math.

const MEMORY_KEY = 'pominigames:pocabinet-rival-mem-v1';
const RING_CAP = 16;

/**
 * P05 — Predictive braking-zone & safe-overtake cue.
 * Scans upcoming track curvature over the car's grip-scaled stopping envelope and evaluates
 * left/right blind-spot clearances against nearby cars.
 *
 * @param {object} track - built track from track.js
 * @param {object} body - car.body (x, y, heading, speed, along, lateral, segHint)
 * @param {Array} field - array of cars ({ body, id, officialId })
 * @param {number} grip - current surface/weather grip multiplier (0..1.2)
 */
export function computeBrakeAndLaneCue(track, body, field, grip = 1) {
    const out = {
        brakeUrgency: 0,
        threatLeft: 0,
        threatRight: 0,
        safeLeft: 1,
        safeRight: 1,
        suggestedSide: 0, // -1 left, 0 hold, +1 right
    };
    if (!track || !body) return out;
    const v = Math.max(0, Number(body.speed) || 0);
    if (v < 20) return out;

    const g = Math.max(0.4, Math.min(1.2, Number(grip) || 1));
    const n = track.count || 0;
    const seg = body.segHint >= 0 ? body.segHint : (typeof track.indexAt === 'function' ? track.indexAt(body.along || 0) : 0);
    const len = Math.max(1, track.length || 1);
    const step = len / Math.max(1, n);
    const lookDist = Math.min(480, Math.max(110, (v * v) / (2 * 185 * g) + 60));
    const lookSteps = Math.max(2, Math.min(40, Math.ceil(lookDist / step)));

    let maxCurv = 0;
    if (track.curv && n > 0) {
        for (let k = 1; k <= lookSteps; k++) {
            const idx = (seg + k) % n;
            const c = Math.abs(track.curv[idx] || 0);
            if (c > maxCurv) maxCurv = c;
        }
    }
    if (maxCurv > 0.0005) {
        const safeV = Math.sqrt((290 * g) / maxCurv);
        if (v > safeV * 0.92) {
            out.brakeUrgency = Math.min(1, Math.max(0, (v - safeV * 0.92) / Math.max(35, safeV * 0.45)));
        }
    }

    if (Array.isArray(field) && field.length) {
        const half = len * 0.5;
        const hx = Math.cos(body.heading || 0);
        const hy = Math.sin(body.heading || 0);
        let clearLeft = 160;
        let clearRight = 160;
        let clearCenter = 160;

        for (let i = 0; i < field.length; i++) {
            const other = field[i];
            const ob = other?.body || other;
            if (!ob || ob === body || ob.wrecked) continue;
            let d = (ob.along || 0) - (body.along || 0);
            if (d > half) d -= len;
            else if (d < -half) d += len;
            if (d < -56 || d > 160) continue;

            const dx = (ob.x || 0) - (body.x || 0);
            const dy = (ob.y || 0) - (body.y || 0);
            const fwd = dx * hx + dy * hy;
            const side = dy * hx - dx * hy;

            // Blind-spot side threat
            if (fwd > -50 && fwd < 40) {
                const prox = Math.max(0, 1 - Math.abs(fwd) / 50);
                if (side < -10 && side > -42) out.threatLeft = Math.max(out.threatLeft, prox);
                else if (side > 10 && side < 42) out.threatRight = Math.max(out.threatRight, prox);
            }

            // Ahead lane clearance
            if (fwd > 6 && fwd < 160) {
                if (side < -14 && side > -58) clearLeft = Math.min(clearLeft, fwd);
                else if (side > 14 && side < 58) clearRight = Math.min(clearRight, fwd);
                else if (Math.abs(side) <= 18) clearCenter = Math.min(clearCenter, fwd);
            }
        }
        out.safeLeft = Math.min(1, Math.max(0, clearLeft / 160));
        out.safeRight = Math.min(1, Math.max(0, clearRight / 160));
        if (clearCenter < 110) {
            if (clearLeft > clearRight + 16 && out.threatLeft < 0.35) out.suggestedSide = -1;
            else if (clearRight > clearLeft + 16 && out.threatRight < 0.35) out.suggestedSide = 1;
        }
    }
    return out;
}

/**
 * P06 — Lightweight 16-entry episodic rival memory ring persisted to localStorage (<4 KB).
 * Tracks bumps, overtakes, and close-corner skirmishes with named officials/rivals.
 */
export class RivalMemoryRing {
    constructor(persist = true) {
        this.persist = persist && typeof window !== 'undefined' && !!window.localStorage;
        this.entries = [];
        this.cursor = 0;
        if (this.persist) this.load();
    }

    load() {
        try {
            const raw = window.localStorage.getItem(MEMORY_KEY);
            if (!raw) return;
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed?.entries)) {
                this.entries = parsed.entries.slice(0, RING_CAP);
                this.cursor = Number(parsed.cursor) % RING_CAP || 0;
            }
        } catch { /* ignore corrupt or unavailable storage */ }
    }

    save() {
        if (!this.persist) return;
        try {
            window.localStorage.setItem(MEMORY_KEY, JSON.stringify({
                entries: this.entries,
                cursor: this.cursor,
            }));
        } catch { /* storage quota or private mode */ }
    }

    /**
     * Record one interaction event.
     * @param {string} officialId
     * @param {'bump'|'pass'|'passed'|'dive'} kind
     * @param {number} cornerBin - 0..15 track bin
     * @param {number} side - -1 left, +1 right
     */
    record(officialId, kind, cornerBin = 0, side = 0) {
        if (!officialId || officialId === 'field') return;
        const entry = {
            id: String(officialId),
            kind: kind === 'bump' || kind === 'pass' || kind === 'passed' || kind === 'dive' ? kind : 'bump',
            bin: (Number(cornerBin) | 0) & 15,
            side: side > 0 ? 1 : side < 0 ? -1 : 0,
            ts: Date.now(),
        };
        if (this.entries.length < RING_CAP) {
            this.entries.push(entry);
        } else {
            this.entries[this.cursor] = entry;
        }
        this.cursor = (this.cursor + 1) % RING_CAP;
        this.save();
    }

    /** Compute summary grudge & passing tendency for one rival. */
    profileFor(officialId) {
        let bumps = 0;
        let passes = 0;
        let passed = 0;
        let dives = 0;
        for (let i = 0; i < this.entries.length; i++) {
            const e = this.entries[i];
            if (e.id !== officialId) continue;
            if (e.kind === 'bump') bumps++;
            else if (e.kind === 'pass') passes++;
            else if (e.kind === 'passed') passed++;
            else if (e.kind === 'dive') dives++;
        }
        const grudge = Math.min(1, bumps * 0.28 + dives * 0.22 + passed * 0.1);
        const tag = grudge >= 0.55 ? 'Rival · aggressive'
            : bumps >= 1 ? 'Rubbed paint'
                : passes >= 2 ? 'Frequent duel'
                    : passed >= 1 ? 'Ahead on pace'
                        : '';
        return { grudge, bumps, passes, passed, dives, total: bumps + passes + passed + dives, tag };
    }

    /** Return the highest-grudge rival currently nearby, or null. */
    topRival(nearbyIds) {
        if (!Array.isArray(nearbyIds) || !nearbyIds.length || !this.entries.length) return null;
        let best = null;
        for (let i = 0; i < nearbyIds.length; i++) {
            const item = nearbyIds[i];
            const id = typeof item === 'string' ? item : item?.id;
            const name = typeof item === 'string' ? item : (item?.name || item?.id);
            if (!id || id === 'field') continue;
            const p = this.profileFor(id);
            if (p.total === 0) continue;
            if (!best || p.grudge > best.grudge || (p.grudge === best.grudge && p.total > best.total)) {
                best = { id, name, ...p };
            }
        }
        return best;
    }

    /** Serialize compact typed view for telemetry/inspection. */
    snapshot() {
        return { count: this.entries.length, cap: RING_CAP, entries: this.entries.slice() };
    }

    clear() {
        this.entries = [];
        this.cursor = 0;
        this.save();
    }
}
