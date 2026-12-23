// wind.js — the one wind field of the race. Cloth, pennants and the marbles in the air all read
// the same gusting vector, so a gust that bends the finish tape also pushes a marble over a jump.
export const WIND_SPEED = 6;                  // world units/s the prevailing wind moves the air at

const BASE_X = 0.35, BASE_Z = 0.94;           // prevailing direction, roughly along the course
const GUST = 0.55;                            // share of the base the gusts add

/**
 * The air's velocity at race clock `t`, written into `out` and returned.
 * @param {number} t seconds of race clock
 * @param {{x:number,y:number,z:number}} out a vector to write into
 */
export function windAt(t, out) {
  const gust = 1 + GUST * (0.6 * Math.sin(t * 0.9) + 0.4 * Math.sin(t * 2.37 + 1.3));
  const veer = 0.25 * Math.sin(t * 0.31);
  out.x = (BASE_X + veer * BASE_Z) * WIND_SPEED * gust;
  out.y = 0;
  out.z = (BASE_Z - veer * BASE_X) * WIND_SPEED * gust;
  return out;
}
