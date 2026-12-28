// PlayCanvas 2.25.0 scene, progressive .sog loader, depth-prepass occluder,
// camera & first-person weapon viewmodel for PoZombie.
// Lazy-imports /lib/playcanvas/playcanvas.mjs so other PoMiniGames routes pay zero cost.

export async function createPoZombieScene(canvas, callbacks = {}) {
    const pc = await import('/lib/playcanvas/playcanvas.mjs');

    const device = await pc.createGraphicsDevice(canvas, {
        deviceTypes: [pc.DEVICETYPE_WEBGPU, pc.DEVICETYPE_WEBGL2],
        antialias: true,
        alpha: false,
        powerPreference: 'high-performance',
    });

    const app = new pc.AppBase(canvas);
    app.init({
        graphicsDevice: device,
        componentSystems: [
            pc.RenderComponentSystem,
            pc.CameraComponentSystem,
            pc.LightComponentSystem,
            pc.GSplatComponentSystem,
        ],
        resourceHandlers: [
            pc.TextureHandler,
            pc.ContainerHandler,
            pc.GSplatHandler,
        ],
    });

    const host = canvas.parentElement || canvas;
    const resize = () => {
        const w = Math.max(320, host.clientWidth || window.innerWidth);
        const h = Math.max(240, host.clientHeight || window.innerHeight);
        app.graphicsDevice.resizeCanvas(w, h);
        canvas.style.width = '100%';
        canvas.style.height = '100%';
    };
    app.setCanvasFillMode(pc.FILLMODE_NONE, host.clientWidth || 1280, host.clientHeight || 720);
    app.setCanvasResolution(pc.RESOLUTION_AUTO);
    resize();

    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(resize) : null;
    ro?.observe(host);
    window.addEventListener('resize', resize);

    // 3DGS-safe layer pipeline:
    //   1. World (opaque) — standard opaque sky/world base
    //   2. Entities (opaque) — 3D zombies, pickups, tracers write depth BEFORE gsplat!
    //   3. World (transparent) — PlayCanvas renders yard.sog here, naturally depth-testing
    //      against Entities so trees/railings/ground occlude zombies with exact splat edges!
    //   4. Entities (transparent) — feathered contact AO & long afternoon shadows blend
    //      onto the 3DGS leaf litter cleanly after yard.sog.
    //   5. Viewmodel (opaque, clearDepthBuffer: true) — drawn LAST so clearing depth NEVER
    //      wipes zombie depth!
    const worldLayer = app.scene.layers.getLayerByName('World');
    const entitiesLayer = new pc.Layer({ name: 'Entities' });
    const viewmodelLayer = new pc.Layer({ name: 'Viewmodel', clearDepthBuffer: true });
    const worldOpaqueIdx = app.scene.layers.getOpaqueIndex(worldLayer);
    app.scene.layers.insertOpaque(entitiesLayer, worldOpaqueIdx + 1);
    const worldTransIdx = app.scene.layers.getTransparentIndex(worldLayer);
    app.scene.layers.insertTransparent(entitiesLayer, worldTransIdx + 1);
    app.scene.layers.pushOpaque(viewmodelLayer);

    // Synthesize an equirectangular late-autumn sky/treeline/leaf-litter environment texture
    // so PlayCanvas PBR zombies, skin, wet eyes, and Pistol steel catch realistic forest IBL.
    const envCanvas = document.createElement('canvas');
    envCanvas.width = 256;
    envCanvas.height = 128;
    const ectx = envCanvas.getContext('2d');
    const envTex = new pc.Texture(device, {
        width: 256,
        height: 128,
        format: pc.PIXELFORMAT_RGBA8,
        projection: pc.TEXTUREPROJECTION_EQUIRECT,
        addressU: pc.ADDRESS_REPEAT,
        addressV: pc.ADDRESS_CLAMP_TO_EDGE,
        mipmaps: false,
    });
    let envAtlas = null;
    let activeEnvKey = '';

    const rebuildEnvAtlas = (stops, presetKey) => {
        if (presetKey === activeEnvKey && envAtlas) return;
        activeEnvKey = presetKey;
        const grad = ectx.createLinearGradient(0, 0, 0, 128);
        grad.addColorStop(0.0, stops.zenith);
        grad.addColorStop(0.32, stops.horizon);
        grad.addColorStop(0.47, stops.treeline);
        grad.addColorStop(0.55, stops.base);
        grad.addColorStop(1.0, stops.bounce);
        ectx.fillStyle = grad;
        ectx.fillRect(0, 0, 256, 128);
        const sunGrad = ectx.createRadialGradient(188, 36, 2, 188, 36, 42);
        sunGrad.addColorStop(0.0, stops.sunCore);
        sunGrad.addColorStop(0.35, stops.sunHalo);
        sunGrad.addColorStop(1.0, 'rgba(255, 200, 140, 0.0)');
        ectx.fillStyle = sunGrad;
        ectx.fillRect(0, 0, 256, 128);
        envTex.setSource(envCanvas);
        const nextAtlas = pc.EnvLighting?.generateAtlas
            ? pc.EnvLighting.generateAtlas(envTex, { size: 256, numReflectionSamples: 256 })
            : null;
        if (nextAtlas) {
            const old = envAtlas;
            envAtlas = nextAtlas;
            app.scene.envAtlas = envAtlas;
            if (old) old.destroy();
        }
    };

    rebuildEnvAtlas({
        zenith: '#6a96c4',
        horizon: '#9eb5c8',
        treeline: '#6f6659',
        base: '#473c30',
        bounce: '#2c241c',
        sunCore: 'rgba(255, 240, 206, 0.95)',
        sunHalo: 'rgba(255, 214, 158, 0.38)',
    }, 'autumn');
    app.scene.skyboxIntensity = 0.85;

    // Scene-matched late-autumn afternoon lighting balanced with the forest IBL atlas.
    app.scene.ambientLight = new pc.Color(0.16, 0.16, 0.18);
    const sun = new pc.Entity('sun');
    sun.addComponent('light', {
        type: 'directional',
        color: new pc.Color(1.0, 0.90, 0.76),
        intensity: 1.75,
        layers: [entitiesLayer.id, viewmodelLayer.id],
    });
    // Low warm afternoon sun angled forward-right matching real tree trunk shadows (-X, +Z).
    sun.setEulerAngles(32, 38, 0);
    app.root.addChild(sun);

    const skyFill = new pc.Entity('sky-fill');
    skyFill.addComponent('light', {
        type: 'directional',
        color: new pc.Color(0.60, 0.76, 0.96),
        intensity: 0.45,
        layers: [entitiesLayer.id, viewmodelLayer.id],
    });
    skyFill.setEulerAngles(55, -135, 0);
    app.root.addChild(skyFill);

    const groundBounce = new pc.Entity('ground-bounce');
    groundBounce.addComponent('light', {
        type: 'directional',
        color: new pc.Color(0.50, 0.39, 0.27),
        intensity: 0.35,
        layers: [entitiesLayer.id, viewmodelLayer.id],
    });
    groundBounce.setEulerAngles(-60, 15, 0);
    app.root.addChild(groundBounce);

    // Subtle warm autumn rim light strictly on zombies for silhouette readability against dark bark.
    const rimLight = new pc.Entity('rim-light');
    rimLight.addComponent('light', {
        type: 'directional',
        color: new pc.Color(0.96, 0.80, 0.56),
        intensity: 0.55,
        layers: [entitiesLayer.id],
    });
    rimLight.setEulerAngles(24, -145, 0);
    app.root.addChild(rimLight);

    // Flickering warm porch lamp perched above the stairs (brightens in Dusk/Blood Moon/Wave 3+).
    const porchLamp = new pc.Entity('porch-lamp');
    porchLamp.addComponent('light', {
        type: 'point',
        color: new pc.Color(1.0, 0.72, 0.40),
        intensity: 0.55,
        range: 11.5,
        layers: [entitiesLayer.id, viewmodelLayer.id],
    });
    porchLamp.setPosition(0.35, 2.55, 0.25);
    app.root.addChild(porchLamp);

    // Camera
    const camera = new pc.Entity('camera');
    camera.addComponent('camera', {
        clearColor: new pc.Color(0.35, 0.54, 0.74),
        fov: 72,
        nearClip: 0.08,
        farClip: 400,
        layers: [worldLayer.id, entitiesLayer.id, viewmodelLayer.id],
    });
    app.root.addChild(camera);

    // First-person weapon viewmodel attached to camera.
    const gunRoot = new pc.Entity('viewmodel');
    gunRoot.setLocalPosition(0.28, -0.24, -0.48);
    camera.addChild(gunRoot);

    const gunMat = new pc.StandardMaterial();
    gunMat.diffuse = new pc.Color(0.22, 0.24, 0.28);
    gunMat.metalness = 0.75;
    gunMat.roughness = 0.32;
    gunMat.update();

    const accentMat = new pc.StandardMaterial();
    accentMat.diffuse = new pc.Color(0.55, 0.83, 1.0);
    accentMat.emissive = new pc.Color(0.18, 0.45, 0.72);
    accentMat.update();

    const muzzleMat = new pc.StandardMaterial();
    muzzleMat.emissive = new pc.Color(1.0, 0.85, 0.35);
    muzzleMat.diffuse = new pc.Color(1.0, 0.85, 0.35);
    muzzleMat.update();

    const gunBody = new pc.Entity('gun-body');
    gunBody.addComponent('render', { type: 'box', material: gunMat, layers: [viewmodelLayer.id] });
    gunBody.setLocalScale(0.085, 0.095, 0.48);
    gunRoot.addChild(gunBody);

    const gunBarrel = new pc.Entity('gun-barrel');
    gunBarrel.addComponent('render', { type: 'cylinder', material: gunMat, layers: [viewmodelLayer.id] });
    gunBarrel.setLocalPosition(0, 0.03, -0.32);
    gunBarrel.setLocalEulerAngles(90, 0, 0);
    gunBarrel.setLocalScale(0.036, 0.34, 0.036);
    gunRoot.addChild(gunBarrel);

    const gunAccent = new pc.Entity('gun-accent');
    gunAccent.addComponent('render', { type: 'box', material: accentMat, layers: [viewmodelLayer.id] });
    gunAccent.setLocalPosition(0, 0.055, -0.05);
    gunAccent.setLocalScale(0.04, 0.022, 0.26);
    gunRoot.addChild(gunAccent);

    const muzzleFlash = new pc.Entity('muzzle-flash');
    muzzleFlash.addComponent('render', { type: 'sphere', material: muzzleMat, layers: [viewmodelLayer.id] });
    muzzleFlash.setLocalPosition(0, 0.035, -0.52);
    muzzleFlash.setLocalScale(0.055, 0.055, 0.11);
    muzzleFlash.enabled = false;
    gunRoot.addChild(muzzleFlash);

    const muzzleLight = new pc.Entity('muzzle-light');
    muzzleLight.addComponent('light', {
        type: 'point',
        color: new pc.Color(1.0, 0.82, 0.42),
        intensity: 3.0,
        range: 8.0,
        layers: [entitiesLayer.id, viewmodelLayer.id],
    });
    muzzleLight.setLocalPosition(0, 0.05, -0.55);
    muzzleLight.enabled = false;
    gunRoot.addChild(muzzleLight);

    // Pistol-mounted tactical flashlight spotlight + volumetric beam cone (auto-on in Dusk/Blood Moon, [F] toggle).
    const flashlight = new pc.Entity('flashlight');
    flashlight.addComponent('light', {
        type: 'spot',
        color: new pc.Color(1.0, 0.96, 0.86),
        intensity: 2.8,
        range: 26,
        innerConeAngle: 14,
        outerConeAngle: 28,
        layers: [entitiesLayer.id, viewmodelLayer.id],
    });
    flashlight.setLocalPosition(0, -0.02, -0.34);
    flashlight.enabled = false;
    gunRoot.addChild(flashlight);

    const beamMat = new pc.StandardMaterial();
    beamMat.useLighting = false;
    beamMat.useSkybox = false;
    beamMat.useFog = false;
    beamMat.diffuse = new pc.Color(0, 0, 0);
    beamMat.emissive = new pc.Color(1.0, 0.94, 0.78);
    beamMat.opacity = 0.032;
    // CRITICAL: BLEND_ADDITIVE is (ONE, ONE) and ignores alpha! Always use BLEND_ADDITIVEALPHA (SRC_ALPHA, ONE).
    beamMat.blendType = pc.BLEND_ADDITIVEALPHA;
    beamMat.depthWrite = false;
    beamMat.cull = pc.CULLFACE_NONE;
    beamMat.update();

    const flashlightBeam = new pc.Entity('flashlight-beam');
    flashlightBeam.addComponent('render', { type: 'cone', material: beamMat, layers: [entitiesLayer.id] });
    flashlightBeam.setLocalPosition(0.18, -0.14, -2.6);
    flashlightBeam.setLocalEulerAngles(-90, 0, 0);
    flashlightBeam.setLocalScale(1.15, 4.6, 1.15);
    flashlightBeam.enabled = false;
    camera.addChild(flashlightBeam);

    const dynamicRoot = new pc.Entity('dynamic');
    app.root.addChild(dynamicRoot);

    app.start();

    const loadAsset = (name, type, url) => new Promise((resolve, reject) => {
        const asset = new pc.Asset(name, type, { url });
        asset.on('load', () => resolve(asset));
        asset.on('error', (err) => reject(new Error(`${type} load error (${url}): ${err}`)));
        app.assets.add(asset);
        app.assets.load(asset);
    });

    let splatLowEntity = null;
    let splatHighEntity = null;
    let splatLowAsset = null;
    let splatHighAsset = null;
    let zombieAssets = { shambler: null, runner: null, brute: null };
    let zombieLodAssets = { shambler: null, runner: null, brute: null };
    let weaponAssets = { pistol: null, knife: null };
    const weaponModels = { pistol: null, knife: null };
    const muzzleOffsets = {
        pistol: [0, 0.044, -0.36],
    };
    let disposed = false;

    const addSplatEntity = (name, asset) => {
        const e = new pc.Entity(name);
        e.addComponent('gsplat', { asset, unified: false });
        // CRITICAL (verified in Slice 1): PlayCanvas gsplat stores Transform.PLY space.
        // Rotating 180 deg around Z aligns yard.sog & yard-low.sog to Y-up game frame & yard-collision.glb.
        e.setLocalEulerAngles(0, 0, 180);
        app.root.addChild(e);
        return e;
    };

    // Load fast-start low splat, sculpted Blender zombie GLBs, and Pistol/Knife GLBs in parallel.
    // (yard-collision.glb is loaded separately by collision.js for physics/raycasts; gsplat depth-tests
    // naturally against opaque Entities rendered before World transparent.)
    callbacks.onLoadProgress?.(20, 'Loading yard scan…');
    const tryLoadContainer = (name, url) => loadAsset(name, 'container', url).catch((err) => {
        console.warn(`[PoZombie] GLB fallback for ${name}:`, err);
        return null;
    });
    const [lowAsset, zShambler, zRunner, zBrute, zShamblerL1, zRunnerL1, zBruteL1, wPistol, wKnife] = await Promise.all([
        loadAsset('yard-low', 'gsplat', '/models/pozombie/yard-low.sog'),
        tryLoadContainer('zombie-shambler', '/models/pozombie/zombie-shambler.glb'),
        tryLoadContainer('zombie-runner', '/models/pozombie/zombie-runner.glb'),
        tryLoadContainer('zombie-brute', '/models/pozombie/zombie-brute.glb'),
        tryLoadContainer('zombie-shambler-lod1', '/models/pozombie/zombie-shambler-lod1.glb'),
        tryLoadContainer('zombie-runner-lod1', '/models/pozombie/zombie-runner-lod1.glb'),
        tryLoadContainer('zombie-brute-lod1', '/models/pozombie/zombie-brute-lod1.glb'),
        tryLoadContainer('weapon-pistol', '/models/pozombie/weapon-pistol.glb'),
        tryLoadContainer('weapon-knife', '/models/pozombie/weapon-knife.glb'),
    ]);
    if (disposed) {
        lowAsset.unload();
        for (const a of [zShambler, zRunner, zBrute, zShamblerL1, zRunnerL1, zBruteL1, wPistol, wKnife]) a?.unload();
        return null;
    }
    zombieAssets = { shambler: zShambler, runner: zRunner, brute: zBrute };
    zombieLodAssets = { shambler: zShamblerL1, runner: zRunnerL1, brute: zBruteL1 };
    weaponAssets = { pistol: wPistol, knife: wKnife };
    splatLowAsset = lowAsset;
    splatLowEntity = addSplatEntity('yard-splat-low', lowAsset);

    for (const [id, asset] of Object.entries(weaponAssets)) {
        if (!asset) continue;
        const model = asset.resource.instantiateRenderEntity();
        model.name = `weapon-model-${id}`;
        for (const rc of model.findComponents('render')) {
            rc.layers = [viewmodelLayer.id];
        }
        model.enabled = false;
        gunRoot.addChild(model);
        weaponModels[id] = model;
    }

    // Upgrade seamlessly to SH1 high-quality yard.sog in the background.
    callbacks.onLoadProgress?.(75, 'Enhancing 3DGS detail…');
    const upgradeHigh = loadAsset('yard-high', 'gsplat', '/models/pozombie/yard.sog')
        .then((highAsset) => {
            if (disposed) {
                highAsset.unload();
                return;
            }
            splatHighAsset = highAsset;
            splatHighEntity = addSplatEntity('yard-splat-high', highAsset);
            // Wait a few frames for GPU upload/sort before retiring low splat.
            setTimeout(() => {
                if (disposed || !splatLowEntity) return;
                splatLowEntity.destroy();
                splatLowEntity = null;
                splatLowAsset?.unload();
                splatLowAsset = null;
            }, 350);
            callbacks.onLoadProgress?.(100, 'Ready');
        })
        .catch((err) => {
            console.warn('[PoZombie] High-detail yard.sog upgrade skipped:', err);
        });

    let muzzleTimer = 0;

    const triggerMuzzleFlash = () => {
        muzzleTimer = 0.055;
        muzzleFlash.enabled = true;
        muzzleLight.enabled = true;
        const zRot = Math.random() * 180;
        muzzleFlash.setLocalEulerAngles(0, 0, zRot);
    };

    const syncWeaponVisual = (weaponState, dt, bobPhase, moving) => {
        const id = weaponState.weaponId === 'knife' ? 'knife' : 'pistol';
        const activeModel = weaponModels[id] ?? null;
        for (const [k, model] of Object.entries(weaponModels)) {
            if (model) model.enabled = k === id;
        }
        const useFallback = !activeModel;
        gunBody.enabled = useFallback;
        gunBarrel.enabled = useFallback && id === 'pistol';
        gunAccent.enabled = useFallback;

        const bobX = moving ? Math.cos(bobPhase * 0.5) * 0.012 : 0;
        const bobY = moving ? Math.abs(Math.sin(bobPhase)) * 0.012 : 0;

        if (id === 'knife') {
            if (useFallback) {
                accentMat.diffuse.set(0.85, 0.89, 0.94);
                accentMat.emissive.set(0.18, 0.20, 0.24);
                accentMat.update();
                gunBody.setLocalScale(0.025, 0.055, 0.36);
            }
            const swing = Math.sin((weaponState.slashAnim ?? 0) * Math.PI);
            gunRoot.setLocalPosition(0.28 + bobX - swing * 0.22, -0.22 - bobY - swing * 0.08, -0.40 - swing * 0.16);
            gunRoot.setLocalEulerAngles(-swing * 36, swing * 52, swing * 42);
            muzzleFlash.enabled = false;
            muzzleLight.enabled = false;
            muzzleTimer = 0;
            return;
        }

        if (useFallback) {
            accentMat.diffuse.set(0.55, 0.83, 1.0);
            accentMat.emissive.set(0.18, 0.45, 0.72);
            accentMat.update();
            gunBody.setLocalScale(0.055, 0.075, 0.28);
            muzzleFlash.setLocalPosition(0, 0.035, -0.34);
            muzzleLight.setLocalPosition(0, 0.05, -0.37);
        } else {
            const tip = muzzleOffsets.pistol;
            muzzleFlash.setLocalPosition(tip[0], tip[1], tip[2]);
            muzzleLight.setLocalPosition(tip[0], tip[1] + 0.015, tip[2] - 0.02);
        }

        gunRoot.setLocalPosition(0.26 + bobX, -0.22 - bobY, -0.44 + weaponState.recoil * 0.08);
        gunRoot.setLocalEulerAngles(weaponState.recoil * 16, 0, 0);

        if (muzzleTimer > 0) {
            muzzleTimer -= dt;
            if (muzzleTimer <= 0) {
                muzzleFlash.enabled = false;
                muzzleLight.enabled = false;
            }
        }
    };

    const getMuzzleWorldPos = () => {
        const p = muzzleFlash.getPosition();
        return { x: p.x, y: p.y, z: p.z };
    };

    const getCameraBasis = () => {
        const f = camera.forward;
        const r = camera.right;
        const u = camera.up;
        return {
            fwd: { x: f.x, y: f.y, z: f.z },
            right: { x: r.x, y: r.y, z: r.z },
            up: { x: u.x, y: u.y, z: u.z },
        };
    };

    const setFlashlight = (on) => {
        flashlight.enabled = !!on;
        flashlightBeam.enabled = !!on;
    };

    const applyAtmosphere = (atmos, timeSec, flashlightOn) => {
        if (!atmos) return;
        rebuildEnvAtlas(atmos.envStops, atmos.presetKey);
        app.scene.skyboxIntensity = atmos.skyboxIntensity;
        app.scene.ambientLight.set(atmos.ambient[0], atmos.ambient[1], atmos.ambient[2]);
        sun.light.color.set(atmos.sunColor[0], atmos.sunColor[1], atmos.sunColor[2]);
        sun.light.intensity = atmos.sunIntensity;
        skyFill.light.color.set(atmos.skyFillColor[0], atmos.skyFillColor[1], atmos.skyFillColor[2]);
        skyFill.light.intensity = atmos.skyFillIntensity;
        groundBounce.light.color.set(atmos.groundColor[0], atmos.groundColor[1], atmos.groundColor[2]);
        groundBounce.light.intensity = atmos.groundIntensity;
        rimLight.light.color.set(atmos.rimColor[0], atmos.rimColor[1], atmos.rimColor[2]);
        rimLight.light.intensity = atmos.rimIntensity;
        camera.camera.clearColor.set(atmos.clearColor[0], atmos.clearColor[1], atmos.clearColor[2]);
        // Subtle deterministic porch bulb flicker.
        const flicker = 0.88 + 0.12 * (Math.sin(timeSec * 9.3) * 0.6 + Math.sin(timeSec * 21.7) * 0.4);
        porchLamp.light.intensity = atmos.porchLampIntensity * flicker;
        setFlashlight(flashlightOn);
    };

    const dispose = () => {
        if (disposed) return;
        disposed = true;
        ro?.disconnect();
        window.removeEventListener('resize', resize);
        try { splatLowEntity?.destroy(); } catch { /* noop */ }
        try { splatHighEntity?.destroy(); } catch { /* noop */ }
        try { splatLowAsset?.unload(); } catch { /* noop */ }
        try { splatHighAsset?.unload(); } catch { /* noop */ }
        for (const a of Object.values(zombieAssets)) {
            try { a?.unload(); } catch { /* noop */ }
        }
        for (const a of Object.values(zombieLodAssets)) {
            try { a?.unload(); } catch { /* noop */ }
        }
        for (const a of Object.values(weaponAssets)) {
            try { a?.unload(); } catch { /* noop */ }
        }
        gunMat.destroy();
        accentMat.destroy();
        muzzleMat.destroy();
        beamMat.destroy();
        envAtlas?.destroy();
        envTex.destroy();
        try { app.destroy(); } catch { /* noop */ }
    };

    return {
        pc,
        app,
        backend: device.deviceType,
        camera,
        dynamicRoot,
        entitiesLayerId: entitiesLayer.id,
        zombieAssets,
        zombieLodAssets,
        upgradeHigh,
        triggerMuzzleFlash,
        syncWeaponVisual,
        getMuzzleWorldPos,
        getCameraBasis,
        setFlashlight,
        applyAtmosphere,
        dispose,
    };
}
