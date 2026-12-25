// renderer.js — one way to build and size a three.js renderer.
//
// Eight engines each wrote `new THREE.WebGLRenderer(...)` followed by the same tone mapping,
// colour space, shadow and pixel-ratio lines, and a ResizeObserver that set size, composer
// size and camera aspect. This module owns that.
//
// THREE is passed in, never imported: the games share r165 ('three') while PoEcosystem runs
// the r186 WebGPU build ('three-eco/webgpu'), and the module stays loadable in node tests.
//
//   const renderer = await createRenderer(THREE, { api: 'auto', tone: 'aces', exposure: 1.1 });
//   attachRenderer(stage, renderer, { camera, composer });

import { releaseWebGlContext } from './dispose.js';

const TONES = { none: 'NoToneMapping', linear: 'LinearToneMapping', reinhard: 'ReinhardToneMapping', cineon: 'CineonToneMapping', aces: 'ACESFilmicToneMapping', agx: 'AgXToneMapping', neutral: 'NeutralToneMapping' };
// three r186 removed PCFSoftShadowMap and falls back to PCFShadowMap with a console warning on
// every renderer; 'pcfsoft' asks for that fallback directly (same picture, no warning).
const SHADOWS = { basic: 'BasicShadowMap', pcf: 'PCFShadowMap', pcfsoft: 'PCFShadowMap', vsm: 'VSMShadowMap' };

/**
 * Apply the look settings to an existing renderer (also used when a mode swaps tone mapping).
 * @param {object} THREE
 * @param {object} renderer
 * @param {{tone?:string, exposure?:number, shadows?:false|'basic'|'pcf'|'pcfsoft'|'vsm',
 *          colorSpace?:'srgb'|'linear', clearColor?:number|string, clearAlpha?:number,
 *          dithering?:boolean}} o
 */
export function configureRenderer(THREE, renderer, o = {}) {
    if (o.tone !== undefined) {
        const key = TONES[o.tone];
        if (!key) throw new Error(`unknown tone mapping: ${o.tone}`);
        renderer.toneMapping = THREE[key] ?? THREE.ACESFilmicToneMapping;
    }
    if (o.exposure !== undefined) renderer.toneMappingExposure = o.exposure;
    if (o.colorSpace !== undefined) {
        renderer.outputColorSpace = o.colorSpace === 'linear' ? THREE.LinearSRGBColorSpace : THREE.SRGBColorSpace;
    }
    if (o.shadows !== undefined && renderer.shadowMap) {
        renderer.shadowMap.enabled = !!o.shadows;
        if (o.shadows) renderer.shadowMap.type = THREE[SHADOWS[o.shadows === true ? 'pcfsoft' : o.shadows]];
    }
    if (o.clearColor !== undefined) renderer.setClearColor(o.clearColor, o.clearAlpha ?? 1);
    if (o.dithering !== undefined && 'dithering' in renderer) renderer.dithering = !!o.dithering;
    return renderer;
}

/**
 * Create a batched WebGPU pass timer wrapping three r188's `THREE.GPUTimer`.
 * Replaces the deprecated/removed `trackTimestamp` renderer option. Degrades safely to a
 * no-op helper on WebGL2 or pre-r188 builds.
 *
 * @param {object} THREE
 * @param {object} renderer
 */
export function createGpuTimer(THREE, renderer) {
    const isWebGPU = !!renderer?.backend?.isWebGPUBackend;
    const supported = isWebGPU && typeof THREE?.GPUTimer === 'function';
    let inner = null;
    let active = false;
    let busy = false;
    let tick = 0;
    let lastDelta = -1;
    let pending = false;

    const ensure = () => {
        if (!supported) return null;
        if (!inner) {
            try { inner = new THREE.GPUTimer(renderer); } catch { return null; }
        }
        return inner;
    };

    return {
        supported,
        get lastDelta() { return lastDelta; },
        begin() {
            const t = ensure();
            if (!t || active || busy) return false;
            try {
                t.begin();
                active = true;
                return true;
            } catch {
                active = false;
                return false;
            }
        },
        async end() {
            if (!active || !inner) return null;
            active = false;
            busy = true;
            try {
                const res = await inner.end();
                if (res && typeof res.delta === 'number' && res.delta > 0) lastDelta = res.delta;
                return res ?? null;
            } catch {
                return null;
            } finally {
                busy = false;
            }
        },
        /**
         * Bracket a single sampled render call once every `interval` frames.
         * Call `sampleBefore(interval)` before `render()` and `sampleAfter(onDelta)` after.
         */
        sampleBefore(interval = 30) {
            if (!supported) return false;
            tick++;
            if (tick % interval === 0 && !busy && !active) {
                pending = this.begin();
                return pending;
            }
            return false;
        },
        sampleAfter(onDelta) {
            if (!pending) return lastDelta;
            pending = false;
            this.end().then((res) => {
                if (res && typeof res.delta === 'number' && res.delta > 0) {
                    onDelta?.(res.delta, res);
                }
            });
            return lastDelta;
        },
        dispose() {
            active = false;
            pending = false;
            busy = false;
            inner = null;
        },
    };
}

/**
 * Pre-warm WebGPU compute pipelines using r188's `compileComputeAsync()` with a safety timeout.
 * No-op on WebGL2 backends or when the renderer does not implement `compileComputeAsync`.
 *
 * @param {object} renderer
 * @param {object|object[]} computeNodes
 * @param {number} [timeoutMs=4000]
 * @returns {Promise<number>} number of compute nodes submitted for warm-up
 */
export async function warmupCompute(renderer, computeNodes, timeoutMs = 4000) {
    if (!renderer?.backend?.isWebGPUBackend || typeof renderer.compileComputeAsync !== 'function') return 0;
    const list = (Array.isArray(computeNodes) ? computeNodes : [computeNodes]).filter(Boolean);
    if (list.length === 0) return 0;
    let timer = 0;
    try {
        const work = Promise.allSettled(list.map((node) => renderer.compileComputeAsync(node)));
        await Promise.race([
            work,
            new Promise((resolve) => { timer = setTimeout(resolve, timeoutMs); }),
        ]);
    } catch { /* fallback to lazy compile on first dispatch */ }
    finally { if (timer) clearTimeout(timer); }
    return list.length;
}

let _webgpuProbe = null;

/** WebGPU usable here? Cached once per session (no powerPreference so Windows Chrome does not warn). */
export async function webgpuAvailable() {
    if (_webgpuProbe) return _webgpuProbe;
    _webgpuProbe = (async () => {
        try {
            if (typeof navigator === 'undefined' || !navigator.gpu) return false;
            return !!(await navigator.gpu.requestAdapter());
        } catch { return false; }
    })();
    return _webgpuProbe;
}

/**
 * Build a renderer. `api`:
 *   'webgpu' — THREE.WebGPURenderer (default), awaits init(), falls back to WebGL2 on failure
 *   'auto'   — WebGPU when THREE has WebGPURenderer and an adapter exists, otherwise WebGL
 *   'webgl'  — THREE.WebGLRenderer (opt-out for WebGL-only builds)
 * Always async so callers do not care which one they got. `renderer.userData.api` says which.
 *
 * @param {object} THREE
 * @param {{api?:'webgl'|'webgpu'|'auto', canvas?:HTMLCanvasElement, context?:any, antialias?:boolean, alpha?:boolean,
 *          powerPreference?:string, preserveDrawingBuffer?:boolean, forceWebGL?:boolean, dithering?:boolean,
 *          tone?:string, exposure?:number, shadows?:any, colorSpace?:string, clearColor?:any, clearAlpha?:number,
 *          pixelRatio?:number, shareInstancePrograms?:boolean}} [o]
 */
/**
 * Acquire a non-null WebGL2RenderingContext before handing it to WebGPURenderer({ forceWebGL: true }).
 * Releases idle overlay contexts and retries across powerPreference fallbacks with brief yields so
 * transient context-pool exhaustion or GPU-process restarts do not crash WebGLBackend.init().
 */
async function acquireWebGl2(o) {
    const delays = [0, 150, 400, 800];
    const prefs = [...new Set([o.powerPreference ?? 'high-performance', 'default', 'low-power'])];
    for (let round = 0; round < delays.length; round++) {
        if (delays[round] > 0) await new Promise((r) => setTimeout(r, delays[round]));
        if (round === 1) {
            try { window.PoFx?.releaseContext?.(); } catch { /* overlay optional */ }
        }
        const canvas = o.canvas ?? document.createElement('canvas');
        for (const powerPreference of prefs) {
            try {
                const gl = canvas.getContext('webgl2', {
                    antialias: !!o.antialias,
                    alpha: true,
                    depth: true,
                    stencil: true,
                    ...(o.preserveDrawingBuffer ? { preserveDrawingBuffer: true } : {}),
                    powerPreference,
                });
                if (gl && !gl.isContextLost?.()) return { canvas, context: gl };
            } catch { /* try next powerPreference */ }
        }
    }
    throw new Error('WebGL2 context unavailable after retries');
}

export async function createRenderer(THREE, o = {}) {
    const want = o.api ?? 'webgpu';
    const canGpu = typeof THREE.WebGPURenderer === 'function';
    const useGpu = want === 'webgpu' ? canGpu : want === 'auto' ? canGpu && await webgpuAvailable() : false;
    if (want === 'webgpu' && !canGpu) throw new Error('this three build has no WebGPURenderer');

    const params = {
        antialias: o.antialias ?? false,
        alpha: o.alpha ?? false,
    };
    if (o.canvas) params.canvas = o.canvas;
    if (o.context) params.context = o.context;
    if (o.preserveDrawingBuffer) params.preserveDrawingBuffer = true;

    let renderer;
    if (useGpu) {
        // Probe once up front so WebGPURenderer skips adapter probing (and its console warnings)
        // when no WebGPU adapter is available. Omit powerPreference on WebGPU because Windows
        // Chrome logs a warning whenever powerPreference is passed to requestAdapter().
        let forceWebGL = !!o.forceWebGL || !(await webgpuAvailable());
        for (let attempt = 0; attempt < 2; attempt++) {
            const opts = { ...params, forceWebGL };
            if (forceWebGL) {
                opts.powerPreference = o.powerPreference ?? 'high-performance';
                if (typeof document !== 'undefined' && !o.context) {
                    const acquired = await acquireWebGl2(o);
                    opts.canvas = acquired.canvas;
                    opts.context = acquired.context;
                }
            }
            let candidate;
            try {
                candidate = new THREE.WebGPURenderer(opts);
                const onDeviceLost = candidate.onDeviceLost;
                if (!forceWebGL) {
                    // A WebGPU device lost during startup made Three's built-in fallback log a console
                    // error and warning. Fail the attempt here and retry on WebGL2 below instead.
                    candidate._getFallback = null;
                    candidate.onDeviceLost = () => { };
                }
                await candidate.init?.();
                candidate.onDeviceLost = onDeviceLost;
                renderer = candidate;
                break;
            } catch (err) {
                try { releaseWebGlContext(candidate); } catch { /* partial init */ }
                try { await candidate?.dispose?.(); } catch { /* partial init */ }
                if (forceWebGL) throw err;
                forceWebGL = true;
            }
        }
    } else {
        return createRendererSync(THREE, o);
    }
    const isWebGPU = !!renderer.backend?.isWebGPUBackend;
    renderer.userData = { ...(renderer.userData ?? {}), api: isWebGPU ? 'webgpu' : 'webgl' };
    configureRenderer(THREE, renderer, {
        tone: o.tone ?? 'aces',
        exposure: o.exposure ?? 1,
        colorSpace: o.colorSpace ?? 'srgb',
        shadows: o.shadows ?? 'pcfsoft',
        dithering: o.dithering ?? true,
        ...(o.clearColor !== undefined ? { clearColor: o.clearColor, clearAlpha: o.clearAlpha } : {}),
    });
    if (o.pixelRatio) renderer.setPixelRatio(o.pixelRatio);
    if (o.shareInstancePrograms && useGpu) shareInstancePrograms(THREE, renderer);
    guardWebGlCompile(renderer);
    mergeUniformWrites(renderer);
    return renderer;
}

/**
 * Synchronous WebGPURenderer construction for mount() paths that must return immediately and
 * await `ready` before drawing. Shares the same options, WebGPU-first / forceWebGL policy,
 * and `configureRenderer` defaults as `createRenderer`.
 */
export function createRendererPending(THREE, o = {}) {
    const forceWebGL = !!o.forceWebGL || typeof navigator === 'undefined' || !navigator.gpu;
    const params = {
        antialias: o.antialias ?? false,
        alpha: o.alpha ?? false,
        forceWebGL,
    };
    if (o.canvas) params.canvas = o.canvas;
    if (o.context) params.context = o.context;
    if (o.preserveDrawingBuffer) params.preserveDrawingBuffer = true;
    if (forceWebGL) params.powerPreference = o.powerPreference ?? 'high-performance';

    const renderer = new THREE.WebGPURenderer(params);
    let onDeviceLost = null;
    let originalFallback = null;
    if (!forceWebGL) {
        onDeviceLost = renderer.onDeviceLost;
        originalFallback = renderer._getFallback;
        renderer.onDeviceLost = () => { };
        if (typeof originalFallback === 'function') {
            renderer._getFallback = (error) => {
                const originalWarn = console.warn;
                console.warn = (...args) => {
                    if (typeof args[0] === 'string' && args[0].includes('WebGPURenderer: WebGPU is not available')) return;
                    originalWarn(...args);
                };
                try { return originalFallback(error); } finally { console.warn = originalWarn; }
            };
        }
    }
    if (o.configure !== false) {
        configureRenderer(THREE, renderer, {
            tone: o.tone ?? 'aces',
            exposure: o.exposure ?? 1,
            colorSpace: o.colorSpace ?? 'srgb',
            shadows: o.shadows ?? 'pcfsoft',
            dithering: o.dithering ?? true,
            ...(o.clearColor !== undefined ? { clearColor: o.clearColor, clearAlpha: o.clearAlpha } : {}),
        });
    }
    if (o.pixelRatio) renderer.setPixelRatio(o.pixelRatio);
    if (o.shareInstancePrograms) shareInstancePrograms(THREE, renderer);

    const initReady = (async () => {
        try { await renderer.init?.(); }
        finally {
            if (onDeviceLost) renderer.onDeviceLost = onDeviceLost;
            if (originalFallback) renderer._getFallback = originalFallback;
        }
    })();
    const ready = initReady.then(() => {
        guardWebGlCompile(renderer);
        mergeUniformWrites(renderer);
        const isWebGPU = !!renderer.backend?.isWebGPUBackend;
        renderer.userData = { ...(renderer.userData ?? {}), api: isWebGPU ? 'webgpu' : 'webgl' };
        return renderer;
    });
    return { renderer, ready };
}

/**
 * Guard Three.js r188 WebGLBackend._completeCompile against async KHR_parallel_shader_compile
 * polls firing after context loss or disposal (when programGPU is null or no longer a WebGLProgram).
 */
export function guardWebGlCompile(renderer) {
    const backend = renderer?.backend;
    if (!backend || backend.isWebGPUBackend) return;
    const proto = Object.getPrototypeOf(backend);
    if (!proto || typeof proto._completeCompile !== 'function' || proto.__poSafeCompleteCompile) return;
    proto.__poSafeCompleteCompile = true;
    const orig = proto._completeCompile;
    proto._completeCompile = function (program, ...rest) {
        const gl = this.gl;
        if (!gl || gl.isContextLost?.()) return;
        const data = typeof this.get === 'function' ? this.get(program) : null;
        const gpuProg = data?.programGPU;
        if (!gpuProg || (typeof WebGLProgram !== 'undefined' && !(gpuProg instanceof WebGLProgram))) return;
        try {
            return orig.call(this, program, ...rest);
        } catch (err) {
            if (this.gl?.isContextLost?.() || /WebGLProgram/i.test(String(err?.message || ''))) return;
            throw err;
        }
    };
}

/**
 * One GPU write per uniform block, not one per changed uniform.
 *
 * three r186 (WebGPU) writes each changed uniform of a block with its own queue.writeBuffer unless it
 * happens to sit next to another changed one. A per-object block (model matrix, normal matrix and the
 * material's object-level uniforms) is rewritten for every object in every pass, so PoCapitol made
 * about 4,800 calls of ~22 bytes a frame, ~8 ms of the main thread, and the cost is the call, not the
 * bytes. Here a block with several changed ranges is written once, first changed byte to last. The
 * bytes in between are the block's current CPU values, so the GPU ends up with exactly the same data.
 * The patch is on the shared binding-utils class; WebGL backends have none and are left alone.
 */
export function mergeUniformWrites(renderer) {
    const utils = renderer.backend?.isWebGPUBackend ? renderer.backend.bindingUtils : null;
    const proto = utils && Object.getPrototypeOf(utils);
    if (!proto || typeof proto.updateBinding !== 'function' || proto.__poMergedWrites) return;
    proto.__poMergedWrites = true;
    const update = proto.updateBinding;
    const merged = { start: 0, count: 0 };
    proto.updateBinding = function (binding) {
        const ranges = binding.updateRanges;
        if (!ranges || ranges.length < 2) return update.call(this, binding);
        let lo = Infinity, hi = 0;
        for (const r of ranges) { if (r.start < lo) lo = r.start; if (r.start + r.count > hi) hi = r.start + r.count; }
        const kept = ranges.slice();
        merged.start = lo; merged.count = hi - lo;
        ranges.length = 0; ranges.push(merged);
        try { return update.call(this, binding); }
        finally { ranges.length = 0; for (const r of kept) ranges.push(r); }
    };
}

/**
 * One vertex program for every instanced mesh with the same material, instead of one each.
 *
 * three r186 hands a small InstancedMesh its matrices as a uniform buffer whose WGSL struct is named
 * after the node's id (`NodeBuffer_<id>Struct`), so every such mesh compiles its own shader. PoCapitol
 * had 335 vertex programs and PoCabinet 191 shader modules, and the first frames after OK wait on the
 * GPU for all of them. Above the uniform-buffer limit three uses instanced vertex attributes, which
 * carry no id, so reporting a limit of 0 while it builds a plain InstancedMesh makes those programs
 * identical (PoCapitol: 76 programs). Skinned meshes keep the real limit: PoCapitol's crowd bodies are
 * one SkinnedMesh whose bone path reads it too, and forcing that path drew hats with no people under
 * them. The patch is on the shared NodeBuilder class, so it only acts for renderers that opted in.
 */
export function shareInstancePrograms(THREE, renderer) {
    renderer.userData = { ...(renderer.userData ?? {}), shareInstancePrograms: true };
    const proto = THREE.NodeBuilder?.prototype;
    if (!proto || proto.__poShareInstances) return;
    proto.__poShareInstances = true;
    const limit = proto.getUniformBufferLimit;
    proto.getUniformBufferLimit = function () {
        const object = this.object;
        if (object?.isInstancedMesh && !object.isSkinnedMesh && this.renderer?.userData?.shareInstancePrograms) return 0;
        return limit.call(this);
    };
}

/**
 * Synchronous WebGL-only build, for code paths that cannot await (a mount that must return a
 * value at once). Same options and defaults as createRenderer minus `api`.
 */
export function createRendererSync(THREE, o = {}) {
    const params = {
        antialias: o.antialias ?? false,
        alpha: o.alpha ?? false,
        powerPreference: o.powerPreference ?? 'high-performance',
    };
    if (o.canvas) params.canvas = o.canvas;
    if (o.preserveDrawingBuffer) params.preserveDrawingBuffer = true;
    const renderer = new THREE.WebGLRenderer(params);
    renderer.userData = { ...(renderer.userData ?? {}), api: 'webgl' };
    configureRenderer(THREE, renderer, {
        tone: o.tone ?? 'aces',
        exposure: o.exposure ?? 1,
        colorSpace: o.colorSpace ?? 'srgb',
        shadows: o.shadows ?? 'pcfsoft',
        ...(o.clearColor !== undefined ? { clearColor: o.clearColor, clearAlpha: o.clearAlpha } : {}),
    });
    if (o.pixelRatio) renderer.setPixelRatio(o.pixelRatio);
    return renderer;
}

/**
 * Size a renderer (+ composer + camera aspect) to a CSS size and pixel ratio.
 * `updateStyle` false: the canvas CSS size is the layout's job.
 */
export function sizeRenderer(renderer, cssW, cssH, dpr, extras = {}) {
    renderer.setPixelRatio(dpr);
    renderer.setSize(cssW, cssH, false);
    for (const c of [].concat(extras.composer ?? [])) {
        c.setPixelRatio?.(dpr);
        c.setSize?.(cssW, cssH);
    }
    for (const cam of [].concat(extras.camera ?? [])) {
        if (cam && 'aspect' in cam) { cam.aspect = cssW / cssH; cam.updateProjectionMatrix(); }
    }
}

/**
 * Hook a renderer to a 3D stage: it is sized on every stage resize through the shared DPR
 * policy, put in the container if it is not already in the page, and disposed with the stage.
 * @param {object} stage   from createStage({ kind: '3d', container })
 * @param {object} renderer
 * @param {{camera?:object|object[], composer?:object|object[], maxDpr?:number, updateStyle?:boolean,
 *          onResize?:(view)=>void, dispose?:boolean, loseContext?:boolean, append?:boolean}} [o]
 */
export function attachRenderer(stage, renderer, o = {}) {
    stage.renderer = renderer;
    if (o.camera && !Array.isArray(o.camera)) stage.camera = o.camera;
    const el = renderer.domElement;
    if (o.append !== false && el && stage.container && !el.isConnected && el !== stage.container) stage.container.append(el);

    const extras = { camera: o.camera, composer: o.composer };
    const apply = (view) => {
        const dpr = o.maxDpr ? Math.min(view.dpr, o.maxDpr) : view.dpr;
        sizeRenderer(renderer, view.cssW, view.cssH, dpr, extras);
        if (o.updateStyle && el?.style) { el.style.width = `${view.cssW}px`; el.style.height = `${view.cssH}px`; }
        o.onResize?.(view);
    };
    const off = stage.on('resize', apply);
    if (stage.view.cssW) apply(stage.view);

    stage.own(() => {
        off();
        if (o.dispose === false) return;
        let gl = null;
        try { gl = renderer.backend?.gl ?? (typeof renderer.getContext === 'function' ? renderer.getContext() : null); } catch { gl = null; }
        try { renderer.dispose(); } catch { /* already gone */ }
        if (o.loseContext !== false) {
            try { renderer.forceContextLoss?.(); } catch { /* lost */ }
            if (gl && !gl.isContextLost?.()) {
                try { gl.getExtension?.('WEBGL_lose_context')?.loseContext?.(); } catch { /* already lost */ }
            }
        }
        if (o.append !== false && el?.parentNode && el.parentNode === stage.container) el.remove();
        if (stage.renderer === renderer) stage.renderer = null;
    });
    return {
        /** Change camera/composer later (mode switches). */
        set(next) { Object.assign(extras, next); if (next.camera && !Array.isArray(next.camera)) stage.camera = next.camera; apply(stage.view); },
        resize() { apply(stage.view); },
    };
}
