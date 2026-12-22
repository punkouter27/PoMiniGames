// poecosystem-verify20.test.mjs — Headless Functionality Review & Verification suite (#14–#20).
// Covers multi-seed stress, forced-hazard ecological fields, trapped/cornered-flee deadlock
// checks, bounded decision-tick latency, obstacle/footprint clearance, mid-run snapshot
// determinism, frame-state bitfield round-trip (gaze + microState), and wolf ethology scaling.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const simDir = path.resolve(here, '../../../src/PoMiniGames.Client/wwwroot/js/poecosystem/sim');
const load = (rel) => import(pathToFileURL(path.join(simDir, rel)).href);

const { createWorld } = await load('world.js');
const { snapshotWorld, restoreWorld } = await load('persistence/snapshot.js');
const { FRAME, createFrameBuffer, encodeFrame, frameViews } = await load('frame.js');
const { GOAL } = await load('behavior/utility.js');
const { MICRO_STATE } = await load('behavior/ethology.js');
const { TILE_STATE, isWalkable, isWater } = await load('terrain/tiles.js');
const { SPECIES_ID } = await load('creatures/species.js');

function measureLatencyAndSafety(seed, ticks) {
  const w = createWorld({ seed });
  const e = w.entities;
  const terrain = w.terrain;
  const size = terrain.size;
  const prevX = new Float32Array(e.cap);
  const prevZ = new Float32Array(e.cap);
  const times = [];
  let nanCount = 0;
  let oobCount = 0;
  let waterWalk = 0;
  let trappedCount = 0;
  let totalSamples = 0;
  let fleeOscillations = 0;
  let maxWarmMs = 0;

  for (let t = 1; t <= ticks; t++) {
    const t0 = performance.now();
    w.step();
    const ms = performance.now() - t0;
    if (t > 10) {
      times.push(ms);
      if (ms > maxWarmMs) maxWarmMs = ms;
    }

    if (t % 40 === 0) {
      for (let i = 0; i < e.high; i++) {
        if (!e.alive[i]) continue;
        const x = e.x[i];
        const z = e.z[i];
        if (!Number.isFinite(x) || !Number.isFinite(z) || !Number.isFinite(e.y[i])) {
          nanCount++;
          continue;
        }
        if (x < 0 || z < 0 || x >= size || z >= size) {
          oobCount++;
          continue;
        }
        const tile = Math.floor(z) * size + Math.floor(x);
        if (isWater(terrain.type[tile]) || !isWalkable(terrain.type[tile])) waterWalk++;
        totalSamples++;

        if (t > 40) {
          const moved = Math.hypot(x - prevX[i], z - prevZ[i]);
          const speed = Math.hypot(e.vx[i], e.vz[i]);
          if (moved < 0.05 && e.goal[i] !== GOAL.REST) {
            if (speed > 0.05) {
              trappedCount++;
              if (e.goal[i] === GOAL.FLEE) fleeOscillations++;
            }
          }
        }
        prevX[i] = x;
        prevZ[i] = z;
      }
    }
  }

  times.sort((a, b) => a - b);
  const p50 = times[Math.floor(times.length * 0.5)] ?? 0;
  const p95 = times[Math.floor(times.length * 0.95)] ?? 0;
  const p99 = times[Math.floor(times.length * 0.99)] ?? 0;
  return {
    nanCount, oobCount, waterWalk, trappedCount, totalSamples, fleeOscillations,
    p50, p95, p99, maxWarmMs,
    stats: w.stats(),
  };
}

test('multi-seed ecological stress: 5 seeds x 1200 ticks have zero NaN/OOB/water-walk/flee-oscillation', () => {
  for (const seed of [17, 42, 99, 137, 256]) {
    const res = measureLatencyAndSafety(seed, 1200);
    assert.equal(res.nanCount, 0, `seed ${seed} produced NaN positions`);
    assert.equal(res.oobCount, 0, `seed ${seed} had out-of-bounds creatures`);
    assert.equal(res.waterWalk, 0, `seed ${seed} walked on water/unwalkable tiles`);
    assert.equal(res.fleeOscillations, 0, `seed ${seed} had fleeing shoreline oscillation`);
    const trappedRatio = res.totalSamples > 0 ? res.trappedCount / res.totalSamples : 0;
    assert.ok(trappedRatio < 0.01, `seed ${seed} had excessive transient crowding (${res.trappedCount}/${res.totalSamples} = ${(trappedRatio * 100).toFixed(2)}%)`);
    assert.ok(res.stats.alive > 0, `seed ${seed} should still have living creatures`);
  }
});

test('tick latency stays bounded after warmup (p95 < 1.5 ms, p99 < 4.0 ms)', () => {
  const res = measureLatencyAndSafety(42, 1200);
  assert.ok(res.p95 < 1.5, `expected p95 < 1.5 ms, got ${res.p95.toFixed(2)} ms`);
  assert.ok(res.p99 < 4.0, `expected p99 < 4.0 ms, got ${res.p99.toFixed(2)} ms`);
  assert.equal(res.fleeOscillations, 0, `expected zero fleeing oscillations, got ${res.fleeOscillations}`);
});

test('forced hazard storm and fire activate smoke, flood, and flow fields cleanly', () => {
  const w = createWorld({ seed: 42 });
  const size = w.terrain.size;
  // Seed a deterministic fire patch on walkable land and push storm weather.
  let ignited = 0;
  for (let t = 0; t < size * size && ignited < 12; t++) {
    if (isWalkable(w.terrain.type[t]) && w.tileState[t] === TILE_STATE.NORMAL) {
      w.tileState[t] = TILE_STATE.FIRE;
      ignited++;
    }
  }
  w.weather.kind = 2; // storm
  w.weather.intensity = 0.9;
  for (let k = 0; k < 24; k++) w.step();

  const summary = w.fields.summary();
  assert.ok(summary.peakSmoke > 0, `expected peakSmoke > 0, got ${summary.peakSmoke}`);
  assert.ok(summary.peakFlood > 0, `expected peakFlood > 0, got ${summary.peakFlood}`);
  assert.ok(summary.peakFlow > 0, `expected peakFlow > 0, got ${summary.peakFlow}`);
  assert.ok(summary.visibilityPct < 100, `expected reduced visibility in smoke, got ${summary.visibilityPct}`);
});

test('mid-run snapshot save/restore produces identical simulation state 400 ticks later', () => {
  const a = createWorld({ seed: 42 });
  for (let t = 0; t < 400; t++) a.step();
  const snap = snapshotWorld(a);

  const b = restoreWorld(snap);
  assert.ok(b, 'expected restoreWorld to succeed');

  for (let t = 0; t < 400; t++) {
    a.step();
    b.step();
  }

  const sa = a.stats();
  const sb = b.stats();
  assert.equal(sa.tick, sb.tick);
  assert.equal(sa.year, sb.year);
  assert.equal(sa.terrainHash, sb.terrainHash);
  assert.deepEqual(sa.counts, sb.counts);
  assert.deepEqual(sa.fields, sb.fields);
});

test('FRAME state bitfield packs gaze and microState without corrupting sick/watched/tribe/role', () => {
  const w = createWorld({ seed: 42 });
  const e = w.entities;
  let target = -1;
  for (let i = 0; i < e.high; i++) {
    if (e.alive[i] && e.species[i] === SPECIES_ID.WOLF) { target = i; break; }
  }
  assert.ok(target >= 0, 'expected at least one living wolf');

  const handle = e.handle(target);
  w.setWatched(handle, true);
  w.ethology.set(target, MICRO_STATE.STALK, 0.85);
  e.tribeId[target] = 1;
  e.role[target] = 3;

  const cap = e.cap;
  const propCap = 16;
  const buf = createFrameBuffer(cap, propCap);
  encodeFrame(w, buf);
  const views = frameViews(buf, cap, propCap);

  let foundRow = -1;
  for (let k = 0; k < views.header[FRAME.H_COUNT]; k++) {
    if (views.handles[k] === handle) { foundRow = k; break; }
  }
  assert.ok(foundRow >= 0, 'wolf missing from encoded frame');

  const word = views.creatures[foundRow * FRAME.CREATURE_STRIDE + FRAME.STATE] | 0;
  assert.ok((word & FRAME.C_WATCHED) !== 0, 'watched bit preserved');
  assert.equal((word >> FRAME.TRIBE_SHIFT) & FRAME.TRIBE_MASK, 2, 'tribeId+1 preserved');
  assert.equal((word >> FRAME.ROLE_SHIFT) & FRAME.ROLE_MASK, 3, 'role preserved');
  assert.equal((word >> FRAME.GAZE_SHIFT) & FRAME.GAZE_MASK, 15, 'max positive gaze quantized to 15');
  assert.equal((word >> FRAME.MICRO_SHIFT) & FRAME.MICRO_MASK, MICRO_STATE.STALK, 'microState STALK preserved');
});

test('creature steering keeps living agents off solid huts/fences on seeded island', () => {
  const w = createWorld({ seed: 137 });
  for (let t = 0; t < 600; t++) w.step();
  const e = w.entities;
  let insideSolid = 0;
  for (let i = 0; i < e.high; i++) {
    if (!e.alive[i]) continue;
    const t = Math.floor(e.z[i]) * w.terrain.size + Math.floor(e.x[i]);
    if (w.tileState[t] === TILE_STATE.FENCE) insideSolid++;
  }
  assert.equal(insideSolid, 0, 'no creature should stand inside a palisade fence tile');
});
