// tslEffects.js — Shared WebGPU/TSL + pure-math visual effects library (Top 20 Graphical Upgrades).
// Zero top-level three-eco imports so Node unit tests verify pure math directly while renderers pass TSL.

export const VOLUMETRIC_SHAFT_TIERS = Object.freeze({
    high: Object.freeze({ steps: 12, resScale: 0.5, scatterGain: 0.24 }),
    medium: Object.freeze({ steps: 6, resScale: 0.5, scatterGain: 0.16 }),
    low: Object.freeze({ steps: 0, resScale: 0, scatterGain: 0 }),
});

export const CAR_PAINT_PRESETS = Object.freeze({
    crimson: Object.freeze({ clearcoat: 1.0, clearcoatRoughness: 0.06, metalness: 0.65, roughness: 0.28, flakeScale: 42 }),
    cobalt: Object.freeze({ clearcoat: 1.0, clearcoatRoughness: 0.05, metalness: 0.72, roughness: 0.24, flakeScale: 48 }),
    emerald: Object.freeze({ clearcoat: 0.95, clearcoatRoughness: 0.07, metalness: 0.62, roughness: 0.30, flakeScale: 38 }),
    gold: Object.freeze({ clearcoat: 1.0, clearcoatRoughness: 0.04, metalness: 0.88, roughness: 0.22, flakeScale: 56 }),
    obsidian: Object.freeze({ clearcoat: 1.0, clearcoatRoughness: 0.04, metalness: 0.55, roughness: 0.20, flakeScale: 36 }),
    pearl: Object.freeze({ clearcoat: 1.0, clearcoatRoughness: 0.05, metalness: 0.38, roughness: 0.26, flakeScale: 64 }),
});

export const FILMIC_PALETTES = Object.freeze({
    capitol_dusk: Object.freeze({ shadowTint: [0.88, 0.92, 1.05], highlightTint: [1.08, 1.01, 0.92], contrast: 1.07, saturation: 1.04, exposure: 1.02 }),
    ecosystem_golden: Object.freeze({ shadowTint: [0.90, 0.95, 1.06], highlightTint: [1.09, 1.03, 0.90], contrast: 1.06, saturation: 1.12, exposure: 1.03 }),
    marble_neon: Object.freeze({ shadowTint: [0.86, 0.90, 1.12], highlightTint: [1.06, 1.04, 1.10], contrast: 1.12, saturation: 1.18, exposure: 1.05 }),
    cabinet_gp: Object.freeze({ shadowTint: [0.90, 0.94, 1.04], highlightTint: [1.06, 1.02, 0.95], contrast: 1.09, saturation: 1.10, exposure: 1.02 }),
    brawl_arena: Object.freeze({ shadowTint: [0.88, 0.88, 1.08], highlightTint: [1.10, 0.99, 0.90], contrast: 1.11, saturation: 1.14, exposure: 1.04 }),
    voxel_fortress: Object.freeze({ shadowTint: [0.88, 0.93, 1.04], highlightTint: [1.07, 1.01, 0.92], contrast: 1.08, saturation: 1.08, exposure: 1.01 }),
    sand_vibrant: Object.freeze({ shadowTint: [0.92, 0.92, 1.04], highlightTint: [1.10, 1.03, 0.92], contrast: 1.09, saturation: 1.16, exposure: 1.02 }),
    connectfive_acrylic: Object.freeze({ shadowTint: [0.92, 0.94, 1.06], highlightTint: [1.04, 1.02, 1.00], contrast: 1.05, saturation: 1.10, exposure: 1.00 }),
});

/**
 * #1 Pure-math Rayleigh/Mie atmospheric sky colour for a view direction & sun elevation.
 */
export function computeRayleighMieSky(sunElevationRad = 0.35, viewDotSun = 0.0, viewY = 0.25) {
    const elev = Math.max(-0.35, Math.min(Math.PI * 0.5, sunElevationRad));
    const day = Math.max(0, Math.min(1, (elev + 0.08) / 0.55));
    const golden = Math.exp(-Math.pow((elev - 0.14) / 0.22, 2));
    const horizon = Math.pow(Math.max(0, 1 - Math.max(0, viewY)), 2.6);

    const zenithR = 0.06 + 0.16 * day;
    const zenithG = 0.09 + 0.39 * day;
    const zenithB = 0.18 + 0.68 * day;

    const horR = 0.18 + 0.52 * day + 0.36 * golden;
    const horG = 0.16 + 0.46 * day + 0.14 * golden;
    const horB = 0.24 + 0.48 * day - 0.14 * golden;

    const mu = Math.max(0, Math.min(1, viewDotSun));
    const mie = Math.pow(mu, 8) * (0.28 + 0.55 * golden);
    const sunGlow = Math.pow(mu, 64) * day;

    return {
        r: Math.max(0, Math.min(2, zenithR + (horR - zenithR) * horizon + mie * 1.1 + sunGlow)),
        g: Math.max(0, Math.min(2, zenithG + (horG - zenithG) * horizon + mie * 0.72 + sunGlow * 0.9)),
        b: Math.max(0, Math.min(2, zenithB + (horB - zenithB) * horizon + mie * 0.35 + sunGlow * 0.65)),
        sunGlow,
    };
}

/**
 * #1 TSL scrolling cloud shadow multiplier node.
 */
export function createCloudShadowNode(TSL, worldXZ, timeU, coverU, shadeU) {
    const { sin, dot, vec2, float, smoothstep } = TSL;
    const p = worldXZ.mul(0.018).add(vec2(timeU.mul(0.035), timeU.mul(0.014)));
    const w1 = sin(dot(p, vec2(1.13, 0.71))).mul(0.5);
    const w2 = sin(dot(p.mul(2.1), vec2(-0.67, 1.29))).mul(0.3);
    const w3 = sin(dot(p.mul(3.9), vec2(0.89, -0.53))).mul(0.2);
    const mask = smoothstep(float(0.65).sub(coverU.mul(0.55)), float(0.95).sub(coverU.mul(0.35)), w1.add(w2).add(w3).mul(0.5).add(0.5));
    return float(1).sub(mask.mul(shadeU));
}

/**
 * #2 TSL volumetric light-shaft scattering term (bounded steps per quality tier).
 */
export function createVolumetricShaftNode(TSL, uvNode, sunScreenU, densityU, tier = 'high') {
    const cfg = VOLUMETRIC_SHAFT_TIERS[tier] ?? VOLUMETRIC_SHAFT_TIERS.medium;
    const { float, length, max, exp } = TSL;
    if (cfg.steps === 0) return float(0);
    const d = length(uvNode.sub(sunScreenU));
    return exp(d.mul(-3.2)).mul(densityU).mul(cfg.scatterGain).mul(max(0.2, float(cfg.steps / 12)));
}

/**
 * #4 Pure-math analytic ground contact shadow multiplier in [1 - strength, 1].
 */
export function computeContactShadow(heightAboveGround = 0, radius = 0.65, strength = 0.65) {
    const h = Math.max(0, heightAboveGround);
    const falloff = Math.exp(-(h / Math.max(0.05, radius)) * 2.2);
    return 1.0 - Math.max(0, Math.min(0.95, strength)) * falloff;
}

/**
 * #7 TSL zero-texture procedural PBR limestone / concrete triplanar micro-detail.
 * Returns multiplicative albedo modulation (ashlar courses, mortar bevel, ground grime, fine grain).
 */
export function createProceduralStoneNode(TSL, worldPos, normalWorld, opts = {}) {
    const { abs, float, floor, fract, max, mix, sin, smoothstep, dot, vec2, vec3, clamp, select } = TSL;
    const scale = float(opts.scale ?? 0.65);
    const grimeHeight = float(opts.grimeHeight ?? 1.8);
    const blockH = float(opts.courseHeight ?? 0.6);
    const nAbs = abs(normalWorld);
    const useX = nAbs.x.greaterThan(nAbs.z);
    const u = select(useX, worldPos.z, worldPos.x).mul(scale);
    const v = worldPos.y.div(blockH);
    const row = floor(v);
    const stagger = fract(row.mul(0.5)).mul(0.5);
    const cellU = fract(u.add(stagger));
    const cellV = fract(v);
    const edgeU = smoothstep(0.0, 0.06, cellU).mul(smoothstep(0.0, 0.06, float(1).sub(cellU)));
    const edgeV = smoothstep(0.0, 0.09, cellV).mul(smoothstep(0.0, 0.09, float(1).sub(cellV)));
    const mortar = edgeU.mul(edgeV);

    const blockHash = fract(sin(dot(vec2(floor(u.add(stagger)), row), vec2(127.1, 311.7))).mul(43758.5453));
    const grain = sin(dot(worldPos.mul(7.3), vec3(1.17, 2.31, 0.89))).mul(0.04);
    const grime = smoothstep(0.0, grimeHeight, max(0.0, worldPos.y)).mul(0.18).add(0.82);

    const stoneTone = mix(float(0.88), float(1.06), blockHash).add(grain);
    return clamp(stoneTone.mul(mix(0.74, 1.0, mortar)).mul(grime), 0.55, 1.15);
}

/**
 * #8 Pure-math Beer-Lambert water depth absorption (shallow turquoise -> deep navy).
 */
export function computeWaterAbsorption(depthMeters = 1.0) {
    const d = Math.max(0, depthMeters);
    // Red absorbs fastest, green medium, blue slowest.
    const tr = Math.exp(-d * 0.52);
    const tg = Math.exp(-d * 0.19);
    const tb = Math.exp(-d * 0.09);
    return {
        r: Math.max(0.02, Math.min(1, 0.04 + 0.34 * tr)),
        g: Math.max(0.06, Math.min(1, 0.14 + 0.62 * tg)),
        b: Math.max(0.14, Math.min(1, 0.28 + 0.66 * tb)),
        alpha: Math.max(0.28, Math.min(0.96, 1.0 - Math.exp(-d * 0.65 - 0.32))),
    };
}

/**
 * #8 TSL animated underwater caustic shimmer [0..1].
 */
export function createWaterCausticNode(TSL, worldXZ, timeU) {
    const { sin, dot, vec2, smoothstep, pow } = TSL;
    const p1 = worldXZ.mul(0.55).add(vec2(timeU.mul(0.45), timeU.mul(-0.32)));
    const p2 = worldXZ.mul(0.78).add(vec2(timeU.mul(-0.38), timeU.mul(0.51)));
    const c1 = sin(dot(p1, vec2(1.4, 0.9))).mul(sin(dot(p1, vec2(-0.8, 1.5))));
    const c2 = sin(dot(p2, vec2(1.1, -1.3))).mul(sin(dot(p2, vec2(1.6, 0.6))));
    const net = c1.add(c2).mul(0.5).abs();
    return pow(smoothstep(0.05, 0.72, net), 2.0);
}

/**
 * #9 TSL clearcoat metallic flake + progressive wear/scuff breakup.
 */
export function createClearcoatWeatheringNode(TSL, baseColor, wearU, worldPos) {
    const { sin, dot, vec3, mix, clamp, smoothstep } = TSL;
    const scuff = smoothstep(0.35, 0.85, sin(dot(worldPos.mul(6.5), vec3(1.7, 2.3, 1.1))).mul(0.5).add(0.5));
    const mud = clamp(wearU.mul(scuff), 0, 0.75);
    return {
        color: mix(baseColor, vec3(0.28, 0.23, 0.17), mud),
        roughnessBoost: clamp(mud.mul(0.62), 0, 0.7),
    };
}

/**
 * #11 TSL wet-surface puddle mask, mirror roughness & expanding raindrop ripple rings.
 */
export function createPuddleRippleNode(TSL, worldXZ, timeU, wetnessU) {
    const { floor, fract, length, sin, dot, vec2, float, mix, smoothstep, abs } = TSL;
    const pNoise = sin(dot(worldXZ.mul(0.18), vec2(1.3, 0.7))).mul(sin(dot(worldXZ.mul(0.23), vec2(-0.9, 1.4))));
    const puddleMask = smoothstep(0.05, 0.5, pNoise.mul(0.5).add(0.5)).mul(wetnessU);
    const cell = floor(worldXZ.mul(1.8));
    const local = fract(worldXZ.mul(1.8)).sub(0.5);
    const phase = fract(timeU.mul(0.9).add(fract(sin(dot(cell, vec2(127.1, 311.7))).mul(43758.5453))));
    const ring = smoothstep(0.07, 0.0, abs(length(local).sub(phase.mul(0.45)))).mul(float(1).sub(phase));
    return {
        puddleMask,
        roughness: mix(float(0.75), float(0.09), puddleMask),
        rippleStrength: ring.mul(puddleMask),
    };
}

/**
 * #17 TSL 5-tap cinematic tilt-shift / bokeh Depth-of-Field (0 extra render targets).
 */
export function createTiltShiftDofNode(TSL, colorTex, uvNode, focusYU, blurU) {
    const { abs, vec2, smoothstep, float } = TSL;
    const dist = smoothstep(0.12, 0.45, abs(uvNode.y.sub(focusYU)));
    const rad = dist.mul(blurU).mul(0.0045);
    const c0 = colorTex.sample(uvNode);
    const c1 = colorTex.sample(uvNode.add(vec2(rad, float(0))));
    const c2 = colorTex.sample(uvNode.sub(vec2(rad, float(0))));
    const c3 = colorTex.sample(uvNode.add(vec2(float(0), rad)));
    const c4 = colorTex.sample(uvNode.sub(vec2(float(0), rad)));
    return c0.mul(0.36).add(c1.add(c2).add(c3).add(c4).mul(0.16));
}

/**
 * #18 TSL stylized KO ink flash + peripheral radial speed lines.
 */
export function createImpactInkAndSpeedNode(TSL, colorNode, uvNode, inkFlashU, speedU) {
    const { dot, float, length, mix, smoothstep, vec2, vec3, atan, sin, abs } = TSL;
    const lum = dot(colorNode, vec3(0.2126, 0.7152, 0.0722));
    const inkBw = smoothstep(0.38, 0.44, lum);
    const flashed = mix(colorNode, vec3(inkBw), inkFlashU.mul(0.85));
    const centred = uvNode.sub(vec2(0.5, 0.5));
    const r = length(centred);
    const ang = atan(centred.y, centred.x);
    const rays = smoothstep(0.86, 0.99, abs(sin(ang.mul(22.0))));
    const lines = rays.mul(smoothstep(0.32, 0.62, r)).mul(speedU).mul(0.45);
    return flashed.add(vec3(lines));
}

/**
 * #20 TSL curated filmic split-tone grading node (zero extra passes).
 */
export function createFilmicGradeNode(TSL, colorNode, paletteName = 'ecosystem_golden') {
    const p = FILMIC_PALETTES[paletteName] ?? FILMIC_PALETTES.ecosystem_golden;
    const { clamp, dot, max, mix, vec3 } = TSL;
    const exposed = colorNode.mul(p.exposure);
    const lum = dot(exposed, vec3(0.2126, 0.7152, 0.0722));
    const sat = mix(vec3(lum), exposed, p.saturation);
    const contrasted = max(vec3(0), sat.sub(0.18).mul(p.contrast).add(0.18));
    const tint = mix(vec3(...p.shadowTint), vec3(...p.highlightTint), clamp(lum, 0, 1));
    return contrasted.mul(tint);
}
