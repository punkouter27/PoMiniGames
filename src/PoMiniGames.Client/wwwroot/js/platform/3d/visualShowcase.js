// visualShowcase.js — Top 20 Graphical Upgrades Coordinator & Zero-Alloc Particle/Cloth/Light Helpers.
// Free of top-level three-eco imports so Node unit tests import it cleanly.

import { ClothBody } from './clothSolver.js';
export { R188_FEATURE_CATALOG } from './r188Features.js';

export const VISUAL_UPGRADES = Object.freeze([
    { id: 1, name: 'Golden-Hour Rayleigh/Mie Sky & Moving Cloud Shadows', category: 'lighting', games: ['PoEcosystem', 'PoCapitol', 'PoVoxelStrike', 'PoCabinet'] },
    { id: 2, name: 'Volumetric God Rays & Arena Spotlight Shafts', category: 'lighting', games: ['PoCapitol', 'PoBrawl', 'PoEcosystem', 'PoFighter'] },
    { id: 3, name: 'Teardown-Style 4-Corner Voxel AO & Bounce Lighting', category: 'lighting', games: ['PoVoxelStrike'] },
    { id: 4, name: 'Analytic Ground Contact Shadows', category: 'lighting', games: ['PoCapitol', 'PoEcosystem', 'PoCabinet', 'PoBrawl'] },
    { id: 5, name: 'Emissive Dynamic Many-Lights (ClusteredLightGrid)', category: 'lighting', games: ['PoCapitol', 'PoCabinet', 'PoMarbleRace', 'PoVoxelStrike'] },
    { id: 6, name: 'Stylized Multi-Tier Tree Canopies & Leaf SSS Translucency', category: 'materials', games: ['PoEcosystem'] },
    { id: 7, name: 'Procedural PBR Stone/Concrete Triplanar Micro-Detail', category: 'materials', games: ['PoCapitol', 'PoVoxelStrike', 'PoCabinet', 'PoMarbleRace'] },
    { id: 8, name: 'Beer-Lambert Water Absorption, Foam & Caustics', category: 'materials', games: ['PoEcosystem', 'PoMarbleRace', 'SandPlayground'] },
    { id: 9, name: 'Clearcoat Metallic Car Paint & Progressive Dirt/Scuffs', category: 'materials', games: ['PoCabinet'] },
    { id: 10, name: 'Optical Glass Marbles with Internal Cat-Eye Swirls & Dispersion', category: 'materials', games: ['PoMarbleRace'] },
    { id: 11, name: 'Wet-Surface Puddle Reflections & Live Raindrop Ripples', category: 'materials', games: ['PoCabinet', 'PoCapitol', 'PoRacer', 'PoEcosystem'] },
    { id: 12, name: 'GPU-Instanced Wind Grass & Wildflower Tips', category: 'motion', games: ['PoEcosystem', 'PoCapitol'] },
    { id: 13, name: 'XPBD Cloth Flags, Banners & Ring Ropes', category: 'motion', games: ['PoCapitol', 'PoBrawl', 'PoMarbleRace'] },
    { id: 14, name: 'Sun-Lit Soft Volumetric Smoke & Wake Plumes', category: 'motion', games: ['PoCabinet', 'PoCapitol', 'PoVoxelStrike', 'PoEcosystem'] },
    { id: 15, name: 'Biome Atmospheric Particles (Fireflies/Embers/Petals/Snow/Sparks)', category: 'motion', games: ['PoVoxelStrike', 'PoCabinet', 'PoBrawl', 'PoEcosystem', 'SandPlayground'] },
    { id: 16, name: 'Procedural Sand Glints, Molten Lava Glow & Water Shimmer', category: 'motion', games: ['SandPlayground'] },
    { id: 17, name: 'Cinematic Tilt-Shift / Depth-of-Field Bokeh', category: 'cinema', games: ['PoEcosystem', 'PoMarbleRace', 'PoCabinet', 'PoBrawl'] },
    { id: 18, name: 'Impact Freeze-Frame Ink Flash & Peripheral Speed Lines', category: 'cinema', games: ['PoBrawl', 'PoFighter', 'PoMarbleRace', 'PoRacer'] },
    { id: 19, name: 'Silhouette-Breaking Crowd & Wildlife Accessories', category: 'cinema', games: ['PoCapitol', 'PoEcosystem', 'PoBrawl'] },
    { id: 20, name: 'Curated Filmic Color Grading & Split-Tone Palettes', category: 'cinema', games: ['All'] },
]);

/**
 * #5 Synchronizes dynamic scene emitters into a ClusteredLightGrid and bins frustum clusters.
 */
export function syncDynamicPointLights(lightGrid, emitters = [], bounds = {}) {
    if (!lightGrid) return { lights: 0, clusters: 0, totalAssignments: 0, maxPerCluster: 0 };
    lightGrid.reset();
    for (const e of emitters) {
        if (!e || (e.intensity ?? 1) <= 0.001) continue;
        lightGrid.addLight(e.x ?? 0, e.y ?? 0, e.z ?? 0, e.radius ?? 6, e.r ?? 1, e.g ?? 0.9, e.b ?? 0.7, e.intensity ?? 1);
    }
    return lightGrid.assignClusters(bounds);
}

/**
 * #13 Builds a live animated Three.js cloth Mesh backed by ClothBody (passed-in THREE avoids top-level dep).
 */
export function createAnimatedClothMesh(THREE, opts = {}) {
    const body = new ClothBody(opts);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(body.positions, 3));
    const indices = [];
    for (let r = 0; r < body.rows - 1; r++) {
        for (let c = 0; c < body.cols - 1; c++) {
            const a = r * body.cols + c;
            const b = a + 1;
            const d = a + body.cols;
            const e = d + 1;
            indices.push(a, d, b, b, d, e);
        }
    }
    geo.setIndex(indices);
    geo.computeVertexNormals();
    const mat = new THREE.MeshStandardMaterial({
        color: opts.color ?? 0xdc2626,
        roughness: opts.roughness ?? 0.85,
        metalness: 0.0,
        side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(geo, mat);
    return {
        mesh,
        body,
        step(dt, windX = 0.6, windY = -9.81, windZ = 1.4) {
            body.step(dt, windX, windY, windZ);
            geo.attributes.position.needsUpdate = true;
            geo.computeVertexNormals();
        },
        dispose() {
            geo.dispose();
            mat.dispose();
        },
    };
}

/**
 * #14 Tier-bounded soft-lit volumetric smoke & silver-lining scatter profile.
 */
export function createSoftLitSmokeProfile(tier = 'high') {
    if (tier === 'high') return { depthFadeMeters: 1.4, phaseG: 0.64, silverLining: 0.42, maxParticles: 512, softDepth: true };
    if (tier === 'medium') return { depthFadeMeters: 1.0, phaseG: 0.55, silverLining: 0.28, maxParticles: 256, softDepth: true };
    return { depthFadeMeters: 0.0, phaseG: 0.0, silverLining: 0.0, maxParticles: 96, softDepth: false };
}

/**
 * #15 Ambient biome particle presets (zero-alloc typed arrays, velocity-aligned streaks).
 */
export const BIOME_PARTICLE_PRESETS = Object.freeze({
    fireflies: Object.freeze({ color: [1.0, 0.92, 0.35], gravity: 0.0, drift: 0.65, speed: 0.55, streak: 0.0, glow: 1.0 }),
    embers: Object.freeze({ color: [1.0, 0.42, 0.12], gravity: 1.6, drift: 1.1, speed: 1.8, streak: 0.18, glow: 1.0 }),
    petals: Object.freeze({ color: [1.0, 0.72, 0.80], gravity: -0.55, drift: 0.95, speed: 0.85, streak: 0.04, glow: 0.15 }),
    snow: Object.freeze({ color: [0.92, 0.96, 1.0], gravity: -0.95, drift: 0.7, speed: 0.9, streak: 0.05, glow: 0.1 }),
    sparks: Object.freeze({ color: [1.0, 0.82, 0.32], gravity: -6.8, drift: 0.4, speed: 4.5, streak: 0.35, glow: 1.0 }),
});

export function createBiomeParticlePool(presetName = 'fireflies', tier = 'high') {
    const preset = BIOME_PARTICLE_PRESETS[presetName] ?? BIOME_PARTICLE_PRESETS.fireflies;
    const count = tier === 'high' ? 256 : tier === 'medium' ? 128 : 48;
    const pos = new Float32Array(count * 3);
    const vel = new Float32Array(count * 3);
    const phase = new Float32Array(count);

    let s = 2463534242 >>> 0;
    const rnd = () => {
        s ^= s << 13; s ^= s >>> 17; s ^= s << 5;
        return (s >>> 0) / 4294967296;
    };
    for (let i = 0; i < count; i++) {
        pos[i * 3] = (rnd() - 0.5) * 40;
        pos[i * 3 + 1] = rnd() * 14;
        pos[i * 3 + 2] = (rnd() - 0.5) * 40;
        vel[i * 3] = (rnd() - 0.5) * preset.speed;
        vel[i * 3 + 1] = preset.gravity * (0.6 + rnd() * 0.6);
        vel[i * 3 + 2] = (rnd() - 0.5) * preset.speed;
        phase[i] = rnd() * Math.PI * 2;
    }
    return { presetName, preset, count, pos, vel, phase, time: 0 };
}

export function stepBiomeParticles(pool, dt = 1 / 60, bounds = { halfX: 20, height: 14, halfZ: 20 }) {
    pool.time += dt;
    const { pos, vel, phase, count, preset } = pool;
    const hx = bounds.halfX ?? 20;
    const hy = bounds.height ?? 14;
    const hz = bounds.halfZ ?? 20;
    for (let i = 0; i < count; i++) {
        const k = i * 3;
        const p = phase[i] + pool.time * 1.9;
        pos[k] += (vel[k] + Math.sin(p) * preset.drift) * dt;
        pos[k + 1] += (vel[k + 1] + Math.cos(p * 1.3) * preset.drift * 0.35) * dt;
        pos[k + 2] += (vel[k + 2] + Math.cos(p * 0.8) * preset.drift) * dt;

        // Wrap within simulation volume (zero allocations).
        if (pos[k] > hx) pos[k] -= hx * 2;
        else if (pos[k] < -hx) pos[k] += hx * 2;
        if (pos[k + 2] > hz) pos[k + 2] -= hz * 2;
        else if (pos[k + 2] < -hz) pos[k + 2] += hz * 2;
        if (pos[k + 1] > hy) pos[k + 1] -= hy;
        else if (pos[k + 1] < 0) pos[k + 1] += hy;
    }
    return pool.pos;
}
