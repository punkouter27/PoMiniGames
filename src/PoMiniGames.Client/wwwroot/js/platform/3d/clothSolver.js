// clothSolver.js — Pure typed-array XPBD Cloth & Banner solver (Item 15, Chaos Cloth equivalent).
// Zero Three.js dependency so it runs cleanly on CPU fallback, WebGL2, WebGPU uploads, Web Workers, and Node tests.

export const CLOTH_TIER_BUDGETS = Object.freeze({
    high: Object.freeze({ substeps: 4, maxVertices: 1024, maxAlu: 24 }),
    medium: Object.freeze({ substeps: 2, maxVertices: 256, maxAlu: 16 }),
    low: Object.freeze({ substeps: 0, maxVertices: 64, maxAlu: 10 }),
});

export class ClothBody {
    constructor(o = {}) {
        this.tier = o.tier ?? 'high';
        this.budget = CLOTH_TIER_BUDGETS[this.tier] ?? CLOTH_TIER_BUDGETS.medium;
        const rawCols = Math.max(2, o.cols ?? 12);
        const rawRows = Math.max(2, o.rows ?? 8);
        // Clamp vertex count strictly to tier budget.
        const maxV = Math.max(4, this.budget.maxVertices);
        let cols = rawCols;
        let rows = rawRows;
        while (cols * rows > maxV && (cols > 2 || rows > 2)) {
            if (cols >= rows && cols > 2) cols--;
            else if (rows > 2) rows--;
        }
        this.cols = cols;
        this.rows = rows;
        this.count = cols * rows;
        this.width = o.width ?? 2.0;
        this.height = o.height ?? 1.4;
        this.damping = o.damping ?? 0.96;
        this.compliance = o.compliance ?? 1e-4;
        this.time = 0;

        this.positions = new Float32Array(this.count * 3);
        this.restPositions = new Float32Array(this.count * 3);
        this.prevPositions = new Float32Array(this.count * 3);
        this.pinned = new Uint8Array(this.count);

        const dx = this.width / (cols - 1);
        const dy = this.height / (rows - 1);
        for (let r = 0; r < rows; r++) {
            for (let c = 0; c < cols; c++) {
                const i = r * cols + c;
                const x = c * dx - this.width * 0.5;
                const y = -r * dy;
                this.positions[i * 3] = x;
                this.positions[i * 3 + 1] = y;
                this.positions[i * 3 + 2] = 0;
                this.restPositions[i * 3] = x;
                this.restPositions[i * 3 + 1] = y;
                this.restPositions[i * 3 + 2] = 0;
                this.prevPositions[i * 3] = x;
                this.prevPositions[i * 3 + 1] = y;
                this.prevPositions[i * 3 + 2] = 0;
                if ((o.pinTopRow ?? true) && r === 0) this.pinned[i] = 1;
            }
        }

        const links = [];
        const addLink = (a, b) => {
            const rest = Math.hypot(
                this.restPositions[b * 3] - this.restPositions[a * 3],
                this.restPositions[b * 3 + 1] - this.restPositions[a * 3 + 1],
                this.restPositions[b * 3 + 2] - this.restPositions[a * 3 + 2],
            );
            links.push(a, b, rest);
        };
        for (let r = 0; r < rows; r++) {
            for (let c = 0; c < cols; c++) {
                const i = r * cols + c;
                if (c + 1 < cols) addLink(i, i + 1);
                if (r + 1 < rows) addLink(i, i + cols);
                if (c + 1 < cols && r + 1 < rows) {
                    addLink(i, i + cols + 1);
                    addLink(i + 1, i + cols);
                }
            }
        }
        this.links = new Float32Array(links);
    }

    step(dt = 1 / 60, windX = 0, windY = -9.81, windZ = 1.2) {
        this.time += dt;
        const pos = this.positions;
        const prev = this.prevPositions;
        const rest = this.restPositions;

        // Low tier: analytic wind sine wave (0 XPBD substeps, <= 10 ALU equivalent).
        if (this.budget.substeps === 0) {
            for (let i = 0; i < this.count; i++) {
                if (this.pinned[i]) continue;
                const k = i * 3;
                const drop = -rest[k + 1] / Math.max(0.1, this.height);
                pos[k] = rest[k] + Math.sin(this.time * 2.8 + rest[k] * 1.5) * 0.08 * drop * Math.abs(windX + 0.5);
                pos[k + 1] = rest[k + 1];
                pos[k + 2] = rest[k + 2] + Math.sin(this.time * 3.4 + rest[k] * 2.1 + drop * 2.5) * 0.14 * drop * Math.max(0.4, Math.abs(windZ));
            }
            return this.positions;
        }

        const subDt = dt / this.budget.substeps;
        const alpha = this.compliance / Math.max(1e-6, subDt * subDt);
        const dt2 = subDt * subDt;

        for (let s = 0; s < this.budget.substeps; s++) {
            for (let i = 0; i < this.count; i++) {
                if (this.pinned[i]) continue;
                const k = i * 3;
                const gust = 0.75 + 0.25 * Math.sin(this.time * 3.1 + rest[k] * 1.7 + rest[k + 1] * 2.3);
                const vx = (pos[k] - prev[k]) * this.damping;
                const vy = (pos[k + 1] - prev[k + 1]) * this.damping;
                const vz = (pos[k + 2] - prev[k + 2]) * this.damping;
                prev[k] = pos[k]; prev[k + 1] = pos[k + 1]; prev[k + 2] = pos[k + 2];
                pos[k] += vx + windX * gust * dt2;
                pos[k + 1] += vy + windY * dt2;
                pos[k + 2] += vz + windZ * gust * dt2;
            }

            const links = this.links;
            for (let l = 0; l < links.length; l += 3) {
                const a = links[l] | 0;
                const b = links[l + 1] | 0;
                const restLen = links[l + 2];
                const pinA = this.pinned[a];
                const pinB = this.pinned[b];
                if (pinA && pinB) continue;
                const ka = a * 3;
                const kb = b * 3;
                const dx = pos[kb] - pos[ka];
                const dy = pos[kb + 1] - pos[ka + 1];
                const dz = pos[kb + 2] - pos[ka + 2];
                const dist = Math.hypot(dx, dy, dz) || 1e-6;
                const wa = pinA ? 0 : 1;
                const wb = pinB ? 0 : 1;
                const wSum = wa + wb + alpha;
                const corr = (dist - restLen) / (dist * wSum);
                pos[ka] += dx * corr * wa;
                pos[ka + 1] += dy * corr * wa;
                pos[ka + 2] += dz * corr * wa;
                pos[kb] -= dx * corr * wb;
                pos[kb + 1] -= dy * corr * wb;
                pos[kb + 2] -= dz * corr * wb;
            }
        }
        return this.positions;
    }
}
