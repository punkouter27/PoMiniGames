// stageHost.js — how the two arena engines (game.js 1v1/Cup, ffa.js battle royale) boot on the
// shared stage: one rAF loop, one deferred ResizeObserver, one pixel-ratio policy, one dispose
// that also hands the GPU context back. What stays here is PoBrawl-specific glue only.
//
// The renderer is three's WebGPURenderer: WebGPU where the browser has it, its own WebGL2
// backend where it does not. `?brawlBackend=webgl2` forces the fallback, for comparing the two.
import * as THREE from 'three-eco/webgpu';
import { createStage } from '../platform/stage/stage.js';
import { createRenderer, attachRenderer, createGpuTimer } from '../platform/3d/renderer.js';
import { holdQuality, reportGpuMs } from '../platform/visualRuntime.js';

/**
 * Stage + renderer in the container, already sized. `look` is createRenderer's tone/exposure/
 * shadows; `o` is createStage's options (maxDpr, onFrame, ...). The pixel-ratio cap lives on
 * `stage.userData.opts` so a quality-tier change can move it (setMaxDpr).
 */
export async function createArenaStage(container, look, o = {}) {
  // The next seconds are shader builds, not this machine's frame rate: keep the adaptive
  // tier from reading them as a slow GPU. The 1v1 engine releases the hold itself when its
  // warm-up ends; the battle royale lets it run out.
  try { holdQuality(12000); } catch { /* chrome, never the game's problem */ }
  const stage = createStage({ kind: '3d', container, pauseOn: [], exclude: ['shake'], ...o });
  const renderer = await createRenderer(THREE, {
    api: 'webgpu', antialias: false, forceWebGL: forceWebGL(), ...look,
  });
  container.appendChild(renderer.domElement);   // before the engine's own overlays
  // CSS box in px, as the old setSize(w, h) kept it.
  stage.userData.size = attachRenderer(stage, renderer, { updateStyle: true });
  stage.userData.gpuTimer = createGpuTimer(THREE, renderer);
  stage.own?.(() => stage.userData.gpuTimer?.dispose());
  return { stage, renderer };
}

function forceWebGL() {
  try { return new URLSearchParams(globalThis.location?.search ?? '').get('brawlBackend') === 'webgl2'; } catch { return false; }
}

/**
 * Begin a batched r188 `GPUTimer` measurement before `render()` (every 30 frames).
 */
export function beginGpuFrame(stage) {
  return stage?.userData?.gpuTimer?.sampleBefore?.(30) ?? false;
}

/**
 * End a batched r188 `GPUTimer` measurement after `render()` and report delta ms.
 * @returns {number} the latest GPU frame time in ms, or -1 when it is not known
 */
export function endGpuFrame(stage) {
  const u = stage?.userData;
  const timer = u?.gpuTimer;
  if (!timer) return -1;
  return timer.sampleAfter((ms) => {
    u.gpuMs = ms;
    try { reportGpuMs(ms); } catch { /* chrome */ }
  });
}

/**
 * Read the GPU's own frame time (WebGPU r188 GPUTimer batched readbacks) about twice a second
 * and hand it to the adaptive-quality loop. Does nothing where the device has no timestamp queries.
 * @returns {number} the latest GPU frame time in ms, or -1 when it is not known
 */
export function sampleGpuTime(stage, renderer) {
  const u = stage?.userData;
  if (!u) return -1;
  if (!u.gpuTimer && renderer) u.gpuTimer = createGpuTimer(THREE, renderer);
  const timer = u.gpuTimer;
  if (!timer?.supported) return -1;
  return timer.lastDelta > 0 ? timer.lastDelta : (u.gpuMs ?? -1);
}

/** Camera / composer to size with the renderer, and an engine hook run after each resize. */
export function bindView(stage, { camera, composer, onResize }) {
  stage.userData.size.set({ camera, composer });
  if (onResize && !stage.userData.hooked) { stage.userData.hooked = true; stage.on('resize', onResize); }
}

/** Move the DPR ceiling (quality tier) and re-measure. */
export function setMaxDpr(stage, maxDpr) {
  stage?.setLimits({ maxDpr });
}
