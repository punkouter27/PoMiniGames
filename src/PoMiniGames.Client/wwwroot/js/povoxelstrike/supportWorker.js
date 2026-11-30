// supportWorker.js — the structural solve, off the main thread.
//
// Solving a carve is O(cells) and was measured at 24 ms on the castle and 127 ms on the
// largest imported piece. That ran inside the click handler, so every shot at a big wall
// dropped frames — the worst stutter in the game, and entirely CPU, not GPU.
//
// This module is deliberately dependency-free (no three, no cannon, no imports at all) so
// it can be loaded as a plain module worker. It receives a SNAPSHOT of a structure's cells
// and returns the indices that fail; the main thread owns the grid and applies the result.
//
// Applying a result computed from a slightly older snapshot is safe, and that is what
// makes the asynchrony sound rather than merely convenient: support only ever comes from
// material, so removing voxels can never ADD support. If a voxel was unsupported in the
// older, more-solid grid it is still unsupported now. A stale result can therefore only
// ever be incomplete, never wrong — and the next carve's solve catches the remainder.
//
// The same argument covers the damage field the main thread now ships with each job:
// damage only lowers strength, so a stale snapshot of it can only fail a voxel slightly
// early — never let a doomed one stand.

self.onmessage = (e) => {
  const job = e.data;
  // The influence field (influence.js) runs its own instance of this worker, so its jobs
  // never queue behind a structural solve.
  if (job.kind === 'influence') {
    const { threat, attract } = influence(job);
    self.postMessage({ kind: 'influence', threat, attract }, [threat.buffer, attract.buffer]);
    return;
  }
  const { failing, stressedIdx, stressedRatio } = solve(job);
  // Everything is transferred, not copied: a tower coming down is tens of thousands of
  // indices and this runs on every shot.
  self.postMessage(
    { id: job.id, generation: job.generation, failing, stressedIdx, stressedRatio },
    [failing.buffer, stressedIdx.buffer, stressedRatio.buffer]);
};

// Stress below this fraction of a voxel's strength is not worth shipping back: the tint
// it would produce is invisible and the main thread would pay to store it. Load ratios
// run from 0 (a grounded column, pure compression) to just under 1 (about to fail).
const STRESS_ONSET = 0.35;

function solve({ dims, cells, grounded, stepCost, crushStress, voxelWeight, scale, resolution, damage }) {
  const [nx, ny, nz] = dims;
  const layer = nx * ny;
  const support = new Int16Array(cells.length).fill(-1);
  const hurt = damage && damage.length === cells.length ? damage : null;

  // ── Tension / bending: trace a load path up from the grounded columns ──
  const buckets = [];
  for (let i = 0; i <= resolution; i++) buckets.push([]);
  for (let z = 0; z < nz; z++) {
    for (let x = 0; x < nx; x++) {
      const i = x + z * layer; // y = 0
      if (cells[i] !== 0 && grounded[x + z * nx] === 1) {
        support[i] = resolution;
        buckets[resolution].push(i);
      }
    }
  }

  const relax = (x, y, z, s, bend) => {
    if (x < 0 || y < 0 || z < 0 || x >= nx || y >= ny || z >= nz) return;
    const i = x + y * nx + z * layer;
    const v = cells[i];
    if (v === 0) return;
    const next = bend ? s - stepCost[v] : s;
    if (next <= 0 || support[i] >= next) return;
    support[i] = next;
    buckets[next].push(i);
  };

  for (let s = resolution; s > 0; s--) {
    const bucket = buckets[s];
    for (let b = 0; b < bucket.length; b++) {
      const i = bucket[b];
      if (support[i] !== s) continue;
      const x = i % nx, y = ((i / nx) | 0) % ny, z = (i / layer) | 0;
      relax(x, y + 1, z, s, false);   // straight up is pure compression: free
      relax(x + 1, y, z, s, true);
      relax(x - 1, y, z, s, true);
      relax(x, y, z + 1, s, true);
      relax(x, y, z - 1, s, true);
      relax(x, y - 1, z, s, true);    // hanging below
    }
    bucket.length = 0;
  }

  // Stress field, fraction of strength. Seeded from the bending budget each surviving
  // voxel spent to reach the ground — the mid-span of a loaded slab runs hottest, which
  // is exactly the distribution a real beam shows — then maxed with the compression
  // ratio from the pass below.
  const ratio = new Float32Array(cells.length);
  const failing = [];
  for (let i = 0; i < cells.length; i++) {
    if (cells[i] === 0) continue;
    if (support[i] <= 0) { failing.push(i); continue; }
    const r = 1 - support[i] / resolution;
    if (r > STRESS_ONSET) ratio[i] = r;
  }

  // ── Compression: accumulate weight downward through what survived ──────
  const area = scale * scale;
  const load = new Float32Array(cells.length);
  for (let y = ny - 1; y >= 0; y--) {
    for (let z = 0; z < nz; z++) {
      const rowBase = y * nx + z * layer;
      for (let x = 0; x < nx; x++) {
        const i = rowBase + x;
        const v = cells[i];
        if (v === 0 || support[i] <= 0) continue;
        const carried = load[i] + voxelWeight[v];
        // Impact damage lowers the strength this voxel still has. The 85 % floor keeps
        // the spiral bounded: a chewed-up column gets weak, never dimensionless.
        const eff = crushStress[v] * (1 - (hurt ? Math.min(0.85, hurt[i]) : 0));
        const stress = carried / area / eff;
        if (stress > 1) { failing.push(i); continue; }
        if (stress > ratio[i]) ratio[i] = stress;
        if (y === 0) continue;
        const below = i - nx;
        if (cells[below] !== 0) { load[below] += carried; continue; }
        let n = 0;
        const cand = [];
        if (x > 0 && cells[below - 1] !== 0) { cand.push(below - 1); n++; }
        if (x < nx - 1 && cells[below + 1] !== 0) { cand.push(below + 1); n++; }
        if (z > 0 && cells[below - layer] !== 0) { cand.push(below - layer); n++; }
        if (z < nz - 1 && cells[below + layer] !== 0) { cand.push(below + layer); n++; }
        if (n === 0) continue; // hanging; the tension pass already judged it
        const share = carried / n;
        for (let k = 0; k < n; k++) load[cand[k]] += share;
      }
    }
  }

  // Compact the stress field to just the visibly-loaded voxels. On the castle this is
  // thousands of entries, not millions — shipping the dense field would transfer 9 MB
  // per shot for values the mesher would never read.
  let n = 0;
  for (let i = 0; i < cells.length; i++) if (ratio[i] > STRESS_ONSET) n++;
  const stressedIdx = new Int32Array(n);
  const stressedRatio = new Float32Array(n);
  n = 0;
  for (let i = 0; i < cells.length; i++) {
    if (ratio[i] > STRESS_ONSET) { stressedIdx[n] = i; stressedRatio[n] = ratio[i]; n++; }
  }

  return { failing: Int32Array.from(failing), stressedIdx, stressedRatio };
}

// ── Influence maps (influence.js) ──────────────────────────────────────────
//
// A coarse IN_N x IN_N grid over the arena, two layers: THREAT (where being is a bad idea:
// falling-debris impact zones and the player's line-of-fire cone, cut short by the first
// solid it meets) and ATTRACTION (where an enemy wants to be: the player's flanks and the
// cover beside them). Each tick the new splats are max-merged over the decayed previous
// field and blurred, so the maps move smoothly at the 5 Hz the main thread feeds us.
const IN_N = 128;
const IN_HALF = 90;
const IN_CELL = IN_HALF * 2 / IN_N;
const IN_DECAY = 0.65;
let prevThreat = null;
let prevAttract = null;

function inCell(v) { return Math.max(0, Math.min(IN_N - 1, Math.floor((v + IN_HALF) / IN_CELL))); }

/** Tent splat, max-merged: amplitude `amp` at (x,z) falling to 0 at radius `r` metres. */
function splat(arr, x, z, r, amp) {
  const x0 = inCell(x - r), x1 = inCell(x + r), z0 = inCell(z - r), z1 = inCell(z + r);
  for (let cz = z0; cz <= z1; cz++) {
    const dz = (cz + 0.5) * IN_CELL - IN_HALF - z;
    for (let cx = x0; cx <= x1; cx++) {
      const dx = (cx + 0.5) * IN_CELL - IN_HALF - x;
      const d = Math.sqrt(dx * dx + dz * dz);
      if (d >= r) continue;
      const v = amp * (1 - d / r);
      const i = cx + cz * IN_N;
      if (v > arr[i]) arr[i] = v;
    }
  }
}

/** 3x3 box blur, separable, in place (scratch is one row/column). */
function blur(arr) {
  const line = new Float32Array(IN_N);
  for (let z = 0; z < IN_N; z++) {
    const o = z * IN_N;
    for (let x = 0; x < IN_N; x++) {
      line[x] = (arr[o + Math.max(0, x - 1)] + arr[o + x] + arr[o + Math.min(IN_N - 1, x + 1)]) / 3;
    }
    for (let x = 0; x < IN_N; x++) arr[o + x] = line[x];
  }
  for (let x = 0; x < IN_N; x++) {
    for (let z = 0; z < IN_N; z++) {
      line[z] = (arr[Math.max(0, z - 1) * IN_N + x] + arr[z * IN_N + x] + arr[Math.min(IN_N - 1, z + 1) * IN_N + x]) / 3;
    }
    for (let z = 0; z < IN_N; z++) arr[z * IN_N + x] = line[z];
  }
}

function influence({ solid, player, debris, enemies }) {
  const threat = new Float32Array(IN_N * IN_N);
  const attract = new Float32Array(IN_N * IN_N);
  if (!prevThreat) { prevThreat = new Float32Array(IN_N * IN_N); prevAttract = new Float32Array(IN_N * IN_N); }

  // Debris still falling fast: its ground shadow is where it will land.
  for (let i = 0; i + 2 < debris.length; i += 3) {
    splat(threat, debris[i], debris[i + 1], 5, Math.min(1, debris[i + 2] / 14));
  }

  const { x: px, z: pz, ax, az } = player;
  const aimLen = Math.hypot(ax, az);
  const hasAim = aimLen > 0.1;
  if (hasAim) {
    // Line-of-fire cone: widens with distance, ends at the first solid cell.
    const dx = ax / aimLen, dz = az / aimLen;
    for (let d = 2; d < 60; d += IN_CELL) {
      const cx = px + dx * d, cz = pz + dz * d;
      if (Math.abs(cx) > IN_HALF || Math.abs(cz) > IN_HALF) break;
      if (solid[inCell(cx) + inCell(cz) * IN_N]) break;
      const hw = 1 + d * 0.2, amp = 0.7 * (1 - d / 75);
      for (let w = -hw; w <= hw; w += IN_CELL) {
        const i = inCell(cx - dz * w) + inCell(cz + dx * w) * IN_N;
        const v = amp * (1 - 0.5 * Math.abs(w) / hw);
        if (v > threat[i]) threat[i] = v;
      }
    }
    // Flanks: either side of the aim line, a little behind the player.
    for (const s of [-1, 1]) splat(attract, px - dz * s * 8 - dx * 2, pz + dx * s * 8 - dz * 2, 7, 1);
  }
  splat(attract, px, pz, 26, 0.35); // a weak pull inward so the swarm still converges

  // Cover: open cells that touch a solid, near the player and out of the line of fire.
  const c0x = inCell(px - 18), c1x = inCell(px + 18), c0z = inCell(pz - 18), c1z = inCell(pz + 18);
  for (let cz = Math.max(1, c0z); cz <= Math.min(IN_N - 2, c1z); cz++) {
    for (let cx = Math.max(1, c0x); cx <= Math.min(IN_N - 2, c1x); cx++) {
      const i = cx + cz * IN_N;
      if (solid[i] || threat[i] > 0.3) continue;
      if (solid[i - 1] || solid[i + 1] || solid[i - IN_N] || solid[i + IN_N]) attract[i] += 0.35;
    }
  }
  // Crowding: do not all want the same cell.
  for (let i = 0; i + 1 < enemies.length; i += 2) {
    const cx = inCell(enemies[i]), cz = inCell(enemies[i + 1]);
    for (let dz = -2; dz <= 2; dz++) {
      for (let dx = -2; dx <= 2; dx++) {
        const x = cx + dx, z = cz + dz;
        if (x >= 0 && z >= 0 && x < IN_N && z < IN_N) attract[x + z * IN_N] -= 0.06;
      }
    }
  }

  for (let i = 0; i < threat.length; i++) {
    const t = Math.max(threat[i], prevThreat[i] * IN_DECAY);
    const a = Math.max(0, attract[i]) + prevAttract[i] * IN_DECAY * 0.5;
    threat[i] = Math.min(1, t);
    attract[i] = solid[i] ? 0 : Math.min(1.5, a);
  }
  blur(threat); blur(attract);
  prevThreat.set(threat); prevAttract.set(attract);
  return { threat, attract };
}
