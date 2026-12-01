// navFps.js — the FPS + graphics-API pill in the top centre of the nav bar, on every page.
//
// MainLayout renders an empty <span id="gl-fps">; this module fills it twice a second with
// "60 FPS" and the graphics API: the one a game is really drawing with (gpuBackend.js), or,
// when no GPU canvas is on screen, the best one this browser offers (WebGPU adapter, else
// WebGL 2, else WebGL). Blazor never re-renders the span's children, so there is no interop
// per sample. rAF pauses with a hidden tab; a gap of a second or more is not counted.

const SAMPLE_MS = 500;
let el = null;
let last = 0, frames = 0, elapsed = 0;
let capability = '';

function detectCapability() {
  const gl = () => {
    try {
      const c = document.createElement('canvas');
      return c.getContext('webgl2') ? 'WebGL 2' : c.getContext('webgl') ? 'WebGL' : '2D';
    } catch { return '2D'; }
  };
  if (!navigator.gpu) { capability = gl(); return; }
  navigator.gpu.requestAdapter()
    .then((a) => { capability = a ? 'WebGPU' : gl(); })
    .catch(() => { capability = gl(); });
}

function paint(fps) {
  if (!el || !el.isConnected) el = document.getElementById('gl-fps');
  if (!el) return;
  let api = '';
  try { api = (window.PoGpuBackend && window.PoGpuBackend.current()) || ''; } catch { /* best effort */ }
  api = api || capability;
  const rounded = Math.round(fps);
  el.dataset.tier = rounded >= 55 ? 'ok' : rounded >= 30 ? 'warn' : 'bad';
  el.title = `Frames per second and graphics API (${api || 'detecting'})`;
  if (!el.firstChild) el.innerHTML = '<span class="gl-fps__rate"></span><span class="gl-fps__api"></span>';
  el.firstChild.textContent = `${rounded} FPS`;
  el.lastChild.textContent = api;
}

function tick(now) {
  if (last) {
    const delta = now - last;
    if (delta < 1000) {
      frames++;
      elapsed += delta;
      if (elapsed >= SAMPLE_MS) {
        paint(frames * 1000 / elapsed);
        frames = 0;
        elapsed = 0;
      }
    }
  }
  last = now;
  requestAnimationFrame(tick);
}

detectCapability();
requestAnimationFrame(tick);
