// Section 3E: Spatial & State Evaluation (Items 13–15)
// Per-frame main-thread caps: #13 <= 75 us (10 Hz), #14 <= 45 us, #15 <= 50 us.

export const SPATIAL_CAPS_US = Object.freeze({
    tacticalInfluenceGrid: 75,
    roomClearingEvaluator: 45,
    trackHazardState: 50,
});

/**
 * Item 13: 2D Tactical influence & threat-map grid (rebuilt at 10 Hz).
 */
export class TacticalInfluenceGrid {
    constructor(cols = 24, rows = 24, cellSize = 4.0) {
        this.cols = cols;
        this.rows = rows;
        this.cellSize = cellSize;
        this.threat = new Float32Array(cols * rows);
        this.cover = new Float32Array(cols * rows);
        this.lastRebuildMs = -Infinity;
    }

    clear() {
        this.threat.fill(0);
        this.cover.fill(0);
    }

    stamp(grid, cx, cz, radius, weight) {
        const rCells = Math.ceil(radius / this.cellSize);
        const gx0 = Math.floor(cx / this.cellSize);
        const gz0 = Math.floor(cz / this.cellSize);
        for (let dz = -rCells; dz <= rCells; dz++) {
            const z = gz0 + dz;
            if (z < 0 || z >= this.rows) continue;
            for (let dx = -rCells; dx <= rCells; dx++) {
                const x = gx0 + dx;
                if (x < 0 || x >= this.cols) continue;
                const d = Math.hypot(dx, dz) * this.cellSize;
                if (d <= radius) {
                    grid[z * this.cols + x] += weight * (1 - d / Math.max(0.1, radius));
                }
            }
        }
    }

    rebuildIfDue(nowMs, threats = [], covers = [], intervalMs = 100) {
        if (nowMs - this.lastRebuildMs < intervalMs) return false;
        this.lastRebuildMs = nowMs;
        this.clear();
        for (const t of threats) this.stamp(this.threat, t.x, t.z, t.radius ?? 8, t.weight ?? 1);
        for (const c of covers) this.stamp(this.cover, c.x, c.z, c.radius ?? 4, c.weight ?? 1);
        return true;
    }

    sampleSafety(x, z) {
        const gx = Math.max(0, Math.min(this.cols - 1, Math.floor(x / this.cellSize)));
        const gz = Math.max(0, Math.min(this.rows - 1, Math.floor(z / this.cellSize)));
        const idx = gz * this.cols + gx;
        return this.cover[idx] - this.threat[idx];
    }
}

/**
 * Item 14: NavMesh / doorway-graph room-clearing evaluator (PoCapitol House FPS).
 */
export class RoomClearingEvaluator {
    constructor(rooms = []) {
        this.rooms = new Map();
        for (const r of rooms) {
            this.rooms.set(r.id, {
                id: r.id,
                neighbors: r.neighbors ?? [],
                hostiles: r.hostiles ?? 0,
                cleared: (r.hostiles ?? 0) === 0,
            });
        }
    }

    markCleared(roomId) {
        const r = this.rooms.get(roomId);
        if (r) { r.hostiles = 0; r.cleared = true; }
    }

    selectNextRoom(currentRoomId) {
        const cur = this.rooms.get(currentRoomId);
        const candidates = cur
            ? cur.neighbors.map((id) => this.rooms.get(id)).filter((r) => r && !r.cleared)
            : [];
        const pool = candidates.length > 0
            ? candidates
            : [...this.rooms.values()].filter((r) => !r.cleared);
        if (pool.length === 0) return null;
        pool.sort((a, b) => b.hostiles - a.hostiles);
        return pool[0];
    }
}

/**
 * Item 15: Dynamic track-surface & hazard-window state evaluator.
 * Packs upcoming set-piece phases & surface grip into an 8-float observation vector.
 */
export class TrackHazardStateEvaluator {
    constructor() {
        this.obs = new Float32Array(8);
    }

    encode({
        speedNorm = 0,
        lateral = 0,
        upcomingCurve = 0,
        surfaceGrip = 1.0,
        pendulumPhase = 0,
        magnetDuty = 0,
        puddleAhead = 0,
        rivalAheadDist = 1.0,
    } = {}) {
        this.obs[0] = Math.max(-1, Math.min(1, speedNorm));
        this.obs[1] = Math.max(-1, Math.min(1, lateral));
        this.obs[2] = Math.max(-1, Math.min(1, upcomingCurve));
        this.obs[3] = Math.max(0, Math.min(1.5, surfaceGrip));
        this.obs[4] = Math.sin(pendulumPhase);
        this.obs[5] = Math.max(0, Math.min(1, magnetDuty));
        this.obs[6] = Math.max(0, Math.min(1, puddleAhead));
        this.obs[7] = Math.max(0, Math.min(1, rivalAheadDist));
        return this.obs;
    }
}
