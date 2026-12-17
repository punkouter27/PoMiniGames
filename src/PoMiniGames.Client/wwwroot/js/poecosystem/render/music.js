// poecosystem/render/music.js — background music is removed across all PoMiniGames apps.
// Keeps SCALES, ROOT_HZ, and createMusic() as a silent, zero-CPU stub.

export const SCALES = {
  ionian: [0, 2, 4, 5, 7, 9, 11],
  dorian: [0, 2, 3, 5, 7, 9, 10],
  aeolian: [0, 2, 3, 5, 7, 8, 10],
  phrygian: [0, 1, 3, 5, 7, 8, 10],
};

export const ROOT_HZ = 110;

export function createMusic() {
  const world = { tension: 0, hope: 0.4, night: 0, alive: 0 };
  return {
    flourish() {},
    get running() { return false; },
    start() {},
    setWorld(s) {
      if (s && s.alive != null) world.alive = s.alive;
    },
    setEnabled() {},
    get mode() { return 'dorian'; },
    get state() { return { ...world, mode: 'dorian', bpm: 54 }; },
    dispose() {},
  };
}
