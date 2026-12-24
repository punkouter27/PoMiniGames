// navFps.js â€” the FPS + graphics-API pill in the top centre of the nav bar, on every page.
//
// MainLayout renders an empty <span id="po-fps">; this module fills it twice a second with
// "60 FPS" and the graphics API: the one a game is really drawing with (gpuBackend.js), or,
// when no GPU canvas is on screen, the best one this browser offers (WebGPU adapter, else
// WebGL 2, else WebGL). Blazor never re-renders the span's children, so there is no interop
// per sample. rAF pauses with a hidden tab; a gap of a second or more is not counted.

const SAMPLE_MS = 500;
let el = null;
let last = 0, frames = 0, elapsed = 0;
let capability = '';
let lastSample = null;
const listeners = new Set();

export function latest() { return lastSample; }
export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
window.PoNavFps = { latest, subscribe };

function detectCapability() {
  const gl = () => {
    try {
      const c = document.createElement('canvas');
      const ctx2 = c.getContext('webgl2');
      if (ctx2) {
        try { ctx2.getExtension('WEBGL_lose_context')?.loseContext(); } catch { /* already lost */ }
        return 'WebGL 2';
      }
      const ctx1 = c.getContext('webgl');
      if (ctx1) {
        try { ctx1.getExtension('WEBGL_lose_context')?.loseContext(); } catch { /* already lost */ }
        return 'WebGL';
      }
      return '2D';
    } catch { return '2D'; }
  };
  if (!navigator.gpu) { capability = gl(); return; }
  navigator.gpu.requestAdapter()
    .then((a) => { capability = a ? 'WebGPU' : gl(); })
    .catch(() => { capability = gl(); });
}

function paint(fps) {
  if (!el || !el.isConnected) el = document.getElementById('po-fps');
  if (!el) return;
  let api = '';
  try { api = (window.PoGpuBackend && window.PoGpuBackend.current()) || ''; } catch { /* best effort */ }
  api = api || capability;
  const rounded = Math.round(fps);
  el.dataset.tier = rounded >= 55 ? 'ok' : rounded >= 30 ? 'warn' : 'bad';
  el.title = `Frames per second and graphics API (${api || 'detecting'})`;
  if (!el.firstChild) el.innerHTML = '<span class="po-fps__rate"></span><span class="po-fps__api"></span>';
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
        const fps = frames * 1000 / elapsed;
        const frameMs = elapsed / frames;
        lastSample = { fps, frameMs };
        paint(fps);
        for (const fn of listeners) {
          try { fn(fps, frameMs); } catch { /* listener error must not stop the pill */ }
        }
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
