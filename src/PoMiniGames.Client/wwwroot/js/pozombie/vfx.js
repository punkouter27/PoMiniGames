// Atmospheric & Combat VFX for PoZombie (PlayCanvas Entities transparent layer, zero external textures):
//   - Item #1: Drifting volumetric forest ground mist & slanted sun god-rays
//   - Item #2: Expanding glossy wet blood pools under corpses + steel knife slash arc ribbon
//   - Item #3: 3D falling rain streaks + 2D screen-space wet-lens refraction droplets
//   - Item #10: Porch/stair/tree bullet wood splinters & dust puffs
//   - Item #20: Optional 3D translucent Replay Ghost silhouette

const MAX_BLOOD_POOLS = 36;
const RAIN_COUNT = 42;
const DROPLET_COUNT = 18;

export function createAtmosphereVfx(pc, parentEntity, entitiesLayerId, lensCanvas = null) {
    const device = parentEntity._app?.graphicsDevice ?? pc.Application.getApplication()?.graphicsDevice;
    const bloodPools = [];
    const slashes = [];
    const splinters = [];
    const mistNodes = [];
    const rayNodes = [];
    const rainNodes = [];
    let timeSec = 0;

    // ── Procedural canvas alpha textures ──
    const makeSoftBlobTex = (ragged = false) => {
        const c = document.createElement('canvas');
        c.width = 128;
        c.height = 128;
        const ctx = c.getContext('2d');
        const g = ctx.createRadialGradient(64, 64, 6, 64, 64, 58);
        if (ragged) {
            g.addColorStop(0.0, 'rgba(255,255,255,0.92)');
            g.addColorStop(0.45, 'rgba(255,255,255,0.82)');
            g.addColorStop(0.75, 'rgba(255,255,255,0.34)');
            g.addColorStop(1.0, 'rgba(255,255,255,0.0)');
            ctx.fillStyle = g;
            ctx.fillRect(0, 0, 128, 128);
            // Organic splatter lobes
            for (let i = 0; i < 10; i++) {
                const a = (i / 10) * Math.PI * 2 + (i % 3) * 0.25;
                const d = 24 + (i % 4) * 7;
                const r = 10 + (i % 3) * 6;
                const lg = ctx.createRadialGradient(64 + Math.cos(a) * d, 64 + Math.sin(a) * d, 1, 64 + Math.cos(a) * d, 64 + Math.sin(a) * d, r);
                lg.addColorStop(0, 'rgba(255,255,255,0.86)');
                lg.addColorStop(1, 'rgba(255,255,255,0)');
                ctx.fillStyle = lg;
                ctx.fillRect(0, 0, 128, 128);
            }
        } else {
            g.addColorStop(0.0, 'rgba(255,255,255,0.68)');
            g.addColorStop(0.5, 'rgba(255,255,255,0.28)');
            g.addColorStop(1.0, 'rgba(255,255,255,0.0)');
            ctx.fillStyle = g;
            ctx.fillRect(0, 0, 128, 128);
        }
        const tex = new pc.Texture(device, { width: 128, height: 128, format: pc.PIXELFORMAT_RGBA8, mipmaps: true });
        tex.setSource(c);
        tex.addressU = pc.ADDRESS_CLAMP_TO_EDGE;
        tex.addressV = pc.ADDRESS_CLAMP_TO_EDGE;
        return tex;
    };

    const mistTex = makeSoftBlobTex(false);
    const bloodTex = makeSoftBlobTex(true);

    const mistMat = new pc.StandardMaterial();
    mistMat.useLighting = false;
    mistMat.useSkybox = false;
    mistMat.useFog = false;
    mistMat.diffuse = new pc.Color(0, 0, 0);
    mistMat.emissive = new pc.Color(0.82, 0.78, 0.72);
    mistMat.opacityMap = mistTex;
    mistMat.opacityMapChannel = 'a';
    mistMat.opacity = 0.16;
    mistMat.blendType = pc.BLEND_NORMAL;
    mistMat.depthWrite = false;
    mistMat.cull = pc.CULLFACE_NONE;
    mistMat.update();

    const rayMat = new pc.StandardMaterial();
    rayMat.useLighting = false;
    rayMat.useSkybox = false;
    rayMat.useFog = false;
    rayMat.diffuse = new pc.Color(0, 0, 0);
    rayMat.emissive = new pc.Color(1.0, 0.88, 0.64);
    rayMat.opacityMap = mistTex;
    rayMat.opacityMapChannel = 'a';
    rayMat.opacity = 0.085;
    // CRITICAL: BLEND_ADDITIVE ignores alpha in PlayCanvas WebGL2/WebGPU; BLEND_ADDITIVEALPHA respects opacityMap!
    rayMat.blendType = pc.BLEND_ADDITIVEALPHA;
    rayMat.depthWrite = false;
    rayMat.cull = pc.CULLFACE_NONE;
    rayMat.update();

    // Glossy wet crimson blood pool material (catches forest envAtlas sky glint!).
    const bloodMat = new pc.StandardMaterial();
    bloodMat.diffuse = new pc.Color(0.24, 0.015, 0.018);
    bloodMat.emissive = new pc.Color(0.06, 0.004, 0.005);
    bloodMat.roughness = 0.08;
    bloodMat.metalness = 0.06;
    bloodMat.useSkybox = true;
    bloodMat.opacityMap = bloodTex;
    bloodMat.opacityMapChannel = 'a';
    bloodMat.opacity = 0.84;
    bloodMat.blendType = pc.BLEND_NORMAL;
    bloodMat.depthWrite = false;
    bloodMat.cull = pc.CULLFACE_NONE;
    bloodMat.update();

    const slashMat = new pc.StandardMaterial();
    slashMat.useLighting = false;
    slashMat.useSkybox = false;
    slashMat.useFog = false;
    slashMat.diffuse = new pc.Color(0, 0, 0);
    slashMat.emissive = new pc.Color(0.92, 0.94, 0.98);
    slashMat.opacityMap = mistTex;
    slashMat.opacityMapChannel = 'a';
    slashMat.opacity = 0.62;
    slashMat.blendType = pc.BLEND_ADDITIVEALPHA;
    slashMat.depthWrite = false;
    slashMat.cull = pc.CULLFACE_NONE;
    slashMat.update();

    const rainMat = new pc.StandardMaterial();
    rainMat.useLighting = false;
    rainMat.useSkybox = false;
    rainMat.useFog = false;
    rainMat.diffuse = new pc.Color(0, 0, 0);
    rainMat.emissive = new pc.Color(0.76, 0.86, 0.96);
    rainMat.opacity = 0.28;
    rainMat.blendType = pc.BLEND_ADDITIVEALPHA;
    rainMat.depthWrite = false;
    rainMat.cull = pc.CULLFACE_NONE;
    rainMat.update();

    const woodMat = new pc.StandardMaterial();
    woodMat.diffuse = new pc.Color(0.46, 0.31, 0.19);
    woodMat.roughness = 0.92;
    woodMat.update();

    const dustMat = new pc.StandardMaterial();
    dustMat.useLighting = false;
    dustMat.useSkybox = false;
    dustMat.diffuse = new pc.Color(0, 0, 0);
    dustMat.emissive = new pc.Color(0.68, 0.58, 0.46);
    dustMat.opacityMap = mistTex;
    dustMat.opacityMapChannel = 'a';
    dustMat.opacity = 0.36;
    dustMat.blendType = pc.BLEND_NORMAL;
    dustMat.depthWrite = false;
    dustMat.update();

    const ghostMat = new pc.StandardMaterial();
    ghostMat.useLighting = false;
    ghostMat.useSkybox = false;
    ghostMat.diffuse = new pc.Color(0, 0, 0);
    ghostMat.emissive = new pc.Color(0.32, 0.82, 0.96);
    ghostMat.opacity = 0.22;
    ghostMat.blendType = pc.BLEND_ADDITIVEALPHA;
    ghostMat.depthWrite = false;
    ghostMat.update();

    // ── Item #1: Volumetric forest ground mist planes ──
    for (let i = 0; i < 10; i++) {
        const e = new pc.Entity(`mist-${i}`);
        e.addComponent('render', { type: 'plane', material: mistMat, layers: [entitiesLayerId] });
        const bx = -7.5 + (i % 5) * 3.8 + (Math.random() - 0.5) * 1.4;
        const bz = -7.5 - Math.floor(i / 5) * 6.5 + (Math.random() - 0.5) * 2.0;
        const s = 5.5 + (i % 3) * 2.0;
        e.setPosition(bx, -2.15, bz);
        e.setLocalScale(s, 1, s * 0.72);
        parentEntity.addChild(e);
        mistNodes.push({ e, bx, bz, phase: i * 1.37, s });
    }

    // ── Item #1: Slanted crepuscular sun god-rays through trees (soft feathered edges) ──
    for (let i = 0; i < 4; i++) {
        const e = new pc.Entity(`godray-${i}`);
        e.addComponent('render', { type: 'plane', material: rayMat, layers: [entitiesLayerId] });
        const bx = -4.2 + i * 3.1;
        const bz = -14.2 - (i % 2) * 3.4;
        e.setPosition(bx, 1.9, bz);
        e.setLocalEulerAngles(82, -16, 26);
        e.setLocalScale(2.1 + (i % 2) * 0.5, 1, 9.8);
        parentEntity.addChild(e);
        rayNodes.push({ e, bx, bz, phase: i * 1.9 });
    }

    // ── Item #3: 3D rain streak pool ──
    for (let i = 0; i < RAIN_COUNT; i++) {
        const e = new pc.Entity(`rain-${i}`);
        e.addComponent('render', { type: 'box', material: rainMat, layers: [entitiesLayerId] });
        e.setLocalScale(0.008, 0.68, 0.008);
        e.enabled = false;
        parentEntity.addChild(e);
        rainNodes.push({
            e,
            ox: (Math.random() - 0.5) * 16,
            oy: Math.random() * 8,
            oz: (Math.random() - 0.5) * 16,
            speed: 14 + Math.random() * 6,
        });
    }

    // ── Item #3: Wet-lens refraction droplets (2D GPU-composited overlay) ──
    const lensCtx = lensCanvas?.getContext?.('2d') ?? null;
    const droplets = Array.from({ length: DROPLET_COUNT }, (_, i) => ({
        x: ((i * 37) % 100) / 100,
        y: ((i * 53) % 100) / 100,
        r: 4 + (i % 5) * 2.4,
        speed: 0.018 + (i % 4) * 0.011,
        wobble: i * 1.1,
    }));

    // ── Item #20: Optional 3D Replay Ghost silhouette ──
    const ghostRoot = new pc.Entity('replay-ghost');
    const gBody = new pc.Entity('ghost-body');
    gBody.addComponent('render', { type: 'capsule', material: ghostMat, layers: [entitiesLayerId] });
    gBody.setLocalPosition(0, 0.9, 0);
    gBody.setLocalScale(0.46, 1.35, 0.46);
    ghostRoot.addChild(gBody);
    const gHead = new pc.Entity('ghost-head');
    gHead.addComponent('render', { type: 'sphere', material: ghostMat, layers: [entitiesLayerId] });
    gHead.setLocalPosition(0, 1.62, 0);
    gHead.setLocalScale(0.28, 0.30, 0.28);
    ghostRoot.addChild(gHead);
    ghostRoot.enabled = false;
    parentEntity.addChild(ghostRoot);

    const spawnBloodPool = (x, y, z, scale = 1.0) => {
        if (bloodPools.length >= MAX_BLOOD_POOLS) {
            const oldest = bloodPools.shift();
            oldest.e.destroy();
        }
        const e = new pc.Entity('blood-pool');
        e.addComponent('render', { type: 'plane', material: bloodMat, layers: [entitiesLayerId] });
        e.setPosition(x, y + 0.058, z);
        e.setLocalEulerAngles(0, Math.random() * 360, 0);
        const startS = 0.26 * scale;
        const targetS = (0.98 + Math.random() * 0.42) * scale;
        e.setLocalScale(startS, 1, startS);
        parentEntity.addChild(e);
        bloodPools.push({ e, s: startS, targetS, age: 0 });
    };

    const spawnKnifeSlash = (eye, fwd, right, up) => {
        const e = new pc.Entity('knife-slash');
        e.addComponent('render', { type: 'plane', material: slashMat, layers: [entitiesLayerId] });
        e.setPosition(eye.x + fwd.x * 0.92, eye.y + fwd.y * 0.92 - 0.08, eye.z + fwd.z * 0.92);
        e.lookAt(eye.x + fwd.x * 2 + right.x * 0.1, eye.y + fwd.y * 2 + up.y * 0.1, eye.z + fwd.z * 2);
        e.rotateLocal(90, 0, -28);
        e.setLocalScale(1.28, 1, 0.22);
        parentEntity.addChild(e);
        slashes.push({ e, life: 0.17, maxLife: 0.17 });
    };

    const spawnWoodSplinters = (pos, incomingDir) => {
        const bx = -(incomingDir?.x ?? 0);
        const by = -(incomingDir?.y ?? 0);
        const bz = -(incomingDir?.z ?? 1);
        for (let i = 0; i < 5; i++) {
            const e = new pc.Entity('splinter');
            e.addComponent('render', { type: 'box', material: woodMat, layers: [entitiesLayerId] });
            e.setPosition(pos.x, pos.y, pos.z);
            e.setLocalScale(0.13, 0.022, 0.022);
            e.setLocalEulerAngles(Math.random() * 180, Math.random() * 180, Math.random() * 180);
            parentEntity.addChild(e);
            splinters.push({
                e,
                vx: bx * 2.2 + (Math.random() - 0.5) * 2.8,
                vy: by * 1.4 + 1.2 + Math.random() * 2.2,
                vz: bz * 2.2 + (Math.random() - 0.5) * 2.8,
                life: 0.45 + Math.random() * 0.22,
                isDust: false,
            });
        }
        for (let i = 0; i < 2; i++) {
            const e = new pc.Entity('wood-dust');
            e.addComponent('render', { type: 'plane', material: dustMat, layers: [entitiesLayerId] });
            e.setPosition(pos.x, pos.y, pos.z);
            e.setLocalEulerAngles(90, Math.random() * 180, 0);
            e.setLocalScale(0.28, 1, 0.28);
            parentEntity.addChild(e);
            splinters.push({
                e,
                vx: (Math.random() - 0.5) * 0.7,
                vy: 0.55 + Math.random() * 0.45,
                vz: (Math.random() - 0.5) * 0.7,
                life: 0.48,
                isDust: true,
            });
        }
    };

    const updateGhost = (pose, visible) => {
        if (!visible || !pose) {
            ghostRoot.enabled = false;
            return;
        }
        ghostRoot.enabled = true;
        ghostRoot.setPosition(pose.x, pose.y, pose.z);
        ghostRoot.setLocalEulerAngles(0, pose.yawDeg, 0);
    };

    const renderLensDroplets = (dt, rainIntensity) => {
        if (!lensCtx || !lensCanvas) return;
        const w = lensCanvas.clientWidth || 1280;
        const h = lensCanvas.clientHeight || 720;
        if (lensCanvas.width !== w || lensCanvas.height !== h) {
            lensCanvas.width = w;
            lensCanvas.height = h;
        }
        lensCtx.clearRect(0, 0, w, h);
        if (rainIntensity <= 0.05) return;

        for (let i = 0; i < droplets.length; i++) {
            const d = droplets[i];
            d.y += d.speed * rainIntensity * dt;
            if (d.y > 1.06) {
                d.y = -0.05;
                d.x = Math.random();
            }
            const px = (d.x + Math.sin(timeSec * 0.8 + d.wobble) * 0.004) * w;
            const py = d.y * h;
            const r = d.r;
            // Subtle refracted droplet sheen + crescent highlight (zero blur overhead).
            const g = lensCtx.createRadialGradient(px - r * 0.25, py - r * 0.25, r * 0.1, px, py, r * 1.15);
            g.addColorStop(0, `rgba(220, 238, 255, ${(0.32 * rainIntensity).toFixed(2)})`);
            g.addColorStop(0.7, `rgba(140, 175, 205, ${(0.10 * rainIntensity).toFixed(2)})`);
            g.addColorStop(1, 'rgba(180, 210, 235, 0)');
            lensCtx.fillStyle = g;
            lensCtx.beginPath();
            lensCtx.ellipse(px, py, r * 0.82, r * 1.25, 0, 0, Math.PI * 2);
            lensCtx.fill();
            lensCtx.fillStyle = `rgba(255, 255, 255, ${(0.48 * rainIntensity).toFixed(2)})`;
            lensCtx.beginPath();
            lensCtx.arc(px - r * 0.26, py - r * 0.36, r * 0.22, 0, Math.PI * 2);
            lensCtx.fill();
        }
    };

    let lastAtmosKey = '';
    const update = (dt, atmos, playerPos) => {
        timeSec += dt;

        // 1. Update mist & god-ray atmosphere materials only when preset/opacity actually changes.
        const wind = atmos?.windSpeed ?? 1.0;
        if (atmos) {
            const k = `${atmos.presetKey}:${atmos.mistOpacity.toFixed(2)}:${atmos.godRayOpacity.toFixed(2)}`;
            if (k !== lastAtmosKey) {
                lastAtmosKey = k;
                mistMat.emissive.set(atmos.mistColor[0], atmos.mistColor[1], atmos.mistColor[2]);
                mistMat.opacity = atmos.mistOpacity;
                mistMat.update();
                rayMat.emissive.set(atmos.godRayColor[0], atmos.godRayColor[1], atmos.godRayColor[2]);
                rayMat.opacity = atmos.godRayOpacity * 0.65;
                rayMat.update();
            }
        }
        for (let i = 0; i < mistNodes.length; i++) {
            const m = mistNodes[i];
            const driftX = Math.sin(timeSec * 0.22 * wind + m.phase) * 1.45;
            const driftZ = Math.cos(timeSec * 0.16 * wind + m.phase) * 0.75;
            m.e.setPosition(m.bx + driftX, -2.05 + Math.sin(timeSec * 0.35 + m.phase) * 0.12, m.bz + driftZ);
        }
        const raysOn = (atmos?.godRayOpacity ?? 0) > 0.015;
        for (let i = 0; i < rayNodes.length; i++) {
            const r = rayNodes[i];
            r.e.enabled = raysOn;
            if (raysOn) {
                r.e.setPosition(r.bx + Math.sin(timeSec * 0.18 + r.phase) * 0.25, 1.8, r.bz);
            }
        }

        // 2. Rain streaks around player + 2D lens droplets.
        const rainAmt = atmos?.rainIntensity ?? 0;
        const rainOn = rainAmt > 0.05;
        for (let i = 0; i < rainNodes.length; i++) {
            const r = rainNodes[i];
            r.e.enabled = rainOn;
            if (!rainOn) continue;
            r.oy -= r.speed * dt;
            if (r.oy < -2.6) {
                r.oy = 5.4 + Math.random() * 2.5;
                r.ox = (Math.random() - 0.5) * 16;
                r.oz = (Math.random() - 0.5) * 16;
            }
            r.e.setPosition(playerPos.x + r.ox, playerPos.y + r.oy, playerPos.z + r.oz);
            r.e.setLocalEulerAngles(0, 0, 8);
        }
        renderLensDroplets(dt, rainAmt);

        // 3. Expanding wet blood pools.
        for (let i = 0; i < bloodPools.length; i++) {
            const b = bloodPools[i];
            if (b.age < 1.4) {
                b.age += dt;
                const t = Math.min(1, b.age / 1.4);
                const ease = 1 - (1 - t) * (1 - t);
                const sc = b.s + (b.targetS - b.s) * ease;
                b.e.setLocalScale(sc, 1, sc);
            }
        }

        // 4. Knife slash arcs.
        for (let i = slashes.length - 1; i >= 0; i--) {
            const s = slashes[i];
            s.life -= dt;
            const frac = 1 - Math.max(0, s.life / s.maxLife);
            s.e.setLocalScale(1.28 + frac * 0.55, 1, Math.max(0.02, 0.24 * (1 - frac)));
            s.e.rotateLocal(0, 0, 340 * dt);
            if (s.life <= 0) {
                s.e.destroy();
                slashes.splice(i, 1);
            }
        }

        // 5. Wood splinters & dust.
        for (let i = splinters.length - 1; i >= 0; i--) {
            const sp = splinters[i];
            sp.life -= dt;
            const p = sp.e.getPosition();
            if (!sp.isDust) sp.vy -= 9.8 * dt;
            else {
                const sc = sp.e.getLocalScale().x + dt * 0.72;
                sp.e.setLocalScale(sc, 1, sc);
            }
            sp.e.setPosition(p.x + sp.vx * dt, p.y + sp.vy * dt, p.z + sp.vz * dt);
            if (!sp.isDust) sp.e.rotateLocal(280 * dt, 210 * dt, 190 * dt);
            if (sp.life <= 0) {
                sp.e.destroy();
                splinters.splice(i, 1);
            }
        }
    };

    const clear = () => {
        for (const b of bloodPools) b.e.destroy();
        bloodPools.length = 0;
        for (const s of slashes) s.e.destroy();
        slashes.length = 0;
        for (const sp of splinters) sp.e.destroy();
        splinters.length = 0;
        ghostRoot.enabled = false;
    };

    const dispose = () => {
        clear();
        for (const m of mistNodes) m.e.destroy();
        for (const r of rayNodes) r.e.destroy();
        for (const r of rainNodes) r.e.destroy();
        ghostRoot.destroy();
        mistMat.destroy();
        rayMat.destroy();
        bloodMat.destroy();
        slashMat.destroy();
        rainMat.destroy();
        woodMat.destroy();
        dustMat.destroy();
        ghostMat.destroy();
        mistTex.destroy();
        bloodTex.destroy();
        if (lensCtx && lensCanvas) lensCtx.clearRect(0, 0, lensCanvas.width, lensCanvas.height);
    };

    return {
        spawnBloodPool,
        spawnKnifeSlash,
        spawnWoodSplinters,
        updateGhost,
        update,
        clear,
        dispose,
    };
}
