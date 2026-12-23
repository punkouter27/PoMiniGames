// r188Features.js — Unified Three.js r184–r188 WebGPU/TSL feature helpers and catalog.
// Zero top-level `three-eco` imports so Node unit tests import this module directly;
// browser addons load lazily via dynamic import (or accept injected classes for testing).

export const R188_FEATURE_CATALOG = Object.freeze([
    { id: 1, name: 'GPUTimer batched readbacks (replaces trackTimestamp)', version: 'r188', module: 'renderer.js', games: ['PoBrawl', 'PoMarbleRace'] },
    { id: 2, name: 'Rewritten frame-safe compileAsync() + MRT unlock', version: 'r188', module: 'warmup.js', games: ['PoBrawl', 'PoCabinet', 'PoCapitol'] },
    { id: 3, name: 'Shared BatchedMesh node builds', version: 'r188', module: 'bvhBatchedMesh.js', games: ['PoVoxelStrike', 'PoCapitol', 'PoCabinet'] },
    { id: 4, name: 'Occlusion-aware irradiance, multi-bounce AO & ambient/hemi specular', version: 'r188', module: 'postStack.js', games: ['PoBrawl', 'PoCabinet', 'PoCapitol', 'PoMarbleRace'] },
    { id: 5, name: 'WebGPU renderer-level dithering', version: 'r188', module: 'renderer.js', games: ['All 3D'] },
    { id: 6, name: 'Tighter bind-group & dispose() cleanup', version: 'r188', module: 'dispose.js', games: ['All 3D'] },
    { id: 7, name: 'GPU resource leak auditing (snapshotGpuResources / diffGpuResources)', version: 'r188', module: 'dispose.js', games: ['All 3D'] },
    { id: 8, name: 'LOD.transition crossfade & TSL lodDither', version: 'r188', module: 'r188Features.js', games: ['PoEcosystem', 'PoVoxelStrike', 'PoCabinet', 'PoCapitol'] },
    { id: 9, name: 'compileComputeAsync() pipeline warm-up', version: 'r188', module: 'renderer.js', games: ['PoMarbleRace', 'PoVoxelStrike', 'PoEcosystem'] },
    { id: 10, name: 'Gaussian Splatting Mip-Splatting & native GaussianSplat loader', version: 'r186-r188', module: 'splats.js', games: ['PoCabinet'] },
    { id: 11, name: 'Stochastic Screen-Space Reflections (SSR)', version: 'r188', module: 'postStack.js', games: ['PoBrawl', 'PoCabinet'] },
    { id: 12, name: 'Baked GI: LightMapper & LightProbeGrid Voxel Baker', version: 'r187-r188', module: 'r188Features.js', games: ['PoBrawl', 'PoCapitol'] },
    { id: 13, name: 'Cube-target PMREMGenerator (no CubeUVReflectionMapping)', version: 'r187', module: 'r188Features.js', games: ['PoMarbleRace', 'PoCabinet', 'PoCapitol', 'ConnectFive'] },
    { id: 14, name: 'EON rough diffuse BRDF (diffuseRoughness)', version: 'r187', module: 'r188Features.js', games: ['PoVoxelStrike', 'PoBrawl', 'PoCapitol'] },
    { id: 15, name: 'Physical SkyMesh presets & volumetric height fog', version: 'r186-r188', module: 'r188Features.js', games: ['PoEcosystem', 'PoVoxelStrike', 'PoCapitol'] },
    { id: 16, name: 'Native WebGPU Forward+ ClusteredLighting', version: 'r185', module: 'clusteredLights.js', games: ['PoMarbleRace', 'PoCapitol', 'PoVoxelStrike'] },
    { id: 17, name: 'Impostor / ImpostorAtlas distant LOD cards', version: 'r188', module: 'r188Features.js', games: ['PoEcosystem', 'PoCapitol', 'PoCabinet'] },
    { id: 18, name: 'Retroreflective materials (retroreflectivity)', version: 'r186', module: 'r188Features.js', games: ['PoMarbleRace', 'PoCabinet', 'PoRacer'] },
    { id: 19, name: 'Multiple-scattering GGX metallic calibration', version: 'r185', module: 'r188Features.js', games: ['PoMarbleRace', 'PoBrawl', 'PoCabinet'] },
    { id: 20, name: 'BackgroundBlurGenerator menu/hero backdrops', version: 'r185', module: 'r188Features.js', games: ['PoBrawl', 'PoMarbleRace'] },
]);

export const SKY_PRESETS = Object.freeze({
    goldenHour: Object.freeze({ turbidity: 6.5, rayleigh: 2.2, mieCoefficient: 0.008, mieDirectionalG: 0.82, elevation: 12, azimuth: 145 }),
    overcast: Object.freeze({ turbidity: 10.0, rayleigh: 1.4, mieCoefficient: 0.015, mieDirectionalG: 0.72, elevation: 38, azimuth: 180 }),
    dusk: Object.freeze({ turbidity: 8.5, rayleigh: 3.1, mieCoefficient: 0.012, mieDirectionalG: 0.86, elevation: 4, azimuth: 255 }),
    aurora: Object.freeze({ turbidity: 2.5, rayleigh: 0.9, mieCoefficient: 0.003, mieDirectionalG: 0.65, elevation: -6, azimuth: 10 }),
});

/**
 * Item 8: Build a `THREE.LOD` with r188 `lod.transition = true` smooth crossfading.
 * Optionally wires TSL `lodDither()` onto level materials when `TSL.lodDither` is provided.
 *
 * @param {object} THREE
 * @param {Array<{object:object, distance:number, hysteresis?:number}>} levels
 * @param {{TSL?:object, transition?:boolean, dither?:boolean}} [opts]
 */
export function createCrossfadeLod(THREE, levels = [], opts = {}) {
    if (typeof THREE?.LOD !== 'function') return null;
    const lod = new THREE.LOD();
    const useTransition = opts.transition ?? true;
    lod.transition = useTransition;
    const tsl = opts.TSL ?? null;
    const attachDither = !!opts.dither && useTransition && typeof tsl?.lodDither === 'function';

    for (const lvl of levels) {
        if (!lvl?.object) continue;
        const dist = Number(lvl.distance) || 0;
        const hyst = Number(lvl.hysteresis ?? 0.1);
        lod.addLevel(lvl.object, dist, hyst);
        if (attachDither) {
            const apply = (obj) => {
                const mats = Array.isArray(obj.material) ? obj.material : obj.material ? [obj.material] : [];
                for (const m of mats) {
                    if (m && !m.userData?.__poLodDither) {
                        const ditherNode = tsl.lodDither();
                        m.alphaTestNode = ditherNode;
                        m.userData = { ...(m.userData ?? {}), __poLodDither: true };
                    }
                }
            };
            if (typeof lvl.object.traverse === 'function') lvl.object.traverse(apply);
            else apply(lvl.object);
        }
    }
    return lod;
}

/**
 * Item 10: Lazy-load three.js native WebGPU `GaussianSplat` + format loader (`.ksplat`/`.splat`/`.ply`).
 */
export async function loadNativeGaussianSplat(url, opts = {}) {
    const ext = String(url ?? '').split('?')[0].toLowerCase();
    const SplatClass = opts.GaussianSplatClass ?? (await import('three-eco/addons/objects/GaussianSplat.js')).GaussianSplat;
    let LoaderClass = opts.LoaderClass ?? null;
    if (!LoaderClass) {
        if (ext.endsWith('.ksplat')) LoaderClass = (await import('three-eco/addons/loaders/KSPLATLoader.js')).KSPLATLoader;
        else if (ext.endsWith('.splat')) LoaderClass = (await import('three-eco/addons/loaders/SPLATLoader.js')).SPLATLoader;
        else LoaderClass = (await import('three-eco/addons/loaders/GaussianSplatPLYLoader.js')).GaussianSplatPLYLoader;
    }
    const loader = new LoaderClass();
    const data = await loader.loadAsync(url);
    const splat = data?.isMesh || data?.dispose ? data : new SplatClass(data);
    return {
        object: splat,
        dispose() {
            try { splat?.dispose?.(); } catch { /* already disposed */ }
        },
    };
}

/**
 * Item 12: Create and bake a diffuse GI `LightProbeGrid` (r188 Voxel Baker) on WebGPU.
 * Degrades cleanly to `{ enabled: false, grid: null, dispose() {} }` on WebGL2 or low tier.
 */
export async function createBakedGiProbeGrid(renderer, scene, opts = {}) {
    if (!renderer?.backend?.isWebGPUBackend || (opts.tier ?? 'high') === 'low') {
        return { enabled: false, grid: null, dispose() {} };
    }
    try {
        const GridClass = opts.LightProbeGridClass ?? (await import('three-eco/addons/lighting/LightProbeGrid.js')).LightProbeGrid;
        const BakerClass = opts.LightProbeGridVoxelBakerClass ?? (await import('three-eco/addons/lighting/LightProbeGridVoxelBaker.js')).LightProbeGridVoxelBaker;
        const width = opts.width ?? 24;
        const height = opts.height ?? 10;
        const depth = opts.depth ?? 24;
        const probes = opts.probes ?? [4, 2, 4];
        const grid = new GridClass(width, height, depth, probes[0], probes[1], probes[2]);
        if (opts.center && grid.position?.set) grid.position.set(opts.center[0], opts.center[1], opts.center[2]);
        const baker = new BakerClass(renderer, scene, opts.bakerOptions);
        if (typeof baker.bake === 'function') await baker.bake(grid);
        scene?.add?.(grid);
        return {
            enabled: true,
            grid,
            dispose() {
                try { scene?.remove?.(grid); } catch { /* */ }
                try { baker?.dispose?.(); } catch { /* */ }
                try { grid?.dispose?.(); } catch { /* */ }
            },
        };
    } catch {
        return { enabled: false, grid: null, dispose() {} };
    }
}

/**
 * Item 12: Run three r187+ `LightMapper` diffuse light baking for static scene meshes.
 */
export async function bakeStaticLightMap(renderer, scene, opts = {}) {
    if (!renderer?.backend?.isWebGPUBackend || (opts.tier ?? 'high') === 'low') {
        return { enabled: false, mapper: null, dispose() {} };
    }
    try {
        const MapperClass = opts.LightMapperClass ?? (await import('three-eco/addons/lighting/LightMapper.js')).LightMapper;
        const mapper = new MapperClass(renderer, scene, opts.options);
        if (typeof mapper.bake === 'function') await mapper.bake();
        return {
            enabled: true,
            mapper,
            dispose() {
                try { mapper?.dispose?.(); } catch { /* */ }
            },
        };
    } catch {
        return { enabled: false, mapper: null, dispose() {} };
    }
}

/**
 * Item 13: Build a cube-target PMREM environment map (r187+ native cube render targets,
 * replacing removed `CubeUVReflectionMapping`). Cleans up the generator and optional source texture.
 */
export function createCubePmremEnv(THREE, renderer, sourceTexture, opts = {}) {
    if (!THREE?.PMREMGenerator || !renderer || !sourceTexture) {
        return {
            renderTarget: null,
            texture: sourceTexture ?? null,
            dispose() { if (opts.disposeSource) sourceTexture?.dispose?.(); },
        };
    }
    const pmrem = new THREE.PMREMGenerator(renderer);
    let renderTarget = null;
    try {
        pmrem.compileEquirectangularShader?.();
        renderTarget = opts.fromCubemap
            ? pmrem.fromCubemap(sourceTexture)
            : pmrem.fromEquirectangular(sourceTexture);
        if (renderTarget?.texture) {
            if (THREE.LinearMipmapLinearFilter !== undefined) {
                renderTarget.texture.minFilter = THREE.LinearMipmapLinearFilter;
            }
            if (THREE.LinearFilter !== undefined) {
                renderTarget.texture.magFilter = THREE.LinearFilter;
            }
            renderTarget.texture.userData = { ...(renderTarget.texture.userData ?? {}), cubePmrem: true };
        }
    } finally {
        try { pmrem.dispose?.(); } catch { /* */ }
        if (opts.disposeSource) {
            try { sourceTexture.dispose?.(); } catch { /* */ }
        }
    }
    return {
        renderTarget,
        texture: renderTarget?.texture ?? sourceTexture,
        dispose() {
            try { renderTarget?.dispose?.(); } catch { /* */ }
        },
    };
}

/**
 * Item 14: Apply r187 EON rough diffuse BRDF (`diffuseRoughness`) onto a material or options bag.
 */
export function applyEonRoughDiffuse(material, roughness = 0.85) {
    if (!material) return material;
    const v = Math.max(0, Math.min(1, Number(roughness)));
    material.diffuseRoughness = v;
    if (material.userData !== undefined) {
        material.userData = { ...material.userData, eonDiffuse: v };
    }
    return material;
}

/**
 * Item 15: Create an r188 `SkyMesh` configured from a curated atmosphere preset.
 */
export async function createPhysicalSky(THREE, presetName = 'goldenHour', opts = {}) {
    const preset = { ...(SKY_PRESETS[presetName] ?? SKY_PRESETS.goldenHour), ...(opts.overrides ?? {}) };
    try {
        const SkyClass = opts.SkyMeshClass ?? (await import('three-eco/addons/objects/SkyMesh.js')).SkyMesh;
        const sky = new SkyClass();
        sky.scale?.setScalar?.(opts.scale ?? 4500);
        const u = sky.material?.uniforms ?? sky;
        if (u.turbidity?.value !== undefined) u.turbidity.value = preset.turbidity;
        else if ('turbidity' in sky) sky.turbidity = preset.turbidity;
        if (u.rayleigh?.value !== undefined) u.rayleigh.value = preset.rayleigh;
        else if ('rayleigh' in sky) sky.rayleigh = preset.rayleigh;
        if (u.mieCoefficient?.value !== undefined) u.mieCoefficient.value = preset.mieCoefficient;
        else if ('mieCoefficient' in sky) sky.mieCoefficient = preset.mieCoefficient;
        if (u.mieDirectionalG?.value !== undefined) u.mieDirectionalG.value = preset.mieDirectionalG;
        else if ('mieDirectionalG' in sky) sky.mieDirectionalG = preset.mieDirectionalG;

        const sunPos = opts.sunPosition ?? (THREE?.Vector3 ? new THREE.Vector3() : { x: 0, y: 1, z: 0 });
        if (sunPos?.setFromSphericalCoords) {
            const phi = ((90 - preset.elevation) * Math.PI) / 180;
            const theta = (preset.azimuth * Math.PI) / 180;
            sunPos.setFromSphericalCoords(1, phi, theta);
        }
        if (u.sunPosition?.value?.copy) u.sunPosition.value.copy(sunPos);
        return {
            sky,
            preset,
            sunPosition: sunPos,
            dispose() {
                try { sky.geometry?.dispose?.(); } catch { /* */ }
                try { sky.material?.dispose?.(); } catch { /* */ }
            },
        };
    } catch {
        return { sky: null, preset, sunPosition: null, dispose() {} };
    }
}

/**
 * Item 15: Volumetric height-fog density helper + optional TSL node factory.
 */
export function createVolumetricFogConfig(opts = {}) {
    const tier = opts.tier ?? 'high';
    if (tier === 'low') {
        return { enabled: false, density: 0, heightFalloff: 0, baseHeight: 0, maxOpacity: 0, steps: 0 };
    }
    return {
        enabled: true,
        density: opts.density ?? (tier === 'high' ? 0.018 : 0.012),
        heightFalloff: opts.heightFalloff ?? 0.065,
        baseHeight: opts.baseHeight ?? 0.0,
        maxOpacity: opts.maxOpacity ?? 0.82,
        steps: tier === 'high' ? 12 : 6,
    };
}

export function createVolumetricFogNode(TSL, opts = {}) {
    const cfg = createVolumetricFogConfig(opts);
    if (!cfg.enabled || !TSL?.positionWorld || !TSL?.float) return null;
    const { float, exp, clamp, max } = TSL;
    const height = max(TSL.positionWorld.y.sub(float(cfg.baseHeight)), float(0));
    return clamp(exp(height.mul(float(-cfg.heightFalloff))).mul(float(cfg.density * 18)), float(0), float(cfg.maxOpacity));
}

/**
 * Item 17: Pair a hero mesh with a multi-angle `Impostor` card inside a smooth crossfading `LOD`.
 */
export async function createImpostorLod(THREE, heroObject, opts = {}) {
    const nearDistance = opts.nearDistance ?? 0;
    const impostorDistance = opts.impostorDistance ?? 90;
    const hysteresis = opts.hysteresis ?? 0.12;
    let atlas = null;
    let impostor = null;
    try {
        const ImpostorClass = opts.ImpostorClass ?? (await import('three-eco/addons/objects/Impostor.js')).Impostor;
        const AtlasClass = opts.ImpostorAtlasClass ?? (await import('three-eco/addons/utils/ImpostorAtlas.js')).ImpostorAtlas;
        atlas = new AtlasClass(heroObject, opts.atlasOptions);
        impostor = new ImpostorClass(atlas);
    } catch {
        impostor = null;
    }
    const levels = [{ object: heroObject, distance: nearDistance, hysteresis }];
    if (impostor) levels.push({ object: impostor, distance: impostorDistance, hysteresis });
    const lod = createCrossfadeLod(THREE, levels, { transition: true, TSL: opts.TSL, dither: opts.dither });
    return {
        lod,
        impostor,
        atlas,
        dispose() {
            try { impostor?.dispose?.(); } catch { /* */ }
            try { atlas?.dispose?.(); } catch { /* */ }
        },
    };
}

/**
 * Item 18: Apply r186 `retroreflectivity` onto a material (road stripes, hazard signs, chevrons).
 */
export function applyRetroreflectivity(material, strength = 0.85) {
    if (!material) return material;
    const v = Math.max(0, Math.min(1, Number(strength)));
    material.retroreflectivity = v;
    if (material.userData !== undefined) {
        material.userData = { ...material.userData, retroreflective: v };
    }
    return material;
}

/**
 * Item 19: Calibrate metallic PBR materials for r185+ multiple-scattering GGX specular
 * and r188 `AmbientLight`/`HemisphereLight` specular reflections.
 */
export function calibratePbrMetal(material, { metalness = 0.88, roughness = 0.24, clearcoat = 0.0, clearcoatRoughness = 0.08 } = {}) {
    if (!material) return material;
    material.metalness = Math.max(0, Math.min(1, Number(metalness)));
    material.roughness = Math.max(0.02, Math.min(1, Number(roughness)));
    if (clearcoat > 0 && 'clearcoat' in material) {
        material.clearcoat = Math.max(0, Math.min(1, Number(clearcoat)));
        material.clearcoatRoughness = Math.max(0.02, Math.min(1, Number(clearcoatRoughness)));
    }
    if (material.userData !== undefined) {
        material.userData = { ...material.userData, pbrMetalCalibrated: true };
    }
    return material;
}

/**
 * Item 20: Blur an environment/sky texture using r185+ `BackgroundBlurGenerator`.
 * Falls back cleanly to setting `scene.backgroundBlurriness`.
 */
export function createBlurredBackdrop(THREE, renderer, texture, blurriness = 0.55) {
    const b = Math.max(0, Math.min(1, Number(blurriness)));
    let renderTarget = null;
    if (renderer && texture && typeof THREE?.BackgroundBlurGenerator === 'function') {
        try {
            const gen = renderer._backgroundBlurGenerator ?? new THREE.BackgroundBlurGenerator(renderer);
            renderer._backgroundBlurGenerator = gen;
            renderTarget = gen.fromTexture(texture, b);
        } catch {
            renderTarget = null;
        }
    }
    const resultTexture = renderTarget?.texture ?? texture ?? null;
    return {
        renderTarget,
        texture: resultTexture,
        blurriness: b,
        apply(scene) {
            if (!scene) return;
            if (resultTexture) scene.background = resultTexture;
            if (!renderTarget) scene.backgroundBlurriness = b;
        },
        dispose() {
            try { renderTarget?.dispose?.(); } catch { /* */ }
        },
    };
}
