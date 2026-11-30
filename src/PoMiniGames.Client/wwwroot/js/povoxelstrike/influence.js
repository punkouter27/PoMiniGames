// influence.js — main-thread half of the enemy influence map.
//
// supportWorker.js (its own instance of it) turns a few numbers we post at ~5 Hz into two
// 128x128 float layers over the arena — THREAT (falling-debris shadows, the player's line of
// fire) and ATTRACTION (the player's flanks and nearby cover) — blurred and decayed, and
// posts them back as transferables. Enemies sample the result: sample() is O(1) (six array
// reads) so the per-frame cost does not grow with the horde.
//
// Everything degrades cleanly: with no Worker (or after it errors) `ready` stays false,
// sample() returns false, and enemies.js falls back to its plain steering behaviour.
//
// The structure solidity layer is rasterised here, a few hundred cells per frame in a
// rolling scan (structures only need to be asked, the worker does the maths on a copy), so
// a collapse shows up in the cover/line-of-fire picture within about a second.

import * as THREE from 'three-eco/webgpu';

export const INFLUENCE_N = 128;
const HALF = 90;
const CELL = HALF * 2 / INFLUENCE_N;
const POST_INTERVAL = 0.2;       // 5 Hz
const STALE_AFTER = 2;           // a lost reply frees the slot after this long
const SCAN_PER_FRAME = 200;      // solidity cells re-sampled per frame
const MAX_DEBRIS = 48;
const MAX_ENEMIES = 48;
const THREAT_WEIGHT = 1.6;       // score = attract - THREAT_WEIGHT * threat

const cellOf = (v) => Math.max(0, Math.min(INFLUENCE_N - 1, Math.floor((v + HALF) / CELL)));

export class InfluenceField {
  constructor(structures, terrain) {
    this.structures = structures;
    this.terrain = terrain;
    this.threat = new Float32Array(INFLUENCE_N * INFLUENCE_N);
    this.attract = new Float32Array(INFLUENCE_N * INFLUENCE_N);
    this.solid = new Uint8Array(INFLUENCE_N * INFLUENCE_N);
    this.ready = false;
    this.cursor = 0;
    this.clock = 0;
    this.pendingFor = -1;     // seconds the current job has been out, or -1 when idle
    this.replies = 0;
    this.worker = null;
    this._v3 = new THREE.Vector3();
    this._bounds = structures.map((s) => ({
      x: s.group.position.x, z: s.group.position.z,
      r2: (Math.hypot(s.dims[0], s.dims[2]) * 0.5 * s.scale + 2) ** 2,
    }));
    try {
      this.worker = new Worker(new URL('./supportWorker.js', import.meta.url), { type: 'module' });
      this.worker.onmessage = (e) => {
        const m = e.data;
        if (m.kind !== 'influence') return;
        this.threat = m.threat; this.attract = m.attract;
        this.ready = true; this.pendingFor = -1; this.replies++;
      };
      this.worker.onerror = (err) => {
        console.warn('[povoxelstrike/influence] worker failed; enemies fall back to plain steering:', err);
        this._drop();
      };
    } catch (err) {
      console.warn('[povoxelstrike/influence] worker unavailable; enemies use plain steering:', err);
      this._drop();
    }
  }

  _drop() {
    this.ready = false;
    this.worker?.terminate?.();
    this.worker = null;
  }

  /**
   * Per frame. `ctx`: { player {x,z}, aim {x,z}|null, debris (the Debris pieces array),
   * enemies (EnemyManager.enemies) }.
   */
  update(dt, ctx) {
    if (!this.worker) return;
    this._scanSolidity();
    this.clock += dt;
    if (this.pendingFor >= 0) {
      this.pendingFor += dt;
      if (this.pendingFor > STALE_AFTER) this.pendingFor = -1;
    }
    if (this.clock < POST_INTERVAL || this.pendingFor >= 0) return;
    this.clock = 0;

    const debris = new Float32Array(MAX_DEBRIS * 3);
    let n = 0;
    for (const p of ctx.debris) {
      if (p.frozen || p.body.velocity.y > -3 || p.body.position.y < 2) continue;
      debris[n * 3] = p.body.position.x; debris[n * 3 + 1] = p.body.position.z;
      debris[n * 3 + 2] = -p.body.velocity.y;
      if (++n >= MAX_DEBRIS) break;
    }
    const enemies = new Float32Array(Math.min(ctx.enemies.length, MAX_ENEMIES) * 2);
    for (let i = 0; i < enemies.length / 2; i++) {
      enemies[i * 2] = ctx.enemies[i].mesh.position.x; enemies[i * 2 + 1] = ctx.enemies[i].mesh.position.z;
    }
    const solid = this.solid.slice();
    this.pendingFor = 0;
    this.worker.postMessage({
      kind: 'influence',
      solid,
      player: { x: ctx.player.x, z: ctx.player.z, ax: ctx.aim?.x ?? 0, az: ctx.aim?.z ?? 0 },
      debris: debris.subarray(0, n * 3).slice(),
      enemies,
    }, [solid.buffer, enemies.buffer]);
  }

  _scanSolidity() {
    const total = INFLUENCE_N * INFLUENCE_N;
    for (let k = 0; k < SCAN_PER_FRAME; k++) {
      const i = this.cursor;
      this.cursor = (this.cursor + 1) % total;
      const x = (i % INFLUENCE_N + 0.5) * CELL - HALF, z = ((i / INFLUENCE_N) | 0) * CELL + CELL / 2 - HALF;
      let hit = 0;
      for (let s = 0; s < this._bounds.length; s++) {
        const b = this._bounds[s];
        const dx = x - b.x, dz = z - b.z;
        if (dx * dx + dz * dz > b.r2) continue;
        if (this._solidAt(this.structures[s], x, z)) { hit = 1; break; }
      }
      this.solid[i] = hit;
    }
  }

  _solidAt(structure, x, z) {
    // solidAtWorld clones its argument, so one scratch vector is safe to reuse.
    return structure.solidAtWorld(this._v3.set(x, this.terrain.heightAt(x, z) + 1.2, z));
  }

  /**
   * O(1) read at world (x, z). Fills out { threat, attract, gx, gz } where (gx, gz) is the
   * gradient of (attract - THREAT_WEIGHT * threat) per cell: it points toward where an
   * enemy would rather be. Returns false when the field is not available.
   */
  sample(x, z, out) {
    if (!this.ready) return false;
    const cx = cellOf(x), cz = cellOf(z), n = INFLUENCE_N;
    const i = cx + cz * n, t = this.threat, a = this.attract;
    const xl = cx > 0 ? i - 1 : i, xr = cx < n - 1 ? i + 1 : i;
    const zl = cz > 0 ? i - n : i, zr = cz < n - 1 ? i + n : i;
    out.threat = t[i]; out.attract = a[i];
    out.gx = ((a[xr] - THREAT_WEIGHT * t[xr]) - (a[xl] - THREAT_WEIGHT * t[xl])) * 0.5;
    out.gz = ((a[zr] - THREAT_WEIGHT * t[zr]) - (a[zl] - THREAT_WEIGHT * t[zl])) * 0.5;
    return true;
  }

  /** Is the cell at (x, z) a structure cell (as of the last scan)? */
  isSolid(x, z) { return this.solid[cellOf(x) + cellOf(z) * INFLUENCE_N] === 1; }

  dispose() { this._drop(); }
}
