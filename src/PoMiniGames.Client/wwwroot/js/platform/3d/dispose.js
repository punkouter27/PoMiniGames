// dispose.js — free everything a three.js scene graph holds on the GPU, and watch for a lost
// context. Every engine had a partial copy (some missed textures on material maps, some missed
// skinned-mesh skeletons, some never hooked webglcontextlost at all).

// Every enumerable property and uniform is walked, so map, normalMap, envMap and custom
// shader textures are all covered without a key list that goes stale.
function disposeMaterial(m, seen) {
    if (!m || seen.has(m)) return;
    seen.add(m);
    for (const key of Object.keys(m)) {
        const v = m[key];
        if (v && v.isTexture && !seen.has(v)) { seen.add(v); v.dispose(); }
        else if (v && v.value && v.value.isTexture && !seen.has(v.value)) { seen.add(v.value); v.value.dispose(); }
    }
    if (m.uniforms) {
        for (const u of Object.values(m.uniforms)) {
            const v = u?.value;
            if (v && v.isTexture && !seen.has(v)) { seen.add(v); v.dispose(); }
        }
    }
    m.dispose?.();
}

/**
 * Dispose geometry, materials (and every texture they reference, including TSL node textures),
 * skeletons, BatchedMesh/GaussianSplat/Impostor GPU buffers, and render targets under `root`.
 * Safe to call twice. Returns counts for tests / debug logs.
 * @param {object} root  Object3D / Scene
 * @param {{keep?: Set<object>}} [o]  shared assets that outlive this scene
 */
export function disposeObject3D(root, o = {}) {
    const seen = new Set(o.keep ?? []);
    let geometries = 0, materials = 0, objects = 0;
    if (!root) return { geometries, materials, objects };
    const visit = (obj) => {
        if (obj.geometry && !seen.has(obj.geometry)) { seen.add(obj.geometry); obj.geometry.dispose(); geometries++; }
        const mats = Array.isArray(obj.material) ? obj.material : obj.material ? [obj.material] : [];
        for (const m of mats) { if (!seen.has(m)) materials++; disposeMaterial(m, seen); }
        obj.skeleton?.dispose?.();
        obj.atlas?.dispose?.();
        // Tighter r188 cleanup for BatchedMesh, GaussianSplat, Impostor, etc.
        if (obj !== root && typeof obj.dispose === 'function' && !seen.has(obj)) {
            seen.add(obj);
            try { obj.dispose(); objects++; } catch { /* already disposed */ }
        }
    };
    if (typeof root.traverse === 'function') root.traverse(visit); else visit(root);
    if (root.isScene) {
        for (const t of [root.background, root.environment]) {
            if (t && t.isTexture && !seen.has(t)) { seen.add(t); t.dispose(); }
        }
    }
    return { geometries, materials, objects };
}

/** Explicitly release the underlying WebGL2 context (works for both WebGLRenderer and WebGPURenderer WebGL2 backend). */
export function releaseWebGlContext(renderer) {
    if (!renderer) return;
    let gl = null;
    try { gl = renderer.backend?.gl ?? (typeof renderer.getContext === 'function' ? renderer.getContext() : null); } catch { gl = null; }
    try { renderer.forceContextLoss?.(); } catch { /* lost */ }
    if (gl && !gl.isContextLost?.()) {
        try { gl.getExtension?.('WEBGL_lose_context')?.loseContext?.(); } catch { /* already lost */ }
    }
}

/** Dispose the renderer (plus lighting / blur caches) and actually hand the GL context back. */
export function disposeRenderer(renderer, o = {}) {
    if (!renderer) return;
    let gl = null;
    try { gl = renderer.backend?.gl ?? (typeof renderer.getContext === 'function' ? renderer.getContext() : null); } catch { gl = null; }
    try { renderer.lighting?.dispose?.(); } catch { /* */ }
    try { renderer._backgroundBlurGenerator?.dispose?.(); } catch { /* */ }
    try { renderer.renderLists?.dispose?.(); } catch { /* */ }
    try { renderer.dispose(); } catch { /* */ }
    if (o.loseContext !== false) {
        try { renderer.forceContextLoss?.(); } catch { /* lost */ }
        if (gl && !gl.isContextLost?.()) {
            try { gl.getExtension?.('WEBGL_lose_context')?.loseContext?.(); } catch { /* already lost */ }
        }
    }
    if (o.remove !== false) renderer.domElement?.remove?.();
}

/**
 * Snapshot GPU resource counters from `renderer.info` for SPA leak audits and `/diag`.
 */
export function snapshotGpuResources(renderer) {
    const info = renderer?.info;
    const mem = info?.memory ?? {};
    const ren = info?.render ?? {};
    const comp = info?.compute ?? {};
    const res = info?.resources ?? null;
    return {
        ts: Date.now(),
        geometries: mem.geometries ?? 0,
        textures: mem.textures ?? 0,
        programs: Array.isArray(info?.programs) ? info.programs.length : (mem.programs ?? 0),
        drawCalls: ren.calls ?? ren.drawCalls ?? 0,
        triangles: ren.triangles ?? 0,
        computeCalls: comp.calls ?? comp.computeCalls ?? 0,
        resourcesCount: Array.isArray(res) ? res.length : (res && typeof res === 'object' ? Object.keys(res).length : 0),
    };
}

/**
 * Diff two `snapshotGpuResources` readings to detect lingering GPU allocations after teardown.
 */
export function diffGpuResources(before, after) {
    const b = before ?? {};
    const a = after ?? {};
    const geometries = (a.geometries ?? 0) - (b.geometries ?? 0);
    const textures = (a.textures ?? 0) - (b.textures ?? 0);
    const programs = (a.programs ?? 0) - (b.programs ?? 0);
    const resourcesCount = (a.resourcesCount ?? 0) - (b.resourcesCount ?? 0);
    return {
        geometries,
        textures,
        programs,
        resourcesCount,
        leaked: geometries > 0 || textures > 0 || resourcesCount > 0,
    };
}

if (typeof globalThis !== 'undefined') {
    try {
        globalThis.PoGpuResources = { snapshotGpuResources, diffGpuResources };
    } catch { /* frozen globalThis */ }
}

/**
 * webglcontextlost / restored on a canvas, with preventDefault so restore can happen.
 * @returns {() => void} unsubscribe
 */
export function watchContextLoss(canvas, { onLost, onRestored } = {}) {
    if (!canvas?.addEventListener) return () => { };
    const lost = (e) => { e.preventDefault(); onLost?.(e); };
    const restored = (e) => onRestored?.(e);
    canvas.addEventListener('webglcontextlost', lost);
    canvas.addEventListener('webglcontextrestored', restored);
    return () => {
        canvas.removeEventListener('webglcontextlost', lost);
        canvas.removeEventListener('webglcontextrestored', restored);
    };
}
