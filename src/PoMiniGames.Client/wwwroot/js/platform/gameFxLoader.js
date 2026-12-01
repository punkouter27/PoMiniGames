// gameFxLoader.js — lazy-loaded audio & FX stack for game routes.
//
// The hub never uses speech synthesis, DSP/acoustics, game cues, impact flashes, GPU particles,
// card tilt, result ceremonies, spatial audio, scene-composited glass, or the intro WebGPU swarm.
// Loading them on the first game route (via GameShell or engineLoader) keeps initial boot light.

let _promise = null;

function loadScript(src) {
  return new Promise((res) => {
    const existing = document.querySelector(`script[src="${src}"]`);
    if (existing) { res(); return; }
    const s = document.createElement('script');
    s.src = src;
    s.onload = res;
    s.onerror = res;
    document.head.appendChild(s);
  });
}

export function ensureGameFx() {
  if (_promise) return _promise;
  const reduceMotion = document.documentElement?.dataset?.motion === 'reduce';
  _promise = (async () => {
    // Audio & FX modules in dependency order.
    await import('./richAudio.js');
    await import('./speechBus.js');
    await import('./dsp.js');
    await import('./acoustics.js');
    await import('./gameCues.js');
    await import('./impactBus.js');
    await import('./gpuFx.js');
    await import('./fxTilt.js');
    await import('./resultCeremony.js');

    if (!reduceMotion) {
      await Promise.all([
        loadScript('js/platform/spatialAudio.js'),
        loadScript('js/platform/glassFx.js').then(() => {
          window.PoGlass && window.PoGlass.auto();
        }),
        loadScript('js/platform/gpuFxWebGPU.js'),
      ]);
    }
  })().catch(() => {
    // Allow a retry if a transient network error occurred.
    _promise = null;
  });
  return _promise;
}

window.ensureGameFx = ensureGameFx;
