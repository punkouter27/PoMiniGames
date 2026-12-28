// Main JS interop facade for PoZombie (/pozombie).
// Coordinates PlayCanvas scene, collision mesh, nav flow field, player, zombies, combat,
// weapons, wave director, audio, and autonomous Demo AI.

import { createNavGrid } from './nav.js';
import { loadCollisionMesh } from './collision.js';
import { createPoZombieScene } from './scene.js';
import { createPlayer } from './player.js';
import { createInputController } from './input.js';
import { createZombieManager } from './zombies.js';
import { createCombatEffects } from './combat.js';
import { createZombieAudio } from './audio.js';
import { createDemoAi } from './demoAi.js';
import {
    createWeaponState, getActiveWeapon, stepWeapon, tryFire, triggerReload as startWeaponReload,
} from './weapons.js';
import {
    createRunState, stepWaveDirector, pickArchetype, getWaveConfig, recordKill,
} from './waves.js';

let active = null;

function applySpread(dir, spreadDeg) {
    if (spreadDeg <= 0) return dir;
    const s = (spreadDeg * Math.PI) / 180;
    const x = dir.x + (Math.random() * 2 - 1) * s;
    const y = dir.y + (Math.random() * 2 - 1) * s;
    const z = dir.z + (Math.random() * 2 - 1) * s;
    const len = Math.hypot(x, y, z) || 1;
    return { x: x / len, y: y / len, z: z / len };
}

export async function init(canvasId, dotNetRef, mode = '1player') {
    dispose();
    const canvas = document.getElementById(canvasId);
    if (!canvas) throw new Error(`PoZombie canvas '${canvasId}' not found.`);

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
    const zombies = createZombieManager(scene.pc, scene.dynamicRoot, scene.entitiesLayerId, scene.zombieAssets);
    const effects = createCombatEffects(scene.pc, scene.dynamicRoot, scene.entitiesLayerId);
    const audio = createZombieAudio();
    const demoAi = createDemoAi(nav);
    const weapon = createWeaponState();
    let run = createRunState();

    const state = {
        mode: isDemo ? 'demo' : '1player',
        phase: 'intro', // 'intro' | 'playing' | 'paused' | 'gameover'
        disposed: false,
        hitMarker: 0, // 0 none, 1 body, 2 headshot
        hitMarkerTimer: 0,
        demoRestartTimer: 0,
        lastWaveBanner: '',
        lastWaveTimer: 0,
        hudTimer: 0,
        flowTimer: 0,
        lastEvent: '',
        pointerLocked: false,
        eventSeq: 0,
    };

    const input = createInputController(canvas, {
        isDemo: () => state.mode === 'demo',
        onInteract: () => audio.unlock(),
        onPointerLock: (locked) => { state.pointerLocked = locked; },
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
        player.reset();
        demoAi.reset();
        Object.assign(weapon, createWeaponState());
        run = createRunState();
        nav.computeFlowField(player.state.pos.x, player.state.pos.z, true);
        state.hitMarker = 0;
        state.hitMarkerTimer = 0;
        state.demoRestartTimer = 0;
        state.lastWaveBanner = 'WAVE 1';
        state.lastWaveTimer = 2.0;
        state.lastEvent = '';
    };

    const pushHud = (force = false) => {
        if (state.disposed || !dotNetRef) return;
        const def = getActiveWeapon(weapon);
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
            waveBanner: state.lastWaveTimer > 0 ? state.lastWaveBanner : '',
            eventText: state.lastEvent,
            eventSeq: state.eventSeq,
            pointerLocked: state.pointerLocked,
            backend: scene.backend,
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

    const findKnifeConeHit = (eye, dir, maxRange) => {
        let best = null;
        for (const z of zombies.zombies) {
            if (z.dead) continue;
            const cx = z.x - eye.x;
            const cz = z.z - eye.z;
            const cy = (z.y + z.arch.bodyHeight * 0.65) - eye.y;
            const dist = Math.hypot(cx, cy, cz);
            if (dist > maxRange + z.arch.bodyRadius || dist < 1e-4) continue;
            const dot = (cx * dir.x + cy * dir.y + cz * dir.z) / dist;
            if (dot < 0.78) continue;
            if (!best || dist < best.t) {
                const isHeadshot = eye.y >= z.y + z.arch.headY - 0.35 && dir.y > -0.18;
                best = {
                    zombie: z,
                    t: dist,
                    isHeadshot,
                    hitPos: { x: z.x, y: z.y + (isHeadshot ? z.arch.headY : z.arch.bodyHeight * 0.68), z: z.z },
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

        if (def.isMelee) {
            audio.playShot('knife');
            const hit = zombies.raycast(eye.x, eye.y, eye.z, baseDir.x, baseDir.y, baseDir.z, def.range)
                ?? findKnifeConeHit(eye, baseDir, def.range);
            if (hit) {
                effects.spawnBurst(hit.hitPos, hit.isHeadshot);
                const dmg = Math.round(def.damage * (hit.isHeadshot ? def.headshotMult : 1.0));
                const killed = zombies.damageZombie(hit.zombie, dmg);
                state.hitMarker = hit.isHeadshot ? 2 : 1;
                state.hitMarkerTimer = 0.16;
                if (hit.isHeadshot) audio.playHeadshot();
                else audio.playHit();
                if (killed) {
                    const kr = recordKill(run, hit.zombie.arch, hit.isHeadshot, player.state.hp);
                    if (kr.dropKind) {
                        effects.spawnPickup(kr.dropKind, { x: hit.zombie.x, y: hit.zombie.y, z: hit.zombie.z });
                    }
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
                const killed = zombies.damageZombie(hit.zombie, dmg);
                bestHitType = Math.max(bestHitType, hit.isHeadshot ? 2 : 1);
                if (killed) {
                    const kr = recordKill(run, hit.zombie.arch, hit.isHeadshot, player.state.hp);
                    if (kr.dropKind) {
                        effects.spawnPickup(kr.dropKind, { x: hit.zombie.x, y: hit.zombie.y, z: hit.zombie.z });
                    }
                    emitEvent(hit.isHeadshot
                        ? `HEADSHOT +${kr.points}${kr.streak > 1 ? ` ×${kr.streak}` : ''}`
                        : `+${kr.points}${kr.streak > 1 ? ` ×${kr.streak}` : ''}`);
                }
            } else {
                const end = { x: eye.x + dir.x * maxT, y: eye.y + dir.y * maxT, z: eye.z + dir.z * maxT };
                effects.spawnTracer(muzzle, end);
            }
        }

        if (bestHitType === 2) audio.playHeadshot();
        else if (bestHitType === 1) audio.playHit();
        if (bestHitType > 0) {
            state.hitMarker = bestHitType;
            state.hitMarkerTimer = 0.16;
        }
        if (res.switchedToKnife) {
            audio.playKnifeSwitch();
            emitEvent('OUT OF AMMO · KNIFE ONLY!');
        }
    };

    const spawnFromForest = () => {
        const spawns = nav.spawn.forestSpawns;
        if (!spawns || spawns.length === 0) return;
        const sp = spawns[Math.floor(Math.random() * spawns.length)];
        const arch = pickArchetype(run.wave);
        const cfg = getWaveConfig(run.wave);
        zombies.spawn(arch, sp, cfg.speedScale);
    };

    const onUpdate = (rawDt) => {
        if (state.disposed) return;
        const dt = Math.min(0.05, Math.max(0.001, rawDt));

        // Keep camera synced even on intro/pause screens so the player always sees the stairs & forest.
        const eye = player.getEyePosition();
        scene.camera.setPosition(eye.x, eye.y, eye.z);
        scene.camera.setLocalEulerAngles(player.state.pitchDeg, player.state.yawDeg, 0);
        scene.syncWeaponVisual(weapon, dt, player.state.bobPhase, player.state.moving);

        if (state.hitMarkerTimer > 0) state.hitMarkerTimer = Math.max(0, state.hitMarkerTimer - dt);
        if (state.lastWaveTimer > 0) state.lastWaveTimer = Math.max(0, state.lastWaveTimer - dt);

        if (state.phase === 'gameover') {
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
            return;
        }

        // Gather input from either autonomous Demo AI or player.
        const inp = state.mode === 'demo'
            ? demoAi.step(dt, player, zombies.zombies, effects.pickups, weapon)
            : input.consume();

        player.addLook(inp.yawDelta, inp.pitchDelta);
        player.applyMove(inp.moveX, inp.moveForward, inp.sprint, dt, collision);

        if (inp.reload && startWeaponReload(weapon)) {
            audio.playReload();
        }
        const wepEv = stepWeapon(weapon, dt);
        if (wepEv === 'reload_complete') emitEvent('RELOADED');
        if (inp.fire) fireShot();

        // Update flow field ~4 Hz so zombies track the player smoothly down into the yard or up the stairs.
        state.flowTimer += dt;
        if (state.flowTimer >= 0.25) {
            state.flowTimer = 0;
            nav.computeFlowField(player.state.pos.x, player.state.pos.z);
        }

        const waveStep = stepWaveDirector(run, dt, zombies.activeCount());
        if (waveStep.waveChanged) {
            state.lastWaveBanner = `WAVE ${waveStep.wave}`;
            state.lastWaveTimer = 2.4;
            audio.playWave();
        }
        if (waveStep.shouldSpawn) {
            spawnFromForest();
        }

        zombies.update(dt, player.state.pos, nav, (dmg) => {
            const died = player.takeDamage(dmg);
            audio.playHurt();
            if (died) {
                state.phase = 'gameover';
                input.exitPointerLock();
                if (state.mode === 'demo') {
                    state.demoRestartTimer = 3.0;
                } else {
                    dotNetRef?.invokeMethodAsync('OnRunComplete', {
                        score: run.score,
                        wave: run.wave,
                        kills: run.kills,
                        headshots: run.headshots,
                        survivalSeconds: +run.elapsed.toFixed(1),
                    }).catch(() => {});
                }
                pushHud(true);
            }
        });

        effects.update(dt, player.state.pos, player, () => {
            audio.playPickup();
            emitEvent('+35 HP MEDKIT');
        });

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
            pos: { ...player.state.pos },
            activeZombies: zombies.activeCount(),
            backend: scene.backend,
        }),
        dispose: () => {
            if (state.disposed) return;
            state.disposed = true;
            scene.app.off('update', onUpdate);
            input.dispose();
            zombies.dispose();
            effects.dispose();
            audio.dispose();
            scene.dispose();
        },
    };

    active = api;
    // Start Demo immediately once loaded so spectators see live action right away!
    if (isDemo) {
        api.start();
    } else {
        pushHud(true);
    }
    return { backend: scene.backend };
}

export function start() { active?.start(); }
export function restart() { active?.restart(); }
export function setMode(mode) { active?.setMode(mode); }
export function setPaused(paused) { active?.setPaused(paused); }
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
