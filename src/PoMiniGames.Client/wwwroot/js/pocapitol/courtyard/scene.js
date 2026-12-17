// pocapitol/courtyard/scene.js — the Courtyard map's picture: a scanned courtyard, third person.
//
// The courtyard is one Gaussian splat (models/pocapitol/courtyard/courtyard.ksplat, a light
// courtyard-low.ksplat first) drawn by platform/3d/splats.js, in game space already: metres, y up,
// the floor at 0 by the entrance, no rotation to apply. Everything on it is Capitol's own: the people
// are crowd.js figures, the dust and sparks bursts.js, the gas and smoke particles.js, the scuffs
// decals.js. The mesh of the same scan (courtyard.glb) is the fallback when the splat will not load,
// and what `?courtyardMesh` draws.
//
// A splat has colour and no surfaces, so the draw order is the House map's: solids (people, rounds)
// write depth, the splat blends over them back to front against that depth, and anything see-through
// (smoke, sparks, floor marks) is drawn last. The frame goes through FXAA, not a multisampled canvas
// (bursts.js drawn into one came out as a grid of stale tiles on a Snapdragon X laptop).
//
// The object returned has the same surface as scene.js's, which is all index.js knows of it.
import * as THREE from 'three-eco/webgpu';
import * as TSL from 'three-eco/tsl';
import { createCrowd } from '../crowd.js';
import { softTexture } from '../look.js';
import { createParticles } from '../particles.js';
import { createBursts } from '../bursts.js';
import { createDecals } from '../decals.js';
import { groundHeight, walkable, MAX_POLICE } from '../world.js';
import { CROWD } from './map.js';
import { loadSplat } from '../../platform/3d/splats.js';
import { createStage } from '../../platform/stage/stage.js';
import { buildOccluder, disposeGltf } from './occluder.js';
import { prepareMeshScan } from './meshscan.js';
import { createOptimizedGltfLoader } from '../../platform/storage/ktx2MeshoptLoader.js';
import { createRenderer, attachRenderer, webgpuAvailable } from '../../platform/3d/renderer.js';
import { fxaa } from 'three-eco/addons/tsl/display/FXAANode.js';

const SPLAT = 'models/pocapitol/courtyard/courtyard.ksplat', SPLAT_LOW = 'models/pocapitol/courtyard/courtyard-low.ksplat';
const MESH = 'models/pocapitol/courtyard/courtyard.glb';
const SKY = '#b3c3d3';
/**
 * What is drawn of the scan. The light file first (6 MB, in within a second or two), then the full one
 * (36 MB) behind it. Past `near` metres only that share of the file's gaussians is drawn, most
 * important first, so the far lawn thins out rather than goes dark; the frame rate moves `near`
 * between the two `adapt` distances.
 */
const LEVELS = {
    low: { splats: 300000, draw: 300000, near: 3 },
    full: { splats: 2000000, draw: 900000, near: 4, adapt: [2, 9] },
};
const SLOW_FRAME = 0.036, FAST_FRAME = 0.024;
// The camera starts a few metres behind the raider, which is inside the building's glass door and canopy:
// the glass and piers a metre or two from the lens drew as one grey, hazy sheet over the top of the view.
const NEAR_FADE = { from: 2.4, to: 4.6 };
const INTRO_SECONDS = 3.2, CAMERA_BACK = 6.5, CAMERA_UP = 3.7;

/**
 * @param host    the element the canvas goes in
 * @param figure  crowd.js loadFigure()
 * @param bounds  [minX, minZ, maxX, maxZ] of the nav grid, for the depth occluder
 * @param entrance {x, z, r} of the doorway: the occluder leaves it clear
 * @param onScan  (percent 0..100, label) while a file downloads, (null) when it is in
 * @returns the view index.js drives; rejects if neither the splat nor the mesh will load
 */
export async function createCourtyardScene(host, { figure, onScan = null, bounds = null, entrance = null } = {}) {
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(SKY);
    const forceWebGL = !(await webgpuAvailable()) || /[?&]capitolGl/.test(location.search) || (() => { try { return Boolean(localStorage.getItem('pominigames:pocapitol-gl')); } catch { return false; } })();
    // The scan's colours are the courtyard as the camera saw it, so nothing is tone-mapped.
    const renderer = await createRenderer(THREE, { api: 'webgpu', forceWebGL, antialias: false, tone: 'none', shadows: false, clearColor: SKY });
    const isWebGPU = Boolean(renderer.backend?.isWebGPUBackend);
    renderer.domElement.tabIndex = 0;
    renderer.domElement.setAttribute('aria-label', 'PoCapitol Courtyard map, third person. Click to aim.');
    const camera = new THREE.PerspectiveCamera(52, 1, 0.1, 400);
    camera.layers.enable(1);            // crowd.js keeps its see-through parts on layer 1
    scene.add(camera);

    // Daylight: a sky-and-grass fill and one sun. No shadow maps: the scan carries its own, and
    // the blob under each figure grounds it.
    scene.add(new THREE.HemisphereLight('#e4edf7', '#7a7a63', 2.3));
    const sun = new THREE.DirectionalLight('#fff3df', 1.6);
    sun.position.set(-14, 30, 10);
    scene.add(sun);
    // Lights that only ever flash, all present from the start at zero so the light count never changes.
    const muzzleLight = new THREE.PointLight('#ffd590', 0, 14, 2);
    const blastLight = new THREE.PointLight('#fff2dc', 0, 34, 1.6);
    scene.add(muzzleLight, blastLight);

    const time = { value: 0 };
    const shadowBlob = softTexture('shadow');
    const crowd = createCrowd(scene, CROWD + MAX_POLICE + 8, { time, groundHeight, shadowTexture: shadowBlob, figure, wind: null, signs: [], detail: { value: 1 }, isWebGPU });
    const particles = createParticles(scene);
    particles.illuminate(new THREE.Vector3(-0.4, 0.85, 0.3), 0.8, []);
    const bursts = createBursts(scene, { capacity: 9000 });
    const decals = createDecals(scene, { capacity: 160 });

    const tracerMaterial = new THREE.MeshBasicMaterial({ color: new THREE.Color('#ffe9a8').multiplyScalar(3) });
    const tracers = new THREE.InstancedMesh(new THREE.BoxGeometry(0.06, 0.06, 0.9), tracerMaterial, 64);
    tracers.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    tracers.frustumCulled = false; tracers.count = 0; tracers.layers.set(1);
    scene.add(tracers);
    let tracerMode = 'luminous';
    const canMaterial = new THREE.MeshStandardMaterial({ color: '#3b4038', roughness: 0.6, metalness: 0.3 });
    const cans = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.06, 0.06, 0.22, 8), canMaterial, 6);
    cans.frustumCulled = false; cans.count = 0;
    scene.add(cans);
    const ringMaterial = new THREE.MeshBasicMaterial({ color: '#7fd0ff', transparent: true, opacity: 0.85, depthWrite: false, side: THREE.DoubleSide });
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.55, 0.72, 32).rotateX(-Math.PI / 2), ringMaterial);
    ring.visible = false;
    scene.add(ring);

    const stage = createStage({ kind: '3d', container: host, maxDpr: 1.6, maxPixels: 1e9, maxDt: Infinity, exclude: ['shake'] });
    const gfx = attachRenderer(stage, renderer, { camera });
    gfx?.resize?.();
    stage.resize();

    // ---- the scan: the splat, or its mesh
    let cloud = null, cloudFile = '', mesh = null, meshTriangles = null, wanted = 'full', loading = 0, disposed = false;
    let lod = { near: LEVELS.low.near, floor: 0.08 };
    const wantMesh = /[?&]courtyardMesh/.test(location.search);
    const wantOccluder = !wantMesh && Boolean(bounds) && !/[?&]courtyardNoOccluder/.test(location.search);
    let occluder = null, occluderOn = true;
    async function loadCloud(file) {
        const settings = LEVELS[file], token = ++loading, range = { near: settings.near, floor: 0.08 };
        const made = await loadSplat(THREE, TSL, file === 'low' ? SPLAT_LOW : SPLAT, {
            matrix: new THREE.Matrix4(), maxSplats: settings.splats, maxDraw: settings.draw, lod: range,
            toneMapped: false, name: 'courtyard-scan', nearFade: NEAR_FADE,
            onProgress: p => { if (token === loading) onScan?.(Number(p) || 0, file === 'low' ? 'Loading the courtyard' : 'Loading full detail'); },
        });
        if (disposed || token !== loading) { made.dispose(); return false; }
        made.object.renderOrder = 0;
        scene.add(made.object);
        made.warmSort?.(camera);
        cloud?.dispose();
        cloud = made; cloudFile = file; lod = range;
        onScan?.(null);
        return true;
    }
    async function loadMesh() {
        const { loader, dispose } = await createOptimizedGltfLoader(renderer);
        onScan?.(0, 'Loading the courtyard mesh');
        const gltf = await loader.loadAsync(MESH, event => { if (event.total) onScan?.(event.loaded / event.total, 'Loading the courtyard mesh'); });
        dispose();
        if (disposed) { disposeGltf(gltf.scene); return; }
        mesh = gltf.scene;
        mesh.name = 'courtyard-mesh';
        meshTriangles = prepareMeshScan(THREE, TSL, mesh);
        scene.add(mesh);
        onScan?.(null);
    }
    // The same scan's mesh, drawn as depth only (no colour) so the splat stays the surface you see.
    async function loadOccluder() {
        const { loader, dispose } = await createOptimizedGltfLoader(renderer);
        const gltf = await loader.loadAsync(MESH);
        dispose();
        if (disposed) { disposeGltf(gltf.scene); return; }
        const made = buildOccluder(THREE, TSL, gltf.scene, bounds, entrance && { x: entrance.x, z: entrance.z, r: entrance.r + 4 });
        disposeGltf(gltf.scene);
        if (!made) return;
        occluder = made;
        made.visible = occluderOn;
        scene.add(made);
    }
    if (wantMesh) await loadMesh();
    else {
        try {
            await loadCloud('low');
            if (wantOccluder) loadOccluder().catch(error => console.warn('[PoCapitol] courtyard depth occluder unavailable, figures show through walls:', error));
            // The full file behind whatever is on screen; if it will not load, the light one stays.
            loadCloud('full').catch(error => { console.warn('[PoCapitol] full courtyard scan unavailable, keeping the light one:', error); onScan?.(null); });
        } catch (error) {
            console.warn('[PoCapitol] courtyard splat unavailable, drawing the mesh:', error);
            await loadMesh();
        }
    }

    // The scene to a texture, then to the canvas through the renderer's output transform and FXAA.
    let pipeline = null;
    try {
        pipeline = new THREE.RenderPipeline(renderer);
        pipeline.outputColorTransform = false;
        pipeline.outputNode = fxaa(TSL.renderOutput(TSL.pass(scene, camera)));
    } catch (error) {
        console.warn('[PoCapitol] courtyard: no anti-aliasing pass, drawing straight to the canvas:', error);
        pipeline = null;
    }

    // ---- per frame
    const pose = new THREE.Object3D(), dir = new THREE.Vector3(), target = new THREE.Vector3(), desired = new THREE.Vector3(), look = new THREE.Vector3();
    const introFrom = new THREE.Vector3(), introAt = new THREE.Vector3(), raycaster = new THREE.Raycaster();
    const reacted = new WeakSet(), intro = { active: false, t: 0 };
    let clock = 0, fxClock = 0, calm = false, footage = 0, shake = 0, sceneFlash = 0, cameraReady = false;
    let frameTime = 1 / 60, paceAt = 0, fov = 52;

    /** Moves how much of the lawn is drawn in full with the frame rate: a slow frame thins the far end, never the resolution. */
    function pace(seconds, running) {
        const adapt = LEVELS[wanted]?.adapt;
        if (!adapt || !cloud || cloudFile !== wanted || !running) return;
        frameTime += (Math.min(0.2, seconds) - frameTime) * 0.08;
        paceAt += seconds;
        if (paceAt < 0.6) return;
        paceAt = 0;
        const next = frameTime > SLOW_FRAME ? Math.max(adapt[0], lod.near * 0.86) : frameTime < FAST_FRAME ? Math.min(adapt[1], lod.near * 1.07) : lod.near;
        if (Math.abs(next - lod.near) < 0.01) return;
        lod.near = next;
        cloud.warmSort?.(camera);
    }

    function react(e) {
        const floor = groundHeight(e.x, e.z);
        bursts.react(e, floor, calm);
        decals.react(e, floor);
        if (e.type === 'gunshot') {
            muzzleLight.position.set(e.x, floor + 1.4, e.z);
            muzzleLight.intensity = calm ? 6 : 40;
        } else if (e.type === 'grenade' || e.type === 'flash') {
            const big = e.type === 'grenade';
            blastLight.position.set(e.x, floor + 1.6, e.z);
            blastLight.intensity = calm ? 10 : big ? 260 : 150;
            sceneFlash = Math.max(sceneFlash, calm ? 0.04 : big ? 0.4 : 0.25);
            shake = Math.max(shake, big ? 0.8 : 0.4);
        }
    }

    /**
     * Draw one frame.
     * @param state    the attempt (courtyard/sim.js)
     * @param yaw      which way the raider faces (0 looks down -z, positive turns left)
     * @param pitch    radians up
     * @param moving   whether the raider is walking
     * @param dt       seconds to move the picture on
     */
    function render(state, yaw, pitch, moving, dt, options = {}) {
        const running = state.status === 'active';
        clock += dt; time.value = clock;
        if (running) fxClock += dt;
        pace(dt, running);

        const inspected = options.inspectedUnit;
        ring.visible = Boolean(inspected);
        if (inspected) ring.position.set(inspected.x, groundHeight(inspected.x, inspected.z) + 0.05, inspected.z);

        for (const e of state.events) {
            if (reacted.has(e)) continue;
            reacted.add(e); react(e);
        }
        muzzleLight.intensity *= Math.exp(-dt * 26);
        blastLight.intensity *= Math.exp(-dt * 9);
        sceneFlash *= Math.exp(-dt * 12);
        shake *= Math.exp(-dt * 5);
        cloud?.setLighting?.({ flash: sceneFlash < 0.004 ? 0 : sceneFlash });

        // The camera rides behind the raider; if a wall is in the way it comes in along the line to them.
        const p = state.player, floor = groundHeight(p.x, p.z);
        target.set(p.x, floor + 1.65, p.z);
        desired.set(p.x + Math.sin(yaw) * CAMERA_BACK, floor + CAMERA_UP + pitch * 3, p.z + Math.cos(yaw) * CAMERA_BACK);
        const reach = Math.hypot(desired.x - p.x, desired.z - p.z);
        for (let back = 0.6; back <= reach; back += 0.4) {
            const k = back / reach, x = p.x + (desired.x - p.x) * k, z = p.z + (desired.z - p.z) * k;
            if (!walkable(x, z)) { const keep = Math.max(2, back - 0.5) / reach; desired.x = p.x + (desired.x - p.x) * keep; desired.z = p.z + (desired.z - p.z) * keep; desired.y = floor + 2.2 + pitch * 2; break; }
        }
        look.set(p.x - Math.sin(yaw) * 10, floor + 1.5 - pitch * 5, p.z - Math.cos(yaw) * 10);
        if (moving && !calm && running) desired.y += Math.abs(Math.sin(clock * 8.5)) * 0.05;
        camera.position.copy(desired);
        cameraReady = true;
        camera.lookAt(look);
        // The opening shot: down from over the far lawn, back to the raider's shoulder.
        if (intro.active) {
            intro.t += dt;
            if (intro.t >= INTRO_SECONDS) intro.active = false;
            else {
                const k = intro.t / INTRO_SECONDS, ease = k * k * (3 - 2 * k);
                introFrom.set(p.x + Math.sin(yaw + Math.PI) * 30, floor + 26, p.z + Math.cos(yaw + Math.PI) * 30);
                camera.position.copy(introFrom).lerp(desired, ease);
                introAt.set(p.x - Math.sin(yaw) * 22, floor, p.z - Math.cos(yaw) * 22).lerp(look, ease);
                camera.lookAt(introAt);
            }
        }
        if (shake > 0.01 && !calm) { camera.translateX(Math.sin(clock * 47) * shake * 0.05); camera.translateY(Math.sin(clock * 61 + 1) * shake * 0.05); }
        if (footage > 0.01 && !calm) camera.rotateZ(Math.sin(clock * 0.9) * 0.006 * footage);
        camera.updateMatrixWorld();

        host.dataset.actorCount = crowd.update(state, yaw, moving, camera.position);

        const shots = tracerMode === 'off' ? 0 : Math.min(state.shots.length, 64);
        for (let i = 0; i < shots; i++) {
            const shot = state.shots[i];
            pose.position.set(shot.x, shot.y ?? 1.35, shot.z); pose.rotation.set(0, Math.atan2(shot.dx, shot.dz), 0);
            pose.scale.setScalar(tracerMode === 'stealth' ? 0.45 : 1); pose.updateMatrix();
            tracers.setMatrixAt(i, pose.matrix);
        }
        tracers.count = shots; tracers.instanceMatrix.needsUpdate = true;

        let can = 0;
        for (const effect of state.effects) {
            if (effect.type !== 'grenade' || can >= 6) continue;
            pose.position.set(effect.x, groundHeight(effect.x, effect.z) + 1.2 + Math.sin(Math.PI * Math.min(1, 1 - effect.life / effect.span)) * 1.6, effect.z);
            pose.rotation.set(clock * 9, clock * 5, 0); pose.scale.setScalar(1); pose.updateMatrix();
            cans.setMatrixAt(can++, pose.matrix);
        }
        if (can || cans.count) cans.instanceMatrix.needsUpdate = true;
        cans.count = can;

        particles.update(state.effects, state.elapsed, 0.9, calm, { x: -2, z: 1 }, 0);
        bursts.update(fxClock, camera, renderer.domElement.height, groundHeight(camera.position.x, camera.position.z));
        decals.update(0.9, running ? dt : 0);
        cloud?.update(camera);
        if (pipeline) pipeline.render(); else renderer.render(scene, camera);
    }

    function aim(state, yaw) { return { x: -Math.sin(yaw), z: -Math.cos(yaw) }; }

    function pickUnit(clientX, clientY, state) {
        if (!state) return null;
        const rect = renderer.domElement.getBoundingClientRect();
        raycaster.setFromCamera({ x: ((clientX - rect.left) / rect.width) * 2 - 1, y: -((clientY - rect.top) / rect.height) * 2 + 1 }, camera);
        const hit = new THREE.Vector3();
        if (!raycaster.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), hit)) return null;
        let best = null, bestDistance = 2.8;
        for (const actor of [...state.companions, ...state.enemies]) {
            const d = Math.hypot(actor.x - hit.x, actor.z - hit.z);
            if (d < bestDistance) { bestDistance = d; best = actor; }
        }
        return best;
    }

    function dispose() {
        disposed = true; loading++;
        pipeline?.dispose?.();
        cloud?.dispose();
        if (occluder) { occluder.geometry.dispose(); occluder.material.dispose(); }
        mesh?.traverse(o => { o.geometry?.dispose(); [o.material].flat().forEach(m => m?.dispose?.()); });
        crowd.dispose(); particles.dispose(); bursts.dispose(); decals.dispose();
        tracers.geometry.dispose(); tracerMaterial.dispose(); cans.geometry.dispose(); canMaterial.dispose();
        ring.geometry.dispose(); ringMaterial.dispose(); shadowBlob.dispose();
        stage.dispose();   // the renderer, its context and the canvas
    }

    return {
        canvas: renderer.domElement, scene, stage, renderer, camera, render, aim, pickUnit, dispose,
        applyQuality(settings) {
            bursts.setDensity(settings?.extras === false ? 0.4 : 1);
            occluderOn = settings?.extras !== false;   // the cheap tier skips the extra depth pass
            if (occluder) occluder.visible = occluderOn;
        },
        compile: async ({ onProgress } = {}) => { try { await renderer.compileAsync?.(scene, camera); } catch { /* the first frame builds what is missing */ } onProgress?.(1); },
        startIntro() { intro.active = !calm; intro.t = 0; },
        introActive: () => intro.active,
        setTracerMode(mode) { if (['luminous', 'stealth', 'off'].includes(mode)) { tracerMode = mode; tracerMaterial.color.set(mode === 'stealth' ? '#64748b' : new THREE.Color('#ffe9a8').multiplyScalar(3)); } },
        setMotionReduction(value) { calm = Boolean(value); },
        setFov(value) {
            const next = Number(value);
            if (Number.isFinite(next)) { fov = Math.min(85, Math.max(50, next)); camera.fov = fov; camera.updateProjectionMatrix(); }
            return camera.fov;
        },
        setFootage(amount) { footage = Math.max(0, Math.min(1, Number(amount) || 0)); },
        setMenu() {},
        onEvent() {},
        setOverlay() {}, setOverlayPalette() {}, setSnow() {},
        sun: () => ({ altitude: 55, azimuth: 160 }),
        addons: () => ({}),
        /** What the scan is drawing, for the diagnostics. */
        scan: () => ({ kind: mesh ? 'mesh' : 'splat', meshTriangles, occluder: occluder?.userData.triangles ?? 0, file: cloudFile, splats: cloud?.count ?? 0, drawn: cloud?.drawn ?? 0, near: Math.round(lod.near * 100) / 100, backend: isWebGPU ? 'webgpu' : 'webgl2', ready: cameraReady }),
    };
}
