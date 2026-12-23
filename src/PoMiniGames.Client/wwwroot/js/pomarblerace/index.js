// index.js — public interop surface for PoMarbleRace. The Blazor page calls these.
import { Game } from './game.js';
import { createSceneRenderer } from './rendering/scene.js';
import { loadRapier } from './sim/physics.js';
import { mapById, mapMenu, DEFAULT_MAP_ID, dailyKey } from './sim/maps.js';
import { paletteHex } from './sim/marbles.js';
import { GUEST_COLOR, GHOST_KEY } from './tuning.js';
import { readBest, readTrackStats, load as loadSave, update as updateSave, readPref, setPref, rollDaily } from './store.js';
import { startPad, stopPad, watchInput, unwatchInput } from './ui/gamepad.js';
import { debugHooksOn } from '../platform/debugHooks.js';

let game = null;
// Monotonic token for the in-flight start(). The course model is fetched over the network, so
// two starts can overlap (navigate away and back, or the kiosk cycling a demo) and the slower
// one would otherwise install its Game over the newer one's. Only the latest token may install.
let startToken = 0;

window.PoMarbleRace = {
  /**
   * Everything the page's intro card offers, as one JSON string (the page deserializes it with a
   * source-generated context — trim-safe): maps, skins with their unlock score, weights, the best
   * run, per-track stats, the last marble picked, and the HUD palette.
   */
  menu() {
    // Yesterday's daily stats must not show on today's card.
    const day = dailyKey();
    for (const m of mapMenu()) if (m.daily) rollDaily(m.id, day, GHOST_KEY + m.id);
    return JSON.stringify({
      maps: mapMenu(), defaultMap: DEFAULT_MAP_ID,
      best: readBest(), stats: readTrackStats(),
      // HUD colours, so the page never keeps its own copy of the palette.
      palette: { ...paletteHex(), guest: '#' + GUEST_COLOR.toString(16).padStart(6, '0') },
      // The Settings drawer's switches, as saved (store.js prefs, plus the ghost and mute).
      prefs: {
        ghostOn: loadSave().ghostOn,
        muted: !!readPref('muted'),
        announcer: !!readPref('announcer'),
        perfHud: !!readPref('perfHud'),
      },
    });
  },

  // Async because a map may have to fetch an authored model before anything can be built. The
  // Blazor page calls this without awaiting; every other entry point below is a no-op until
  // `game` exists, which is the same guard they already had.
  // `online` is null for a local game, else { role: 'host'|'guest', seed, guestIndex } — see
  // the Online section of game.js.
  // `marble` is the player's { skin, weight } pick, or null for defaults (demo, online guest).
  // `opts` is null, or { gp: { round, rounds } } for a Grand Prix round (grandprix.js).
  async start(containerId, dotnetRef, demo, mapId, online, marble, opts) {
    const token = ++startToken;
    if (game) { game.dispose(); game = null; }
    const el = document.getElementById(containerId);
    if (!el) { console.error('[PoMarbleRace] container not found:', containerId); return; }
    const map = mapById(mapId === undefined || mapId === null ? DEFAULT_MAP_ID : mapId);
    // Download progress for the page's loading bar, in whole percent and only on change.
    let lastPct = -1;
    const onProgress = (f) => {
      const pct = Math.round(f * 100);
      if (pct === lastPct || !dotnetRef || token !== startToken) return;
      lastPct = pct;
      dotnetRef.invokeMethodAsync('OnLoadProgress', pct).catch(() => { });
    };
    let asset;
    try {
      asset = await map.load(onProgress);
    } catch (err) {
      console.error(`[PoMarbleRace] failed to load map ${map.id} (${map.name}):`, err);
      // Thrown on to the page (its start() call rejects), which offers a retry card instead of a
      // dead canvas. A superseded start stays quiet.
      if (token !== startToken) return;
      throw new Error(`Couldn't load ${map.name}. Check your connection and try again.`);
    }
    // Preload Rapier WASM physics + async renderer in parallel before constructing Game.
    const [renderer] = await Promise.all([createSceneRenderer(), loadRapier()]);
    // A newer start() (or a stop()) landed while the map or renderer was in flight — stand down.
    if (token !== startToken) { renderer.dispose(); renderer.forceContextLoss?.(); return; }
    // No pick from the page (an auto-skipped intro can beat the menu load): race the saved one.
    game = new Game(containerId, dotnetRef, demo, map.id, asset, online || null, null, opts || null, renderer);
    if (readPref('muted')) game.setMuted(true);
    game.start();
    if (!demo) startPad(() => game);
  },
  // The host calls resume() after the intro OK is clicked. Until then the rAF
  // loop is gated and OnPhase('pick') is suppressed, so the 3s pick countdown
  // never runs while the intro is still on screen.
  resume() { if (game) game.resume(); },
  pick(index) { if (game) game.pick(index); },
  // dir: -1 steers left, +1 right (local track frame); active toggles the hold on/off.
  setSteer(dir, active) { if (game) game.setSteer(dir, active); },
  // #10 Skill-based grounded "English" spin-burst.
  spinBurst() { return game ? !!game.triggerSpinBurst?.() : false; },
  // #17 Personalized local telemetry coach note from the latest race.
  coachNote() { return game ? (game._coachNote || '') : ''; },
  // #19 Post-race photo-finish scrubber (t in [0..1] across the final 3 seconds).
  scrubFinish(t01) { return game ? !!game.scrubFinish?.(Number(t01) || 0) : false; },
  // #13 Daily Terrain Challenge switch (locks daily seed so PB & WR ghosts replay live).
  setDailyMode(on) { setPref('dailyMode', !!on); if (game) game.setDailyMode?.(!!on); },
  // #4 Hold solo win auto-advance so user can inspect Coach Note & Photo-Finish Scrubber.
  setResultHold(on) { if (game) game.setResultHold?.(!!on); },
  nextRace() { if (game) game.advanceNextTrack?.(); },
  // The pick countdown is owned by the Blazor component, so the pip that goes with it has
  // to be driven from there — JS never sees the tick.
  beep(final) { if (game) game.beep(final); },
  regenerate() { if (game) game.regenerate(); },
  setMuted(muted) { setPref('muted', !!muted); if (game) game.setMuted(muted); },
  // Performance overlay (perf.js): FPS, frame/physics/render ms, draws, live field, tier drops. F3 too.
  setPerfHud(on) { setPref('perfHud', !!on); if (game) game.setPerfHud(on); },
  // Settings drawer: show the ghost of your best run (same switch as the G key).
  setGhost(on) {
    if (game) { if (!!game._ghostOn !== !!on) game.toggleGhost(); } else updateSave((s) => { s.ghostOn = !!on; });
  },
  // Settings drawer: the spoken race announcer (audio.js say), off by default and remembered.
  setAnnouncer(on) { setPref('announcer', !!on); if (game) game.audio.setAnnouncer(!!on); },
  // Settings drawer: adaptive procedural synth race music (audio.js updateMusic).
  // Settings drawer: remember a switch the engine reads at start (tutorialSeen, ...).
  setPref(key, value) { setPref(key, value); },
  // Report the input device in use ('keys' | 'touch' | 'pad') to the page's OnInputKind.
  watchInput(dotnetRef) {
    watchInput((kind) => { dotnetRef.invokeMethodAsync('OnInputKind', kind).catch(() => { }); });
  },
  unwatchInput() { unwatchInput(); },
  // ── Online ──
  // Host: the guest's held steering direction, relayed by the hub.
  setGuestSteer(dir) { if (game) game.setGuestSteer(dir); },
  // Host: the guest's grounded spin-burst trigger, relayed by the hub.
  guestSpinBurst() { return game ? !!game.guestSpinBurst?.() : false; },
  // Guest: one streamed snapshot from the host (see game.js applyFrame for the argument list).
  applyFrame(...args) { if (game) game.applyFrame(...args); },
  // Guest: the host resolved the race; `won` is the guest's own top-10 verdict.
  guestResult(won) { if (game) game.guestResult(won); },
  // Guest: the host started the next race on this seed.
  nextTrack(seed) { if (game) game.nextTrack(seed); },
  // Bumping the token here too, so a start() still waiting on the model fetch cannot install a
  // Game after the host has torn the page down.
  stop() { startToken++; stopPad(); if (game) { game.dispose(); game = null; } },
};

// Headless verification handle: SwiftShader runs at 1-2 fps, so browser checks drive the live
// instance directly rather than wait for the game to get anywhere on its own.
if (debugHooksOn()) window.__game = () => game;
