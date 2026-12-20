// Section 2B: Real-Time Shaders & VFX Suite (Items 11–16)
// Every effect defines explicit bounded ALU, texture-tap, raymarch-step, and pass budgets
// across low / medium / high quality tiers (Three.js r186 WebGPU/TSL + WebGL2 compatible).

export const SHADER_BUDGETS = Object.freeze({
    glassRefraction: Object.freeze({
        high: { maxAlu: 48, textureTaps: 3, dispersion: 0.018, caustics: true },
        medium: { maxAlu: 32, textureTaps: 1, dispersion: 0.006, caustics: false },
        low: { maxAlu: 18, textureTaps: 0, dispersion: 0, caustics: false },
    }),
    fluidSurface: Object.freeze({
        high: { maxAlu: 36, textureTaps: 4, gridMax: 64, jacobiIters: 8 },
        medium: { maxAlu: 28, textureTaps: 3, gridMax: 48, jacobiIters: 6 },
        low: { maxAlu: 16, textureTaps: 1, gridMax: 32, jacobiIters: 0 },
    }),
    volumetricSmoke: Object.freeze({
        high: { maxSteps: 12, resScale: 0.5, extraPasses: 1, phaseG: 0.62 },
        medium: { maxSteps: 6, resScale: 0.5, extraPasses: 1, phaseG: 0.55 },
        low: { maxSteps: 0, resScale: 0, extraPasses: 0, phaseG: 0 },
    }),
    wetnessRipples: Object.freeze({
        high: { maxAlu: 32, octaves: 2, extraTargets: 0, lensDrops: true },
        medium: { maxAlu: 22, octaves: 1, extraTargets: 0, lensDrops: true },
        low: { maxAlu: 0, octaves: 0, extraTargets: 0, lensDrops: false },
    }),
    instancedSparks: Object.freeze({
        high: { maxParticles: 4096, drawCalls: 1, maxAlu: 24, textureTaps: 0 },
        medium: { maxParticles: 1024, drawCalls: 1, maxAlu: 24, textureTaps: 0 },
        low: { maxParticles: 256, drawCalls: 1, maxAlu: 20, textureTaps: 0 },
    }),
    hitFlashMotion: Object.freeze({
        high: { maxAlu: 28, blurTaps: 5, rimLight: true },
        medium: { maxAlu: 22, blurTaps: 3, rimLight: true },
        low: { maxAlu: 12, blurTaps: 0, rimLight: true },
    }),
    clusteredLights: Object.freeze({
        high: { maxLightsPerCluster: 16, gtaoTaps: 6, ssgiBounce: true, extraPasses: 1, maxAlu: 56 },
        medium: { maxLightsPerCluster: 8, gtaoTaps: 3, ssgiBounce: false, extraPasses: 1, maxAlu: 32 },
        low: { maxLightsPerCluster: 4, gtaoTaps: 0, ssgiBounce: false, extraPasses: 0, maxAlu: 16 },
    }),
    xpbdCloth: Object.freeze({
        high: { substeps: 4, maxVertices: 1024, maxAlu: 24 },
        medium: { substeps: 2, maxVertices: 256, maxAlu: 16 },
        low: { substeps: 0, maxVertices: 64, maxAlu: 10 },
    }),
    pcgSplatLod: Object.freeze({
        high: { maxInstances: 2048, splatBudget: 500000, maxAlu: 28 },
        medium: { maxInstances: 768, splatBudget: 150000, maxAlu: 24 },
        low: { maxInstances: 256, splatBudget: 0, maxAlu: 0 },
    }),
});

// Item 11: Thin-film & chromatic glass refraction shader
export const GLASS_REFRACTION_WGSL = /* wgsl */ `
fn fresnelSchlick(cosTheta: f32, f0: f32) -> f32 {
    return f0 + (1.0 - f0) * pow(clamp(1.0 - cosTheta, 0.0, 1.0), 5.0);
}
fn thinFilmTint(cosTheta: f32) -> vec3<f32> {
    let phase = (1.0 - cosTheta) * 6.28318;
    return 0.5 + 0.5 * cos(phase + vec3<f32>(0.0, 2.094, 4.188));
}
`;

export const GLASS_IOR_DISPERSION = Object.freeze({
    crown: { ior: 1.52, r: 0.012, g: 0.0, b: -0.012 },
    diamond: { ior: 2.42, r: 0.028, g: 0.0, b: -0.028 },
    water: { ior: 1.33, r: 0.008, g: 0.0, b: -0.008 },
    marble: { ior: 1.58, r: 0.018, g: 0.0, b: -0.018 },
});

export function createGlassRefractionShader(tier = 'high', material = 'marble') {
    const budget = SHADER_BUDGETS.glassRefraction[tier] ?? SHADER_BUDGETS.glassRefraction.medium;
    const iorProfile = GLASS_IOR_DISPERSION[material] ?? GLASS_IOR_DISPERSION.marble;
    return { id: 'glass-refraction', tier, budget, wgsl: GLASS_REFRACTION_WGSL, f0: 0.04, iorProfile };
}

// Item 12: FluidGridV2-driven fluid surface & foam advection shader
export const FLUID_SURFACE_WGSL = /* wgsl */ `
fn perturbWaterNormal(hL: f32, hR: f32, hD: f32, hU: f32, strength: f32) -> vec3<f32> {
    return normalize(vec3<f32>((hL - hR) * strength, 1.0, (hD - hU) * strength));
}
`;

export function computeFoamCrest(velocityMag = 0, divergence = 0, threshold = 0.35) {
    const energy = Math.abs(velocityMag) * 0.4 + Math.max(0, -divergence) * 1.6;
    return Math.max(0, Math.min(1, (energy - threshold) / (1 - threshold)));
}

export function createFluidSurfaceShader(tier = 'high') {
    const budget = SHADER_BUDGETS.fluidSurface[tier] ?? SHADER_BUDGETS.fluidSurface.medium;
    return { id: 'fluid-surface', tier, budget, wgsl: FLUID_SURFACE_WGSL, computeFoamCrest };
}

// Item 13: Bounded ray-marched volumetric gas & lit particle smoke (12 / 6 / 0 steps)
export const VOLUMETRIC_SMOKE_WGSL = /* wgsl */ `
fn henyeyGreenstein(cosTheta: f32, g: f32) -> f32 {
    let g2 = g * g;
    return (1.0 - g2) / (4.0 * 3.14159265 * pow(max(0.001, 1.0 + g2 - 2.0 * g * cosTheta), 1.5));
}
`;

export function computeDepthUpsampleWeight(depthCenter, depthTap, sigma = 0.04) {
    const dz = depthTap - depthCenter;
    return Math.exp(-(dz * dz) / Math.max(1e-6, 2 * sigma * sigma));
}

export function createVolumetricSmokeShader(tier = 'high') {
    const budget = SHADER_BUDGETS.volumetricSmoke[tier] ?? SHADER_BUDGETS.volumetricSmoke.medium;
    return {
        id: 'volumetric-smoke',
        tier,
        budget,
        wgsl: VOLUMETRIC_SMOKE_WGSL,
        computeDepthUpsampleWeight,
        phase(cosTheta) {
            const g = budget.phaseG;
            const g2 = g * g;
            return (1 - g2) / (4 * Math.PI * Math.pow(Math.max(0.001, 1 + g2 - 2 * g * cosTheta), 1.5));
        },
    };
}

// Item 14: Screen-space wetness, raindrop ripples & lens droplet pass
export const WETNESS_RIPPLES_WGSL = /* wgsl */ `
fn rainRippleRing(uv: vec2<f32>, time: f32) -> f32 {
    let cell = floor(uv);
    let local = fract(uv) - vec2<f32>(0.5);
    let phase = fract(time * 0.85 + fract(sin(dot(cell, vec2<f32>(127.1, 311.7))) * 43758.5453));
    let ring = abs(length(local) - phase * 0.45);
    return smoothstep(0.06, 0.0, ring) * (1.0 - phase);
}
`;

export function createWetnessRipplePass(tier = 'high') {
    const budget = SHADER_BUDGETS.wetnessRipples[tier] ?? SHADER_BUDGETS.wetnessRipples.medium;
    return { id: 'wetness-ripples', tier, budget, wgsl: WETNESS_RIPPLES_WGSL, normalYThreshold: 0.7 };
}

// Item 15: Single-draw-call fixed ring-buffer GPU-instanced spark & shatter pool
export class InstancedSparkPool {
    constructor(tier = 'high') {
        this.tier = tier;
        this.budget = SHADER_BUDGETS.instancedSparks[tier] ?? SHADER_BUDGETS.instancedSparks.medium;
        this.capacity = this.budget.maxParticles;
        this.head = 0;
        this.activeCount = 0;
        this.posX = new Float32Array(this.capacity);
        this.posY = new Float32Array(this.capacity);
        this.posZ = new Float32Array(this.capacity);
        this.velX = new Float32Array(this.capacity);
        this.velY = new Float32Array(this.capacity);
        this.velZ = new Float32Array(this.capacity);
        this.life = new Float32Array(this.capacity);
    }

    emit(x, y, z, vx, vy, vz, lifeSec = 0.45) {
        const i = this.head;
        this.head = (this.head + 1) % this.capacity;
        this.posX[i] = x; this.posY[i] = y; this.posZ[i] = z;
        this.velX[i] = vx; this.velY[i] = vy; this.velZ[i] = vz;
        this.life[i] = Math.max(0.02, lifeSec);
        if (this.activeCount < this.capacity) this.activeCount++;
        return i;
    }

    step(dt = 1 / 60, gravity = -9.81) {
        let alive = 0;
        for (let i = 0; i < this.capacity; i++) {
            if (this.life[i] <= 0) continue;
            this.life[i] -= dt;
            if (this.life[i] <= 0) {
                this.life[i] = 0;
                continue;
            }
            this.velY[i] += gravity * dt;
            this.posX[i] += this.velX[i] * dt;
            this.posY[i] += this.velY[i] * dt;
            this.posZ[i] += this.velZ[i] * dt;
            alive++;
        }
        this.activeCount = alive;
        return alive;
    }
}

// Item 16: Directional hit-flash, rim-light & velocity-streak grade (reduced-motion gated)
export function createHitFlashMotionPass(tier = 'high', reducedMotion = false) {
    const base = SHADER_BUDGETS.hitFlashMotion[tier] ?? SHADER_BUDGETS.hitFlashMotion.medium;
    const budget = reducedMotion ? { ...base, blurTaps: 0 } : base;
    let flashIntensity = 0;

    return {
        id: 'hit-flash-motion',
        tier,
        budget,
        reducedMotion,
        triggerHitFlash(strength = 1.0) {
            flashIntensity = Math.min(1, Math.max(flashIntensity, strength));
            return flashIntensity;
        },
        step(dt = 1 / 60) {
            flashIntensity = Math.max(0, flashIntensity - dt * 12.5); // ~80 ms decay
            return flashIntensity;
        },
        get flashIntensity() { return flashIntensity; },
    };
}
