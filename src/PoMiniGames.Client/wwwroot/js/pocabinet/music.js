// pocabinet/music.js — background music is removed across all PoMiniGames apps.
// Zero-CPU silent stub keeping the Music class contract for pocabinet/audio.js.

export class Music {
    constructor() {
        this.enabled = false;
        this.paused = false;
        this.running = false;
    }

    setEnabled() {}
    setPaused() {}
    update() {}
    duck() {}
    hit() {}
    stinger() {}
    stop() {}
    dispose() {}
}
