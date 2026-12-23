// slipstream.js — Course-aligned aerodynamic wake & drafting field (#6).
// Dense marble packs carve swirling low-pressure wakes that decay and advect down-track,
// granting trailing marbles real aerodynamic drag reduction & slingshot drafting pull.
// Uses preallocated Float32Arrays (128 s-bins x 8 lateral lanes) for zero-GC stepping
// and full headless Node harness compatibility.

export const WAKE_S_BINS = 128;
export const WAKE_LAT_BINS = 8;

export function createSlipstreamField(trackLength = 2800) {
  const sBins = WAKE_S_BINS;
  const latBins = WAKE_LAT_BINS;
  const size = sBins * latBins;
  const field = new Float32Array(size);
  const next = new Float32Array(size);
  let len = Math.max(100, trackLength);

  function setLength(newLen) {
    len = Math.max(100, newLen || 2800);
    field.fill(0);
    next.fill(0);
  }

  function _cell(s, latFrac) {
    const si = Math.max(0, Math.min(sBins - 1, Math.floor((s / len) * sBins)));
    const li = Math.max(0, Math.min(latBins - 1, Math.floor(((latFrac + 1) * 0.5) * latBins)));
    return si * latBins + li;
  }

  /** Deposits wake energy slightly behind a moving marble. */
  function deposit(s, latFrac, speed, dt) {
    if (speed < 18) return;
    const strength = Math.min(1.5, (speed - 18) / 55) * Math.min(0.1, dt) * 6.5;
    const si = Math.max(0, Math.min(sBins - 1, Math.floor(((s - 10) / len) * sBins)));
    const li = Math.max(0, Math.min(latBins - 1, Math.floor(((latFrac + 1) * 0.5) * latBins)));
    const i = si * latBins + li;
    field[i] = Math.min(1.0, field[i] + strength);
    if (li > 0) field[i - 1] = Math.min(1.0, field[i - 1] + strength * 0.32);
    if (li + 1 < latBins) field[i + 1] = Math.min(1.0, field[i + 1] + strength * 0.32);
  }

  /** Samples normalized wake draft intensity [0..1] at (s, lateralFrac in [-1..1]). */
  function sample(s, latFrac) {
    return field[_cell(s, latFrac)];
  }

  /** Decays and diffuses the wake grid once per physics frame. */
  function step(dt) {
    const decay = Math.exp(-1.9 * Math.min(dt, 0.05));
    for (let si = 0; si < sBins; si++) {
      const row = si * latBins;
      const prevRow = Math.max(0, si - 1) * latBins;
      for (let li = 0; li < latBins; li++) {
        const c = field[row + li] * 0.72 + field[prevRow + li] * 0.16;
        const l = li > 0 ? field[row + li - 1] : 0;
        const r = li + 1 < latBins ? field[row + li + 1] : 0;
        const v = (c + (l + r) * 0.06) * decay;
        next[row + li] = v > 0.002 ? v : 0;
      }
    }
    field.set(next);
  }

  function clear() {
    field.fill(0);
    next.fill(0);
  }

  return {
    setLength,
    deposit,
    sample,
    step,
    clear,
    get buffer() { return field; },
  };
}
