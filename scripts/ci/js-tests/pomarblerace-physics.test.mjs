import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { register } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = path.resolve(import.meta.dirname, '..', '..', '..');
const hasToolsDeps =
  fs.existsSync(path.join(root, 'scripts', 'node_modules', 'three', 'build', 'three.module.js')) &&
  fs.existsSync(path.join(root, 'scripts', 'node_modules', '@dimforge', 'rapier3d-compat', 'dist', 'rapier.mjs'));

const skipReason = hasToolsDeps ? false : 'requires scripts/node_modules (npm ci --prefix scripts)';

let loadRapier, createWorld;
let computeRollingCoupling, computeBounceSpinImpulse, computeMarbleClackSpin;
let createFurrowTracker, FURROW_COLS, FURROW_ROWS;

if (hasToolsDeps) {
  const loaderUrl = pathToFileURL(path.join(root, 'scripts', 'pomarblerace', 'loader.mjs')).href;
  register(loaderUrl);

  ({ loadRapier, createWorld } = await import(
    pathToFileURL(path.join(root, 'src/PoMiniGames.Client/wwwroot/js/pomarblerace/sim/physics.js')).href
  ));
  ({
    computeRollingCoupling,
    computeBounceSpinImpulse,
    computeMarbleClackSpin,
  } = await import(
    pathToFileURL(path.join(root, 'src/PoMiniGames.Client/wwwroot/js/pomarblerace/sim/course.js')).href
  ));
  ({
    createFurrowTracker,
    FURROW_COLS,
    FURROW_ROWS,
  } = await import(
    pathToFileURL(path.join(root, 'src/PoMiniGames.Client/wwwroot/js/pomarblerace/rendering/terrainShaders.js')).href
  ));
}

test('Rapier combine rules preserve crisp glass-on-glass elasticity and dead soft-terrain bounce', { skip: skipReason }, async () => {
  await loadRapier();
  const { world, materials } = createWorld();
  try {
    const rMarble = world._matRestitution(materials.marble);
    const rMud = world._matRestitution(materials.mud);
    const rSand = world._matRestitution(materials.sand);
    const rCobble = world._matRestitution(materials.cobble);
    const rSurface = world._matRestitution(materials.surface);
    const rIce = world._matRestitution(materials.ice);

    assert.ok(rMarble >= 0.85, `expected glass-on-glass restitution >= 0.85, got ${rMarble}`);
    assert.ok(rMud <= 0.05, `expected mud restitution <= 0.05, got ${rMud}`);
    assert.ok(rSand <= 0.08, `expected sand restitution <= 0.08, got ${rSand}`);
    assert.ok(rCobble > rSand && rCobble < rMarble, `expected cobble (${rCobble}) between sand and marble`);
    assert.ok(rSurface >= 0.45 && rSurface <= 0.52, `expected asphalt/surface restitution ~0.48, got ${rSurface}`);
    assert.ok(rIce >= 0.42 && rIce <= 0.48, `expected ice restitution ~0.45, got ${rIce}`);
    assert.equal(materials.mud.restitutionCombine, 'min');
    assert.equal(materials.sand.restitutionCombine, 'min');
    assert.equal(materials.surface.restitutionCombine, 'min');
  } finally {
    world.free();
  }
});

test('computeRollingCoupling converges sliding velocity toward pure rolling faster on asphalt than ice', { skip: skipReason }, () => {
  // Moving +Z with zero spin on flat +Y floor
  const asphalt = computeRollingCoupling(0, 0, 20, 0, 0, 0, 0, 1, 0, 1.0, 14, 1 / 60);
  const ice = computeRollingCoupling(0, 0, 20, 0, 0, 0, 0, 1, 0, 1.0, 1.1, 1 / 60);

  assert.equal(asphalt.slipSpeed, 20);
  assert.ok(asphalt.dvz < 0, 'asphalt friction slows sliding forward speed');
  assert.ok(asphalt.dwx > 0, 'asphalt friction spins marble forward (+X axis for +Z motion)');
  assert.ok(Math.abs(asphalt.dvz) > Math.abs(ice.dvz) * 5, 'asphalt transfers spin far faster than ice');
  // Solid sphere invariant: dωx = -(5/2r) * dvz
  assert.ok(Math.abs(asphalt.dwx - (-2.5 * asphalt.dvz)) < 1e-6, 'solid-sphere momentum ratio holds');
});

test('computeBounceSpinImpulse couples topspin/backspin/sidespin and absorbs energy on mud/sand', { skip: skipReason }, () => {
  const flatTop = computeBounceSpinImpulse(0, 10, 10, 30, 0, 0, 0, 1, 0, 1.0, 25, 'asphalt', 1);
  const flatBack = computeBounceSpinImpulse(0, 10, 10, -30, 0, 0, 0, 1, 0, 1.0, 25, 'asphalt', 1);
  const sideSpin = computeBounceSpinImpulse(0, 10, 10, 0, 0, 25, 0, 1, 0, 1.0, 25, 'asphalt', 1);
  const mudLand = computeBounceSpinImpulse(0, 10, 10, 0, 0, 0, 0, 1, 0, 1.0, 25, 'mud', 1);
  const sandLand = computeBounceSpinImpulse(0, 10, 10, 0, 0, 0, 0, 1, 0, 1.0, 25, 'sand', 1);

  assert.ok(flatTop.dvz > 0, 'topspin kicks marble forward on bounce');
  assert.ok(flatBack.dvz < 0, 'backspin checks marble on bounce');
  assert.ok(Math.abs(sideSpin.dvx) > 0.5, 'sidespin deflects marble laterally on bounce');
  assert.ok(mudLand.dvy < flatTop.dvy, 'mud damps vertical bounce much harder than asphalt');
  assert.ok(mudLand.craterDepth > 0.2, 'mud landing stamps a physical crater');
  assert.ok(sandLand.craterDepth > 0.15, 'sand landing stamps a physical crater');
  assert.equal(flatTop.craterDepth, 0, 'hard asphalt does not crater');
});

test('computeMarbleClackSpin transfers tangential throw and angular spin conserving linear momentum', { skip: skipReason }, () => {
  const ma = 1.2;
  const mb = 0.8;
  // A moves +X with strong +Y spin hitting B along +Z normal
  const res = computeMarbleClackSpin(
    { x: 18, y: 0, z: 20 },
    { x: 0, y: 20, z: 0 },
    ma, 1.0,
    { x: 0, y: 0, z: 0 },
    { x: 0, y: 0, z: 0 },
    mb, 1.0,
    0, 0, 1, 20,
  );
  // Linear momentum conservation across the pair
  assert.ok(Math.abs(ma * res.dvax + mb * res.dvbx) < 1e-6, 'linear momentum conserved in X');
  assert.ok(Math.abs(ma * res.dvay + mb * res.dvby) < 1e-6, 'linear momentum conserved in Y');
  assert.ok(Math.abs(ma * res.dvaz + mb * res.dvbz) < 1e-6, 'linear momentum conserved in Z');
  assert.ok(res.dvbx > 0, 'stationary marble B receives forward tangential throw in +X');
  assert.ok(Math.abs(res.dwby) > 0.1, 'stationary marble B picks up spin from glancing clack');
});

test('createFurrowTracker writes 4-channel ruts, craters, ice scratches, wet trails, and lateral gradient', { skip: skipReason }, () => {
  const tr = createFurrowTracker(2800);
  assert.equal(FURROW_COLS, 128);
  assert.equal(FURROW_ROWS, 512);
  try {
    // 3-arg legacy call still works (online.js compatibility)
    tr.stamp(1400, 0.0, 0.8);
    assert.ok(tr.sample(1400, 0.0) > 0.1, 'rut depth recorded in R channel');
    // Offset sample slightly to left of rut should have positive gradient toward deeper right center
    const gradLeft = tr.sampleGradX(1400, -2 / FURROW_COLS);
    assert.ok(gradLeft > 0, `expected positive lateral slope toward deeper center, got ${gradLeft}`);

    // Crater stamps deep circular basin
    tr.stampCrater(700, 0.25, 2.5, 0.9, 'mud');
    assert.ok(tr.sample(700, 0.25) > 0.4, 'crater depression recorded');

    // Ice, wet, and mudTransfer write cleanly without corrupting center depth at fresh location
    tr.stamp(2100, -0.3, 0.9, { kind: 'ice' });
    tr.stamp(2200, 0.1, 0.9, { kind: 'wet' });
    tr.stamp(2300, 0.2, 0.9, { kind: 'mudTransfer' });
    assert.equal(tr.sample(2100, -0.3), 0, 'ice scratch does not carve sand rut depth');
    assert.equal(tr.sample(2200, 0.1), 0, 'wet trail does not carve sand rut depth');
    assert.equal(tr.sample(2300, 0.2), 0, 'mud transfer does not carve sand rut depth');

    if (tr.tex) {
      const data = tr.tex.image.data;
      const bAt = (s, lat, ch) => {
        const r = Math.max(0, Math.min(FURROW_ROWS - 1, Math.floor((s / 2800) * FURROW_ROWS)));
        const c = Math.max(0, Math.min(FURROW_COLS - 1, Math.floor(((lat + 1) * 0.5) * FURROW_COLS)));
        return data[(r * FURROW_COLS + c) * 4 + ch];
      };
      assert.ok(bAt(2100, -0.3, 2) > 0, 'ice scratch stored in B channel');
      assert.ok(bAt(2200, 0.1, 2) > 0, 'wet trail stored in B channel');
      assert.ok(bAt(2300, 0.2, 3) > 0, 'mud transfer stored in A channel');
    }

    tr.clear();
    assert.equal(tr.sample(1400, 0.0), 0, 'clear resets tracker');
  } finally {
    tr.dispose();
  }
});
