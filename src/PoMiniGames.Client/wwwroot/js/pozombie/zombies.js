// Articulated PlayCanvas 3D zombies (Shambler, Runner, Brute) powered by headless Blender 5.3
// weathered realistic GLB models with grounded contact AO + directional autumn shadows aligned
// to the real tree shadows in yard.sog, depth-prepass occlusion, and natural blood hit feedback.

export function createZombieManager(pc, parentEntity, entitiesLayerId, zombieAssets = null) {
    const zombies = [];
    let nextId = 1;

    const makeMat = (r, g, b, er = 0, eg = 0, eb = 0, roughness = 0.92) => {
        const m = new pc.StandardMaterial();
        m.diffuse = new pc.Color(r, g, b);
        m.emissive = new pc.Color(er, eg, eb);
        m.roughness = roughness;
        m.metalness = 0.02;
        m.update();
        return m;
    };

    // Soft feathered radial ground shadow texture synthesized on an offscreen canvas (zero external assets).
    const makeShadowTexture = () => {
        const c = document.createElement('canvas');
        c.width = 64;
        c.height = 64;
        const ctx = c.getContext('2d');
        const grad = ctx.createRadialGradient(32, 32, 4, 32, 32, 30);
        grad.addColorStop(0.0, 'rgba(14, 11, 8, 0.68)');
        grad.addColorStop(0.55, 'rgba(16, 13, 9, 0.34)');
        grad.addColorStop(1.0, 'rgba(16, 13, 9, 0.0)');
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, 64, 64);
        const tex = new pc.Texture(parentEntity._app?.graphicsDevice ?? pc.Application.getApplication()?.graphicsDevice, {
            width: 64,
            height: 64,
            format: pc.PIXELFORMAT_RGBA8,
            mipmaps: true,
        });
        tex.setSource(c);
        tex.addressU = pc.ADDRESS_CLAMP_TO_EDGE;
        tex.addressV = pc.ADDRESS_CLAMP_TO_EDGE;
        return tex;
    };

    const shadowTex = makeShadowTexture();
    const shadowMat = new pc.StandardMaterial();
    shadowMat.useLighting = false;
    shadowMat.useSkybox = false;
    shadowMat.useFog = false;
    shadowMat.diffuse = new pc.Color(0, 0, 0);
    shadowMat.emissive = new pc.Color(0.01, 0.008, 0.006);
    shadowMat.metalness = 0;
    shadowMat.roughness = 1;
    shadowMat.opacityMap = shadowTex;
    shadowMat.opacityMapChannel = 'a';
    shadowMat.opacity = 0.72;
    shadowMat.blendType = pc.BLEND_NORMAL;
    shadowMat.depthWrite = false;
    shadowMat.cull = pc.CULLFACE_NONE;
    shadowMat.update();

    const longShadowMat = shadowMat.clone();
    longShadowMat.opacity = 0.42;
    longShadowMat.update();

    const mats = {
        shamblerBody: makeMat(0.28, 0.29, 0.24),
        shamblerHead: makeMat(0.45, 0.44, 0.38),
        runnerBody: makeMat(0.34, 0.16, 0.15),
        runnerHead: makeMat(0.46, 0.38, 0.35),
        bruteBody: makeMat(0.20, 0.19, 0.21),
        bruteHead: makeMat(0.42, 0.34, 0.28),
        pants: makeMat(0.18, 0.19, 0.21),
        eyes: makeMat(0.85, 0.78, 0.52, 0.65, 0.55, 0.25, 0.2),
        // Subtle dark-crimson blood impact tint (replaces jarring neon white flash).
        flash: makeMat(0.46, 0.10, 0.09, 0.24, 0.04, 0.03, 0.85),
    };

    const attachShadows = (root, scale) => {
        const shadowRoot = new pc.Entity('shadow-group');
        // Contact AO puddle directly under boots (slightly raised above splat leaf litter).
        const ao = new pc.Entity('shadow-ao');
        ao.addComponent('render', { type: 'plane', material: shadowMat, layers: [entitiesLayerId] });
        ao.setLocalPosition(0, 0.08, 0);
        ao.setLocalScale(1.25 * scale, 1, 1.15 * scale);
        shadowRoot.addChild(ao);

        // Long low-angle afternoon shadow matching real tree trunk shadows in yard.sog (-X, +Z).
        const cast = new pc.Entity('shadow-cast');
        cast.addComponent('render', { type: 'plane', material: longShadowMat, layers: [entitiesLayerId] });
        cast.setLocalPosition(-0.95 * scale, 0.065, 0.28 * scale);
        cast.setLocalEulerAngles(0, -16, 0);
        cast.setLocalScale(2.7 * scale, 1, 0.92 * scale);
        shadowRoot.addChild(cast);

        root.addChild(shadowRoot);
        return shadowRoot;
    };

    const addPart = (parent, prim, pos, scale, mat, name) => {
        const e = new pc.Entity(name);
        e.addComponent('render', { type: prim, material: mat, layers: [entitiesLayerId] });
        e.setLocalPosition(pos[0], pos[1], pos[2]);
        e.setLocalScale(scale[0], scale[1], scale[2]);
        parent.addChild(e);
        return e;
    };

    // Lightweight diffuse-tint variants shared across cloned StandardMaterials (zero texture duplication!)
    // so hordes never look cloned while keeping GPU memory flat.
    const VARIANT_TINTS = [
        { skin: [1.00, 1.00, 1.00], jacket: [1.00, 1.00, 1.00], pants: [1.00, 1.00, 1.00] },
        { skin: [0.90, 0.92, 0.95], jacket: [0.76, 0.78, 0.80], pants: [0.80, 0.82, 0.86] }, // pale corpse-ash + soot jacket
        { skin: [0.88, 0.94, 0.82], jacket: [0.88, 0.82, 0.72], pants: [0.86, 0.80, 0.70] }, // bruised olive + muddy coat
        { skin: [0.96, 0.84, 0.78], jacket: [0.72, 0.68, 0.66], pants: [0.74, 0.74, 0.78] }, // sallow blood-grimed
    ];
    const variantCache = new Map();
    const getVariantMat = (baseMat, kind, variantIdx) => {
        if (variantIdx === 0 || !baseMat) return baseMat;
        const key = `${baseMat.id}:${kind}:${variantIdx}`;
        let cloned = variantCache.get(key);
        if (!cloned) {
            cloned = baseMat.clone();
            const rgb = VARIANT_TINTS[variantIdx][kind];
            cloned.diffuse = new pc.Color(
                baseMat.diffuse.r * rgb[0],
                baseMat.diffuse.g * rgb[1],
                baseMat.diffuse.b * rgb[2],
            );
            cloned.update();
            variantCache.set(key, cloned);
        }
        return cloned;
    };

    const buildGlbRig = (arch, asset) => {
        const root = new pc.Entity(`zombie-${nextId++}`);
        const model = asset.resource.instantiateRenderEntity();
        const scaleVar = 0.94 + Math.random() * 0.12;
        model.setLocalScale(scaleVar, scaleVar, scaleVar);
        root.addChild(model);

        const variantIdx = Math.floor(Math.random() * VARIANT_TINTS.length);
        const origMats = [];
        for (const rc of model.findComponents('render')) {
            rc.layers = [entitiesLayerId];
            for (const mi of rc.meshInstances) {
                const mName = mi.material?.name ?? '';
                let mat = mi.material;
                if (mName.includes('_skin')) mat = getVariantMat(mat, 'skin', variantIdx);
                else if (mName.includes('_jacket')) mat = getVariantMat(mat, 'jacket', variantIdx);
                else if (mName.includes('_pants')) mat = getVariantMat(mat, 'pants', variantIdx);
                mi.material = mat;
                origMats.push({ mi, mat });
            }
        }

        const shadowRoot = attachShadows(root, arch.scale * scaleVar);

        const torso = model.findByName('torso');
        const head = model.findByName('head');
        const armL = model.findByName('armL');
        const armR = model.findByName('armR');
        const legL = model.findByName('legL');
        const legR = model.findByName('legR');
        const rest = (e) => (e ? e.getLocalEulerAngles().clone() : null);

        parentEntity.addChild(root);
        return {
            root,
            model,
            shadowRoot,
            isGlb: true,
            torso,
            head,
            armL,
            armR,
            legL,
            legR,
            restTorso: rest(torso),
            restHead: rest(head),
            restArmL: rest(armL),
            restArmR: rest(armR),
            restLegL: rest(legL),
            restLegR: rest(legR),
            origMats,
        };
    };

    const buildFallbackRig = (arch) => {
        const root = new pc.Entity(`zombie-${nextId++}`);
        const model = new pc.Entity('fallback');
        root.addChild(model);
        const s = arch.scale;
        const bodyMat = arch.id === 'brute' ? mats.bruteBody : arch.id === 'runner' ? mats.runnerBody : mats.shamblerBody;
        const headMat = arch.id === 'brute' ? mats.bruteHead : arch.id === 'runner' ? mats.runnerHead : mats.shamblerHead;

        const torso = addPart(model, 'box', [0, 1.02 * s, 0], [0.46 * s, 0.64 * s, 0.26 * s], bodyMat, 'torso');
        const head = addPart(model, 'sphere', [0, 1.54 * s, 0.04 * s], [0.30 * s, 0.34 * s, 0.30 * s], headMat, 'head');
        addPart(head, 'sphere', [-0.20, 0.08, 0.42], [0.12, 0.10, 0.10], mats.eyes, 'eyeL');
        addPart(head, 'sphere', [0.20, 0.08, 0.42], [0.12, 0.10, 0.10], mats.eyes, 'eyeR');
        const armL = addPart(model, 'box', [-0.30 * s, 1.12 * s, 0.26 * s], [0.13 * s, 0.14 * s, 0.54 * s], bodyMat, 'armL');
        const armR = addPart(model, 'box', [0.30 * s, 1.12 * s, 0.26 * s], [0.13 * s, 0.14 * s, 0.54 * s], bodyMat, 'armR');
        const legL = addPart(model, 'box', [-0.12 * s, 0.36 * s, 0], [0.17 * s, 0.72 * s, 0.18 * s], mats.pants, 'legL');
        const legR = addPart(model, 'box', [0.12 * s, 0.36 * s, 0], [0.17 * s, 0.72 * s, 0.18 * s], mats.pants, 'legR');

        const origMats = [];
        for (const rc of model.findComponents('render')) {
            for (const mi of rc.meshInstances) origMats.push({ mi, mat: mi.material });
        }
        const shadowRoot = attachShadows(root, arch.scale);

        parentEntity.addChild(root);
        return { root, model, shadowRoot, isGlb: false, torso, head, armL, armR, legL, legR, origMats };
    };

    const setFlash = (rig, on) => {
        for (const entry of rig.origMats) {
            entry.mi.material = on ? mats.flash : entry.mat;
        }
    };

    const spawn = (arch, pos, speedScale = 1.0) => {
        const asset = zombieAssets?.[arch.id] ?? null;
        const rig = asset ? buildGlbRig(arch, asset) : buildFallbackRig(arch);
        rig.root.setPosition(pos.x, pos.y, pos.z);
        const z = {
            id: nextId,
            arch,
            rig,
            x: pos.x,
            y: pos.y,
            z: pos.z,
            hp: Math.round(arch.hp * (arch.id === 'brute' ? 1.0 + (speedScale - 1) * 0.4 : 1.0)),
            speed: arch.speed * speedScale * (0.92 + Math.random() * 0.16),
            yawDeg: 0,
            animPhase: Math.random() * Math.PI * 2,
            limpSide: Math.random() < 0.5 ? -1 : 1,
            twitchPhase: Math.random() * Math.PI * 2,
            hitFlinch: 0,
            attackCooldown: 0.35,
            hitFlash: 0,
            dyingTimer: 0,
            dead: false,
        };
        zombies.push(z);
        return z;
    };

    const removeAt = (i) => {
        zombies[i].rig.root.destroy();
        zombies.splice(i, 1);
    };

    const clear = () => {
        while (zombies.length > 0) removeAt(zombies.length - 1);
    };

    const activeCount = () => {
        let c = 0;
        for (const z of zombies) if (!z.dead) c++;
        return c;
    };

    const update = (dt, playerPos, nav, onAttackPlayer) => {
        for (let i = zombies.length - 1; i >= 0; i--) {
            const z = zombies[i];
            if (z.dead) {
                z.dyingTimer += dt;
                const fall = Math.min(1, z.dyingTimer / 0.45);
                z.rig.model.setLocalEulerAngles(-90 * fall, z.yawDeg, 0);
                z.rig.model.setLocalPosition(0, -fall * 0.10, 0);
                if (z.rig.shadowRoot) {
                    const sc = Math.max(0.1, 1 - z.dyingTimer / 0.72);
                    z.rig.shadowRoot.setLocalScale(sc, 1, sc);
                }
                if (z.dyingTimer >= 0.72) removeAt(i);
                continue;
            }

            if (z.hitFlash > 0) {
                z.hitFlash = Math.max(0, z.hitFlash - dt);
                if (z.hitFlash === 0) setFlash(z.rig, false);
            }
            if (z.hitFlinch > 0) {
                z.hitFlinch = Math.max(0, z.hitFlinch - dt * 5.2);
            }
            z.twitchPhase += dt * (2.6 + (z.arch.id === 'runner' ? 1.8 : 0));

            const toPx = playerPos.x - z.x;
            const toPz = playerPos.z - z.z;
            const horizDist = Math.hypot(toPx, toPz);
            const yDiff = Math.abs(playerPos.y - z.y);

            z.attackCooldown = Math.max(0, z.attackCooldown - dt);
            let lunging = false;

            if (horizDist <= z.arch.attackRange && yDiff <= 1.65) {
                lunging = true;
                z.yawDeg = (Math.atan2(toPx, toPz) * 180) / Math.PI;
                if (z.attackCooldown <= 0) {
                    z.attackCooldown = z.arch.attackCooldown;
                    onAttackPlayer?.(z.arch.damage);
                }
                z.animPhase += dt * 10.5;
            } else {
                let dirX, dirZ;
                if (horizDist < 3.6 && yDiff < 1.2) {
                    dirX = toPx / (horizDist || 1);
                    dirZ = toPz / (horizDist || 1);
                } else {
                    const flow = nav.getFlowDir(z.x, z.z, playerPos.x, playerPos.z);
                    dirX = flow.x;
                    dirZ = flow.z;
                }

                let sepX = 0, sepZ = 0;
                for (let j = 0; j < zombies.length; j++) {
                    if (i === j || zombies[j].dead) continue;
                    const o = zombies[j];
                    const dx = z.x - o.x;
                    const dz = z.z - o.z;
                    const d2 = dx * dx + dz * dz;
                    const minD = 0.85 * Math.max(z.arch.scale, o.arch.scale);
                    if (d2 > 1e-4 && d2 < minD * minD) {
                        const d = Math.sqrt(d2);
                        const push = (minD - d) / minD;
                        sepX += (dx / d) * push * 1.4;
                        sepZ += (dz / d) * push * 1.4;
                    }
                }

                const vx = dirX + sepX;
                const vz = dirZ + sepZ;
                const vl = Math.hypot(vx, vz) || 1;
                const stepX = (vx / vl) * z.speed * dt;
                const stepZ = (vz / vl) * z.speed * dt;

                const next = nav.clampToWalkable(z.x + stepX, z.z + stepZ, z.x, z.z);
                z.x = next.x;
                z.z = next.z;
                const groundY = nav.sampleGroundSmooth(z.x, z.z);
                z.y += (groundY - z.y) * Math.min(1, dt * 10);

                z.yawDeg = (Math.atan2(vx / vl, vz / vl) * 180) / Math.PI;
                z.animPhase += dt * (z.arch.id === 'runner' ? 12.5 : z.arch.id === 'brute' ? 6.2 : 8.4);
            }

            // Keep shadow root unrotated in world space so directional sun shadows stay parallel to trees!
            const limpDip = Math.max(0, Math.sin(z.animPhase + (z.limpSide > 0 ? 0 : Math.PI))) * (z.arch.id === 'shambler' ? 0.055 : 0.028);
            const strideBob = Math.abs(Math.sin(z.animPhase)) * 0.032 - limpDip * 0.4;
            z.rig.root.setPosition(z.x, z.y, z.z);
            z.rig.model.setLocalPosition(0, strideBob, 0);
            z.rig.model.setLocalEulerAngles(0, z.yawDeg, 0);

            const swingAmp = z.arch.id === 'runner' ? 34 : z.arch.id === 'brute' ? 19 : 24;
            const swing = Math.sin(z.animPhase) * swingAmp;
            const limpDrag = z.limpSide * Math.max(0, Math.sin(z.animPhase)) * (z.arch.id === 'shambler' ? 8.5 : 3.5);
            const sway = Math.sin(z.animPhase) * (z.arch.id === 'brute' ? 4.8 : 3.4);
            const hunch = z.arch.id === 'runner' ? 15 : z.arch.id === 'brute' ? 9 : 6;
            const flinchPitch = -z.hitFlinch * 14;
            const twitchHead = Math.sin(z.twitchPhase * 3.1) * Math.sin(z.twitchPhase * 0.7) * 4.5;

            if (z.rig.isGlb) {
                if (z.rig.torso && z.rig.restTorso) {
                    const rt = z.rig.restTorso;
                    z.rig.torso.setLocalEulerAngles(
                        rt.x + hunch + flinchPitch + (lunging ? 9 : 0),
                        rt.y + sway * 1.8,
                        rt.z + sway * 0.8 + limpDrag * 0.55,
                    );
                }
                if (z.rig.head && z.rig.restHead) {
                    const rh = z.rig.restHead;
                    z.rig.head.setLocalEulerAngles(
                        rh.x - hunch * 0.5 + flinchPitch * 1.15 + Math.cos(z.animPhase * 0.5) * 4,
                        rh.y - sway * 1.1 + twitchHead,
                        rh.z - sway * 0.45 + z.limpSide * 5,
                    );
                }
                if (z.rig.legL && z.rig.restLegL) {
                    const rl = z.rig.restLegL;
                    const asym = z.limpSide < 0 ? 0.65 : 1.05;
                    z.rig.legL.setLocalEulerAngles(rl.x + swing * asym, rl.y, rl.z);
                }
                if (z.rig.legR && z.rig.restLegR) {
                    const rr = z.rig.restLegR;
                    const asym = z.limpSide > 0 ? 0.65 : 1.05;
                    z.rig.legR.setLocalEulerAngles(rr.x - swing * asym, rr.y, rr.z);
                }
                const clawSwing = lunging ? -30 + Math.sin(z.animPhase * 2) * 24 : swing * 0.44;
                if (z.rig.armL && z.rig.restArmL) {
                    const al = z.rig.restArmL;
                    z.rig.armL.setLocalEulerAngles(al.x + clawSwing - z.hitFlinch * 10, al.y, al.z);
                }
                if (z.rig.armR && z.rig.restArmR) {
                    const ar = z.rig.restArmR;
                    z.rig.armR.setLocalEulerAngles(ar.x - clawSwing * 0.82 - z.hitFlinch * 12, ar.y, ar.z);
                }
            } else {
                z.rig.model.setLocalEulerAngles(z.arch.id === 'runner' ? 10 : 0, z.yawDeg, Math.sin(z.animPhase) * 2.5);
                z.rig.legL.setLocalEulerAngles(swing, 0, 0);
                z.rig.legR.setLocalEulerAngles(-swing, 0, 0);
                z.rig.armL.setLocalEulerAngles(-12 + swing * 0.3, 0, 0);
                z.rig.armR.setLocalEulerAngles(-12 - swing * 0.3, 0, 0);
            }
        }
    };

    const raySphere = (ox, oy, oz, dx, dy, dz, cx, cy, cz, r, maxT) => {
        const lx = cx - ox, ly = cy - oy, lz = cz - oz;
        const proj = lx * dx + ly * dy + lz * dz;
        if (proj < 0 || proj > maxT + r) return -1;
        const d2 = lx * lx + ly * ly + lz * lz - proj * proj;
        const r2 = r * r;
        if (d2 > r2) return -1;
        const t = proj - Math.sqrt(r2 - d2);
        return t >= 0 && t <= maxT ? t : -1;
    };

    const raycast = (ox, oy, oz, dx, dy, dz, maxDist) => {
        let best = null;
        for (const z of zombies) {
            if (z.dead) continue;
            const headY = z.y + z.arch.headY;
            const headT = raySphere(ox, oy, oz, dx, dy, dz, z.x, headY, z.z, z.arch.headRadius * 1.15, maxDist);
            if (headT >= 0 && (!best || headT < best.t)) {
                best = { zombie: z, t: headT, isHeadshot: true, hitPos: { x: ox + dx * headT, y: oy + dy * headT, z: oz + dz * headT } };
                continue;
            }
            for (const f of [0.38, 0.72]) {
                const bodyY = z.y + z.arch.bodyHeight * f;
                const bt = raySphere(ox, oy, oz, dx, dy, dz, z.x, bodyY, z.z, z.arch.bodyRadius * 1.05, maxDist);
                if (bt >= 0 && (!best || bt < best.t)) {
                    best = { zombie: z, t: bt, isHeadshot: false, hitPos: { x: ox + dx * bt, y: oy + dy * bt, z: oz + dz * bt } };
                    break;
                }
            }
        }
        return best;
    };

    const damageZombie = (z, amount) => {
        if (z.dead) return false;
        z.hp -= amount;
        z.hitFlash = 0.055;
        z.hitFlinch = 1.0;
        setFlash(z.rig, true);
        if (z.hp <= 0) {
            z.dead = true;
            z.dyingTimer = 0;
            return true;
        }
        return false;
    };

    const dispose = () => {
        clear();
        for (const m of variantCache.values()) m.destroy();
        variantCache.clear();
        for (const m of Object.values(mats)) m.destroy();
        shadowMat.destroy();
        longShadowMat.destroy();
        shadowTex.destroy();
    };

    return {
        zombies,
        spawn,
        clear,
        activeCount,
        update,
        raycast,
        damageZombie,
        dispose,
    };
}
