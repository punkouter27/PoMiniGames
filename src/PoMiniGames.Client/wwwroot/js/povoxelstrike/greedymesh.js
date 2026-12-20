// greedymesh.js — voxel grid → merged triangle mesh.
//
// Structures used to emit one quad per exposed voxel face. At 0.25 m voxels that put
// ~2.3 M of the scene's ~3.3 M triangles into the fortress walls, almost all of them
// coplanar neighbours of an identical quad. The terrain has merged its faces since it was
// written; the buildings never did.
//
// Six sweeps, one per face direction. For each slice perpendicular to that direction, an
// exposed-face mask is built over the two in-plane axes and then merged into the largest
// rectangles of equal colour. A flat wall face 100 voxels across collapses from 10 000
// quads to one.
//
// `step` is the LOD control. At step = 1 the mesh is exact. Above that, the grid is
// sampled in step³ blocks (a block is solid if ANY voxel in it is) and the quads are
// step voxels wide, which is what distant chunks draw. Collision never uses this — the
// colliders are built from the real grid by voxelboxes.js — so LOD changes the picture
// and nothing else.

import { VoxelGreedyMesher } from '../platform/3d/voxelGreedyMesher.js';

/** Uses the shared bitmask greedy mesher to detect floating unsupported voxel islands after a blast. */
export function analyzeChunkCollapse(dims, cells) {
  const [sx, sy, sz] = dims;
  const mesher = new VoxelGreedyMesher(sx, sy, sz);
  for (let y = 0; y < sy; y++) {
    for (let z = 0; z < sz; z++) {
      for (let x = 0; x < sx; x++) {
        const mat = cells[x + y * sx + z * sx * sy];
        if (mat) mesher.set(x, y, z, mat);
      }
    }
  }
  return {
    islands: mesher.findUnsupportedIslands(),
    meshStats: mesher.buildMesh(),
  };
}

// Face directions. `corners` lists the four (a, b) pairs in the two in-plane axes, in the
// winding order that leaves the face front-facing outward; the sweep axis is implied by
// the normal. Order matches the per-voxel FACES table this replaces, so nothing flips.
const DIRECTIONS = [
  { // +X : plane at x+1, in-plane (y, z)
    normal: [1, 0, 0], axis: 0, plus: 1,
    corner: (s, a0, a1, b0, b1) => [
      [s + 1, a0, b0], [s + 1, a1, b0], [s + 1, a1, b1], [s + 1, a0, b1]],
  },
  { // -X : plane at x
    normal: [-1, 0, 0], axis: 0, plus: 0,
    corner: (s, a0, a1, b0, b1) => [
      [s, a0, b1], [s, a1, b1], [s, a1, b0], [s, a0, b0]],
  },
  { // +Y : plane at y+1, in-plane (x, z)
    normal: [0, 1, 0], axis: 1, plus: 1,
    corner: (s, a0, a1, b0, b1) => [
      [a0, s + 1, b0], [a0, s + 1, b1], [a1, s + 1, b1], [a1, s + 1, b0]],
  },
  { // -Y : plane at y
    normal: [0, -1, 0], axis: 1, plus: 0,
    corner: (s, a0, a1, b0, b1) => [
      [a0, s, b0], [a1, s, b0], [a1, s, b1], [a0, s, b1]],
  },
  { // +Z : plane at z+1, in-plane (x, y)
    normal: [0, 0, 1], axis: 2, plus: 1,
    corner: (s, a0, a1, b0, b1) => [
      [a1, b0, s + 1], [a1, b1, s + 1], [a0, b1, s + 1], [a0, b0, s + 1]],
  },
  { // -Z : plane at z
    normal: [0, 0, -1], axis: 2, plus: 0,
    corner: (s, a0, a1, b0, b1) => [
      [a0, b0, s], [a0, b1, s], [a1, b1, s], [a1, b0, s]],
  },
];

/**
 * @param opts.get (x, y, z) -> palette value, 0 for empty. Must read the WHOLE grid, not
 *   just this chunk: a face on a chunk border is only hidden if the neighbouring chunk's
 *   voxel is solid, and a chunk that cannot see its neighbours seals itself in a shell.
 * @param opts.min [x, y, z] first voxel of the region to emit (inclusive)
 * @param opts.max [x, y, z] last voxel + 1 (exclusive)
 * @param opts.palette RGBA bytes, 4 per entry; entry i describes value i+1
 * @param opts.offset [x, y, z] subtracted from every vertex (the grid's centring)
 * @param opts.step LOD stride in voxels, 1 = exact
 * @param opts.tint optional (x, y, z) -> stress fraction in [0, 1+]. Values above the
 *   onset darken and gray the face, so a loaded wall reads as cracked masonry. Sampled
 *   once per MERGED rectangle (fields feeding it vary smoothly, and the merge is what
 *   makes the mesh cheap), at the rectangle's first voxel.
 * @returns {{positions:number[], normals:number[], colors:number[]}|null}
 */
export function greedyMesh({ get, min, max, palette, offset = [0, 0, 0], step = 1, tint = null }) {
  const positions = [], normals = [], colors = [];
  const s = Math.max(1, step | 0);

  // Coarse sampler for LOD. Erring toward solid is right for a distant mesh: a false
  // solid is a slightly fatter silhouette, a false empty is a hole you can see through.
  const read = s === 1 ? get : (x, y, z) => {
    for (let dz = 0; dz < s; dz++) {
      for (let dy = 0; dy < s; dy++) {
        for (let dx = 0; dx < s; dx++) {
          const v = get(x + dx, y + dy, z + dz);
          if (v !== 0) return v;
        }
      }
    }
    return 0;
  };
  // All six sweeps sample the same cells and their neighbours. Cache one chunk
  // plus its halo so empty coarse blocks are not scanned six times per rebuild.
  const width = Math.ceil((max[0] - min[0]) / s) + 2;
  const height = Math.ceil((max[1] - min[1]) / s) + 2;
  const depth = Math.ceil((max[2] - min[2]) / s) + 2;
  if (width <= 2 || height <= 2 || depth <= 2) return null;
  const samples = new Int32Array(width * height * depth);
  const sample = (x, y, z) => {
    const index = (x - min[0]) / s + 1
      + ((y - min[1]) / s + 1) * width
      + ((z - min[2]) / s + 1) * width * height;
    if (samples[index] === 0) samples[index] = read(x, y, z) + 1;
    return samples[index] - 1;
  };

  for (const dir of DIRECTIONS) {
    const { axis, normal } = dir;
    // In-plane axes, in a fixed order per sweep axis so `corner` above can name them.
    const [ai, bi] = axis === 0 ? [1, 2] : axis === 1 ? [0, 2] : [0, 1];

    const aCount = Math.ceil((max[ai] - min[ai]) / s);
    const bCount = Math.ceil((max[bi] - min[bi]) / s);
    if (aCount <= 0 || bCount <= 0) continue;
    const mask = new Int32Array(aCount * bCount);
    const aoMask = new Uint8Array(aCount * bCount);
    const p = [0, 0, 0], q = [0, 0, 0], nb = [0, 0, 0];
    const cornerAO = (svPlane, aCoord, bCoord, da, db) => {
      nb[axis] = svPlane;
      nb[ai] = aCoord + da; nb[bi] = bCoord; const s1 = sample(nb[0], nb[1], nb[2]) !== 0 ? 1 : 0;
      nb[ai] = aCoord; nb[bi] = bCoord + db; const s2 = sample(nb[0], nb[1], nb[2]) !== 0 ? 1 : 0;
      nb[ai] = aCoord + da; nb[bi] = bCoord + db; const c = (s1 && s2) ? 1 : (sample(nb[0], nb[1], nb[2]) !== 0 ? 1 : 0);
      return (s1 && s2) ? 3 : (s1 + s2 + c);
    };

    for (let sv = min[axis]; sv < max[axis]; sv += s) {
      // Build the exposed-face mask + #3 4-corner baked Voxel AO signature for this slice.
      let any = false;
      const outPlane = sv + (dir.plus ? s : -s);
      for (let bj = 0; bj < bCount; bj++) {
        for (let aj = 0; aj < aCount; aj++) {
          p[axis] = sv;
          p[ai] = min[ai] + aj * s;
          p[bi] = min[bi] + bj * s;
          const here = sample(p[0], p[1], p[2]);
          if (here === 0) { mask[aj + bj * aCount] = 0; aoMask[aj + bj * aCount] = 0; continue; }
          q[0] = p[0]; q[1] = p[1]; q[2] = p[2];
          q[axis] = outPlane;
          const there = sample(q[0], q[1], q[2]);
          if (there === 0) {
            mask[aj + bj * aCount] = here;
            if (s === 1) {
              const a0 = cornerAO(outPlane, p[ai], p[bi], -1, -1);
              const a1 = cornerAO(outPlane, p[ai], p[bi], 1, -1);
              const a2 = cornerAO(outPlane, p[ai], p[bi], 1, 1);
              const a3 = cornerAO(outPlane, p[ai], p[bi], -1, 1);
              aoMask[aj + bj * aCount] = a0 | (a1 << 2) | (a2 << 4) | (a3 << 6);
            } else {
              aoMask[aj + bj * aCount] = 0;
            }
            any = true;
          } else {
            mask[aj + bj * aCount] = 0;
            aoMask[aj + bj * aCount] = 0;
          }
        }
      }
      if (!any) continue;

      // Greedy rectangle merge over the mask (matching both material ID and AO signature).
      for (let bj = 0; bj < bCount; bj++) {
        for (let aj = 0; aj < aCount; aj++) {
          const idx0 = aj + bj * aCount;
          const value = mask[idx0];
          if (value === 0) continue;
          const aoSig = aoMask[idx0];

          let w = 1;
          while (aj + w < aCount && mask[aj + w + bj * aCount] === value && aoMask[aj + w + bj * aCount] === aoSig) w++;

          let h = 1;
          grow: while (bj + h < bCount) {
            for (let k = 0; k < w; k++) {
              const ci = aj + k + (bj + h) * aCount;
              if (mask[ci] !== value || aoMask[ci] !== aoSig) break grow;
            }
            h++;
          }

          for (let dh = 0; dh < h; dh++) {
            for (let dw = 0; dw < w; dw++) { mask[aj + dw + (bj + dh) * aCount] = 0; aoMask[aj + dw + (bj + dh) * aCount] = 0; }
          }

          const a0 = min[ai] + aj * s;
          const a1 = Math.min(max[ai], a0 + w * s);
          const b0 = min[bi] + bj * s;
          const b1 = Math.min(max[bi], b0 + h * s);
          // The face plane sits one LOD step out, not one voxel, or a decimated mesh
          // would sink its far faces inside the silhouette it is standing in for.
          const plane = dir.plus ? sv + s - 1 : sv;

          const palOff = (value - 1) * 4;
          let r = palette[palOff] / 255, g = palette[palOff + 1] / 255, b = palette[palOff + 2] / 255;
          // Stress tint. Onset matches STRESS_ONSET in supportWorker.js, which cannot
          // import this file — the worker must stay dependency-free. Darkening is
          // quadratic (cracks spread slowly at first, then fast) and the channels are
          // not scaled equally so the face grays out like dust-covered broken stone
          // rather than simply fading to black.
          if (tint) {
            const sp = [0, 0, 0];
            sp[ai] = a0; sp[bi] = b0; sp[axis] = plane;
            const t = tint(sp[0], sp[1], sp[2]);
            if (t > 0.35) {
              const u = Math.min(1, (t - 0.35) / 0.65);
              const k = 1 - 0.55 * u * u;
              r *= k; g *= k * (1 - 0.06 * u); b *= k * (1 - 0.12 * u);
            }
          }
          const quad = dir.corner(plane, a0, a1, b0, b1);
          // Map each emitted corner (da, db) to its baked AO factor [1.0, 0.88, 0.76, 0.64].
          const cAO = [1, 1, 1, 1];
          if (s === 1) {
            const aoVals = [aoSig & 3, (aoSig >> 2) & 3, (aoSig >> 4) & 3, (aoSig >> 6) & 3];
            for (let ci = 0; ci < 4; ci++) {
              const isHighA = quad[ci][ai] > a0;
              const isHighB = quad[ci][bi] > b0;
              const slot = isHighB ? (isHighA ? 2 : 3) : (isHighA ? 1 : 0);
              cAO[ci] = 1.0 - aoVals[slot] * 0.12;
            }
          }
          // Flip quad diagonal when opposing AO sum is smaller to prevent interpolation anisotropy.
          const order = (cAO[0] + cAO[2] < cAO[1] + cAO[3]) ? [1, 2, 3, 1, 3, 0] : [0, 1, 2, 0, 2, 3];
          for (const i of order) {
            positions.push(
              quad[i][0] - offset[0], quad[i][1] - offset[1], quad[i][2] - offset[2]);
            normals.push(normal[0], normal[1], normal[2]);
            colors.push(r * cAO[i], g * cAO[i], b * cAO[i]);
          }
        }
      }
    }
  }

  return positions.length === 0 ? null : { positions, normals, colors };
}
