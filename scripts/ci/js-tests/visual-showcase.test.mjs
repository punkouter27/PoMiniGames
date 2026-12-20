import test from 'node:test';
import assert from 'node:assert/strict';

import {
    VOLUMETRIC_SHAFT_TIERS,
    CAR_PAINT_PRESETS,
    FILMIC_PALETTES,
    computeRayleighMieSky,
    computeContactShadow,
    computeWaterAbsorption,
} from '../../../src/PoMiniGames.Client/wwwroot/js/platform/3d/tslEffects.js';
import {
    VISUAL_UPGRADES,
    syncDynamicPointLights,
    createSoftLitSmokeProfile,
    BIOME_PARTICLE_PRESETS,
    createBiomeParticlePool,
    stepBiomeParticles,
} from '../../../src/PoMiniGames.Client/wwwroot/js/platform/3d/visualShowcase.js';
import { ClusteredLightGrid } from '../../../src/PoMiniGames.Client/wwwroot/js/platform/3d/clusteredLights.js';
import { greedyMesh } from '../../../src/PoMiniGames.Client/wwwroot/js/povoxelstrike/greedymesh.js';

test('VISUAL_UPGRADES covers all 20 distinct graphical upgrades', () => {
    assert.equal(VISUAL_UPGRADES.length, 20);
    const ids = new Set(VISUAL_UPGRADES.map((u) => u.id));
    assert.equal(ids.size, 20);
    for (let i = 1; i <= 20; i++) assert.ok(ids.has(i));
});

test('tslEffects pure-math: Rayleigh/Mie sky, contact shadows, water absorption, palettes & car paints', () => {
    const noon = computeRayleighMieSky(1.2, 0.0, 0.9);
    const golden = computeRayleighMieSky(0.14, 0.95, 0.05);
    assert.ok(golden.r > golden.b); // golden-hour horizon warms toward red/amber
    assert.ok(noon.b > noon.r);     // noon zenith stays blue
    assert.ok(golden.sunGlow > noon.sunGlow);

    const grounded = computeContactShadow(0.0, 0.65, 0.65);
    const airborne = computeContactShadow(5.0, 0.65, 0.65);
    assert.ok(grounded < 0.4);
    assert.ok(airborne > 0.99);

    const shallow = computeWaterAbsorption(0.2);
    const deep = computeWaterAbsorption(8.0);
    assert.ok(shallow.g > deep.g);
    assert.ok(deep.b > deep.r); // Beer-Lambert removes red first
    assert.ok(deep.alpha > shallow.alpha);

    assert.equal(Object.keys(FILMIC_PALETTES).length, 8);
    assert.equal(Object.keys(CAR_PAINT_PRESETS).length, 6);
    assert.equal(VOLUMETRIC_SHAFT_TIERS.low.steps, 0);
});

test('visualShowcase: clustered light sync, soft smoke profile & all 5 biome particle presets', () => {
    const grid = new ClusteredLightGrid({ tier: 'high', maxLights: 64 });
    const res = syncDynamicPointLights(grid, [
        { x: 0, y: 1, z: -5, radius: 10, r: 1, g: 0.4, b: 0.1, intensity: 2.0 },
        { x: 2, y: 1, z: -5, radius: 8, r: 0.2, g: 0.6, b: 1.0, intensity: 1.5 },
        { x: 0, y: 0, z: 0, intensity: 0 }, // skipped
    ]);
    assert.equal(res.lights, 2);
    assert.ok(res.totalAssignments > 0);

    const highSmoke = createSoftLitSmokeProfile('high');
    const lowSmoke = createSoftLitSmokeProfile('low');
    assert.equal(highSmoke.softDepth, true);
    assert.equal(lowSmoke.softDepth, false);

    assert.deepEqual(Object.keys(BIOME_PARTICLE_PRESETS), ['fireflies', 'embers', 'petals', 'snow', 'sparks']);
    for (const name of Object.keys(BIOME_PARTICLE_PRESETS)) {
        const pool = createBiomeParticlePool(name, 'medium');
        const beforeX = pool.pos[0];
        stepBiomeParticles(pool, 0.1);
        assert.equal(pool.count, 128);
        assert.ok(Number.isFinite(pool.pos[0]) && pool.pos[0] !== beforeX);
    }
});

test('Item #3 Voxel Ambient Occlusion darkens concave inner corners relative to open corners', () => {
    // 4x4x4 L-shaped wall + floor: floor voxel (1,0,1) has solid walls behind it along x=0 and z=0.
    // Corner at (1,1,1) is concave (adjacent to x=0,y=1 and z=0,y=1); corner at (2,1,2) is open.
    const solid = new Set([
        '1,0,1',
        '0,1,1', '1,1,0', '0,1,0',
    ]);
    const get = (x, y, z) => (solid.has(`${x},${y},${z}`) ? 1 : 0);
    const palette = new Uint8Array([200, 200, 200, 255]);
    const mesh = greedyMesh({ get, min: [0, 0, 0], max: [3, 3, 3], palette, step: 1 });
    assert.ok(mesh && mesh.positions.length > 0);

    // Find top-face (+Y) vertices of voxel (1,0,1) at y === 1.
    let innerLum = null;
    let outerLum = null;
    for (let i = 0; i < mesh.positions.length; i += 3) {
        const x = mesh.positions[i], y = mesh.positions[i + 1], z = mesh.positions[i + 2];
        const ny = mesh.normals[i + 1];
        if (ny !== 1 || y !== 1) continue;
        if (x === 1 && z === 1) innerLum = mesh.colors[i];
        if (x === 2 && z === 2) outerLum = mesh.colors[i];
    }
    assert.ok(innerLum !== null && outerLum !== null, 'Expected both inner and outer top-face corners');
    assert.ok(innerLum < outerLum, `Expected concave inner corner (${innerLum}) < open outer corner (${outerLum})`);
});
