// Main JS interop facade for PoZombie (/pozombie).
// Coordinates PlayCanvas 3DGS scene, collision mesh, density-aware flanking flow field,
// player, zombies (LOD0/LOD1 + limb damage + crawlers + XPBD cloth + ragdolls), combat,
// atmospheric/rain VFX, GPU-pooled leaf/casing/smoke sim, spatial HRTF audio, pacing director,
// autonomous Demo AI, weather presets, and telemetry heatmap / replay ghost.

import { createNavGrid } from './nav.js';
import { loadCollisionMesh } from './collision.js';
import { createPoZombieScene } from './scene.js';
import { createPlayer } from './player.js';
import { createInputController } from './input.js';
import { createZombieManager } from './zombies.js';
import { createCombatEffects } from './combat.js';
import { createAtmosphereVfx } from './vfx.js';
import { createGpuParticleSim } from './gpuSim.js';
import { createZombieAudio } from './audio.js';
import { createDemoAi } from './demoAi.js';
import { createPacingDirector } from './director.js';
import { computeAtmosphereState, nextWeatherPreset, WEATHER_PRESETS } from './weather.js';
import { createRunTelemetry, sampleGhostPose } from './telemetry.js';
import {
    createWeaponState, getActiveWeapon, stepWeapon, tryFire, triggerReload as startWeaponReload,
} from './weapons.js';
import {
    ARCHETYPES, createRunState, stepWaveDirector, getWaveConfig, recordKill,
} from './waves.js';

let active = null;
let cachedGhostPath = null;
let ghostEnabled = true;

function applySpread(dir, spreadDeg) {
    if (spreadDeg <= 0) return dir;
    const s = (spreadDeg * Math.PI) / 180;
    const x = dir.x + (Math.random() * 2 - 1) * s;
    const y = dir.y + (Math.random() * 2 - 1) * s;
    const z = dir.z + (Math.random() * 2 - 1) * s;
    const len = Math.hypot(x, y, z) || 1;
    return { x: x / len, y: y / len, z: z / len };
}

function classifyHitDir(playerYawDeg, playerPos, attackerPos) {
    if (!attackerPos) return 'front';
    const dx = attackerPos.x - playerPos.x;
    const dz = attackerPos.z - playerPos.z;
    const yawRad = (playerYawDeg * Math.PI) / 180;
    const fwdX = -Math.sin(yawRad);
    const fwdZ = -Math.cos(yawRad);
    const rgtX = Math.cos(yawRad);
    const rgtZ = -Math.sin(yawRad);
    const f = dx * fwdX + dz * fwdZ;
    const r = dx * rgtX + dz * rgtZ;
    if (Math.abs(f) >= Math.abs(r)) return f >= 0 ? 'front' : 'back';
    return r >= 0 ? 'right' : 'left';
}

function pickDirectedArchetype(wave, directorAdj) {
    const cfg = getWaveConfig(wave);
    const bruteC = Math.min(0.42, cfg.bruteChance + (directorAdj?.bruteBoost ?? 0));
    const runnerC = Math.min(0.58, cfg.runnerChance + (directorAdj?.runnerBoost ?? 0));
    const r = Math.random();
    if (r < bruteC) return ARCHETYPES.brute;
    if (r < bruteC + runnerC) return ARCHETYPES.runner;
    return ARCHETYPES.shambler;
}

export async function init(canvasId, dotNetRef, mode = '1player') {
    dispose();
    const canvas = document.getElementById(canvasId);
    if (!canvas) throw new Error(`PoZombie canvas '${canvasId}' not found.`);
    const lensCanvas = document.getElementById('pozombie-lens-fx');

    const isDemo = mode === 'demo';
    const reportProgress = (pct, label) => {
        dotNetRef?.invokeMethodAsync('OnLoadProgress', pct, label).catch(() => {});
    };

    reportProgress(10, 'Loading navigation & collision…');
    const [navData, collision] = await Promise.all([
        fetch('/models/pozombie/yard-nav.json').then((r) => {
            if (!r.ok) throw new Error(`yard-nav.json HTTP ${r.status}`);
            return r.json();
        }),
        loadCollisionMesh('/models/pozombie/yard-collision.glb'),
    ]);
    const nav = createNavGrid(navData);
    const scene = await createPoZombieScene(canvas, { onLoadProgress: reportProgress });
    if (!scene) return null;

    const player = createPlayer(nav);
    const effects = createCombatEffects(scene.pc, scene.dynamicRoot, scene.entitiesLayerId);
    const vfx = createAtmosphereVfx(scene.pc, scene.dynamicRoot, scene.entitiesLayerId, lensCanvas);
    const gpuSim = createGpuParticleSim(scene.pc, scene.dynamicRoot, scene.entitiesLayerId);
    const audio = createZombieAudio();
    const demoAi = createDemoAi(nav);
    const director = createPacingDirector();
    const telemetry = createRunTelemetry();
    const weapon = createWeaponState();
    let run = createRunState();
    let corpses = [];

    const zombies = createZombieManager(
        scene.pc,
        scene.dynamicRoot,
        scene.entitiesLayerId,
        scene.zombieAssets,
        scene.zombieLodAssets,
        {
            onCorpseSettled: (z) => {
                vfx.spawnBloodPool(z.x, z.y, z.z, z.arch.scale);
                gpuSim.kickLeaves(z.x, z.y, z.z, 7, 2.2);
            },
            onFootstep: (pos, isPorch) => {
                audio.playFootstep(pos, isPorch, false);
                if (!isPorch) gpuSim.kickLeaves(pos.x, pos.y, pos.z, 2, 1.3);
            },
            onVocal: (pos, archId, kind) => {
                audio.playZombieVocal(pos, archId, kind);
            },
            onCripple: (z) => {
                emitEvent('CRIPPLED!');
                gpuSim.kickLeaves(z.x, z.y, z.z, 5, 1.8);
            },
        },
    );

    const state = {
        mode: isDemo ? 'demo' : '1player',
        phase: 'intro', // 'intro' | 'playing' | 'paused' | 'gameover'
        disposed: false,
        hitMarker: 0,
        hitMarkerTimer: 0,
        hitDir: '',
        hitDirTimer: 0,
        knifeBannerTimer: 0,
        demoRestartTimer: 0,
        lastWaveBanner: '',
        lastWaveTimer: 0,
        hudTimer: 0,
        flowTimer: 0,
        lastEvent: '',
        pointerLocked: false,
        eventSeq: 0,
        weatherId: 'autumn',
        flashlightOverride: null, // null = auto, true/false = manual [F]
        atmosTime: 0,
        killFeed: [],
        lastGhost: cachedGhostPath,
    };

    const getEffectiveFlashlight = (atmos) => (
        state.flashlightOverride !== null ? state.flashlightOverride : !!atmos.flashlightAuto
    );

    const applyWeather = (id) => {
        if (!WEATHER_PRESETS[id]) return;
        state.weatherId = id;
        const atmos = computeAtmosphereState(state.weatherId, run.wave, run.elapsed);
        zombies.setWetness(atmos.wetness);
        scene.applyAtmosphere(atmos, state.atmosTime, getEffectiveFlashlight(atmos));
        if (id === 'bloodmoon') audio.playCallout('bloodmoon');
        emitEvent(`WEATHER · ${atmos.label.toUpperCase()}`);
        pushHud(true);
    };

    const toggleFlashlight = () => {
        const atmos = computeAtmosphereState(state.weatherId, run.wave, run.elapsed);
        const cur = getEffectiveFlashlight(atmos);
        state.flashlightOverride = !cur;
        scene.setFlashlight(state.flashlightOverride);
        audio.playDrySlideLock();
        pushHud(true);
    };

    const input = createInputController(canvas, {
        isDemo: () => state.mode === 'demo',
        onInteract: () => audio.unlock(),
        onPointerLock: (locked) => { state.pointerLocked = locked; },
        onFlashlightToggle: () => toggleFlashlight(),
        onWeatherCycle: () => applyWeather(nextWeatherPreset(state.weatherId)),
        onPauseKey: () => {
            if (state.mode === '1player' && state.phase === 'playing') {
                state.phase = 'paused';
                pushHud(true);
            }
        },
    });

    const resetMatch = () => {
        zombies.clear();
        effects.clear();
        vfx.clear();
        gpuSim.clear();
        corpses = [];
        player.reset();
        demoAi.reset();
        director.reset();
        telemetry.reset();
        Object.assign(weapon, createWeaponState());
        run = createRunState();
        nav.computeFlowField(player.state.pos.x, player.state.pos.z, true);
        state.hitMarker = 0;
        state.hitMarkerTimer = 0;
        state.hitDir = '';
        state.hitDirTimer = 0;
        state.knifeBannerTimer = 0;
        state.demoRestartTimer = 0;
        state.lastWaveBanner = 'WAVE 1';
        state.lastWaveTimer = 2.0;
        state.lastEvent = '';
        state.killFeed = [];
        state.lastGhost = cachedGhostPath;
        const atmos = computeAtmosphereState(state.weatherId, 1, 0);
        zombies.setWetness(atmos.wetness);
        scene.applyAtmosphere(atmos, state.atmosTime, getEffectiveFlashlight(atmos));
    };

    const pushHud = (force = false) => {
        if (state.disposed || !dotNetRef) return;
        const def = getActiveWeapon(weapon);
        const atmos = computeAtmosphereState(state.weatherId, run.wave, run.elapsed);
        const snap = {
            mode: state.mode,
            phase: state.phase,
            hp: Math.round(player.state.hp),
            wave: run.wave,
            score: run.score,
            kills: run.kills,
            headshots: run.headshots,
            streak: run.streak,
            elapsed: +run.elapsed.toFixed(1),
            weaponName: def.name,
            weaponId: def.id,
            isMelee: !!def.isMelee,
            ammo: weapon.ammo,
            maxAmmo: weapon.maxAmmo,
            infiniteReserve: def.infiniteReserve,
            reloading: weapon.reloadRemaining > 0,
            graceRemaining: +run.graceRemaining.toFixed(1),
            activeZombies: zombies.activeCount(),
            damageFlash: +player.state.damageFlash.toFixed(2),
            healFlash: +player.state.healFlash.toFixed(2),
            hitMarker: state.hitMarkerTimer > 0 ? state.hitMarker : 0,
            hitDir: state.hitDirTimer > 0 ? state.hitDir : '',
            knifeFlash: state.knifeBannerTimer > 0,
            weatherId: state.weatherId,
            weatherLabel: atmos.label,
            flashlightOn: getEffectiveFlashlight(atmos),
            ghostEnabled,
            waveBanner: state.lastWaveTimer > 0 ? state.lastWaveBanner : '',
            eventText: state.lastEvent,
            eventSeq: state.eventSeq,
            killFeed: state.killFeed.slice(0, 3),
            pointerLocked: state.pointerLocked,
            backend: scene.backend,
            computeBackend: gpuSim.computeBackend,
            demoRestartIn: state.mode === 'demo' && state.phase === 'gameover'
                ? Math.max(0, Math.ceil(state.demoRestartTimer))
                : 0,
        };
        if (force) state.hudTimer = 0;
        dotNetRef.invokeMethodAsync('OnHudUpdate', snap).catch(() => {});
    };

    const emitEvent = (text) => {
        state.lastEvent = text;
        state.eventSeq += 1;
    };

    const pushKillFeed = (archLabel, isHeadshot, isKnife) => {
        const tag = isHeadshot ? 'HEADSHOT' : isKnife ? 'BLADE' : 'KILL';
        state.killFeed.unshift({ id: state.eventSeq, text: `${tag} · ${archLabel}`, headshot: !!isHeadshot, knife: !!isKnife });
        if (state.killFeed.length > 3) state.killFeed.length = 3;
    };

    const findKnifeConeHit = (eye, dir, maxRange) => {
        let best = null;
        for (const z of zombies.zombies) {
            if (z.dead) continue;
            const cx = z.x - eye.x;
            const cz = z.z - eye.z;
            const cy = (z.crawling ? z.y + 0.35 : z.y + z.arch.bodyHeight * 0.65) - eye.y;
            const dist = Math.hypot(cx, cy, cz);
            if (dist > maxRange + z.arch.bodyRadius || dist < 1e-4) continue;
            const dot = (cx * dir.x + cy * dir.y + cz * dir.z) / dist;
            if (dot < 0.78) continue;
            if (!best || dist < best.t) {
                const isHeadshot = !z.crawling && eye.y >= z.y + z.arch.headY - 0.35 && dir.y > -0.18;
                best = {
                    zombie: z,
                    t: dist,
                    isHeadshot,
                    hitZone: isHeadshot ? 'head' : 'torso',
                    hitPos: { x: z.x, y: z.y + (z.crawling ? 0.35 : isHeadshot ? z.arch.headY : z.arch.bodyHeight * 0.68), z: z.z },
                };
            }
        }
        return best;
    };

    const fireShot = () => {
        const res = tryFire(weapon);
        if (!res) return;
        const def = res.weapon;
        const eye = player.getEyePosition();
        const baseDir = player.getLookDirection();
        const basis = scene.getCameraBasis();

        if (def.isMelee) {
            audio.playShot('knife');
            vfx.spawnKnifeSlash(eye, basis.fwd, basis.right, basis.up);
            const hit = zombies.raycast(eye.x, eye.y, eye.z, baseDir.x, baseDir.y, baseDir.z, def.range)
                ?? findKnifeConeHit(eye, baseDir, def.range);
            if (hit) {
                effects.spawnBurst(hit.hitPos, hit.isHeadshot);
                gpuSim.kickLeaves(hit.zombie.x, hit.zombie.y, hit.zombie.z, 4, 1.8);
                const dmg = Math.round(def.damage * (hit.isHeadshot ? def.headshotMult : 1.0));
                const killed = zombies.damageZombie(hit.zombie, dmg, { dir: baseDir, isHeadshot: hit.isHeadshot, hitZone: hit.hitZone });
                state.hitMarker = hit.isHeadshot ? 2 : 1;
                state.hitMarkerTimer = 0.16;
                if (hit.isHeadshot) audio.playHeadshot();
                else audio.playHit();
                if (killed) {
                    const kr = recordKill(run, hit.zombie.arch, hit.isHeadshot);
                    telemetry.recordKill(hit.zombie.x, hit.zombie.z, hit.isHeadshot, true);
                    pushKillFeed(hit.zombie.arch.label, hit.isHeadshot, true);
                    emitEvent(hit.isHeadshot
                        ? `HEADSHOT +${kr.points}${kr.streak > 1 ? ` ×${kr.streak}` : ''}`
                        : `+${kr.points}${kr.streak > 1 ? ` ×${kr.streak}` : ''}`);
                }
            }
            return;
        }

        scene.triggerMuzzleFlash();
        audio.playShot('pistol');
        player.addLook((Math.random() - 0.5) * 0.4, def.recoilPitch * 0.42);
        const muzzle = scene.getMuzzleWorldPos();
        // Item #6: Eject spinning brass casing + billowing gunsmoke puffs.
        gpuSim.ejectCasing(muzzle, basis.right, basis.up, basis.fwd, (pos) => audio.playShellClink(pos));
        gpuSim.spawnGunsmoke(muzzle, basis.fwd);
        gpuSim.kickLeaves(player.state.pos.x + basis.fwd.x * 2.0, player.state.pos.y, player.state.pos.z + basis.fwd.z * 2.0, 3, 2.0);

        let bestHitType = 0;
        for (let p = 0; p < def.pellets; p++) {
            const dir = applySpread(baseDir, def.spreadDeg);
            const wallT = collision.raycastWorld(eye.x, eye.y, eye.z, dir.x, dir.y, dir.z, def.range);
            const maxT = wallT >= 0 ? wallT : def.range;
            const hit = zombies.raycast(eye.x, eye.y, eye.z, dir.x, dir.y, dir.z, maxT);
            if (hit) {
                effects.spawnTracer(muzzle, hit.hitPos);
                effects.spawnBurst(hit.hitPos, hit.isHeadshot);
                const dmg = Math.round(def.damage * (hit.isHeadshot ? def.headshotMult : 1.0));
                const killed = zombies.damageZombie(hit.zombie, dmg, { dir: baseDir, isHeadshot: hit.isHeadshot, hitZone: hit.hitZone });
                bestHitType = Math.max(bestHitType, hit.isHeadshot ? 2 : 1);
                if (killed) {
                    const kr = recordKill(run, hit.zombie.arch, hit.isHeadshot);
                    telemetry.recordKill(hit.zombie.x, hit.zombie.z, hit.isHeadshot, false);
                    pushKillFeed(hit.zombie.arch.label, hit.isHeadshot, false);
                    emitEvent(hit.isHeadshot
                        ? `HEADSHOT +${kr.points}${kr.streak > 1 ? ` ×${kr.streak}` : ''}`
                        : `+${kr.points}${kr.streak > 1 ? ` ×${kr.streak}` : ''}`);
                }
            } else {
                const end = { x: eye.x + dir.x * maxT, y: eye.y + dir.y * maxT, z: eye.z + dir.z * maxT };
                effects.spawnTracer(muzzle, end);
                if (wallT >= 0) {
                    // Item #10: Wood splinters + dust puff when stray rounds hit porch/stairs/trees.
                    vfx.spawnWoodSplinters(end, dir);
                    audio.playWoodImpact(end);
                }
            }
        }

        if (bestHitType === 2) audio.playHeadshot();
        else if (bestHitType === 1) audio.playHit();
        if (bestHitType > 0) {
            state.hitMarker = bestHitType;
            state.hitMarkerTimer = 0.16;
        }
        if (res.switchedToKnife) {
            audio.playDrySlideLock();
            audio.playKnifeSwitch();
            audio.playCallout('knife-only');
            telemetry.recordAmmoEmpty(player.state.pos.x, player.state.pos.z, run.elapsed);
            state.knifeBannerTimer = 1.8;
            emitEvent('OUT OF AMMO · KNIFE ONLY!');
        }
    };

    const spawnFromForest = (directorAdj) => {
        const spawns = nav.spawn.forestSpawns;
        if (!spawns || spawns.length === 0) return;
        const sp = spawns[Math.floor(Math.random() * spawns.length)];
        const arch = pickDirectedArchetype(run.wave, directorAdj);
        const cfg = getWaveConfig(run.wave);
        zombies.spawn(arch, sp, cfg.speedScale * (directorAdj?.speedMult ?? 1.0));
    };

    const onUpdate = (rawDt) => {
        if (state.disposed) return;
        const dt = Math.min(0.05, Math.max(0.001, rawDt));
        state.atmosTime += dt;

        const atmos = computeAtmosphereState(state.weatherId, run.wave, run.elapsed);
        scene.applyAtmosphere(atmos, state.atmosTime, getEffectiveFlashlight(atmos));

        const eye = player.getEyePosition();
        scene.camera.setPosition(eye.x, eye.y, eye.z);
        scene.camera.setLocalEulerAngles(player.state.pitchDeg, player.state.yawDeg, 0);
        scene.syncWeaponVisual(weapon, dt, player.state.bobPhase, player.state.moving);

        const basis = scene.getCameraBasis();
        audio.updateListener(eye, basis.fwd, basis.up);
        audio.setAcousticZone(player.state.pos.z > -3.5);
        audio.stepAmbience(dt, state.weatherId, player.state.pos);

        if (state.hitMarkerTimer > 0) state.hitMarkerTimer = Math.max(0, state.hitMarkerTimer - dt);
        if (state.hitDirTimer > 0) state.hitDirTimer = Math.max(0, state.hitDirTimer - dt);
        if (state.knifeBannerTimer > 0) state.knifeBannerTimer = Math.max(0, state.knifeBannerTimer - dt);
        if (state.lastWaveTimer > 0) state.lastWaveTimer = Math.max(0, state.lastWaveTimer - dt);

        if (state.phase === 'gameover') {
            vfx.update(dt, atmos, player.state.pos);
            gpuSim.update(dt, nav, atmos.windSpeed, eye);
            if (state.mode === 'demo') {
                state.demoRestartTimer -= dt;
                if (state.demoRestartTimer <= 0) {
                    resetMatch();
                    state.phase = 'playing';
                }
            }
            state.hudTimer += dt;
            if (state.hudTimer >= 0.12) { state.hudTimer = 0; pushHud(); }
            return;
        }

        if (state.phase !== 'playing') {
            vfx.update(dt, atmos, player.state.pos);
            gpuSim.update(dt, nav, atmos.windSpeed, eye);
            return;
        }

        const inp = state.mode === 'demo'
            ? demoAi.step(dt, player, zombies.zombies, weapon, collision)
            : input.consume();

        player.addLook(inp.yawDelta, inp.pitchDelta);
        const moveEv = player.applyMove(inp.moveX, inp.moveForward, inp.sprint, dt, collision, corpses);
        if (moveEv?.stepped) {
            audio.playFootstep(player.state.pos, moveEv.isPorch, true);
            if (!moveEv.isPorch) gpuSim.kickLeaves(player.state.pos.x, player.state.pos.y, player.state.pos.z, 3, 1.6);
        }

        audio.stepTension(dt, player.state.hp, weapon.ammo, weapon.weaponId === 'knife');

        if (inp.reload && startWeaponReload(weapon)) {
            audio.playReload();
        }
        stepWeapon(weapon, dt);
        if (inp.fire) fireShot();

        state.flowTimer += dt;
        if (state.flowTimer >= 0.25) {
            state.flowTimer = 0;
            nav.computeFlowField(player.state.pos.x, player.state.pos.z);
        }

        // Item #15: Adaptive local pacing director (~60s tension curve).
        const directorAdj = director.evaluate({
            elapsed: run.elapsed,
            wave: run.wave,
            hp: player.state.hp,
            ammo: weapon.ammo,
            isMelee: weapon.weaponId === 'knife',
            activeZombies: zombies.activeCount(),
            streak: run.streak,
            kills: run.kills,
        });

        const waveStep = stepWaveDirector(run, dt / Math.max(0.75, directorAdj.spawnIntervalMult), zombies.activeCount());
        if (waveStep.waveChanged) {
            state.lastWaveBanner = `WAVE ${waveStep.wave}`;
            state.lastWaveTimer = 2.4;
            audio.playWave();
            audio.playCallout(`wave-${Math.min(3, waveStep.wave)}`);
        }
        if (waveStep.shouldSpawn) {
            spawnFromForest(directorAdj);
        }

        // Item #20: Record run path & drive optional Replay Ghost silhouette.
        telemetry.samplePath(run.elapsed, player.state.pos.x, player.state.pos.y, player.state.pos.z, player.state.yawDeg);
        if (ghostEnabled && state.mode === '1player' && state.lastGhost) {
            vfx.updateGhost(sampleGhostPose(state.lastGhost, run.elapsed), true);
        } else {
            vfx.updateGhost(null, false);
        }

        corpses = zombies.update(dt, player.state.pos, nav, (dmg, attackerPos) => {
            const died = player.takeDamage(dmg);
            state.hitDir = classifyHitDir(player.state.yawDeg, player.state.pos, attackerPos);
            state.hitDirTimer = 0.65;
            audio.playHurt();
            if (died) {
                state.phase = 'gameover';
                input.exitPointerLock();
                telemetry.recordDeath(player.state.pos.x, player.state.pos.z, run.elapsed);
                if (state.mode === 'demo') {
                    state.demoRestartTimer = 3.0;
                } else {
                    cachedGhostPath = telemetry.getGhostPath();
                    const heatmap = telemetry.buildSummary({
                        score: run.score,
                        wave: run.wave,
                        kills: run.kills,
                        headshots: run.headshots,
                        survivalSeconds: +run.elapsed.toFixed(1),
                        weatherId: state.weatherId,
                    });
                    dotNetRef?.invokeMethodAsync('OnRunComplete', {
                        score: run.score,
                        wave: run.wave,
                        kills: run.kills,
                        headshots: run.headshots,
                        survivalSeconds: +run.elapsed.toFixed(1),
                        heatmap,
                    }).catch(() => {});
                }
                pushHud(true);
            }
        }, atmos.windSpeed);

        effects.update(dt);
        vfx.update(dt, atmos, player.state.pos);
        gpuSim.update(dt, nav, atmos.windSpeed, eye);

        state.hudTimer += dt;
        if (state.hudTimer >= 0.1) {
            state.hudTimer = 0;
            pushHud();
        }
    };

    scene.app.on('update', onUpdate);

    const api = {
        start: () => {
            resetMatch();
            state.phase = 'playing';
            audio.unlock();
            audio.playCallout('wave-1');
            if (state.mode === '1player') {
                try { canvas.requestPointerLock?.(); } catch { /* mobile/headless */ }
            }
            pushHud(true);
        },
        restart: () => {
            resetMatch();
            state.phase = 'playing';
            if (state.mode === '1player') {
                try { canvas.requestPointerLock?.(); } catch { /* mobile/headless */ }
            }
            pushHud(true);
        },
        setMode: (nextMode) => {
            state.mode = nextMode === 'demo' ? 'demo' : '1player';
            input.setEnabled(state.mode === '1player');
            if (state.mode === 'demo') input.exitPointerLock();
            resetMatch();
            state.phase = 'playing';
            pushHud(true);
        },
        setPaused: (paused) => {
            if (state.mode !== '1player' || state.phase === 'gameover' || state.phase === 'intro') return;
            state.phase = paused ? 'paused' : 'playing';
            if (paused) input.exitPointerLock();
            pushHud(true);
        },
        cycleWeather: () => applyWeather(nextWeatherPreset(state.weatherId)),
        setWeather: (id) => applyWeather(id),
        toggleFlashlight,
        toggleGhostReplay: () => { ghostEnabled = !ghostEnabled; pushHud(true); },
        setTouchMove: (x, y) => input.setTouchMove(x, y),
        addTouchLook: (dx, dy) => input.addTouchLook(dx, dy),
        setTouchFire: (down) => input.setTouchFire(down),
        triggerReload: () => input.triggerReload(),
        getState: () => ({
            mode: state.mode,
            phase: state.phase,
            hp: player.state.hp,
            wave: run.wave,
            score: run.score,
            kills: run.kills,
            headshots: run.headshots,
            weatherId: state.weatherId,
            flashlightOn: getEffectiveFlashlight(computeAtmosphereState(state.weatherId, run.wave, run.elapsed)),
            pos: { ...player.state.pos },
            activeZombies: zombies.activeCount(),
            backend: scene.backend,
            computeBackend: gpuSim.computeBackend,
        }),
        dispose: () => {
            if (state.disposed) return;
            state.disposed = true;
            scene.app.off('update', onUpdate);
            input.dispose();
            zombies.dispose();
            effects.dispose();
            vfx.dispose();
            gpuSim.dispose();
            audio.dispose();
            scene.dispose();
        },
    };

    active = api;
    if (isDemo) {
        api.start();
    } else {
        const atmos = computeAtmosphereState(state.weatherId, 1, 0);
        scene.applyAtmosphere(atmos, 0, getEffectiveFlashlight(atmos));
        pushHud(true);
    }
    return { backend: scene.backend };
}

export function start() { active?.start(); }
export function restart() { active?.restart(); }
export function setMode(mode) { active?.setMode(mode); }
export function setPaused(paused) { active?.setPaused(paused); }
export function cycleWeather() { active?.cycleWeather(); }
export function setWeather(id) { active?.setWeather(id); }
export function toggleFlashlight() { active?.toggleFlashlight(); }
export function toggleGhostReplay() { active?.toggleGhostReplay(); }
export function setTouchMove(x, y) { active?.setTouchMove(x, y); }
export function addTouchLook(dx, dy) { active?.addTouchLook(dx, dy); }
export function setTouchFire(down) { active?.setTouchFire(down); }
export function triggerReload() { active?.triggerReload(); }
export function getState() { return active?.getState() ?? null; }
export function dispose() {
    if (active) {
        active.dispose();
        active = null;
    }
}
