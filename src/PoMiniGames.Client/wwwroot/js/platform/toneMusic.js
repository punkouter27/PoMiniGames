// platform/toneMusic.js — background music is disabled across PoMiniGames.
// Kept as a zero-CPU no-op stub so any legacy caller stays safe without loading Tone.js.
export function createToneMusic() {
  return {
    start() {},
    setStem() {},
    dispose() {},
  };
}
