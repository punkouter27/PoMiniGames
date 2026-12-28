// Articulated PlayCanvas 3D zombies (Shambler, Runner, Brute) powered by headless Blender 5.3
// weathered realistic GLB models with LOD0/LOD1 switching, grounded contact AO + directional
// autumn shadows aligned to yard.sog, locational limb damage & crawlers, XPBD tattered hem
// physics, crowd-pressure flanking roles, persistent ragdolls, and spatial audio hooks.

import {
    MAX_CORPSES, createRagdollState, stepRagdoll, pushCorpseFromBody,
    separateCorpses, sampleCorpseElevation,
} from './ragdoll.js';
import { createClothState, stepClothState } from './cloth.js';

const LOD1_ENTER_DIST = 15.5;
const LOD1_EXIT_DIST = 13.5;

export function createZombieManager(
    pc,
    parentEntity,
    entitiesLayerId,
    zombieAssets = null,
    zombieLodAssets = null,
    callbacks = {},
) {
    const zombies = [];
    let nextId = 1;
    let currentWetness = 0;
    let vocalGlobalCooldown = 0;

    const makeMat = (r, g, b, er = 0, eg = 0, eb = 0, roughness = 0.92) => {
        const m = new pc.StandardMaterial();
        m.diffuse = new pc.Color(r, g, b);
        m.emissive = new pc.Color(er, eg, eb);
        m.roughness = roughness;
        m.metalness = 0.02;
        m.update();
        return m;
    };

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

    const hemClothMat = makeMat(0.24, 0.22, 0.18, 0, 0, 0, 0.96);
    hemClothMat.cull = pc.CULLFACE_NONE;
    hemClothMat.update();

    const mats = {
        shamblerBody: makeMat(0.28, 0.29, 0.24),
        shamblerHead: makeMat(0.45, 0.44, 0.38),
        runnerBody: makeMat(0.34, 0.16, 0.15),
        runnerHead: makeMat(0.46, 0.38, 0.35),
        bruteBody: makeMat(0.20, 0.19, 0.21),
        bruteHead: makeMat(0.42, 0.34, 0.28),
        pants: makeMat(0.18, 0.19, 0.21),
        eyes: makeMat(0.85, 0.78, 0.52, 0.65, 0.55, 0.25, 0.2),
        flash: makeMat(0.46, 0.10, 0.09, 0.24, 0.04, 0.03, 0.85),
    };

    const attachShadows = (root, scale) => {
        const shadowRoot = new pc.Entity('shadow-group');
        const ao = new pc.Entity('shadow-ao');
        ao.addComponent('render', { type: 'plane', material: shadowMat, layers: [entitiesLayerId] });
        ao.setLocalPosition(0, 0.08, 0);
        ao.setLocalScale(1.25 * scale, 1, 1.15 * scale);
        shadowRoot.addChild(ao);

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

    const VARIANT_TINTS = [
        { skin: [1.00, 1.00, 1.00], jacket: [1.00, 1.00, 1.00], pants: [1.00, 1.00, 1.00] },
        { skin: [0.90, 0.92, 0.95], jacket: [0.76, 0.78, 0.80], pants: [0.80, 0.82, 0.86] },
        { skin: [0.88, 0.94, 0.82], jacket: [0.88, 0.82, 0.72], pants: [0.86, 0.80, 0.70] },
        { skin: [0.96, 0.84, 0.78], jacket: [0.72, 0.68, 0.66], pants: [0.74, 0.74, 0.78] },
    ];
    const variantCache = new Map();
    const baseRoughness = new Map();

    const getVariantMat = (baseMat, kind, variantIdx) => {
        if (!baseMat) return baseMat;
        if (!baseRoughness.has(baseMat.id)) baseRoughness.set(baseMat.id, baseMat.roughness);
        if (variantIdx === 0) return baseMat;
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
            cloned.roughness = Math.max(0.24, baseMat.roughness * (1 - currentWetness * 0.45));
            cloned.update();
            variantCache.set(key, cloned);
            baseRoughness.set(cloned.id, baseMat.roughness);
        }
        return cloned;
    };

    const setWetness = (wetness) => {
        currentWetness = Math.max(0, Math.min(1, Number(wetness) || 0));
        for (const m of variantCache.values()) {
            const orig = baseRoughness.get(m.id) ?? 0.85;
            m.roughness = Math.max(0.22, orig * (1 - currentWetness * 0.48));
            m.update();
        }
        hemClothMat.roughness = Math.max(0.32, 0.96 * (1 - currentWetness * 0.42));
        hemClothMat.update();
    };

    const extractNodes = (model) => {
        const torso = model.findByName('torso');
        const head = model.findByName('head');
        const armL = model.findByName('armL');
        const armR = model.findByName('armR');
        const legL = model.findByName('legL');
        const legR = model.findByName('legR');
        const rest = (e) => (e ? e.getLocalEulerAngles().clone() : null);
        return {
            torso, head, armL, armR, legL, legR,
            restTorso: rest(torso),
            restHead: rest(head),
            restArmL: rest(armL),
            restArmR: rest(armR),
            restLegL: rest(legL),
            restLegR: rest(legR),
        };
    };

    const attachTatteredHem = (nodes, scale) => {
        if (!nodes.torso) return null;
        const hem = new pc.Entity('tattered-hem');
        hem.addComponent('render', { type: 'box', material: hemClothMat, layers: [entitiesLayerId] });
        hem.setLocalPosition(0, 0.04 * scale, -0.14 * scale);
        hem.setLocalScale(0.32 * scale, 0.24 * scale, 0.018 * scale);
        nodes.torso.addChild(hem);
        return hem;
    };

    const applyVariantMats = (model, variantIdx, origMats) => {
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
    };

    const buildGlbRig = (arch, asset, lodAsset) => {
        const root = new pc.Entity(`zombie-${nextId++}`);
        const model = asset.resource.instantiateRenderEntity();
        const scaleVar = 0.94 + Math.random() * 0.12;
        model.setLocalScale(scaleVar, scaleVar, scaleVar);
        root.addChild(model);

        const variantIdx = Math.floor(Math.random() * VARIANT_TINTS.length);
        const origMats = [];
        applyVariantMats(model, variantIdx, origMats);
        const nodes = extractNodes(model);
        const hemStrip = attachTatteredHem(nodes, arch.scale * scaleVar);

        let lodModel = null;
        let lodNodes = null;
        if (lodAsset) {
            lodModel = lodAsset.resource.instantiateRenderEntity();
            lodModel.setLocalScale(scaleVar, scaleVar, scaleVar);
            lodModel.enabled = false;
            applyVariantMats(lodModel, variantIdx, origMats);
            lodNodes = extractNodes(lodModel);
            root.addChild(lodModel);
        }

        const shadowRoot = attachShadows(root, arch.scale * scaleVar);
        parentEntity.addChild(root);
        return {
            root,
            model,
            lodModel,
            usingLod1: false,
            shadowRoot,
            isGlb: true,
            hemStrip,
            ...nodes,
            lodNodes,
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
        const hemStrip = attachTatteredHem({ torso }, s);

        const origMats = [];
        for (const rc of model.findComponents('render')) {
            for (const mi of rc.meshInstances) origMats.push({ mi, mat: mi.material });
        }
        const shadowRoot = attachShadows(root, arch.scale);

        parentEntity.addChild(root);
        return { root, model, lodModel: null, usingLod1: false, shadowRoot, isGlb: false, hemStrip, torso, head, armL, armR, legL, legR, origMats };
    };

    const setFlash = (rig, on) => {
        for (const entry of rig.origMats) {
            entry.mi.material = on ? mats.flash : entry.mat;
        }
    };

    const spawn = (arch, pos, speedScale = 1.0) => {
        const asset = zombieAssets?.[arch.id] ?? null;
        const lodAsset = zombieLodAssets?.[arch.id] ?? null;
        const rig = asset ? buildGlbRig(arch, asset, lodAsset) : buildFallbackRig(arch);
        rig.root.setPosition(pos.x, pos.y, pos.z);
        const flankRoll = Math.random();
        const flankSign = arch.id === 'runner'
            ? (flankRoll < 0.3 ? -1 : flankRoll < 0.6 ? 1 : 0)
            : (flankRoll < 0.2 ? -1 : flankRoll < 0.4 ? 1 : 0);

        const id = nextId;
        const z = {
            id,
            arch,
            rig,
            x: pos.x,
            y: pos.y,
            z: pos.z,
            hp: Math.round(arch.hp * (arch.id === 'brute' ? 1.0 + (speedScale - 1) * 0.4 : 1.0)),
            legDamage: 0,
            crawling: false,
            speed: arch.speed * speedScale * (0.92 + Math.random() * 0.16),
            yawDeg: 0,
            lastYawDeg: 0,
            animPhase: Math.random() * Math.PI * 2,
            lastStepHalf: 0,
            limpSide: Math.random() < 0.5 ? -1 : 1,
            twitchPhase: Math.random() * Math.PI * 2,
            flankSign,
            hitFlinch: 0,
            flinchRollDir: 1,
            attackCooldown: 0.35,
            vocalTimer: 1.5 + Math.random() * 4.5,
            hitFlash: 0,
            dyingTimer: 0,
            bloodPoolSpawned: false,
            dead: false,
            ragdoll: null,
            cloth: createClothState(id),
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

    const update = (dt, playerPos, nav, onAttackPlayer, windSpeed = 1.0) => {
        vocalGlobalCooldown = Math.max(0, vocalGlobalCooldown - dt);
        const corpses = [];
        for (let i = 0; i < zombies.length; i++) {
            if (zombies[i].dead) corpses.push(zombies[i]);
        }

        // Item #7: Stamp living zombie density into the crowd pressure field once per tick.
        if (nav?.updateCrowdDensity) nav.updateCrowdDensity(zombies);

        let footstepsThisTick = 0;
        const windX = 0.75 * windSpeed;
        const windZ = 0.25 * windSpeed;

        // 1. Update living zombies.
        for (let i = 0; i < zombies.length; i++) {
            const z = zombies[i];
            if (z.dead) continue;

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

            // Item #17: Distance-based LOD0 / LOD1 switching.
            if (z.rig.lodModel) {
                if (!z.rig.usingLod1 && horizDist >= LOD1_ENTER_DIST) {
                    z.rig.usingLod1 = true;
                    z.rig.model.enabled = false;
                    z.rig.lodModel.enabled = true;
                } else if (z.rig.usingLod1 && horizDist <= LOD1_EXIT_DIST) {
                    z.rig.usingLod1 = false;
                    z.rig.model.enabled = true;
                    z.rig.lodModel.enabled = false;
                }
            }

            z.attackCooldown = Math.max(0, z.attackCooldown - dt);
            let lunging = false;
            let moverVx = 0;
            let moverVz = 0;
            z.lastYawDeg = z.yawDeg;

            const atkRange = z.crawling ? z.arch.attackRange * 0.9 : z.arch.attackRange;
            if (horizDist <= atkRange && yDiff <= 1.65) {
                lunging = true;
                z.yawDeg = (Math.atan2(toPx, toPz) * 180) / Math.PI;
                if (z.attackCooldown <= 0) {
                    z.attackCooldown = z.crawling ? z.arch.attackCooldown * 1.2 : z.arch.attackCooldown;
                    onAttackPlayer?.(z.crawling ? Math.round(z.arch.damage * 0.72) : z.arch.damage, { x: z.x, y: z.y, z: z.z });
                    callbacks.onVocal?.({ x: z.x, y: z.y + 1.2, z: z.z }, z.arch.id, 'attack');
                }
                z.animPhase += dt * 10.5;
            } else {
                let dirX, dirZ;
                if (horizDist < 3.6 && yDiff < 1.2) {
                    dirX = toPx / (horizDist || 1);
                    dirZ = toPz / (horizDist || 1);
                } else if (nav?.getFlankFlowDir) {
                    const flow = nav.getFlankFlowDir(z.x, z.z, playerPos.x, playerPos.z, z.flankSign);
                    dirX = flow.x;
                    dirZ = flow.z;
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
                moverVx = stepX / dt;
                moverVz = stepZ / dt;

                const next = nav.clampToWalkable(z.x + stepX, z.z + stepZ, z.x, z.z);
                z.x = next.x;
                z.z = next.z;
                // Item #10: Subtle pile-up elevation when stepping over stacked corpses.
                const corpseLift = sampleCorpseElevation(z.x, z.z, corpses) * 0.6;
                const groundY = nav.sampleGroundSmooth(z.x, z.z) + corpseLift;
                z.y += (groundY - z.y) * Math.min(1, dt * 10);

                z.yawDeg = (Math.atan2(vx / vl, vz / vl) * 180) / Math.PI;
                z.animPhase += dt * (z.crawling ? 7.8 : z.arch.id === 'runner' ? 12.5 : z.arch.id === 'brute' ? 6.2 : 8.4);

                // Item #11: Spatialized footstep leaf-crunch hook (nearest 4 zombies only).
                const stepHalf = Math.floor(z.animPhase / Math.PI);
                if (stepHalf !== z.lastStepHalf) {
                    z.lastStepHalf = stepHalf;
                    if (!z.crawling && horizDist < 13 && footstepsThisTick < 2) {
                        footstepsThisTick++;
                        callbacks.onFootstep?.({ x: z.x, y: z.y, z: z.z }, z.z > -3.5);
                    }
                }
            }

            // Item #12: Occasional distance-scaled undead vocalization.
            z.vocalTimer -= dt;
            if (z.vocalTimer <= 0 && vocalGlobalCooldown <= 0 && horizDist < 18) {
                z.vocalTimer = 4.2 + Math.random() * 4.5;
                vocalGlobalCooldown = 1.15;
                callbacks.onVocal?.({ x: z.x, y: z.y + (z.crawling ? 0.4 : 1.3), z: z.z }, z.arch.id, 'groan');
            }

            if (corpses.length > 0 && Math.abs(moverVx) + Math.abs(moverVz) > 0.05) {
                const walkerR = 0.45 * z.arch.scale;
                for (let c = 0; c < corpses.length; c++) {
                    pushCorpseFromBody(corpses[c], z.x, z.z, walkerR, moverVx, moverVz, dt);
                }
            }

            // Item #9: Step lightweight XPBD cloth secondary motion.
            let yawVel = z.yawDeg - z.lastYawDeg;
            while (yawVel > 180) yawVel -= 360;
            while (yawVel < -180) yawVel += 360;
            const clothOut = stepClothState(z.cloth, moverVx, moverVz, yawVel / Math.max(0.001, dt), windX, windZ, dt);

            const activeModel = z.rig.usingLod1 && z.rig.lodModel ? z.rig.lodModel : z.rig.model;
            const n = z.rig.usingLod1 && z.rig.lodNodes ? z.rig.lodNodes : z.rig;

            z.rig.root.setPosition(z.x, z.y, z.z);

            if (z.crawling) {
                // Item #8: Belly-crawl animation (crippled legs drag behind while arms pull frantically).
                const s = z.arch.scale;
                activeModel.setLocalPosition(0, 0.24 * s + Math.abs(Math.sin(z.animPhase)) * 0.03, 0);
                activeModel.setLocalEulerAngles(76, z.yawDeg, Math.sin(z.animPhase) * 6.5);
                if (z.rig.isGlb) {
                    if (n.head && n.restHead) n.head.setLocalEulerAngles(n.restHead.x - 58, n.restHead.y + Math.sin(z.animPhase * 0.5) * 14, n.restHead.z);
                    if (n.armL && n.restArmL) n.armL.setLocalEulerAngles(n.restArmL.x - 45 + Math.sin(z.animPhase) * 34, n.restArmL.y, n.restArmL.z + 18);
                    if (n.armR && n.restArmR) n.armR.setLocalEulerAngles(n.restArmR.x - 45 - Math.sin(z.animPhase) * 34, n.restArmR.y, n.restArmR.z - 18);
                    if (n.legL && n.restLegL) n.legL.setLocalEulerAngles(n.restLegL.x + 8, n.restLegL.y, n.restLegL.z + 8);
                    if (n.legR && n.restLegR) n.legR.setLocalEulerAngles(n.restLegR.x + 6, n.restLegR.y, n.restLegR.z - 8);
                }
                if (z.rig.hemStrip) z.rig.hemStrip.setLocalEulerAngles(clothOut.coatPitch * 0.5, 0, clothOut.coatRoll * 0.4);
                continue;
            }

            const limpDip = Math.max(0, Math.sin(z.animPhase + (z.limpSide > 0 ? 0 : Math.PI))) * (z.arch.id === 'shambler' ? 0.055 : 0.028);
            const strideBob = Math.abs(Math.sin(z.animPhase)) * 0.032 - limpDip * 0.4;
            activeModel.setLocalPosition(0, strideBob, 0);
            activeModel.setLocalEulerAngles(0, z.yawDeg, 0);

            const swingAmp = z.arch.id === 'runner' ? 34 : z.arch.id === 'brute' ? 19 : 24;
            const swing = Math.sin(z.animPhase) * swingAmp;
            const limpDrag = z.limpSide * Math.max(0, Math.sin(z.animPhase)) * (z.arch.id === 'shambler' ? 8.5 : 3.5);
            const sway = Math.sin(z.animPhase) * (z.arch.id === 'brute' ? 4.8 : 3.4);
            const hunch = z.arch.id === 'runner' ? 15 : z.arch.id === 'brute' ? 9 : 6;
            const flinchPitch = -z.hitFlinch * 14;
            const flinchRoll = z.hitFlinch * 8.5 * z.flinchRollDir;
            const twitchHead = Math.sin(z.twitchPhase * 3.1) * Math.sin(z.twitchPhase * 0.7) * 4.5;

            if (z.rig.isGlb) {
                if (n.torso && n.restTorso) {
                    const rt = n.restTorso;
                    n.torso.setLocalEulerAngles(
                        rt.x + hunch + flinchPitch + (lunging ? 9 : 0),
                        rt.y + sway * 1.8,
                        rt.z + sway * 0.8 + limpDrag * 0.55 + flinchRoll,
                    );
                }
                if (n.head && n.restHead) {
                    const rh = n.restHead;
                    n.head.setLocalEulerAngles(
                        rh.x - hunch * 0.5 + flinchPitch * 1.15 + Math.cos(z.animPhase * 0.5) * 4 + clothOut.hairLagX * 0.35,
                        rh.y - sway * 1.1 + twitchHead,
                        rh.z - sway * 0.45 + z.limpSide * 5 + clothOut.hairLagZ * 0.35,
                    );
                }
                if (n.legL && n.restLegL) {
                    const rl = n.restLegL;
                    const asym = z.limpSide < 0 ? 0.65 : 1.05;
                    n.legL.setLocalEulerAngles(rl.x + swing * asym, rl.y, rl.z);
                }
                if (n.legR && n.restLegR) {
                    const rr = n.restLegR;
                    const asym = z.limpSide > 0 ? 0.65 : 1.05;
                    n.legR.setLocalEulerAngles(rr.x - swing * asym, rr.y, rr.z);
                }
                const clawSwing = lunging ? -30 + Math.sin(z.animPhase * 2) * 24 : swing * 0.44;
                if (n.armL && n.restArmL) {
                    const al = n.restArmL;
                    n.armL.setLocalEulerAngles(al.x + clawSwing - z.hitFlinch * 10 + clothOut.sleeveSwing * 0.3, al.y, al.z);
                }
                if (n.armR && n.restArmR) {
                    const ar = n.restArmR;
                    n.armR.setLocalEulerAngles(ar.x - clawSwing * 0.82 - z.hitFlinch * 12 - clothOut.sleeveSwing * 0.3, ar.y, ar.z);
                }
            } else {
                activeModel.setLocalEulerAngles(z.arch.id === 'runner' ? 10 : 0, z.yawDeg, Math.sin(z.animPhase) * 2.5);
                z.rig.legL.setLocalEulerAngles(swing, 0, 0);
                z.rig.legR.setLocalEulerAngles(-swing, 0, 0);
                z.rig.armL.setLocalEulerAngles(-12 + swing * 0.3, 0, 0);
                z.rig.armR.setLocalEulerAngles(-12 - swing * 0.3, 0, 0);
            }
            if (z.rig.hemStrip) {
                z.rig.hemStrip.setLocalEulerAngles(clothOut.coatPitch + clothOut.hemFlutter * 2.2, 0, clothOut.coatRoll);
            }
        }

        // 2. Player nudges corpses aside; corpses stay on the ground permanently!
        for (let c = 0; c < corpses.length; c++) {
            const z = corpses[c];
            if (z.hitFlash > 0) {
                z.hitFlash = Math.max(0, z.hitFlash - dt);
                if (z.hitFlash === 0) setFlash(z.rig, false);
            }
            z.dyingTimer += dt;
            pushCorpseFromBody(z, playerPos.x, playerPos.z, 0.44, 0, 0, dt);
            stepRagdoll(z, dt, nav);
            // Item #2: Spawn expanding wet blood pool once corpse hits leaf litter.
            if (!z.bloodPoolSpawned && (z.ragdoll?.bounced || z.ragdoll?.settled)) {
                z.bloodPoolSpawned = true;
                callbacks.onCorpseSettled?.(z);
            }
        }

        if (corpses.length > 1) separateCorpses(corpses, dt, nav);

        // 3. Sync articulated fallen ragdoll transforms (always LOD0 close-up detail!).
        for (let c = 0; c < corpses.length; c++) {
            const z = corpses[c];
            const r = z.ragdoll;
            if (!r) continue;
            if (z.rig.lodModel && z.rig.usingLod1) {
                z.rig.usingLod1 = false;
                z.rig.model.enabled = true;
                z.rig.lodModel.enabled = false;
            }
            const s = z.arch.scale;
            z.rig.root.setPosition(z.x, z.y, z.z);
            z.rig.model.setLocalPosition(0, r.lieLift, 0);
            z.rig.model.setLocalEulerAngles(r.pitchDeg, z.yawDeg, r.rollDeg);

            const j = r.joints;
            if (z.rig.isGlb) {
                if (z.rig.torso && z.rig.restTorso) {
                    const rt = z.rig.restTorso;
                    z.rig.torso.setLocalEulerAngles(rt.x + j.torso.x, rt.y + j.torso.y, rt.z + j.torso.z);
                }
                if (z.rig.head && z.rig.restHead) {
                    const rh = z.rig.restHead;
                    z.rig.head.setLocalEulerAngles(rh.x + j.head.x, rh.y + j.head.y, rh.z + j.head.z);
                }
                if (z.rig.armL && z.rig.restArmL) {
                    const al = z.rig.restArmL;
                    z.rig.armL.setLocalEulerAngles(al.x + j.armL.x, al.y + j.armL.y, al.z + j.armL.z);
                }
                if (z.rig.armR && z.rig.restArmR) {
                    const ar = z.rig.restArmR;
                    z.rig.armR.setLocalEulerAngles(ar.x + j.armR.x, ar.y + j.armR.y, ar.z + j.armR.z);
                }
                if (z.rig.legL && z.rig.restLegL) {
                    const rl = z.rig.restLegL;
                    z.rig.legL.setLocalEulerAngles(rl.x + j.legL.x, rl.y + j.legL.y, rl.z + j.legL.z);
                }
                if (z.rig.legR && z.rig.restLegR) {
                    const rr = z.rig.restLegR;
                    z.rig.legR.setLocalEulerAngles(rr.x + j.legR.x, rr.y + j.legR.y, rr.z + j.legR.z);
                }
            } else {
                z.rig.legL.setLocalEulerAngles(j.legL.x, j.legL.y, j.legL.z);
                z.rig.legR.setLocalEulerAngles(j.legR.x, j.legR.y, j.legR.z);
                z.rig.armL.setLocalEulerAngles(j.armL.x, j.armL.y, j.armL.z);
                z.rig.armR.setLocalEulerAngles(j.armR.x, j.armR.y, j.armR.z);
            }

            if (z.rig.shadowRoot) {
                const fallFrac = Math.min(1, Math.abs(r.pitchDeg) / 88);
                z.rig.shadowRoot.setLocalPosition(r.bodyX - z.x, 0.04, r.bodyZ - z.z);
                z.rig.shadowRoot.setLocalEulerAngles(0, z.yawDeg, 0);
                z.rig.shadowRoot.setLocalScale(1.0 + fallFrac * 0.15, 1, 1.0 + fallFrac * 0.9 * s);
            }
        }

        return corpses;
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

    // Item #8: Locational raycast distinguishing 'head' / 'torso' / 'legs' (and low crawler bodies).
    const raycast = (ox, oy, oz, dx, dy, dz, maxDist) => {
        let best = null;
        for (const z of zombies) {
            if (z.dead) continue;
            if (z.crawling) {
                const t = raySphere(ox, oy, oz, dx, dy, dz, z.x, z.y + 0.34, z.z, z.arch.bodyRadius * 1.35, maxDist);
                if (t >= 0 && (!best || t < best.t)) {
                    best = {
                        zombie: z, t, isHeadshot: false, hitZone: 'torso',
                        hitPos: { x: ox + dx * t, y: oy + dy * t, z: oz + dz * t },
                    };
                }
                continue;
            }
            const headY = z.y + z.arch.headY;
            const headT = raySphere(ox, oy, oz, dx, dy, dz, z.x, headY, z.z, z.arch.headRadius * 1.15, maxDist);
            if (headT >= 0 && (!best || headT < best.t)) {
                best = {
                    zombie: z, t: headT, isHeadshot: true, hitZone: 'head',
                    hitPos: { x: ox + dx * headT, y: oy + dy * headT, z: oz + dz * headT },
                };
                continue;
            }
            const torsoT = raySphere(ox, oy, oz, dx, dy, dz, z.x, z.y + z.arch.bodyHeight * 0.72, z.z, z.arch.bodyRadius * 1.05, maxDist);
            if (torsoT >= 0 && (!best || torsoT < best.t)) {
                best = {
                    zombie: z, t: torsoT, isHeadshot: false, hitZone: 'torso',
                    hitPos: { x: ox + dx * torsoT, y: oy + dy * torsoT, z: oz + dz * torsoT },
                };
                continue;
            }
            const legT = raySphere(ox, oy, oz, dx, dy, dz, z.x, z.y + z.arch.bodyHeight * 0.30, z.z, z.arch.bodyRadius * 1.08, maxDist);
            if (legT >= 0 && (!best || legT < best.t)) {
                best = {
                    zombie: z, t: legT, isHeadshot: false, hitZone: 'legs',
                    hitPos: { x: ox + dx * legT, y: oy + dy * legT, z: oz + dz * legT },
                };
            }
        }
        return best;
    };

    const damageZombie = (z, amount, hitInfo = null) => {
        if (z.dead) return false;
        z.hp -= amount;
        z.hitFlash = 0.055;
        z.hitFlinch = 1.0;
        z.flinchRollDir = Math.random() < 0.5 ? -1 : 1;
        setFlash(z.rig, true);

        // Item #8: Leg shots cripple zombie into a belly-crawler!
        if (hitInfo?.hitZone === 'legs' && !z.crawling && z.hp > 0) {
            z.legDamage += amount;
            if (z.legDamage >= Math.round(z.arch.hp * 0.42)) {
                z.crawling = true;
                z.speed *= 0.48;
                callbacks.onCripple?.(z);
                callbacks.onVocal?.({ x: z.x, y: z.y + 0.5, z: z.z }, z.arch.id, 'cripple');
            }
        }

        if (z.hp <= 0) {
            z.dead = true;
            z.dyingTimer = 0;
            z.ragdoll = createRagdollState(z, hitInfo);
            let deadCount = 0;
            let oldestIdx = -1;
            let oldestAge = -1;
            for (let i = 0; i < zombies.length; i++) {
                if (!zombies[i].dead) continue;
                deadCount++;
                if (zombies[i] !== z && zombies[i].dyingTimer > oldestAge) {
                    oldestAge = zombies[i].dyingTimer;
                    oldestIdx = i;
                }
            }
            if (deadCount > MAX_CORPSES && oldestIdx >= 0) removeAt(oldestIdx);
            return true;
        }
        return false;
    };

    const dispose = () => {
        clear();
        for (const m of variantCache.values()) m.destroy();
        variantCache.clear();
        baseRoughness.clear();
        for (const m of Object.values(mats)) m.destroy();
        hemClothMat.destroy();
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
        setWetness,
        dispose,
    };
}
