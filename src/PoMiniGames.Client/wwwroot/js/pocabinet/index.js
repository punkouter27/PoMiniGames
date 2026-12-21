// pocabinet/index.js
//
// Facade module. Blazor's IJSRuntime can only invoke functions reachable from
// `window`, so the engine's named ES exports are re-exported under a single
// `window.PoCabinet` namespace (the same JS.InvokeAsync dance as the other
// engines); the modules themselves stay directly importable.
//
// Contract surface (called from src/PoMiniGames.Client/Features/PoCabinet/...):
//   PoCabinet.mount(canvasId, world) -> sceneHandle      â€” world = PoCabinetStaticWorld
//   PoCabinet.unmount(handle)
//   PoCabinet.mountDialogue(parentId) / showDialogue(handle, name, text) / unmountDialogue
//   PoCabinet.mountMinimap(canvasId, world, opts) / unmountMinimap(handle)
//   PoCabinet.mountEnvironment(sceneHandle, weather) / unmountEnvironment(handle)
//
//   PoCabinet.startRace(dotnetRef, scene, minimap, opts)  â€” race.js driver
//   PoCabinet.stopRace() / pauseRace() / resumeRace()      â€” each also suspends/resumes the audio
//                                                          (startRace un-suspends: a restart follows a stopRace)
//   PoCabinet.pushServerSnapshot(snap)                     â€” multiplayer
//   PoCabinet.cycleCamera()
//   PoCabinet.showTelemetry(canvasId) -> summary text
//   PoCabinet.startReplay() / replayCommand(cmd, value) / stopReplay()
//   PoCabinet.lapProof() -> { inputs, wet }               â€” solo score verification
//   PoCabinet.setBanter(lines)                             â€” officials' radio (the scripted pool; showDialogue speaks a line that has a clip)
//
//   PoCabinet.applySettings(scene, settings)               â€” settings are Blazor's (PoCabinetUiSettings)
//   PoCabinet.getRecords(trackId) / recordTrackResult(trackId, bestLap, sectors)
//   PoCabinet.initAudio() / countdownBeep / blip / lapChime / fanfare
//   PoCabinet.showModal(id)                                â€” pause dialog (focus trap, inert page)

import { mount as sceneMount, unmount as sceneUnmount } from './scene.js';
import { mount as mountDialogue, unmount as unmountDialogue, show } from './dialogue.js';
import { clearTrackWear } from './fx.js';
import { setComputeMode, getGpuStats } from './gpucompute.js';
import { mountUiShader, unmountUiShader, setUiShaderMode, pulseUiShader } from './uishader.js';
import { mountCarPreview, updateCarPreview, unmountCarPreview } from './carPreview.js';
import {
    startRace, stopRace, pauseRace, resumeRace, pushServerSnapshot, updateRaceSettings, cycleCamera,
    showTelemetry, startReplay, replayCommand, stopReplay, lapProof, setBanter,
} from './race.js';
import { getRecords, recordTrackResult } from './records.js';
import * as audio from './audio.js';
import { mountMinimap, unmountMinimap } from './minimap.js';
import { mountEnvironment, unmountEnvironment } from './environment.js';

const api = {
    mount: sceneMount,
    unmount: sceneUnmount,
    mountDialogue,
    /** One line from an official: names the speaker, shows the bubble, plays the radio blip and,
     *  where the line has a clip (audio.js radio), speaks it. */
    showDialogue(handle, name, text, officialId) {
        show(handle, name, text);
        audio.blip();
        audio.radio(officialId, text);
    },
    unmountDialogue,

    /** Every race starts audible: Restart, Race again, Next stage and the online rematch all
     *  follow a stopRace (which suspended the audio) without another Start click. */
    startRace(dotnetRef, sceneHandle, minimapHandle, opts) {
        setComputeMode(opts?.settings?.gpuCompute || 'auto');
        audio.setRadioVoice(opts?.settings?.radioVoice !== false);
        const r = startRace(dotnetRef, sceneHandle, minimapHandle, opts);
        audio.setSuspended(false);
        return r;
    },
    stopRace() {
        stopRace();
        audio.setSuspended(true);
    },
    pauseRace() {
        pauseRace();
        audio.setSuspended(true);
    },
    resumeRace() {
        resumeRace();
        audio.setSuspended(false);
    },
    pushServerSnapshot,
    cycleCamera,
    showTelemetry,
    startReplay,
    replayCommand,
    stopReplay,
    lapProof,
    setBanter,

    getRecords,
    recordTrackResult,

    /** The Start click: create or resume the AudioContext (it needs a user gesture). */
    initAudio() {
        audio.init();
        audio.setSuspended(false);
    },
    countdownBeep: audio.countdownBeep,
    lapChime: audio.lapChime,
    fanfare: audio.fanfare,
    uiClick: audio.uiClick,

    mountMinimap,
    unmountMinimap,

    /**
     * Open a rendered <dialog> as modal. Its own Esc-close is cancelled: Esc is input.js's
     * pause toggle, and letting both act would close the dialog without resuming the race.
     */
    showModal(id) {
        const d = document.getElementById(id);
        if (!d || d.open || typeof d.showModal !== 'function') return;
        d.addEventListener('cancel', e => e.preventDefault());
        d.showModal();
    },

    /** V09: Toggle the timing tower / stats overlay for touch and mouse users in Demo mode. */
    toggleStats() {
        const open = !document.documentElement.classList.contains('po-game-stats-open');
        window.poGameStatsOpen = open;
        document.documentElement.classList.toggle('po-game-stats-open', open);
        window.dispatchEvent(new CustomEvent('po-game-stats', { detail: { open } }));
    },

    mountEnvironment,
    unmountEnvironment,
    mountUiShader,
    unmountUiShader,
    pulseUiShader,
    mountCarPreview,
    updateCarPreview,
    unmountCarPreview,
    clearTrackWear,
    getGpuStats,

    /** Push the player's settings into the live scene, audio graph and race driver. */
    applySettings(sceneHandle, settings) {
        if (sceneHandle && !sceneHandle.disposed) {
            sceneHandle.applyView(settings);
        }
        setComputeMode(settings?.gpuCompute || 'auto');
        setUiShaderMode(settings?.gpuCompute || 'auto');
        audio.setMusicEnabled(settings?.music !== false);
        audio.setRadioVoice(settings?.radioVoice !== false);
        updateRaceSettings(settings);
    },
};

window.PoCabinet = api;

// Entry paths with no Start click (the self-starting demo, a guest landing in a
// multiplayer race) still unlock the AudioContext on the player's first gesture.
const unlockAudio = () => {
    audio.init();
    window.removeEventListener('pointerdown', unlockAudio);
    window.removeEventListener('keydown', unlockAudio);
};
window.addEventListener('pointerdown', unlockAudio);
window.addEventListener('keydown', unlockAudio);

// The race view is sized to the screen under the app's top bar, whose height depends on what it
// holds (and is 0 when games.css hides it on a sideways phone): publish the measured height.
const topBar = document.querySelector('.po-header');
if (topBar && typeof ResizeObserver === 'function') {
    // Publish the height only when it actually changes, and only after the frame
    // that measured it: the variable feeds a layout rule that can resize the bar
    // this observer watches, which is exactly the feedback the browser reports as
    // "ResizeObserver loop completed with undelivered notifications".
    let published = '';
    new ResizeObserver(() => requestAnimationFrame(() => {
        const h = `${topBar.getBoundingClientRect().height}px`;
        if (h === published) return;
        published = h;
        document.documentElement.style.setProperty('--pocabinet-topbar-h', h);
    })).observe(topBar);
}

// A hidden tab is silent: the frame loop stops with the tab, but the engine, beds and music
// would hold their last notes (race.js pauses a solo race on the same event).
document.addEventListener('visibilitychange', () => audio.setHidden(document.hidden));
