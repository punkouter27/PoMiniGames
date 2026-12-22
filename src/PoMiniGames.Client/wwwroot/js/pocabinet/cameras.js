// pocabinet/cameras.js
//
// Where the camera goes each frame: the chase / far / TV cameras (setView), FOV kick and
// shake (applyFx), the sun's shadow frustum riding
// with the car in focus (followShadow) and the sun's spot on screen for the glare. Every function
// takes the SceneHandle first; scene.js keeps thin methods that call them.

import * as THREE from './three.js';
import { wallFace } from './terrain.js';
import { WORLD_SCALE } from './util.js';

export const SHADOW_EXTENT = 38;

/**
 * Place the camera for a car pose. mode: 'chase' | 'far' | 'tv'.
 * Car forward = (cos h, 0, sin h) in three's x/z.
 */
export function setView(sh, p) {
    if (sh.disposed || !p) return;
    const x = (Number(p.x) || 0) / WORLD_SCALE;
    const z = (Number(p.y) || 0) / WORLD_SCALE;
    const heading = Number(p.heading) || 0;
    const mode = p.mode || 'chase';
    const fx = Math.cos(heading), fz = Math.sin(heading);
    // Road height under the car and its slope (both 0 on a flat track): the camera sits
    // back up the slope and looks down it, so a descent reads as one.
    const h = Number(p.h) || 0;
    const rise = Math.tan(Number(p.pitch) || 0);
    if (mode === 'cockpit' || mode === 'hood' || mode === 'bumper') {
        // R10: First-person cockpit / hood / bumper camera with look-to-apex yaw, brake-dive pitch & suspension bob.
        sh._chaseInit = false;
        const bumper = mode === 'bumper';
        const cockpit = mode === 'cockpit';
        const dt = Number(p.dt) || 0.016;
        const steer = Number(p.steer) || 0;
        const brake = Number(p.brake) || 0;
        const susp = Math.max(-0.12, Math.min(0.12, Number(p.susp) || 0));
        const s01 = Math.min(1, Math.abs(Number(p.speed) || 0) / 560);
        const kApex = 1 - Math.exp(-dt * 9);
        const apexTarget = steer * (cockpit ? 0.17 : bumper ? 0.12 : 0.15) * (0.35 + 0.65 * s01);
        sh._apexYaw = (sh._apexYaw || 0) + (apexTarget - (sh._apexYaw || 0)) * kApex;
        const diveTarget = brake * (cockpit ? 0.075 : bumper ? 0.05 : 0.07) * s01;
        sh._camDive = (sh._camDive || 0) + (diveTarget - (sh._camDive || 0)) * kApex;
        const fwd = cockpit ? -0.05 : bumper ? 2.02 : 0.35;
        const up = (cockpit ? 1.24 : bumper ? 0.68 : 1.28) - sh._camDive * 0.45 - susp * 0.25;
        const camX = x + fx * fwd;
        const camZ = z + fz * fwd;
        const camY = Math.max(h + rise * fwd + up, h + 0.45);
        const lookH = heading + sh._apexYaw;
        const lfx = Math.cos(lookH), lfz = Math.sin(lookH);
        const ahead = bumper ? 14 : 16;
        sh.camera.position.set(camX, camY, camZ);
        sh.camera.lookAt(camX + lfx * ahead, camY + rise * ahead - sh._camDive * 1.4 - (bumper ? 0.15 : cockpit ? 0.22 : 0.35), camZ + lfz * ahead);
        return;
    }
    if (mode === 'chase' || mode === 'far') {
        const far = mode === 'far';
        const s01 = Math.min(1, Math.abs(Number(p.speed) || 0) / 560);
        // An indoor scan (the house) sets its own chase: higher, so the camera sits nearer where
        // the scan was filmed from.
        const room = !far && sh.indoor ? sh.chaseLook : null;
        const back = (far ? 9.2 : room ? room.back : 5.4) + s01 * (far ? 1.3 : 0.85);
        const up = (far ? 3.8 : room ? room.up : 2.25) + s01 * (far ? 0.2 : 0.15);
        const target = sh._v.set(x - fx * back, h - rise * back + up, z - fz * back);
        // Lagged follow so the car swings in frame through corners; time-based so
        // the lag is the same at 30 fps as at 144.
        const dt = Number(p.dt) || 0;
        const k = dt > 0 ? 1 - Math.exp(-dt * (far ? 8 : 14)) : 0.25;
        const ahead = far ? 6 : 5.0;
        const steerLat = (Number(p.steer) || 0) * 0.65 * s01;
        const sx = -fz * steerLat, sz = fx * steerLat;
        const look = (sh._lookTmp || (sh._lookTmp = new THREE.Vector3())).set(x + fx * ahead + sx, h + rise * ahead + (far ? 0.65 : room ? room.look : 0.45), z + fz * ahead + sz);
        const carChanged = p.carId !== undefined && p.carId !== sh._chaseCarId;
        if (!sh._chaseInit || p.snap || (carChanged && sh._chase.distanceTo(target) > 35)) {
            sh._chase.copy(target);
            sh._chaseLook.copy(look);
            sh._chaseInit = true;
        } else {
            sh._chase.lerp(target, k);
            sh._chaseLook.lerp(look, 1 - Math.exp(-(dt || 0.016) * 18));
        }
        if (p.carId !== undefined) sh._chaseCarId = p.carId;
        sh._chase.y = Math.max(sh._chase.y, h + 0.7);
        // Never inside a hillside the road cuts past.
        if (sh.terrain) sh._chase.y = Math.max(sh._chase.y, sh.terrain.worldHeight(sh._chase.x * WORLD_SCALE, sh._chase.z * WORLD_SCALE) + 0.6);
        sh.camera.position.copy(sh._chase);
        sh.camera.lookAt(sh._chaseLook);
        return;
    }
    // TV: fixed trackside cameras every eighth of the lap, handing off as the car passes.
    sh._chaseInit = false;
    const t = sh.track;
    if (!t) return;
    const along = Number(p.along) || 0;
    const idx = Math.floor(((along % t.length) + t.length) % t.length / (t.length / 8) + 0.5) % 8;
    if (idx !== sh._tvIndex || !sh._tvPos) {
        sh._tvIndex = idx;
        // Camera 0 stands level with the start gantry, not 40 past it: from there it looked
        // back at the cars coming to the line straight through the gantry's beam.
        const at = idx * (t.length / 8) + (idx === 0 ? 2 : 40);
        const q = t.pointAt(at);
        const side = wallFace(t, t.indexAt(at), 1) + 30;
        const gx = q.x - q.ty * side, gy = q.y + q.tx * side;
        // On its mast on the ground, never below the road.
        const road = t.heightAt(at) / WORLD_SCALE;
        const ground = sh.terrain ? Math.max(road, sh.terrain.worldHeight(gx, gy)) : road;
        sh._tvPos = new THREE.Vector3(gx / WORLD_SCALE, 7 + ground, gy / WORLD_SCALE);
    }
    sh.camera.position.copy(sh._tvPos);
    sh.camera.lookAt(x, h + 0.6, z);
}


/**
 * Speed FOV kick + camera shake, applied after setView has placed the camera
 * for this frame (setView fully re-places it next frame, so nothing accumulates).
 */
export function applyFx(sh, dt) {
    const fx = sh.fx;
    const motion = !fx.reduced;
    const brakeKick = motion ? (Number(fx.brakeDive) || 0) * Math.min(1, fx.speed) * 2.4 : 0;
    const fov = sh.baseFov + (motion ? Math.pow(Math.min(1, fx.speed), 1.6) * 8 - brakeKick : 0);
    const k = dt > 0 ? 1 - Math.exp(-dt * 4) : 1;
    const next = sh.camera.fov + (fov - sh.camera.fov) * k;
    if (Math.abs(next - sh.camera.fov) > 0.01) {
        sh.camera.fov = next;
        sh.camera.updateProjectionMatrix();
    }
    const trauma = motion ? Math.min(1, fx.shake + fx.rumble * 0.4) : 0;
    const traumaSq = trauma * trauma;
    const now = (sh._camClock = (sh._camClock || 0) + (dt || 0.016));
    if (traumaSq > 0.001) {
        // Multi-octave harmonic spring trauma (#14) — crisp suspension feel without white-noise strobe
        const n1 = Math.sin(now * 37.3) * 0.6 + Math.sin(now * 61.9) * 0.4;
        const n2 = Math.cos(now * 43.1) * 0.6 + Math.sin(now * 73.7) * 0.4;
        const n3 = Math.sin(now * 29.5 + 1.1) * 0.65 + Math.cos(now * 53.3) * 0.35;
        sh.camera.position.x += n1 * 0.065 * traumaSq;
        sh.camera.position.y += (n2 * 0.075 - (fx.susp || 0) * 0.045) * traumaSq;
        sh.camera.rotateX(n2 * 0.011 * traumaSq);
        sh.camera.rotateZ(n3 * 0.015 * traumaSq);
    }
    if (motion && Math.abs(fx.latG || 0) > 0.001) {
        sh._camRoll = (sh._camRoll || 0) + ((fx.latG * 0.032) - (sh._camRoll || 0)) * k;
        sh.camera.rotateZ(sh._camRoll);
    }
    const decay = dt > 0 ? Math.exp(-dt * 6.5) : 1;
    fx.shake *= decay;
    fx.flash *= dt > 0 ? Math.exp(-dt * 4.5) : 1;
    if (fx.flash < 0.004) fx.flash = 0;
}

/** Keep the sun's shadow frustum centred on the action, snapped to texels (no shimmer). */
export function followShadow(sh) {
    if (!sh.sun.castShadow) return;
    // When CSMShadowNode is active, cascades track the camera frustum directly; only keep sun direction fresh.
    if (sh.sunShadows?.csm) {
        const f = sh.fx.focus;
        if (f) {
            sh.sun.target.position.set(f.x, f.y || 0, f.z);
            sh.sun.position.copy(sh.sun.target.position).addScaledVector(sh.sunDir, 90);
            sh.sun.target.updateMatrixWorld();
        }
        return;
    }
    const f = sh.fx.focus;
    const cx = f ? f.x : sh.camera.position.x;
    const cz = f ? f.z : sh.camera.position.z;
    const cy = (f && f.y) || 0;   // the road's height under the car in focus
    const texel = (SHADOW_EXTENT * 2) / sh.sun.shadow.mapSize.x;
    const sx = Math.round(cx / texel) * texel, sz = Math.round(cz / texel) * texel;
    sh.sun.target.position.set(sx, cy, sz);
    sh.sun.position.set(sx + sh.sunDir.x * 90, cy + sh.sunDir.y * 90, sz + sh.sunDir.z * 90);
}

/** Sun position on screen for the glare/shafts, and how visible it is. */
export function updateSunScreen(sh) {
    const vis = sh.sunVisibility;
    if (!(vis > 0.01) || !sh.sunDirVisual) { sh.fx.sun = null; return; }
    const p = sh._v.copy(sh.sunDirVisual).multiplyScalar(1000).add(sh.camera.position).project(sh.camera);
    const facing = sh.camera.getWorldDirection(new THREE.Vector3()).dot(sh.sunDirVisual);
    if (p.z >= 1 || facing <= 0) { sh.fx.sun = null; return; }
    const edge = Math.max(Math.abs(p.x), Math.abs(p.y));
    const fade = Math.max(0, 1 - Math.max(0, edge - 0.85) / 0.35);
    sh.fx.sun = { x: p.x * 0.5 + 0.5, y: p.y * 0.5 + 0.5, v: vis * fade };
}
