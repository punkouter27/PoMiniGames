// fx-race.js — WebGPU / TSL GPU particle system & speed-streak state for PoMarbleRace.
//
// Runs an 8,192-slot ring buffer of GPU-simulated particles (sparks, confetti, kicker shockwaves,
// boost chevrons, finish fountains) using THREE.PointsNodeMaterial + TSL so the exact same node
// graph compiles to WGSL on WebGPU and GLSL on the WebGL2 backend in ONE draw call.
//
// COLLIDING PARTICLES (platform/3d/gpuParticles.js). Those 8,192 follow closed-form curves in the
// vertex shader, so a spark never lands on the track and a landing never raises dust that settles.
// On the WebGPU backend `attachGpu()` adds a compute particle system (65k-262k slots by quality
// tier) that bounces off the track, walls and ramps the camera sees (screen-space depth collision):
// impact sparks, track-chip debris, landing dust and, on snowy maps, snow. `sparks`, `pop` and the
// new `debris` / `dust` / `snow` bursts go to it when it is up; every other burst, and every burst
// on the WebGL2 backend or while it is still building, stays on the ring above.
// scene.js hands over (renderer, camera, scene-pass depth) with one call after it builds the pipeline.
import * as THREE from 'three-eco/webgpu';
import * as TSL from 'three-eco/tsl';
import { createGpuParticles } from '../../platform/3d/gpuParticles.js';
import { motionReduced } from '../../platform/prefs.js';

const POOL = 8192;
const GRAVITY = 26;
const DRAG = 2.2;
const FINISH = [0x22d3ee, 0xe879f9, 0xa3e635, 0xfb923c, 0xfde047, 0xf472b6, 0xffffff];
const rnd = (a, b) => a + Math.random() * (b - a);

function createBursts(scene) {
  const pos = new Float32Array(POOL * 3);
  const vel = new Float32Array(POOL * 3);
  const meta = new Float32Array(POOL * 4); // x birth, y life, z size, w gravity scale
  const col = new Float32Array(POOL * 3);
  for (let i = 0; i < POOL; i++) meta[i * 4] = -1e6;

  const geo = new THREE.BufferGeometry();
  const attrs = {
    position: new THREE.BufferAttribute(pos, 3),
    aVel: new THREE.BufferAttribute(vel, 3),
    aMeta: new THREE.BufferAttribute(meta, 4),
    aColor: new THREE.BufferAttribute(col, 3),
  };
  for (const [k, a] of Object.entries(attrs)) {
    a.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute(k, a);
  }

  const uTime = TSL.uniform(0);
  const aPos = TSL.attribute('position', 'vec3');
  const aVel = TSL.attribute('aVel', 'vec3');
  const aMeta = TSL.attribute('aMeta', 'vec4');
  const aColor = TSL.attribute('aColor', 'vec3');

  const age = uTime.sub(aMeta.x);
  const alive = age.greaterThanEqual(0).and(age.lessThanEqual(aMeta.y));
  const t = TSL.clamp(age, 0, 10);
  const k = TSL.float(1).sub(TSL.exp(t.mul(-DRAG))).div(DRAG);
  const dropY = t.mul(t).mul(0.5 * GRAVITY).mul(aMeta.w);
  const simPos = aPos.add(aVel.mul(k)).sub(TSL.vec3(0, dropY, 0));
  const life = TSL.clamp(TSL.float(1).sub(t.div(TSL.max(aMeta.y, 0.001))), 0, 1);

  const mat = new THREE.PointsNodeMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    sizeAttenuation: true,
  });
  mat.positionNode = TSL.select(alive, simPos, TSL.vec3(0, -99999, 0));
  mat.colorNode = aColor.mul(1.25);
  mat.opacityNode = TSL.select(alive, life.mul(life), TSL.float(0));
  mat.sizeNode = TSL.select(alive, aMeta.z.mul(16), TSL.float(0));

  const points = new THREE.Points(geo, mat);
  points.frustumCulled = false;
  points.userData.noAO = true;
  scene.add(points);

  let head = 0, clock = 0, lo = POOL, hi = -1;
  const _c = new THREE.Color();

  function emit(x, y, z, vx, vy, vz, lifeS, size, grav, hex) {
    const i = head; head = (head + 1) % POOL;
    pos[i * 3] = x; pos[i * 3 + 1] = y; pos[i * 3 + 2] = z;
    vel[i * 3] = vx; vel[i * 3 + 1] = vy; vel[i * 3 + 2] = vz;
    meta[i * 4] = clock; meta[i * 4 + 1] = lifeS; meta[i * 4 + 2] = size; meta[i * 4 + 3] = grav;
    _c.setHex(hex);
    col[i * 3] = _c.r; col[i * 3 + 1] = _c.g; col[i * 3 + 2] = _c.b;
    if (i < lo) lo = i;
    if (i > hi) hi = i;
  }

  function kicker(p) {
    for (let k = 0; k < 44; k++) {
      const a = (k / 44) * Math.PI * 2 + rnd(-0.05, 0.05);
      const sp = rnd(26, 36);
      emit(p.x, p.y + 0.4, p.z, Math.cos(a) * sp, rnd(2, 6), Math.sin(a) * sp,
        rnd(0.45, 0.7), rnd(0.8, 1.3), 0.15, k % 3 ? 0xe879f9 : 0xffffff);
    }
  }

  function pop(p) {
    for (let k = 0; k < 14; k++) {
      const a = Math.random() * Math.PI * 2;
      const sp = rnd(8, 22);
      emit(p.x, p.y, p.z, Math.cos(a) * sp, rnd(6, 16), Math.sin(a) * sp,
        rnd(0.35, 0.6), rnd(0.5, 0.9), 1, k % 2 ? 0xf0abfc : 0xfef08a);
    }
  }

  function boost(p, dir) {
    const bx = dir ? -dir.x : 0, by = dir ? -dir.y : 0, bz = dir ? -dir.z : -1;
    for (let k = 0; k < 6; k++) {
      const sp = rnd(14, 28);
      emit(p.x + rnd(-0.7, 0.7), p.y + rnd(-0.2, 0.5), p.z + rnd(-0.7, 0.7),
        bx * sp + rnd(-4, 4), by * sp + rnd(1, 5), bz * sp + rnd(-4, 4),
        rnd(0.25, 0.45), rnd(0.55, 0.95), 0.15, k % 3 ? 0x22d3ee : 0xe0f2fe);
    }
  }

  function finish(p, big) {
    const n = big ? 110 : 36;
    for (let k = 0; k < n; k++) {
      const a = Math.random() * Math.PI * 2;
      const r = rnd(4, big ? 24 : 14);
      emit(p.x, p.y + 0.8, p.z, Math.cos(a) * r, rnd(14, big ? 30 : 20), Math.sin(a) * r,
        rnd(0.9, 1.4), big ? 1.0 : 0.7, 1, FINISH[(Math.random() * FINISH.length) | 0]);
    }
    if (!big) return;
    for (let k = 0; k < 48; k++) {
      const a = (k / 48) * Math.PI * 2;
      emit(p.x, p.y + 0.3, p.z, Math.cos(a) * 30, 1, Math.sin(a) * 30, 0.7, 1.2, 0, 0xfde047);
    }
  }

  function clack(p, count = 8) {
    const n = Math.max(4, Math.min(12, count || 8));
    for (let k = 0; k < n; k++) {
      const a = Math.random() * Math.PI * 2;
      const el = rnd(-0.35, 0.9);
      const sp = rnd(14, 28);
      emit(p.x, p.y, p.z,
        Math.cos(a) * Math.cos(el) * sp,
        Math.sin(el) * sp + 4,
        Math.sin(a) * Math.cos(el) * sp,
        rnd(0.12, 0.22), rnd(0.28, 0.48), 0.35, k % 2 ? 0xfffbeb : 0xffffff);
    }
  }

  function confetti(p, count = 24) {
    for (let k = 0; k < count; k++) {
      emit(p.x, p.y + 1.2, p.z,
        (Math.random() - 0.5) * 20,
        Math.random() * 14 + 8,
        (Math.random() - 0.5) * 20,
        rnd(0.9, 1.5), 0.95, 0.85, FINISH[(Math.random() * FINISH.length) | 0]);
    }
  }

  function update(dt) {
    clock += dt;
    uTime.value = clock;
    if (hi < lo) return;
    for (const a of Object.values(attrs)) {
      a.needsUpdate = true;
    }
    lo = POOL; hi = -1;
  }

  return {
    points,
    spawn(kind, p, dir, big) {
      if (!p) return;
      if (kind === 'kicker') kicker(p);
      else if (kind === 'pop') pop(p);
      else if (kind === 'boost') boost(p, dir);
      else if (kind === 'finish') finish(p, !!big);
      else if (kind === 'confetti') confetti(p, big);
      else if (kind === 'clack') clack(p, big);
    },
    update,
    clear() { for (let i = 0; i < POOL; i++) meta[i * 4] = -1e6; lo = 0; hi = POOL - 1; },
    dispose() { scene.remove(points); geo.dispose(); mat.dispose(); },
  };
}

const TERRAIN_POOL = 2048;
const TERRAIN_STYLES = {
  sandSpray: { colors: [0xd9b882, 0xc49a5d, 0xe8d0a3], size: [0.42, 0.78], life: [0.35, 0.68], grav: 1.15, sp: [6, 16], lift: [4, 12], up: 0.25 },
  mudSplat: { colors: [0x4a3423, 0x382517, 0x5c422c], size: [0.48, 0.90], life: [0.32, 0.62], grav: 1.35, sp: [5, 14], lift: [5, 13], up: 0.25 },
  waterSplash: { colors: [0xdff4ff, 0x93d2ea, 0xffffff], size: [0.45, 0.85], life: [0.28, 0.58], grav: 1.4, sp: [7, 18], lift: [7, 16], up: 0.35 },
  gravelKick: { colors: [0x8b867e, 0x6f6b64, 0xa39e95], size: [0.32, 0.58], life: [0.28, 0.55], grav: 1.6, sp: [6, 16], lift: [5, 14], up: 0.2 },
  iceShave: { colors: [0xe6f7ff, 0xc2e9fb, 0xffffff], size: [0.34, 0.66], life: [0.28, 0.55], grav: 0.7, sp: [6, 15], lift: [4, 11], up: 0.2 },
  mossDust: { colors: [0x4d6b3b, 0x3b522c, 0x627d4e], size: [0.44, 0.82], life: [0.35, 0.72], grav: 0.8, sp: [4, 12], lift: [3, 9], up: 0.2 },
  dust: { colors: [0xc4b59b, 0xa89b84, 0xd8cbb6], size: [0.55, 0.98], life: [0.4, 0.8], grav: 0.45, sp: [4, 10], lift: [2, 7], up: 0.25 },
  debris: { colors: [0x7d7a72, 0x5c5953, 0x99958c], size: [0.34, 0.62], life: [0.35, 0.7], grav: 1.5, sp: [6, 15], lift: [5, 13], up: 0.2 },
};

/** Matte/translucent daylight terrain debris & splash particles (works on WebGPU AND WebGL2). */
function createTerrainParticles(scene) {
  const pos = new Float32Array(TERRAIN_POOL * 3);
  const vel = new Float32Array(TERRAIN_POOL * 3);
  const meta = new Float32Array(TERRAIN_POOL * 4);
  const col = new Float32Array(TERRAIN_POOL * 3);
  for (let i = 0; i < TERRAIN_POOL; i++) meta[i * 4] = -1e6;

  const geo = new THREE.BufferGeometry();
  const attrs = {
    position: new THREE.BufferAttribute(pos, 3),
    aVel: new THREE.BufferAttribute(vel, 3),
    aMeta: new THREE.BufferAttribute(meta, 4),
    aColor: new THREE.BufferAttribute(col, 3),
  };
  for (const a of Object.values(attrs)) a.setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute('position', attrs.position);
  geo.setAttribute('aVel', attrs.aVel);
  geo.setAttribute('aMeta', attrs.aMeta);
  geo.setAttribute('aColor', attrs.aColor);

  const uTime = TSL.uniform(0);
  const aPos = TSL.attribute('position', 'vec3');
  const aVel = TSL.attribute('aVel', 'vec3');
  const aMeta = TSL.attribute('aMeta', 'vec4');
  const aColor = TSL.attribute('aColor', 'vec3');

  const age = uTime.sub(aMeta.x);
  const alive = age.greaterThanEqual(0).and(age.lessThanEqual(aMeta.y));
  const t = TSL.clamp(age, 0, 10);
  const k = TSL.float(1).sub(TSL.exp(t.mul(-2.8))).div(2.8);
  const dropY = t.mul(t).mul(0.5 * GRAVITY).mul(aMeta.w);
  const simPos = aPos.add(aVel.mul(k)).sub(TSL.vec3(0, dropY, 0));
  const life = TSL.clamp(TSL.float(1).sub(t.div(TSL.max(aMeta.y, 0.001))), 0, 1);

  const mat = new THREE.PointsNodeMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.NormalBlending,
    sizeAttenuation: true,
  });
  mat.positionNode = TSL.select(alive, simPos, TSL.vec3(0, -99999, 0));
  mat.colorNode = aColor;
  mat.opacityNode = TSL.select(alive, life.mul(0.78), TSL.float(0));
  mat.sizeNode = TSL.select(alive, aMeta.z.mul(14), TSL.float(0));

  const points = new THREE.Points(geo, mat);
  points.frustumCulled = false;
  points.userData.noAO = true;
  scene.add(points);

  let head = 0, clock = 0, dirty = false;
  const _c = new THREE.Color();

  function spawn(kind, p, dir, count = 8) {
    const st = TERRAIN_STYLES[kind];
    if (!st || !p) return;
    const n = Math.max(2, Math.min(28, count || 8));
    const dx = dir?.x ?? 0, dy = dir?.y ?? 0, dz = dir?.z ?? 0;
    for (let k = 0; k < n; k++) {
      const i = head; head = (head + 1) % TERRAIN_POOL;
      const a = Math.random() * Math.PI * 2;
      const sp = rnd(st.sp[0], st.sp[1]);
      pos[i * 3] = p.x + rnd(-0.6, 0.6);
      pos[i * 3 + 1] = p.y - 0.15 + st.up;
      pos[i * 3 + 2] = p.z + rnd(-0.6, 0.6);
      vel[i * 3] = Math.cos(a) * sp + dx * 4;
      vel[i * 3 + 1] = rnd(st.lift[0], st.lift[1]) + Math.max(0, dy) * 3;
      vel[i * 3 + 2] = Math.sin(a) * sp + dz * 4;
      meta[i * 4] = clock;
      meta[i * 4 + 1] = rnd(st.life[0], st.life[1]);
      meta[i * 4 + 2] = rnd(st.size[0], st.size[1]);
      meta[i * 4 + 3] = st.grav;
      _c.setHex(st.colors[(Math.random() * st.colors.length) | 0]);
      col[i * 3] = _c.r; col[i * 3 + 1] = _c.g; col[i * 3 + 2] = _c.b;
      dirty = true;
    }
  }

  function update(dt) {
    clock += dt;
    uTime.value = clock;
    if (!dirty) return;
    for (const a of Object.values(attrs)) a.needsUpdate = true;
    dirty = false;
  }

  function clear() {
    for (let i = 0; i < TERRAIN_POOL; i++) meta[i * 4] = -1e6;
    dirty = true;
  }

  return {
    points,
    spawn,
    update,
    clear,
    dispose() { scene.remove(points); geo.dispose(); mat.dispose(); },
  };
}

export function createRaceFx({ scene, level = 'full' }) {
  const bursts = createBursts(scene);
  const terrainFx = createTerrainParticles(scene);
  let enabled = level !== 'lite';
  let boosting = false;
  let streakVal = 0;
  let clock = 0;
  // GPU colliding particles: bound lazily (the renderer finishes its async init after createScene).
  let gpuArgs = null; let gpu = null; let gpuTried = 0;
  const gpuScale = () => { const t = (typeof window !== 'undefined' && window.PoQuality?.tier?.()) || 'high'; return t === 'low' ? 0.4 : t === 'medium' ? 0.7 : 1; };
  function bindGpu() {
    if (gpu || !gpuArgs || gpuTried > 600) return;
    if (!gpuArgs.renderer?.backend) return;   // not initialised yet
    gpuTried = 601;
    try { gpu = createGpuParticles(gpuArgs.renderer, scene, { camera: gpuArgs.camera, depth: gpuArgs.depth }); } catch (e) { console.warn('[fx-race] gpu particles unavailable:', e?.message || e); gpu = null; }
    if (gpu) gpu.mesh.visible = false;
  }
  const v3 = (x, y, z) => ({ x, y, z });

  /** Spawn on the GPU system when it is up. Returns true if it took the burst. */
  function gpuBurst(kind, p, dir, big) {
    if (!gpu || gpu.failed || !p) return false;
    const k = gpuScale();
    if (kind === 'sparks') {
      return true;
    }
    if (kind === 'pop') {
      gpu.emit(v3(p.x, p.y + 0.1, p.z), v3(0, 1.5, 0), Math.round(40 * k), 'dust', { spread: 3, radius: 0.5, size: 1.0 });
      gpu.emit(v3(p.x, p.y + 0.1, p.z), v3(0, 5, 0), Math.round(30 * k), 'debris', { spread: 7, radius: 0.3, colour: 0x8a8f99 });
      return false;       // the ring's own pop still plays: this adds the bits that land
    }
    if (kind === 'shatter') {
      // #16 a marble leaving the race bursts into tumbling debris shards (no glitter sparks).
      const col = typeof dir === 'number' ? dir : 0xffffff;
      gpu.emit(v3(p.x, p.y, p.z), v3(0, 6, 0), Math.round(90 * k), 'debris', { spread: 10, radius: 0.5, colour: col });
      return true;
    }
    if (kind === 'debris') { gpu.emit(v3(p.x, p.y, p.z), dir ?? v3(0, 5, 0), Math.round((big ?? 40) * k), 'debris', { spread: 6 }); return true; }
    if (kind === 'dust') { gpu.emit(v3(p.x, p.y, p.z), dir ?? v3(0, 1.5, 0), Math.round((big ?? 30) * k), 'dust', { spread: 3, radius: 0.6 }); return true; }
    if (kind === 'snow') { gpu.emit(v3(p.x, p.y, p.z), dir ?? v3(0, -1, 0), Math.round((big ?? 200) * k), 'snow', { spread: 1.5, radius: 14 }); return true; }
    return false;
  }

  return {
    /** The compute particle system (or null): `.stats()`, `.emit()` for tests and tools. */
    get gpu() { return gpu; },
    /** scene.js: renderer, the camera, and the scene pass's depth node (optional: without it particles do not collide). */
    attachGpu(args) { gpuArgs = args; gpuTried = 0; bindGpu(); },
    burst(kind, pos, dir, big) {
      if (!enabled || motionReduced()) return;
      if (TERRAIN_STYLES[kind]) {
        if (kind === 'dust' || kind === 'debris') {
          if (gpuBurst(kind, pos, dir, big)) return;
        }
        terrainFx.spawn(kind, pos, dir, big);
        return;
      }
      if (gpuBurst(kind, pos, dir, big)) return;
      bursts.spawn(kind === 'shatter' ? 'pop' : kind, pos, dir, big);   // no compute: a pop stands in
    },
    setBoosting(b) { boosting = !!b; },
    flashDirt() { /* handled via TSL bloom + streak in scene.js */ },
    setTheme() { },
    setLevel(l) {
      enabled = l !== 'lite';
      bursts.points.visible = enabled;
      terrainFx.points.visible = enabled;
      if (!enabled) { bursts.clear(); terrainFx.clear(); gpu?.clear(); }
    },
    get streak() { return streakVal; },
    get time() { return clock; },
    update(dt, speed) {
      clock += dt;
      if (!enabled || motionReduced()) {
        streakVal = 0;
        return;
      }
      bursts.update(dt);
      terrainFx.update(dt);
      if (!gpu) bindGpu();
      gpu?.update(dt);
      const target = Math.max(0, Math.min(1, ((speed || 0) - 48) / 42)) * 0.7 + (boosting ? 0.55 : 0);
      streakVal += (Math.min(1, target) - streakVal) * (1 - Math.exp(-8 * dt));
    },
    resize() { },
    dispose() { bursts.dispose(); terrainFx.dispose(); gpu?.dispose(); },
  };
}
