// Real-Time Rendering / PCG (Item 16): Deterministic Seeded PCG Biome & Prop Scatter.
// Emits packed Float32Array 4x4 instance matrices (1 instanced draw call per archetype),
// respecting slope, altitude, water-mask, and minimum spacing rules.

function mulberry32(seed) {
    let s = seed >>> 0;
    return () => {
        s = (s + 0x6D2B79F5) >>> 0;
        let t = Math.imul(s ^ (s >>> 15), 1 | s);
        t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

export const PCG_LOD_BUDGETS = Object.freeze({
    high: Object.freeze({ maxInstances: 2048, splatBudget: 500000, drawCallsPerArchetype: 1 }),
    medium: Object.freeze({ maxInstances: 768, splatBudget: 150000, drawCallsPerArchetype: 1 }),
    low: Object.freeze({ maxInstances: 256, splatBudget: 0, drawCallsPerArchetype: 1 }),
});

/**
 * Deterministic Poisson-like spatial hash scatter producing packed column-major 4x4 matrices.
 */
export class PcgBiomeScatter {
    constructor(opts = {}) {
        this.seed = opts.seed ?? 1337;
        this.tier = opts.tier ?? 'high';
        this.budget = PCG_LOD_BUDGETS[this.tier] ?? PCG_LOD_BUDGETS.medium;
    }

    /**
     * @param {{
     *   areaSize:number,
     *   count:number,
     *   minSpacing?:number,
     *   minAltitude?:number,
     *   maxAltitude?:number,
     *   maxSlope?:number,
     *   scaleRange?:[number,number],
     *   sampleHeight?:(x:number,z:number)=>number,
     *   sampleSlope?:(x:number,z:number)=>number,
     *   isWater?:(x:number,z:number)=>boolean,
     * }} cfg
     * @returns {{count:number, matrices:Float32Array, drawCalls:number, positions:Float32Array}}
     */
    generate(cfg) {
        const area = Math.max(1, cfg.areaSize ?? 100);
        const cap = Math.min(cfg.count ?? 128, this.budget.maxInstances);
        const minSpacing = Math.max(0.1, cfg.minSpacing ?? 2.0);
        const cellSize = minSpacing;
        const gridN = Math.max(1, Math.ceil(area / cellSize));
        const occupied = new Uint8Array(gridN * gridN);
        const minAlt = cfg.minAltitude ?? -Infinity;
        const maxAlt = cfg.maxAltitude ?? Infinity;
        const maxSlope = cfg.maxSlope ?? 0.75;
        const [sMin, sMax] = cfg.scaleRange ?? [0.85, 1.25];
        const sampleH = cfg.sampleHeight ?? (() => 0);
        const sampleS = cfg.sampleSlope ?? (() => 0);
        const isWater = cfg.isWater ?? (() => false);

        const rand = mulberry32(this.seed);
        const matrices = new Float32Array(cap * 16);
        const positions = new Float32Array(cap * 3);
        let placed = 0;
        const maxAttempts = cap * 8;

        for (let attempt = 0; attempt < maxAttempts && placed < cap; attempt++) {
            const x = (rand() - 0.5) * area;
            const z = (rand() - 0.5) * area;
            if (isWater(x, z)) continue;

            const h = sampleH(x, z);
            if (h < minAlt || h > maxAlt) continue;
            if (sampleS(x, z) > maxSlope) continue;

            const gx = Math.max(0, Math.min(gridN - 1, Math.floor((x + area * 0.5) / cellSize)));
            const gz = Math.max(0, Math.min(gridN - 1, Math.floor((z + area * 0.5) / cellSize)));
            const cellIdx = gz * gridN + gx;
            if (occupied[cellIdx]) continue;
            occupied[cellIdx] = 1;

            const yaw = rand() * Math.PI * 2;
            const scale = sMin + rand() * (sMax - sMin);
            const c = Math.cos(yaw) * scale;
            const s = Math.sin(yaw) * scale;

            const m = placed * 16;
            matrices[m] = c; matrices[m + 1] = 0; matrices[m + 2] = -s; matrices[m + 3] = 0;
            matrices[m + 4] = 0; matrices[m + 5] = scale; matrices[m + 6] = 0; matrices[m + 7] = 0;
            matrices[m + 8] = s; matrices[m + 9] = 0; matrices[m + 10] = c; matrices[m + 11] = 0;
            matrices[m + 12] = x; matrices[m + 13] = h; matrices[m + 14] = z; matrices[m + 15] = 1;

            const p = placed * 3;
            positions[p] = x; positions[p + 1] = h; positions[p + 2] = z;
            placed++;
        }

        return {
            count: placed,
            matrices: matrices.subarray(0, placed * 16),
            positions: positions.subarray(0, placed * 3),
            drawCalls: placed > 0 ? 1 : 0,
        };
    }
}
