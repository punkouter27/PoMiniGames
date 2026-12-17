// musicLayers.js — background music is removed across all PoMiniGames apps.
// Exported shape kept as a zero-CPU silent stub so callers and tensionMixer stay safe.

/** Stems kept as metadata for tensionMixer callers. */
export const STEM_NAMES = Object.freeze(['bass', 'pad', 'hats', 'kick', 'arp', 'lead']);

export function createMusicLayers() {
    return {
        start() {},
        stop() {},
        setIntensity() {},
        setStemGains() {},
        setGain() {},
        setBeat() {},
        isRunning() { return false; },
    };
}
