// Real-Time Rendering (Item 14): MegaLights-inspired Clustered Screen-Space Many-Lights
// + Lumen-Lite 1-bounce SSGI / GTAO budget controller.
// Zero per-frame allocations via preallocated typed arrays (16 x 9 x 8 = 1,152 frustum clusters,
// up to 256 dynamic point lights). Compatible with Three.js r186 WebGPU/TSL and WebGL2 fallback.

export const CLUSTER_TIERS = Object.freeze({
    high: Object.freeze({ maxLightsPerCluster: 16, gtaoTaps: 6, ssgiBounce: true, extraPasses: 1, maxAlu: 56 }),
    medium: Object.freeze({ maxLightsPerCluster: 8, gtaoTaps: 3, ssgiBounce: false, extraPasses: 1, maxAlu: 32 }),
    low: Object.freeze({ maxLightsPerCluster: 4, gtaoTaps: 0, ssgiBounce: false, extraPasses: 0, maxAlu: 16 }),
});

export const CLUSTERED_LIGHTS_WGSL = /* wgsl */ `
struct PointLight {
    posRadius: vec4<f32>,   // xyz = world/view pos, w = radius
    colorIntensity: vec4<f32>, // rgb = linear color, w = intensity
};
fn evalClusteredPointLight(p: vec3<f32>, n: vec3<f32>, l: PointLight) -> vec3<f32> {
    let toL = l.posRadius.xyz - p;
    let d2 = dot(toL, toL);
    let r = max(0.001, l.posRadius.w);
    let r2 = r * r;
    if (d2 >= r2) { return vec3<f32>(0.0); }
    let invD = inverseSqrt(max(1e-4, d2));
    let ndl = max(0.0, dot(n, toL * invD));
    let win = 1.0 - (d2 / r2);
    let atten = (win * win) / (1.0 + d2 * 0.5);
    return l.colorIntensity.rgb * (l.colorIntensity.w * ndl * atten);
}
`;

export class ClusteredLightGrid {
    /**
     * @param {{tilesX?:number, tilesY?:number, slicesZ?:number, maxLights?:number, tier?:'high'|'medium'|'low'}} [opts]
     */
    constructor(opts = {}) {
        this.tilesX = opts.tilesX ?? 16;
        this.tilesY = opts.tilesY ?? 9;
        this.slicesZ = opts.slicesZ ?? 8;
        this.maxLights = opts.maxLights ?? 256;
        this.tier = opts.tier ?? 'high';
        this.budget = CLUSTER_TIERS[this.tier] ?? CLUSTER_TIERS.medium;
        this.clusterCount = this.tilesX * this.tilesY * this.slicesZ;

        // Preallocated packed light buffer: 8 floats per light [x, y, z, radius, r, g, b, intensity]
        this.lightData = new Float32Array(this.maxLights * 8);
        this.lightCount = 0;

        // Per-cluster counts & light index table (capped at high-tier max 16 per cluster)
        this.maxPerCluster = CLUSTER_TIERS.high.maxLightsPerCluster;
        this.clusterCounts = new Uint8Array(this.clusterCount);
        this.clusterIndices = new Uint16Array(this.clusterCount * this.maxPerCluster);
    }

    setTier(tier) {
        this.tier = tier;
        this.budget = CLUSTER_TIERS[tier] ?? CLUSTER_TIERS.medium;
    }

    reset() {
        this.lightCount = 0;
        this.clusterCounts.fill(0);
    }

    addLight(x, y, z, radius, r, g, b, intensity = 1.0) {
        if (this.lightCount >= this.maxLights) return -1;
        const idx = this.lightCount++;
        const o = idx * 8;
        this.lightData[o] = x;
        this.lightData[o + 1] = y;
        this.lightData[o + 2] = z;
        this.lightData[o + 3] = Math.max(0.05, radius);
        this.lightData[o + 4] = r;
        this.lightData[o + 5] = g;
        this.lightData[o + 6] = b;
        this.lightData[o + 7] = intensity;
        return idx;
    }

    /**
     * Bins active point lights into view-space/NDC frustum clusters within the active tier cap.
     * Lights are supplied in normalized screen UV (0..1) + depth (0..1) or mapped from camera bounds.
     * @param {{near?:number, far?:number, halfWidth?:number, halfHeight?:number}} [bounds]
     */
    assignClusters(bounds = {}) {
        const near = bounds.near ?? 0.5;
        const far = bounds.far ?? 120;
        const halfW = bounds.halfWidth ?? 40;
        const halfH = bounds.halfHeight ?? 25;
        const cap = this.budget.maxLightsPerCluster;
        this.clusterCounts.fill(0);

        let totalAssignments = 0;
        for (let i = 0; i < this.lightCount; i++) {
            const o = i * 8;
            const lx = this.lightData[o];
            const ly = this.lightData[o + 1];
            const lz = this.lightData[o + 2];
            const rad = this.lightData[o + 3];

            const u0 = (lx - rad + halfW) / (2 * halfW);
            const u1 = (lx + rad + halfW) / (2 * halfW);
            const v0 = (ly - rad + halfH) / (2 * halfH);
            const v1 = (ly + rad + halfH) / (2 * halfH);
            const z0 = (Math.abs(lz) - rad - near) / Math.max(0.01, far - near);
            const z1 = (Math.abs(lz) + rad - near) / Math.max(0.01, far - near);

            const cx0 = Math.max(0, Math.min(this.tilesX - 1, Math.floor(u0 * this.tilesX)));
            const cx1 = Math.max(0, Math.min(this.tilesX - 1, Math.floor(u1 * this.tilesX)));
            const cy0 = Math.max(0, Math.min(this.tilesY - 1, Math.floor(v0 * this.tilesY)));
            const cy1 = Math.max(0, Math.min(this.tilesY - 1, Math.floor(v1 * this.tilesY)));
            const cz0 = Math.max(0, Math.min(this.slicesZ - 1, Math.floor(z0 * this.slicesZ)));
            const cz1 = Math.max(0, Math.min(this.slicesZ - 1, Math.floor(z1 * this.slicesZ)));

            for (let cz = cz0; cz <= cz1; cz++) {
                for (let cy = cy0; cy <= cy1; cy++) {
                    for (let cx = cx0; cx <= cx1; cx++) {
                        const cIdx = (cz * this.tilesY + cy) * this.tilesX + cx;
                        const cnt = this.clusterCounts[cIdx];
                        if (cnt < cap) {
                            this.clusterIndices[cIdx * this.maxPerCluster + cnt] = i;
                            this.clusterCounts[cIdx] = cnt + 1;
                            totalAssignments++;
                        }
                    }
                }
            }
        }
        return {
            lights: this.lightCount,
            clusters: this.clusterCount,
            totalAssignments,
            maxPerCluster: cap,
        };
    }

    getClusterLights(cx, cy, cz) {
        const cIdx = (cz * this.tilesY + cy) * this.tilesX + cx;
        const cnt = this.clusterCounts[cIdx];
        const base = cIdx * this.maxPerCluster;
        return this.clusterIndices.subarray(base, base + cnt);
    }

    getWgslSource() {
        return CLUSTERED_LIGHTS_WGSL;
    }
}

/**
 * Attach three.js r185+ native WebGPU Forward+ `ClusteredLighting` to `renderer.lighting`.
 * Safe to import in Node tests (uses lazy dynamic import or injected `ClusteredLightingClass`).
 * No-op on WebGL2 backends.
 *
 * @param {object} renderer
 * @param {{tier?:string, maxLights?:number, tileSize?:number, zSlices?:number, maxLightsPerCluster?:number, ClusteredLightingClass?:Function}} [opts]
 */
export async function attachNativeClusteredLighting(renderer, opts = {}) {
    if (!renderer?.backend?.isWebGPUBackend) {
        return { enabled: false, lighting: null, dispose() {} };
    }
    const tier = opts.tier ?? 'high';
    if (tier === 'low') {
        return { enabled: false, lighting: null, dispose() {} };
    }
    let Ctor = opts.ClusteredLightingClass ?? null;
    if (!Ctor) {
        try {
            const mod = await import('three-eco/addons/lighting/ClusteredLighting.js');
            Ctor = mod.ClusteredLighting;
        } catch {
            return { enabled: false, lighting: null, dispose() {} };
        }
    }
    if (typeof Ctor !== 'function') {
        return { enabled: false, lighting: null, dispose() {} };
    }
    const maxLights = opts.maxLights ?? (tier === 'high' ? 256 : 96);
    const tileSize = opts.tileSize ?? 32;
    const zSlices = opts.zSlices ?? (tier === 'high' ? 16 : 8);
    const maxLightsPerCluster = opts.maxLightsPerCluster ?? (tier === 'high' ? 32 : 16);
    const prev = renderer.lighting ?? null;
    const lighting = new Ctor(maxLights, tileSize, zSlices, maxLightsPerCluster);
    renderer.lighting = lighting;
    return {
        enabled: true,
        lighting,
        dispose() {
            if (renderer.lighting === lighting) renderer.lighting = prev;
            try { lighting.dispose?.(); } catch { /* already disposed */ }
        },
    };
}
