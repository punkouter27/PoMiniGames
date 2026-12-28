// Pooled GPU-friendly particle simulation for PoZombie (WebGPU-ready with WebGL2 pooled fallback):
//   - Item #5: Swirling fallen autumn leaf-litter kicked up by footsteps, bullets & ragdolls
//   - Item #6: Ejected spinning 9mm brass casings bouncing off wooden stairs + lingering gunsmoke plumes

const LEAF_COUNT = 72;
const CASING_COUNT = 32;
const SMOKE_COUNT = 24;

export function createGpuParticleSim(pc, parentEntity, entitiesLayerId) {
    const computeBackend = typeof navigator !== 'undefined' && 'gpu' in navigator
        ? 'webgpu-ready'
        : 'webgl2-pooled';
    const device = parentEntity._app?.graphicsDevice ?? pc.Application.getApplication()?.graphicsDevice;

    const makeMat = (r, g, b, metal = 0.0, rough = 0.9, opacity = 1.0, useLight = true) => {
        const m = new pc.StandardMaterial();
        m.useLighting = useLight;
        if (!useLight) {
            m.useSkybox = false;
            m.diffuse = new pc.Color(0, 0, 0);
            m.emissive = new pc.Color(r, g, b);
        } else {
            m.diffuse = new pc.Color(r, g, b);
            m.metalness = metal;
            m.roughness = rough;
        }
        if (opacity < 1.0) {
            m.opacity = opacity;
            m.blendType = pc.BLEND_NORMAL;
            m.depthWrite = false;
            m.cull = pc.CULLFACE_NONE;
        }
        m.update();
        return m;
    };

    const smokeCanvas = document.createElement('canvas');
    smokeCanvas.width = 64;
    smokeCanvas.height = 64;
    const sctx = smokeCanvas.getContext('2d');
    const sg = sctx.createRadialGradient(32, 32, 2, 32, 32, 30);
    sg.addColorStop(0.0, 'rgba(255,255,255,0.65)');
    sg.addColorStop(0.55, 'rgba(220,224,230,0.28)');
    sg.addColorStop(1.0, 'rgba(200,204,210,0.0)');
    sctx.fillStyle = sg;
    sctx.fillRect(0, 0, 64, 64);
    const smokeTex = new pc.Texture(device, { width: 64, height: 64, format: pc.PIXELFORMAT_RGBA8, mipmaps: false });
    smokeTex.setSource(smokeCanvas);

    const leafMats = [
        makeMat(0.58, 0.31, 0.14, 0.02, 0.88), // russet oak
        makeMat(0.66, 0.44, 0.18, 0.02, 0.86), // golden amber
        makeMat(0.46, 0.22, 0.12, 0.02, 0.90), // dark maple
    ];
    const brassMat = makeMat(0.76, 0.60, 0.26, 0.92, 0.26);
    const smokeMat = makeMat(0.82, 0.80, 0.78, 0, 1, 0.16, false);
    smokeMat.opacityMap = smokeTex;
    smokeMat.opacityMapChannel = 'a';
    smokeMat.update();

    // ── Item #5: Pooled leaf-litter TypedArrays ──
    const leafPos = new Float32Array(LEAF_COUNT * 3);
    const leafVel = new Float32Array(LEAF_COUNT * 3);
    const leafRot = new Float32Array(LEAF_COUNT * 3);
    const leafLife = new Float32Array(LEAF_COUNT);
    const leafEntities = [];
    for (let i = 0; i < LEAF_COUNT; i++) {
        const e = new pc.Entity(`leaf-${i}`);
        e.addComponent('render', { type: 'plane', material: leafMats[i % leafMats.length], layers: [entitiesLayerId] });
        e.setLocalScale(0.11 + (i % 3) * 0.03, 1, 0.08 + (i % 2) * 0.03);
        e.enabled = false;
        parentEntity.addChild(e);
        leafEntities.push(e);
    }
    let leafCursor = 0;
    let ambientLeafTimer = 0;

    // ── Item #6: Pooled brass casings ──
    const casingPos = new Float32Array(CASING_COUNT * 3);
    const casingVel = new Float32Array(CASING_COUNT * 3);
    const casingRot = new Float32Array(CASING_COUNT * 3);
    const casingLife = new Float32Array(CASING_COUNT);
    const casingBounced = new Uint8Array(CASING_COUNT);
    const casingCb = new Array(CASING_COUNT).fill(null);
    const casingEntities = [];
    for (let i = 0; i < CASING_COUNT; i++) {
        const e = new pc.Entity(`casing-${i}`);
        e.addComponent('render', { type: 'cylinder', material: brassMat, layers: [entitiesLayerId] });
        e.setLocalScale(0.011, 0.026, 0.011);
        e.enabled = false;
        parentEntity.addChild(e);
        casingEntities.push(e);
    }
    let casingCursor = 0;

    // ── Item #6: Pooled gunsmoke puffs ──
    const smokePos = new Float32Array(SMOKE_COUNT * 3);
    const smokeVel = new Float32Array(SMOKE_COUNT * 3);
    const smokeLife = new Float32Array(SMOKE_COUNT);
    const smokeMaxLife = new Float32Array(SMOKE_COUNT);
    const smokeEntities = [];
    for (let i = 0; i < SMOKE_COUNT; i++) {
        const e = new pc.Entity(`smoke-${i}`);
        e.addComponent('render', { type: 'plane', material: smokeMat, layers: [entitiesLayerId] });
        e.enabled = false;
        parentEntity.addChild(e);
        smokeEntities.push(e);
    }
    let smokeCursor = 0;

    const kickLeaves = (x, y, z, count = 6, strength = 2.4) => {
        for (let n = 0; n < count; n++) {
            const i = leafCursor;
            leafCursor = (leafCursor + 1) % LEAF_COUNT;
            const o = i * 3;
            const ang = Math.random() * Math.PI * 2;
            const sp = (0.4 + Math.random() * 0.8) * strength;
            leafPos[o] = x + (Math.random() - 0.5) * 0.55;
            leafPos[o + 1] = y + 0.08 + Math.random() * 0.14;
            leafPos[o + 2] = z + (Math.random() - 0.5) * 0.55;
            leafVel[o] = Math.cos(ang) * sp;
            leafVel[o + 1] = 1.2 + Math.random() * 1.9 * (strength * 0.55);
            leafVel[o + 2] = Math.sin(ang) * sp;
            leafRot[o] = Math.random() * 360;
            leafRot[o + 1] = Math.random() * 360;
            leafRot[o + 2] = Math.random() * 360;
            leafLife[i] = 1.3 + Math.random() * 1.1;
            leafEntities[i].enabled = true;
            leafEntities[i].setPosition(leafPos[o], leafPos[o + 1], leafPos[o + 2]);
        }
    };

    const ejectCasing = (muzzlePos, right, up, fwd, onBounce = null) => {
        const i = casingCursor;
        casingCursor = (casingCursor + 1) % CASING_COUNT;
        const o = i * 3;
        casingPos[o] = muzzlePos.x - fwd.x * 0.18 + right.x * 0.08;
        casingPos[o + 1] = muzzlePos.y - fwd.y * 0.18 + up.y * 0.03;
        casingPos[o + 2] = muzzlePos.z - fwd.z * 0.18 + right.z * 0.08;
        const rSpd = 2.6 + Math.random() * 0.9;
        casingVel[o] = right.x * rSpd + up.x * 1.6 - fwd.x * 0.4;
        casingVel[o + 1] = right.y * rSpd + up.y * 1.6 - fwd.y * 0.4;
        casingVel[o + 2] = right.z * rSpd + up.z * 1.6 - fwd.z * 0.4;
        casingRot[o] = Math.random() * 360;
        casingRot[o + 1] = Math.random() * 360;
        casingRot[o + 2] = Math.random() * 360;
        casingLife[i] = 5.5;
        casingBounced[i] = 0;
        casingCb[i] = onBounce;
        casingEntities[i].enabled = true;
        casingEntities[i].setPosition(casingPos[o], casingPos[o + 1], casingPos[o + 2]);
    };

    const spawnGunsmoke = (muzzlePos, fwd) => {
        for (let n = 0; n < 2; n++) {
            const i = smokeCursor;
            smokeCursor = (smokeCursor + 1) % SMOKE_COUNT;
            const o = i * 3;
            smokePos[o] = muzzlePos.x + fwd.x * (0.14 + n * 0.14);
            smokePos[o + 1] = muzzlePos.y + fwd.y * (0.14 + n * 0.14);
            smokePos[o + 2] = muzzlePos.z + fwd.z * (0.14 + n * 0.14);
            smokeVel[o] = fwd.x * 1.1 + (Math.random() - 0.5) * 0.35;
            smokeVel[o + 1] = 0.72 + Math.random() * 0.45;
            smokeVel[o + 2] = fwd.z * 1.1 + (Math.random() - 0.5) * 0.35;
            smokeLife[i] = 0.78 + n * 0.18;
            smokeMaxLife[i] = smokeLife[i];
            smokeEntities[i].enabled = true;
            smokeEntities[i].setPosition(smokePos[o], smokePos[o + 1], smokePos[o + 2]);
        }
    };

    const update = (dt, nav, windSpeed = 1.0, cameraPos = null) => {
        // Gentle ambient forest autumn leaf drift.
        ambientLeafTimer -= dt * windSpeed;
        if (ambientLeafTimer <= 0) {
            ambientLeafTimer = 0.55;
            const i = leafCursor;
            leafCursor = (leafCursor + 1) % LEAF_COUNT;
            const o = i * 3;
            leafPos[o] = (Math.random() - 0.5) * 14;
            leafPos[o + 1] = 3.2 + Math.random() * 1.6;
            leafPos[o + 2] = -6 - Math.random() * 12;
            leafVel[o] = 0.85 * windSpeed;
            leafVel[o + 1] = -0.6;
            leafVel[o + 2] = 0.35 * windSpeed;
            leafLife[i] = 4.2;
            leafEntities[i].enabled = true;
        }

        // Update leaves.
        for (let i = 0; i < LEAF_COUNT; i++) {
            if (leafLife[i] <= 0) continue;
            leafLife[i] -= dt;
            if (leafLife[i] <= 0) {
                leafEntities[i].enabled = false;
                continue;
            }
            const o = i * 3;
            const groundY = nav ? nav.sampleGroundSmooth(leafPos[o], leafPos[o + 2]) : -2.85;
            if (leafPos[o + 1] > groundY + 0.06) {
                leafVel[o] += (0.55 * windSpeed + Math.sin(leafLife[i] * 5.2 + i) * 1.2 - leafVel[o] * 1.6) * dt;
                leafVel[o + 1] += (-1.95 - leafVel[o + 1] * 2.2) * dt;
                leafVel[o + 2] += (Math.cos(leafLife[i] * 4.4 + i) * 0.9 - leafVel[o + 2] * 1.6) * dt;
                leafPos[o] += leafVel[o] * dt;
                leafPos[o + 1] += leafVel[o + 1] * dt;
                leafPos[o + 2] += leafVel[o + 2] * dt;
                leafRot[o] += 210 * dt;
                leafRot[o + 1] += 140 * dt;
                leafRot[o + 2] += 180 * dt;
            } else {
                leafPos[o + 1] = groundY + 0.055;
            }
            leafEntities[i].setPosition(leafPos[o], leafPos[o + 1], leafPos[o + 2]);
            leafEntities[i].setLocalEulerAngles(leafRot[o], leafRot[o + 1], leafRot[o + 2]);
        }

        // Update bouncing brass shell casings.
        for (let i = 0; i < CASING_COUNT; i++) {
            if (casingLife[i] <= 0) continue;
            casingLife[i] -= dt;
            if (casingLife[i] <= 0) {
                casingEntities[i].enabled = false;
                casingCb[i] = null;
                continue;
            }
            const o = i * 3;
            const groundY = nav ? nav.sampleGroundSmooth(casingPos[o], casingPos[o + 2]) : -2.85;
            if (casingPos[o + 1] > groundY + 0.035 || casingVel[o + 1] > 0.05) {
                casingVel[o + 1] -= 9.8 * dt;
                casingPos[o] += casingVel[o] * dt;
                casingPos[o + 1] += casingVel[o + 1] * dt;
                casingPos[o + 2] += casingVel[o + 2] * dt;
                casingRot[o] += 780 * dt;
                casingRot[o + 2] += 540 * dt;
                if (casingPos[o + 1] <= groundY + 0.03) {
                    casingPos[o + 1] = groundY + 0.03;
                    if (Math.abs(casingVel[o + 1]) > 0.55) {
                        casingVel[o + 1] = -casingVel[o + 1] * 0.42;
                        casingVel[o] *= 0.62;
                        casingVel[o + 2] *= 0.62;
                        if (!casingBounced[i]) {
                            casingBounced[i] = 1;
                            casingCb[i]?.({ x: casingPos[o], y: casingPos[o + 1], z: casingPos[o + 2] });
                        }
                    } else {
                        casingVel[o] = 0;
                        casingVel[o + 1] = 0;
                        casingVel[o + 2] = 0;
                    }
                }
            }
            casingEntities[i].setPosition(casingPos[o], casingPos[o + 1], casingPos[o + 2]);
            casingEntities[i].setLocalEulerAngles(casingRot[o], casingRot[o + 1], casingRot[o + 2]);
        }

        // Update billowing gunsmoke plumes.
        for (let i = 0; i < SMOKE_COUNT; i++) {
            if (smokeLife[i] <= 0) continue;
            smokeLife[i] -= dt;
            if (smokeLife[i] <= 0) {
                smokeEntities[i].enabled = false;
                continue;
            }
            const o = i * 3;
            smokeVel[o] += (0.28 * windSpeed - smokeVel[o] * 1.4) * dt;
            smokeVel[o + 2] -= smokeVel[o + 2] * 1.4 * dt;
            smokePos[o] += smokeVel[o] * dt;
            smokePos[o + 1] += smokeVel[o + 1] * dt;
            smokePos[o + 2] += smokeVel[o + 2] * dt;
            const frac = 1 - smokeLife[i] / Math.max(0.01, smokeMaxLife[i]);
            const sc = 0.12 + frac * 0.34;
            const e = smokeEntities[i];
            e.setPosition(smokePos[o], smokePos[o + 1], smokePos[o + 2]);
            if (cameraPos) e.lookAt(cameraPos.x, cameraPos.y, cameraPos.z);
            e.rotateLocal(90, 0, 0);
            e.setLocalScale(sc, 1, sc);
        }
    };

    const clear = () => {
        for (let i = 0; i < LEAF_COUNT; i++) { leafLife[i] = 0; leafEntities[i].enabled = false; }
        for (let i = 0; i < CASING_COUNT; i++) { casingLife[i] = 0; casingEntities[i].enabled = false; casingCb[i] = null; }
        for (let i = 0; i < SMOKE_COUNT; i++) { smokeLife[i] = 0; smokeEntities[i].enabled = false; }
    };

    const dispose = () => {
        clear();
        for (const e of leafEntities) e.destroy();
        for (const e of casingEntities) e.destroy();
        for (const e of smokeEntities) e.destroy();
        for (const m of leafMats) m.destroy();
        brassMat.destroy();
        smokeMat.destroy();
        smokeTex.destroy();
    };

    return {
        computeBackend,
        kickLeaves,
        ejectCasing,
        spawnGunsmoke,
        update,
        clear,
        dispose,
    };
}
