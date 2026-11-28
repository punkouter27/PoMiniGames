// rng.js — the one mulberry32 PRNG every game shares. Floats in [0, 1).
// Bit-identical to the per-game copies it replaced (they differed only in how a zero seed was handled).

/** Seeded generator; the seed is taken as an unsigned 32-bit integer. */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
