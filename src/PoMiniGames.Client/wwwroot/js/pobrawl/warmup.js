// warmup.js — compile every shader before the first real frame.
//
// The first frame that shows a new material stalls while the driver compiles its program: a
// visible hitch exactly when an effect first appears (first hit spark, first blood decal).
// PoBrawl fixed this for itself with hidden "keeper" meshes plus compileAsync; this is that
// fix for every 3D game.
//
//   const keep = keepers(THREE, scene, [sparkMaterial, decalMaterial]);  // effects not yet on screen
//   await warmup(renderer, scene, camera);
//   keep.release();

/**
 * Put tiny invisible-to-the-eye meshes carrying `materials` into the scene so the compile
 * pass sees them. Returns { release() } to take them out again.
 */
export function keepers(THREE, scene, materials) {
    const geo = new THREE.PlaneGeometry(0.001, 0.001);
    const group = new THREE.Group();
    group.name = 'warmup-keepers';
    for (const m of materials) {
        const mesh = new THREE.Mesh(geo, m);
        mesh.frustumCulled = false;
        mesh.renderOrder = -1e6;
        group.add(mesh);
    }
    scene.add(group);
    return {
        group,
        release() { scene.remove(group); geo.dispose(); },
    };
}

import { warmupCompute } from '../platform/3d/renderer.js';

/**
 * Compile the scene's programs (r188 rewritten compileAsync avoids frame-state / depth-target leaks)
 * and optionally pre-warm WebGPU compute pipelines via `compileComputeAsync()`, then render one
 * frame so textures upload too.
 * @param {{render?:boolean, timeoutMs?:number, computeNodes?:object|object[]}} [o]
 * @returns {Promise<number>} milliseconds spent
 */
export async function warmup(renderer, scene, camera, o = {}) {
    const t0 = performance.now();
    // On WebGPURenderer's WebGL2 backend, compileAsync compiles shaders synchronously on the
    // main thread and can freeze the tab. Skip upfront compile there and let draws compile lazily.
    if (renderer.backend && !renderer.backend.isWebGPUBackend) {
        return performance.now() - t0;
    }
    const timeout = o.timeoutMs ?? 8000;
    const tasks = [];
    if (renderer.compileAsync) tasks.push(renderer.compileAsync(scene, camera));
    else if (renderer.compile) tasks.push(Promise.resolve(renderer.compile(scene, camera)));
    if (o.computeNodes) tasks.push(warmupCompute(renderer, o.computeNodes, timeout));
    if (tasks.length > 0) {
        await Promise.race([Promise.allSettled(tasks), new Promise((r) => setTimeout(r, timeout))]);
    }
    if (o.render !== false) {
        try { renderer.render(scene, camera); } catch { /* lost context: the real loop reports it */ }
    }
    return performance.now() - t0;
}
