// math.js — the small scalar helpers every game used to define for itself.

/** Clamp v into [lo, hi]. */
export const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

/** Clamp v into [0, 1]. */
export const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** Linear blend from a to b by t. */
export const lerp = (a, b, t) => a + (b - a) * t;

/** Shortest-arc blend from angle a to angle b (radians) by t; never spins the long way round. */
export const lerpAngle = (a, b, t) => {
  const TAU = Math.PI * 2;
  let d = (b - a) % TAU;
  if (d > Math.PI) d -= TAU;
  else if (d < -Math.PI) d += TAU;
  return a + d * t;
};

/** Hermite ease: 0 at x <= a, 1 at x >= b, smooth in between (edges first, like GLSL). */
export function smoothstep(a, b, x) {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
}
