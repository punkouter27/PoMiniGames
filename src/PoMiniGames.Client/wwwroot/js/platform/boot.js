// boot.js — the one start-up module (index.html loads it after Blazor's script).
//
// Everything that has to be there on every page, in the order it used to be listed as separate
// <script> tags. ES imports run in the order written, each file once, before DOMContentLoaded.
// Only bootPrefs.js stays a separate render-blocking script (it sets data-motion / data-colorsafe
// before first paint), and the importmap, Radzen's script and Blazor's own stay classic tags.
//
// Games' own engines are not here: engineLoader.js pulls them in when a game page mounts.

// Platform globals every engine reads at setup. Order matters:
import './canvasDpr.js';      // window.PoCanvasDpr, read by the renderers' own setup
import './gpuBackend.js';     // wraps getContext before any game creates one (top-nav FPS pill)
import './navFps.js';         // fills the top-centre FPS + WebGPU/WebGL pill (MainLayout #gl-fps)
import './errorReporter.js';  // POST /client-errors; ABOVE consoleFilter so the filter wraps its console.error
import './consoleFilter.js';  // drops the harmless "AudioContext closed" noise before the audio modules install

// Shell helpers (view transitions, clipboard fallback, Radzen popups in modal dialogs, <dialog> interop).
import './app.js';
import './appErrorBoundary.js';
import './radzenTopLayer.js'; // wraps window.Radzen, which Radzen.Blazor.js (classic, earlier in the page) defined
import './dialogInterop.js';  // window.PoDialogInterop; GameOverModal needs it on first render

// Route-gated engine loader.
import './engineLoader.js';

// Audio and visual runtime. audioBus owns the app's one AudioContext and must come before any module that plays.
import './audioBus.js';
import './richAudio.js';
import './speechBus.js';
import './uiAudio.js';        // keyboard data-sonify cues; without it the hub is silent
import './visualRuntime.js';  // the single rAF loop for reactive bands and the adaptive-quality tier
import './dsp.js';
import './acoustics.js';
import './gameCues.js';
import './impactBus.js';
import './gpuFx.js';
import './fxTilt.js';
import './springUi.js';
import './resultCeremony.js';

// Quality tier, accent palette and the WebGPU probe: decided before any game asks.
import './fxBootstrap.js';
// PWA connectivity signals (the service worker itself is registered from MainLayout).
import './pwa.js';

// Controllers: the gamepad bus is fetched on the first gamepadconnected only.
addEventListener('gamepadconnected', () => import('./gamepadBus.js').then((m) => m.startNav()), { once: true });
