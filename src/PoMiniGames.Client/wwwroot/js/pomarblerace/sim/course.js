// course.js — Game mixin: terrain physics, air drag/slipstream/Magnus, contacts, unsticking,
// out-of-bounds respawn, and surface detection for realistic outdoor courses.
import * as THREE from 'three-eco/webgpu';
import * as CANNON from '../../platform/physics/cannonCompat.js';
import {
  LOST_AIR, REACQUIRE_AFTER, RESPAWN_HOLD, RESPAWN_SPEED, RESPAWN_LIFT, AIR_HOLD, LOST_FALL,
  STALL_AFTER, STALL_REPEAT, STALL_GAIN, STALL_NUDGE, STALL_STEP, STALL_MAX, STALL_LOOKAHEAD, STALL_SIDESTEP, STALL_SIDE_SHARE,
  SAND_DRAG, SAND_MIN_SPEED, AIR_DRAG, ROLL_RESIST,
  SLIPSTREAM_MAX_REDUCE, SLIPSTREAM_PULL, MAGNUS_COEFF, MAGNUS_MAX_ACCEL,
  BOUNCE_DROP, BOUNCE_REF_SPEED, LOAD_LOOKAHEAD, LOAD_MAX, WOBBLE_ACCEL, ROUGH_RATE, ROUGH_KICK,
  PACK_IMPACT_PER_FRAME, PACK_IMPACT_MIN, PACK_IMPACT_RANGE,
  TERRAIN_TRACTION_RATE, TERRAIN_LANDING_DAMP, RUT_GUIDE_ACCEL, CLACK_THROW_MU,
} from '../tuning.js';
import { GRAVITY } from './physics.js';
import { createSlipstreamField } from './slipstream.js';
import { windAt, WIND_SPEED } from './wind.js';

// Scratch: centerAt()/dirAt() hand back a shared vector unless given an output.
const _camRoad = new THREE.Vector3();
const _guardPoint = new THREE.Vector3();
const _guardNormal = new THREE.Vector3();
const _side = new THREE.Vector3();
const _spawn = new THREE.Vector3();
const _spawnUp = new THREE.Vector3();
const _loadA = new THREE.Vector3();
const _loadB = new THREE.Vector3();
const _wind = new THREE.Vector3();
const _upN = new THREE.Vector3();
const _midP = new THREE.Vector3();

const BOUNCE_MU = {
  mud: 0.28, sand: 0.30, gravel: 0.20, moss: 0.18, cobble: 0.16,
  timber: 0.14, asphalt: 0.13, surface: 0.13, water: 0.08, ice: 0.03,
};
const CRATER_RATE = { sand: 0.022, mud: 0.028, gravel: 0.010, moss: 0.008 };
const SOFT_SINK_DRAG = { mud: 0.12, sand: 0.08, moss: 0.05 };
const LANDING_BURST = {
  sand: 'sandSpray', mud: 'mudSplat', gravel: 'gravelKick',
  ice: 'iceShave', moss: 'mossDust', water: 'waterSplash',
};

/**
 * Pure solid-sphere rolling vs. sliding friction coupling.
 * Computes exact 2/7 linear + 5/7 angular slip reduction toward v_tangent + ω × (-r·n) = 0.
 */
export function computeRollingCoupling(vx, vy, vz, wx, wy, wz, nx, ny, nz, radius, gripRate, sdt) {
  const vn = vx * nx + vy * ny + vz * nz;
  const vtx = vx - vn * nx, vty = vy - vn * ny, vtz = vz - vn * nz;
  const r = Math.max(0.1, radius);
  const vrx = r * (ny * wz - nz * wy);
  const vry = r * (nz * wx - nx * wz);
  const vrz = r * (nx * wy - ny * wx);
  const sx = vtx + vrx, sy = vty + vry, sz = vtz + vrz;
  const slipSpeed = Math.hypot(sx, sy, sz);
  if (slipSpeed < 1e-5 || gripRate <= 0 || sdt <= 0) {
    return { dvx: 0, dvy: 0, dvz: 0, dwx: 0, dwy: 0, dwz: 0, slipSpeed };
  }
  const k = Math.min(0.65, gripRate * sdt);
  const lin = -(2 / 7) * k;
  const ang = (5 / (7 * r)) * k;
  return {
    dvx: sx * lin, dvy: sy * lin, dvz: sz * lin,
    dwx: (ny * sz - nz * sy) * ang,
    dwy: (nz * sx - nx * sz) * ang,
    dwz: (nx * sy - ny * sx) * ang,
    slipSpeed,
  };
}

/**
 * Pure spin-coupled bounce impulse ("English on bounce") + terrain plastic absorption + crater depth.
 */
export function computeBounceSpinImpulse(vx, vy, vz, wx, wy, wz, nx, ny, nz, radius, impactVn, terrain = 'surface', mass = 1) {
  const r = Math.max(0.1, radius);
  const absImpact = Math.max(0, impactVn);
  const vn = vx * nx + vy * ny + vz * nz;
  const damp = TERRAIN_LANDING_DAMP[terrain] ?? 0.92;
  const dvn = vn > 0 ? vn * (damp - 1) : 0;

  let vtx = vx - vn * nx, vty = vy - vn * ny, vtz = vz - vn * nz;
  const sink = (SOFT_SINK_DRAG[terrain] ?? 0) * Math.min(1, absImpact / 40);
  const dvSinkX = -vtx * sink, dvSinkY = -vty * sink, dvSinkZ = -vtz * sink;
  vtx += dvSinkX; vty += dvSinkY; vtz += dvSinkZ;

  const vrx = r * (ny * wz - nz * wy);
  const vry = r * (nz * wx - nx * wz);
  const vrz = r * (nx * wy - ny * wx);
  const sx = vtx + vrx, sy = vty + vry, sz = vtz + vrz;
  const slipSpeed = Math.hypot(sx, sy, sz);

  let dvSpinX = 0, dvSpinY = 0, dvSpinZ = 0;
  let dwx = 0, dwy = 0, dwz = 0;
  if (slipSpeed > 1e-4 && absImpact > 0) {
    const mu = BOUNCE_MU[terrain] ?? 0.13;
    const j = Math.min((2 / 7) * slipSpeed, mu * absImpact * 1.4);
    const shx = sx / slipSpeed, shy = sy / slipSpeed, shz = sz / slipSpeed;
    dvSpinX = -shx * j; dvSpinY = -shy * j; dvSpinZ = -shz * j;
    const ang = (5 / (2 * r)) * j;
    dwx = (ny * shz - nz * shy) * ang;
    dwy = (nz * shx - nx * shz) * ang;
    dwz = (nx * shy - ny * shx) * ang;
  }

  const cRate = CRATER_RATE[terrain] ?? 0;
  const craterDepth = cRate > 0 ? Math.min(1.0, cRate * Math.max(0, absImpact - 4.0) * Math.max(0.25, mass)) : 0;

  return {
    dvx: dvn * nx + dvSinkX + dvSpinX,
    dvy: dvn * ny + dvSinkY + dvSpinY,
    dvz: dvn * nz + dvSinkZ + dvSpinZ,
    dwx, dwy, dwz, craterDepth,
  };
}

/**
 * Pure 3D billiard tangential friction & spin-transfer impulse for glass-on-glass marble clacks.
 * Normal `n` points from marble A toward marble B. Conserves linear momentum exactly.
 */
export function computeMarbleClackSpin(va, wa, ma, ra, vb, wb, mb, rb, nx, ny, nz, vn) {
  const safeMa = Math.max(0.05, ma), safeMb = Math.max(0.05, mb);
  const safeRa = Math.max(0.1, ra), safeRb = Math.max(0.1, rb);
  const rcxA = wa.y * nz - wa.z * ny, rcyA = wa.z * nx - wa.x * nz, rczA = wa.x * ny - wa.y * nx;
  const rcxB = wb.y * nz - wb.z * ny, rcyB = wb.z * nx - wb.x * nz, rczB = wb.x * ny - wb.y * nx;
  const rvx = (va.x + safeRa * rcxA) - (vb.x - safeRb * rcxB);
  const rvy = (va.y + safeRa * rcyA) - (vb.y - safeRb * rcyB);
  const rvz = (va.z + safeRa * rczA) - (vb.z - safeRb * rczB);
  const rvn = rvx * nx + rvy * ny + rvz * nz;
  const vtx = rvx - rvn * nx, vty = rvy - rvn * ny, vtz = rvz - rvn * nz;
  const vtMag = Math.hypot(vtx, vty, vtz);
  if (vtMag < 1e-4 || vn <= 0) {
    return {
      dvax: 0, dvay: 0, dvaz: 0, dwax: 0, dway: 0, dwaz: 0,
      dvbx: 0, dvby: 0, dvbz: 0, dwbx: 0, dwby: 0, dwbz: 0,
    };
  }
  const invM = 1 / safeMa + 1 / safeMb;
  const jn = (1.88 * vn) / invM;
  const invMt = 3.5 * invM;
  const jt = Math.min(vtMag / invMt, CLACK_THROW_MU * jn);
  const thx = vtx / vtMag, thy = vty / vtMag, thz = vtz / vtMag;
  const nctX = ny * thz - nz * thy, nctY = nz * thx - nx * thz, nctZ = nx * thy - ny * thx;
  const angA = -(2.5 * jt) / (safeMa * safeRa);
  const angB = -(2.5 * jt) / (safeMb * safeRb);
  return {
    dvax: -(jt / safeMa) * thx, dvay: -(jt / safeMa) * thy, dvaz: -(jt / safeMa) * thz,
    dwax: angA * nctX, dway: angA * nctY, dwaz: angA * nctZ,
    dvbx: (jt / safeMb) * thx, dvby: (jt / safeMb) * thy, dvbz: (jt / safeMb) * thz,
    dwbx: angB * nctX, dwby: angB * nctY, dwbz: angB * nctZ,
  };
}

export class CourseMixin {
  // How hard the surface is pressing back, as a multiple of the marble's own weight: the slope
  // takes some of it away and a bend adds v²·κ. Rolling resistance scales with it.
  _surfaceLoad(m, sp) {
    const t = this.track;
    const d0 = t.dirAt(m.s, _loadA);
    const ax = d0.x, ay = d0.y, az = d0.z;   // captured: a track may hand back one shared vector
    const d1 = t.dirAt(m.s + LOAD_LOOKAHEAD, _loadB);
    const kappa = Math.hypot(d1.x - ax, d1.y - ay, d1.z - az) / LOAD_LOOKAHEAD;
    const slope = Math.sqrt(Math.max(0, 1 - ay * ay));
    return Math.min(LOAD_MAX, Math.max(0.25, slope + (sp * sp * kappa) / GRAVITY));
  }

  // Glass does not bounce the same at every speed: a tap keeps most of its energy, a hard landing
  // loses most of it. The engine's pair coefficient is one number for the whole race, so each
  // marble's own collider is re-stated every step from its speed. Rapier averages the two
  // colliders' coefficients, so lowering the marble's lowers the pair without touching the track.
  _applyBounce() {
    const world = this.world;
    if (!world || !world._matRestitution) return;
    if (this._restBase === undefined) this._restBase = world._matRestitution(this.materials.marble);
    for (const m of this.marbleSet.marbles) {
      if (m.finished || m.eliminated) continue;
      const rec = m.body._rec;
      if (!rec || !rec.colliders || !rec.colliders.length) continue;
      const v = m.body.velocity;
      const x = this._restBase * (1 - BOUNCE_DROP * Math.min(1, Math.hypot(v.x, v.y, v.z) / BOUNCE_REF_SPEED));
      if (m._rest !== undefined && Math.abs(m._rest - x) < 0.01) continue;
      for (const c of rec.colliders) c.setRestitution(x);
      m._rest = x;
    }
  }

  // Every marble's collisions, from ONE world-level subscription (no per-body listeners): a pile-up
  // at a turnstile is heard as a pile-up, and a per-step budget keeps it from becoming an audio wall.
  _bindPackImpacts() {
    const world = this.world;
    if (!world || !world._pw || !world._pw.onCollisionStart) return;
    if (this._impactWorld === world) return;
    if (this._impactOff) { try { this._impactOff(); } catch { /* the old world is already gone */ } }
    this._impactWorld = world;
    this._impactOff = world._pw.onCollisionStart((a, b) => {
      if (!a || !b || !a.collider || !b.collider) return;
      const ba = world._byCollider?.get(a.collider.handle);
      const bb = world._byCollider?.get(b.collider.handle);
      if (!ba || !bb) return;
      const ma = ba.userData, mb = bb.userData;
      const isMa = !!(ma && ma.body === ba);
      const isMb = !!(mb && mb.body === bb);
      if (!isMa && !isMb) return;
      const va = ba._sv || [0, 0, 0], vb = bb._sv || [0, 0, 0];

      // Marble-to-marble collision: exact center-to-center normal, billiard spin transfer & clack!
      if (isMa && isMb && !ma.finished && !ma.eliminated && !mb.finished && !mb.eliminated) {
        const dx = bb.position.x - ba.position.x;
        const dy = bb.position.y - ba.position.y;
        const dz = bb.position.z - ba.position.z;
        const dist = Math.hypot(dx, dy, dz) || 1;
        const nx = dx / dist, ny = dy / dist, nz = dz / dist;
        const vn = Math.max(0, (va[0] - vb[0]) * nx + (va[1] - vb[1]) * ny + (va[2] - vb[2]) * nz);
        if (vn > 2.2) {
          const wa = ba.angularVelocity, wb = bb.angularVelocity;
          const imp = computeMarbleClackSpin(ba.velocity, wa, ba.mass, ma.radius, bb.velocity, wb, mb.mass, mb.radius, nx, ny, nz, vn);
          ba.velocity.x += imp.dvax; ba.velocity.y += imp.dvay; ba.velocity.z += imp.dvaz;
          wa.x += imp.dwax; wa.y += imp.dway; wa.z += imp.dwaz;
          bb.velocity.x += imp.dvbx; bb.velocity.y += imp.dvby; bb.velocity.z += imp.dvbz;
          wb.x += imp.dwbx; wb.y += imp.dwby; wb.z += imp.dwbz;
        }
        const playerHit = ma.index === this.chosen || mb.index === this.chosen;
        if (vn > 5.0 && (playerHit || this._impactBudget > 0)) {
          _midP.set(
            (ba.position.x + bb.position.x) * 0.5,
            (ba.position.y + bb.position.y) * 0.5,
            (ba.position.z + bb.position.z) * 0.5,
          );
          const cue = this.scene.audioCue?.(_midP);
          if (playerHit || !cue || cue.dist <= PACK_IMPACT_RANGE) {
            if (!playerHit) this._impactBudget--;
            this.audio.playImpact?.(vn, 'marble', cue, Math.min(ba.mass, bb.mass));
            this.scene.burstFx?.('clack', _midP, null, Math.min(10, Math.round(vn * 0.5)));
            if (playerHit && vn > 8) {
              this._rumble?.(Math.min(0.65, vn / 36), Math.min(0.85, vn / 22), 35 + Math.min(70, vn * 2.5));
              this.scene.pulseLight?.(_midP, 0xfff8e7, Math.min(0.32, vn * 0.01));
            }
          }
        }
        return;
      }

      // Marble-to-terrain/wall collision: use normal closing speed so wall-scraping stays quiet.
      const m = isMa ? ma : mb;
      if (m.index === this.chosen || m.finished || m.eliminated || !(this._impactBudget > 0)) return;
      const other = isMa ? bb : ba;
      const up = this.track.upAt ? this.track.upAt(m.s, _upN) : null;
      const dvx = va[0] - vb[0], dvy = va[1] - vb[1], dvz = va[2] - vb[2];
      const v = up ? Math.abs(dvx * up.x + dvy * up.y + dvz * up.z) : Math.hypot(dvx, dvy, dvz);
      if (v < PACK_IMPACT_MIN) return;
      const cue = this.scene.audioCue?.(m.body.position);
      if (cue && cue.dist > PACK_IMPACT_RANGE) return;
      this._impactBudget--;
      this.audio.playImpact?.(v, other.material ? other.material.name : 'surface', cue, other.mass > 0 ? other.mass : m.body.mass);
    });
  }

  // Air drag (∝ v²) + #6 slipstream wake drafting + rolling resistance + #10 airborne Magnus curve.
  _applyAir(sdt) {
    const roll = ROLL_RESIST * GRAVITY;
    if (!this._slipstream) this._slipstream = createSlipstreamField(this.track.length || 2800);
    const wake = this._slipstream;
    wake.step(sdt);
    let myDraft = 0;
    const len = this.track.length || 2800;
    // One wind field for the whole race: cloth, pennants and the marbles in the air read the same
    // gusting vector (wind.js), so a gust that bends the finish tape also pushes a marble over a jump.
    const wind = windAt(this.raceClock || 0, _wind);
    this._windBias = 0.55 + Math.min(1.2, Math.hypot(wind.x, wind.z) / WIND_SPEED) * 0.45;
    this._bindPackImpacts();
    this._impactBudget = PACK_IMPACT_PER_FRAME;
    this._applyBounce();
    // Pass 1: deposit marble wakes slightly behind each fast marble.
    for (const m of this.marbleSet.marbles) {
      if (m.finished || m.eliminated || m.respawnT > 0) continue;
      const v = m.body.velocity;
      const sp = Math.hypot(v.x, v.y, v.z);
      if (sp > 20 && m.proj) {
        const latF = m.proj.lateral / Math.max(1, this.track.halfWidthAt(m.s));
        wake.deposit(m.s, latF, sp, sdt);
      }
    }
    // Pass 2: drag reduction, slipstream suction, rolling resistance, airborne Magnus lift/curve.
    for (const m of this.marbleSet.marbles) {
      if (m.finished || m.eliminated || m.respawnT > 0) continue;
      const v = m.body.velocity;
      const sp = Math.hypot(v.x, v.y, v.z);
      if (sp < 1e-3) continue;
      const grounded = this._touch.has(m.body);
      let draft = 0;
      if (m.proj) {
        const latF = m.proj.lateral / Math.max(1, this.track.halfWidthAt(m.s));
        draft = wake.sample(m.s, latF);
      }
      if (m.index === this.chosen) myDraft = draft;
      const dragScale = 1 - draft * SLIPSTREAM_MAX_REDUCE;
      if (grounded) {
        const tn = m._inPuddle ? 'water' : (this.track.terrainAt ? this.track.terrainAt(m.s) : (this.track.surfaceAt?.(m.s) || 'surface'));
        const w = m.body.angularVelocity;
        // Rolling vs. sliding friction coupling: converts skid into spin & spin into drive per surface grip.
        if (w && this.track.upAt) {
          const up = this.track.upAt(m.s, _upN);
          const gripRate = TERRAIN_TRACTION_RATE[tn] ?? TERRAIN_TRACTION_RATE.surface;
          const rc = computeRollingCoupling(v.x, v.y, v.z, w.x, w.y, w.z, up.x, up.y, up.z, m.radius, gripRate, sdt);
          v.x += rc.dvx; v.y += rc.dvy; v.z += rc.dvz;
          w.x += rc.dwx; w.y += rc.dwy; w.z += rc.dwz;
          m._slipSpeed = rc.slipSpeed;
          // Crisp micro-bounce settling on soft terrains so marbles never buzz when slow.
          if (tn === 'mud' || tn === 'sand' || tn === 'moss') {
            const vnNow = v.x * up.x + v.y * up.y + v.z * up.z;
            if (vnNow > 0 && vnNow < 2.2) {
              v.x -= vnNow * up.x; v.y -= vnNow * up.y; v.z -= vnNow * up.z;
            }
          }
        }
        // Mass-weighted sinkage multiplier on soft mud/sand (heavier marbles plow slightly deeper).
        const sinkMul = (tn === 'mud' || tn === 'sand') ? (1 + (m.body.mass - 1) * 0.45) : 1;
        // Rolling resistance is a torque, and it grows with the load the surface carries: a marble
        // pressed into a banked turn by its own speed loses more than one rolling down a straight.
        // The spin is scaled with the travel so ω·r stays equal to v — the brake invents no slip.
        const dec = AIR_DRAG * dragScale * sp * sp + roll * this._surfaceLoad(m, sp) * (m._rollMul || 1) * sinkMul;
        const k = Math.max(0, 1 - (dec * sdt) / sp);
        v.x *= k; v.y *= k; v.z *= k;
        if (w) { w.x *= k; w.y *= k; w.z *= k; }
        // No marble is perfectly round: the out-of-round wobble shows as a slight drift across the
        // lane that repeats with the roll.
        if (sp > 6) {
          const spin = w ? Math.hypot(w.x, w.y, w.z) : 0;
          const wob = WOBBLE_ACCEL * Math.min(1, sp / 40) * Math.sin(m.index * 1.7 + this.raceClock * (2 + spin * 0.05)) * sdt;
          const rb = this.track.rightAt(m.s, _side);
          v.x += rb.x * wob; v.y += rb.y * wob; v.z += rb.z * wob;
        }
      } else {
        m._slipSpeed = 0;
        // Airborne: drag acts on the velocity RELATIVE to the air, so a gust pushes the marble.
        const rx = v.x - wind.x, ry = v.y - wind.y, rz = v.z - wind.z;
        const rsp = Math.hypot(rx, ry, rz);
        if (rsp > 1e-3) {
          const k = Math.max(0, 1 - (AIR_DRAG * dragScale * rsp * rsp * sdt) / rsp);
          v.x = wind.x + rx * k; v.y = wind.y + ry * k; v.z = wind.z + rz * k;
        }
        // Subtle aerodynamic skin-friction spin decay while airborne.
        const w = m.body.angularVelocity;
        if (w) {
          const wk = Math.max(0, 1 - 0.08 * sdt);
          w.x *= wk; w.y *= wk; w.z *= wk;
        }
      }
      if (draft > 0.12 && sp > 15 && m.s < len * 0.99) {
        const d = this.track.dirAt(m.s, _camRoad);
        const pull = SLIPSTREAM_PULL * draft * sdt;
        v.x += d.x * pull; v.y += d.y * pull; v.z += d.z * pull;
        if (m.index === this.chosen && draft > 0.35 && Math.random() < 0.25) {
          this.scene.burstFx?.('boost', m.mesh.position, d);
        }
      }
      // #10 Magnus spin-curve force: F_M ∝ (ω × v) when airborne (clamped for containment safety).
      if (!grounded && m.body.angularVelocity) {
        const w = m.body.angularVelocity;
        let mx = (w.y * v.z - w.z * v.y) * MAGNUS_COEFF;
        let my = (w.z * v.x - w.x * v.z) * MAGNUS_COEFF;
        let mz = (w.x * v.y - w.y * v.x) * MAGNUS_COEFF;
        const mag = Math.hypot(mx, my, mz);
        if (mag > MAGNUS_MAX_ACCEL) {
          const s = MAGNUS_MAX_ACCEL / mag;
          mx *= s; my *= s; mz *= s;
        }
        v.x += mx * sdt; v.y += my * sdt; v.z += mz * sdt;
      }
      // #4 Decay wet-track timer once out of the flume.
      if (m._wetTimer > 0 && !m._wet) m._wetTimer = Math.max(0, m._wetTimer - sdt);
    }
    this._playerDraft = myDraft;
  }

  // Course drive (track.driveAccel): a steady push along the course for marbles touching the track,
  // on a map whose grade is too gentle to race on under gravity alone (Playground Run). Only on the
  // track, so a free fall is untouched; clampSpeeds still caps the result. A no-op elsewhere.
  _applyDrive(sdt) {
    const a = this.track.driveAccel;
    if (!a) return;
    for (const m of this.marbleSet.marbles) {
      if (m.finished || m.eliminated || !m.proj || !this._touch.has(m.body)) continue;
      const d = this.track.flowDir ? this.track.flowDir(m.proj, _camRoad) : this.track.dirAt(m.s, _camRoad);
      const v = m.body.velocity;
      v.x += d.x * a * sdt; v.y += d.y * a * sdt; v.z += d.z * a * sdt;
    }
  }

  _savePrev() {
    const upOk = !!this.track?.upAt;
    for (const m of this.marbleSet.marbles) {
      if (m.finished || m.eliminated) continue;
      (m.prev || (m.prev = new CANNON.Vec3())).copy(m.body.position);
      m._prevGrounded = this._touch.has(m.body);
      if (upOk && m.s !== undefined) {
        const up = this.track.upAt(m.s, _upN);
        const v = m.body.velocity;
        m._prevVn = v.x * up.x + v.y * up.y + v.z * up.z;
      } else {
        m._prevVn = m.body.velocity.y;
      }
    }
  }

  _guardContainment() {
    const sweep = this.track.sweepGuard;
    if (!sweep) return;
    for (const m of this.marbleSet.marbles) {
      if (m.finished || m.eliminated || !m.prev) continue;
      if (!sweep(m.prev, m.body.position, m.radius, _guardPoint, _guardNormal, m.s)) continue;
      m.body.position.set(_guardPoint.x, _guardPoint.y, _guardPoint.z);
      // Bounce off the inside of the surface it tried to pass (restitution 0.3).
      const v = m.body.velocity;
      const vn = v.x * _guardNormal.x + v.y * _guardNormal.y + v.z * _guardNormal.z;
      if (vn < 0) {
        v.x -= 1.3 * vn * _guardNormal.x;
        v.y -= 1.3 * vn * _guardNormal.y;
        v.z -= 1.3 * vn * _guardNormal.z;
      }
    }
  }

  // Which marbles are touching a static body (floor, wall, lid, obstacle) after this step. One
  // pass over the solver's contact list; marble-on-marble contacts do not count.
  _markContacts() {
    const t = this._touch;
    t.clear();
    const marble = this.materials.marble;
    for (const c of this.world.contacts) {
      const a = c.bi, b = c.bj;
      if (a.material === marble && b.material !== marble) t.add(a);
      else if (b.material === marble && a.material !== marble) t.add(b);
    }
  }

  // Unstick (see STALL_*): nudge a marble that has stopped making progress along the course. The
  // direction is the marble's own lane where the track can say (track.flowDir) — across a lane
  // junction the main line's tangent is turned ~90° to the channel, and the stalls cluster
  // exactly there — else toward the centerline a little ahead.
  _unstick(sdt) {
    for (const m of this.marbleSet.marbles) {
      if (m.finished || m.eliminated) continue;
      if (m.stallS === undefined || m.s > m.stallS + STALL_GAIN) { m.stallS = m.s; m.stallT = 0; m.nudges = 0; continue; }
      m.stallT += sdt;
      if (m.stallT < STALL_AFTER) continue;
      m.stallT = STALL_AFTER - STALL_REPEAT;
      let d;
      // Along the lane when the marble is in one; otherwise (a funnel, a free fall) toward the
      // course a little ahead — in a funnel that is the throat. The main line's tangent there
      // points nowhere useful, and pushing along it shoved a marble resting on Grand Spiral's
      // funnel lip straight off the outside.
      if (this.track.flowDir && m.proj && m.proj.lane >= 0) {
        d = this.track.flowDir(m.proj, _camRoad);
      } else {
        const ahead = this.track.centerAt(m.s + STALL_LOOKAHEAD, _camRoad);
        const p = m.body.position;
        d = ahead.set(ahead.x - p.x, ahead.y - p.y, ahead.z - p.z).normalize();
      }
      const push = Math.min(STALL_MAX, STALL_NUDGE + STALL_STEP * (m.nudges || 0));
      m.nudges = (m.nudges || 0) + 1;
      m.body.velocity.x += d.x * push;
      // An elevated stall should drop back into the track, not jump up into an overpass.
      m.body.velocity.y += d.y * push + (this.track.dropStallAssist && m.proj?.height > 4 ? -3 : 3);
      m.body.velocity.z += d.z * push;
      // Still stuck after a few straight pushes: add a sideways part, alternating sides (see
      // STALL_SIDESTEP), for the marble jammed at a turnstile's pivot.
      if (m.nudges > STALL_SIDESTEP) {
        const r = this.track.rightAt(m.s, _side);
        const side = ((m.nudges + m.index) % 2 ? 1 : -1) * push * STALL_SIDE_SHARE;
        m.body.velocity.x += r.x * side;
        m.body.velocity.y += r.y * side;
        m.body.velocity.z += r.z * side;
      }
      // A shove from nowhere reads as a glitch, so it is shown as one: a jolt of dust where the
      // marble is, and — for the marble you are steering — a pulse of light and a shockwave.
      this.scene.burstFx?.('dust', m.body.position, null, 10);
      if (m.index === this.chosen) {
        this.scene.pulseLight?.(m.body.position, 0xfff0d6, 0.35);
        this.scene.shockwave?.(m.body.position, 0.25);
        this.audio.playWhoosh?.(this.scene.audioCue(m.body.position));
      }
    }
  }

  // Realistic outdoor terrains: sand/mud bleed speed smoothly down to safe floors so marbles never stall.
  // Also stamps live marble furrows, triggers puddle wave ripples & splashes,
  // coats marbles wet/muddy, and emits terrain-matched particle debris.
  _applySurfaces(sdt) {
    const t = this.track;
    const terrainOf = t.terrainAt || t.surfaceAt;
    const camPos = this.scene?.camera?.position;
    for (const m of this.marbleSet.marbles) {
      if (m.finished || m.eliminated || !m.proj) continue;
      const grounded = this._touch.has(m.body);
      const isPlayer = m.index === this.chosen;
      const nearCam = isPlayer || !camPos || m.mesh.position.distanceToSquared(camPos) < 120 * 120;
      const latF = m.proj.lateral / Math.max(1, t.halfWidthAt(m.s));
      const pIdx = t.puddleAt ? t.puddleAt(m.s, latF) : -1;
      const v = m.body.velocity;
      const sp = v.length();
      const tnNow = (pIdx >= 0 && m.proj.height < (m.radius + 1.1)) ? 'water' : (terrainOf ? terrainOf(m.s) : 'surface');

      // Landing detection: spin-coupled rebound ("English on bounce"), plastic absorption, craters & spray!
      if (!m._prevGrounded && grounded && (m._prevVn ?? 0) < -4.5) {
        const impactVn = -m._prevVn;
        const up = t.upAt ? t.upAt(m.s, _upN) : null;
        if (up && m.body.angularVelocity) {
          const b = computeBounceSpinImpulse(v.x, v.y, v.z, m.body.angularVelocity.x, m.body.angularVelocity.y, m.body.angularVelocity.z, up.x, up.y, up.z, m.radius, impactVn, tnNow, m.body.mass);
          v.x += b.dvx; v.y += b.dvy; v.z += b.dvz;
          m.body.angularVelocity.x += b.dwx; m.body.angularVelocity.y += b.dwy; m.body.angularVelocity.z += b.dwz;
          if (b.craterDepth > 0.04 && t.furrows?.stampCrater) {
            const cRad = 1.8 + Math.min(2.6, impactVn * 0.045) * (m.radius || 1);
            t.furrows.stampCrater(m.s, -latF, cRad, b.craterDepth, tnNow);
          }
        }
        const fxKind = LANDING_BURST[tnNow];
        if (fxKind && nearCam) {
          this.scene.burstFx?.(fxKind, m.mesh.position, up || null, Math.min(26, Math.round(6 + impactVn * 0.45)));
        } else if (nearCam && impactVn > 14 && tnNow === 'cobble') {
          this.scene.burstFx?.('gravelKick', m.mesh.position, up || null, 8);
        }
      }

      // #11–#12 Recessed puddle basin physics: quadratic hydrodynamic drag, hydroplane skim, waves & spray
      if (pIdx >= 0 && m.proj.height < (m.radius + 1.1)) {
        m._rollMul = 1;
        if (sp > SAND_MIN_SPEED * 1.05) {
          const hDrag = 0.011 * sp * sp;
          const k = Math.max(SAND_MIN_SPEED / sp, 1 - (hDrag * sdt) / sp);
          v.scale(k, v);
        }
        // Shallow high-speed hydroplane skim lift on water entry
        if (!m._inPuddle && sp > 55 && (m._prevVn ?? 0) < -2 && (m._prevVn ?? 0) > -18 && t.upAt) {
          const up = t.upAt(m.s, _upN);
          const lift = Math.min(12, sp * 0.14);
          v.x += up.x * lift; v.y += up.y * lift; v.z += up.z * lift;
        }
        const entering = !m._inPuddle;
        const distSince = m._lastPuddleS !== undefined ? Math.abs(m.s - m._lastPuddleS) : 99;
        if (this._puddles && (entering || distSince >= 2.2)) {
          const strength = Math.min(1.8, (sp * 0.024) * (entering ? 1.8 : 1.0));
          this._puddles.splash(pIdx, m.s, -latF, strength);
          m._lastPuddleS = m.s;
          if (nearCam && (entering || isPlayer || Math.random() < 0.35)) {
            this.scene.burstFx?.('waterSplash', m.mesh.position, null, entering ? 16 : 6);
          }
        }
        if (entering) {
          m._inPuddle = true;
          if (isPlayer) {
            this.audio.playImpact(Math.min(35, 10 + sp * 0.25), 'water', this.scene.audioCue(m.mesh.position));
            this.audio.playSplash?.(Math.min(1, sp / 60), this.scene.audioCue(m.mesh.position));
          }
        }
        m._wetTimer = 4.0;
        m._mudTimer = Math.max(0, (m._mudTimer || 0) - sdt * 2.5); // puddle washes mud clean
        continue;
      } else {
        m._inPuddle = false;
      }

      if (!grounded || !terrainOf) continue;
      const tn = tnNow;
      // Softer or lumpier ground costs more to roll over (read back by _applyAir).
      m._rollMul = tn === 'mud' ? 2.6 : tn === 'sand' ? 2.2 : tn === 'gravel' ? 1.8 : tn === 'cobble' ? 1.4 : tn === 'ice' ? 0.25 : 1;
      if (tn === 'gravel' || tn === 'cobble') {
        // The collider is a smooth trimesh, so the chatter a marble really gets from loose stone is
        // added here as small, repeatable kicks along the surface, coupled to angular velocity.
        const h = Math.sin(m.index * 12.9898 + this.raceClock * 91.7) * 43758.5453;
        const r = h - Math.floor(h);
        if (r < ROUGH_RATE * Math.min(1, sp / 40)) {
          const kick = (r * 2 - 1) * ROUGH_KICK * Math.min(1, sp / 60);
          const rb = this.track.rightAt(m.s, _side);
          v.x += rb.x * kick; v.y += rb.y * kick + Math.abs(kick) * 0.35; v.z += rb.z * kick;
          if (m.body.angularVelocity) {
            const w = m.body.angularVelocity;
            const wr = kick * 0.45 / Math.max(0.2, m.radius);
            w.x += rb.z * wr; w.z -= rb.x * wr;
          }
          if (tn === 'gravel' && nearCam && sp > 30 && Math.random() < (isPlayer ? 0.25 : 0.04)) {
            this.scene.burstFx?.('gravelKick', m.mesh.position, null, 4);
          }
        }
      }
      if (tn === 'sand') {
        if (sp > SAND_MIN_SPEED) v.scale(Math.max(SAND_MIN_SPEED / sp, 1 - SAND_DRAG * 0.72 * sdt), v);
        t.furrows?.stamp(m.s, -latF, Math.min(1, sp / 55), { kind: 'sand', mass: m.body.mass, radius: m.radius });
        if (t.furrows?.sampleGradX) {
          const gx = t.furrows.sampleGradX(m.s, -latF);
          if (Math.abs(gx) > 0.01) {
            const rb = this.track.rightAt(m.s, _side);
            const pull = Math.max(-14, Math.min(14, -gx * RUT_GUIDE_ACCEL)) * sdt;
            v.x += rb.x * pull; v.y += rb.y * pull; v.z += rb.z * pull;
          }
        }
        if (nearCam && sp > 22 && Math.random() < (isPlayer ? 0.42 : 0.03)) {
          this.scene.burstFx?.('sandSpray', m.mesh.position, null, isPlayer ? 8 : 4);
        }
      } else if (tn === 'mud') {
        if (sp > SAND_MIN_SPEED) v.scale(Math.max(SAND_MIN_SPEED / sp, 1 - SAND_DRAG * 0.9 * sdt), v);
        t.furrows?.stamp(m.s, -latF, Math.min(1, sp / 45), { kind: 'mud', mass: m.body.mass, radius: m.radius });
        if (t.furrows?.sampleGradX) {
          const gx = t.furrows.sampleGradX(m.s, -latF);
          if (Math.abs(gx) > 0.01) {
            const rb = this.track.rightAt(m.s, _side);
            const pull = Math.max(-14, Math.min(14, -gx * RUT_GUIDE_ACCEL * 1.15)) * sdt;
            v.x += rb.x * pull; v.y += rb.y * pull; v.z += rb.z * pull;
          }
        }
        if (nearCam && sp > 18 && Math.random() < (isPlayer ? 0.36 : 0.03)) {
          this.scene.burstFx?.('mudSplat', m.mesh.position, null, isPlayer ? 6 : 3);
        }
        m._mudTimer = 3.5;
      } else if (tn === 'gravel' || tn === 'moss') {
        t.furrows?.stamp(m.s, -latF, Math.min(0.6, sp / 85), { kind: tn, mass: m.body.mass, radius: m.radius });
        if (tn === 'moss' && nearCam && sp > 32 && Math.random() < (isPlayer ? 0.14 : 0.015)) {
          this.scene.burstFx?.('mossDust', m.mesh.position, null, 3);
        }
      } else if (tn === 'ice' && (m._slipSpeed || 0) > 6.5) {
        const slipStr = Math.min(1, (m._slipSpeed - 6.5) / 28);
        t.furrows?.stamp(m.s, -latF, slipStr, { kind: 'ice', mass: m.body.mass, radius: m.radius });
        if (nearCam && Math.random() < (isPlayer ? 0.45 : 0.04)) {
          this.scene.burstFx?.('iceShave', m.mesh.position, null, isPlayer ? 5 : 3);
        }
      }

      // Transfer wet & mud streaks onto drier terrain behind damp/muddy marbles
      if (m._wetTimer > 0.2 && tn !== 'ice') {
        t.furrows?.stamp(m.s, -latF, Math.min(0.85, m._wetTimer * 0.25), { kind: 'wet' });
      }
      if (m._mudTimer > 0.2 && tn !== 'mud') {
        t.furrows?.stamp(m.s, -latF, Math.min(0.75, m._mudTimer * 0.22), { kind: 'mudTransfer' });
        m._mudTimer = Math.max(0, m._mudTimer - sdt);
      }
    }
  }

  // What `m` is rolling on, as an audio.js SURFACES key, read from the solver's contact list after
  // the step. No contact for AIR_HOLD seconds is 'air'.
  _surfaceOf(m, dt) {
    if (!m || m.finished || m.eliminated) return 'surface';
    if (m._inPuddle) return 'water';
    if (this.isGuest) {
      const k = this.track.terrainAt ? this.track.terrainAt(m.s) : this.track.surfaceAt?.(m.s);
      return k || 'asphalt';
    }
    let kind = null;
    for (const c of this.world.contacts) {
      const other = c.bi === m.body ? c.bj : c.bj === m.body ? c.bi : null;
      if (!other) continue;
      const name = other.material ? other.material.name : '';
      if (name === 'marble') { kind = kind || 'asphalt'; continue; }
      kind = name === 'rumble' || name === 'bump' || name === 'ice' || name === 'sand'
        || name === 'gravel' || name === 'mud' || name === 'cobble' || name === 'timber' || name === 'moss'
        ? name
        : name === 'obstacle' || name === 'spinner' ? 'obstacle' : 'asphalt';
      if (kind !== 'asphalt') break;
    }
    if (kind) {
      // #20 Terrain-matched landing signature when returning from ramp airtime.
      if (this._airT >= AIR_HOLD && m === this._lastFocus) {
        this.audio.playLanding?.(kind, Math.min(1, (m.speed || 30) / 80), this.scene.audioCue(m.mesh.position));
      }
      this._airT = 0;
      return kind;
    }
    if (this._airT === 0 && m === this._lastFocus) {
      const w = m.body?.angularVelocity;
      const spin = w ? Math.hypot(w.x, w.y, w.z) : 0;
      this.audio.playLiftoff?.(m.speed || 0, spin);
    }
    this._airT += dt;
    return this._airT >= AIR_HOLD ? 'air' : this._surface;
  }

  // Retire a marble that has genuinely left the course: BOTH outside the course envelope AND
  // touching nothing for LOST_AIR seconds (see tuning.js). One touching track while the envelope
  // disagrees has reached another part of the course, so its position is re-acquired instead.
  // The envelope test lives in the track because it is made in the track's LOCAL (per-lane) frame.
  // A marble a human steers is put back instead (see RESPAWN_* in tuning.js).
  _sweepLost(sdt) {
    for (const m of this.marbleSet.marbles) {
      // A marble that has left the course is out of the race but still falling: it keeps its body
      // and its visuals for a moment (marbles.js lose → eliminate), then is taken out of the world.
      if (m.falling) {
        m.fallT -= sdt;
        const v = m.body.velocity;
        const atRest = this._touch.has(m.body) && Math.hypot(v.x, v.y, v.z) < 1.5;
        if (m.fallT <= 0 || atRest) this.marbleSet.eliminate(m);
        continue;
      }
      if (m.finished || m.eliminated || !m.proj) continue;
      if (m.respawnT > 0) { this._holdRespawn(m, sdt); continue; }
      const onTrack = this._touch.has(m.body);
      m.airT = onTrack ? 0 : (m.airT || 0) + sdt;
      if (!this.track.isOutOfBounds(m.proj)) {
        m.lostT = 0;
        // Rolling on the course, inside it: this is where a respawn would put the marble back.
        if (onTrack && this._isHuman(m)) {
          const sf = m.safe || (m.safe = { s: 0, lane: -1, ring: 0 });
          sf.s = m.s; sf.lane = m.proj.lane; sf.ring = m.proj.ring;
        }
        continue;
      }
      if (onTrack) {
        m.lostT = (m.lostT || 0) + sdt;
        if (m.lostT > REACQUIRE_AFTER) { m.pathIndex = -1; m.lostT = 0; }
      } else if (m.airT > LOST_AIR) {
        if (this._isHuman(m)) this._respawn(m);
        else { this.marbleSet.lose(m); m.fallT = LOST_FALL; }   // it falls away; a glass marble does not shatter
      }
    }
  }

  // The marbles people steer: yours, and on the online host the guest's too. Never in the demo.
  _isHuman(m) {
    if (this.demo) return false;
    return m.index === this.chosen || (!!this.online && !this.isGuest && m.index === this.guestIndex);
  }

  // Put a marble that left the course back above the last spot it was safely rolling on, and
  // hold it there: no collisions, no motion, until _holdRespawn lets it go.
  _respawn(m) {
    const t = this.track;
    const sf = m.safe || { s: Math.min(6, t.finishS * 0.5), lane: -1, ring: 0 };
    const lift = m.radius + RESPAWN_LIFT;
    if (t.respawnPoint) t.respawnPoint(sf, lift, _spawn);
    else { t.centerAt(sf.s, _spawn); _spawn.addScaledVector(t.upAt(sf.s, _spawnUp), lift); }
    (m.spawn || (m.spawn = new CANNON.Vec3())).set(_spawn.x, _spawn.y, _spawn.z);
    m.body.position.copy(m.spawn);
    m.body.velocity.set(0, 0, 0);
    m.body.angularVelocity.set(0, 0, 0);
    m.body.collisionResponse = false;
    if (m.prev) m.prev.copy(m.spawn);   // the swept guard must not trace the teleport
    m.respawnT = RESPAWN_HOLD;
    m.respawns = (m.respawns || 0) + 1;
    m.airT = 0; m.lostT = 0;
    m.pathIndex = -1;                   // re-acquire the projection from scratch
    m.stallS = undefined;               // and the unstick timer with it
    this.scene.pulseLight(_spawn, 0x7dd3fc, 1.2);
    if (m.index === this.chosen) {
      if (this._telemetry) this._telemetry.respawns = (this._telemetry.respawns || 0) + 1;
      this._rumble(0.6, 0.4, 240);   // #20
      this.audio.playWhoosh(this.scene.audioCue(_spawn));
      this.audio.say('Back on track');
      this._invoke('OnRespawn', m.respawns);
    }
  }

  _holdRespawn(m, sdt) {
    m.respawnT -= sdt;
    m.body.position.copy(m.spawn);
    m.body.angularVelocity.set(0, 0, 0);
    if (m.respawnT > 0) { m.body.velocity.set(0, 0, 0); return; }
    m.respawnT = 0;
    m.body.collisionResponse = true;
    const d = this.track.flowDir && m.proj.lane >= 0 ? this.track.flowDir(m.proj, _spawnUp) : this.track.dirAt(m.s, _spawnUp);
    m.body.velocity.set(d.x * RESPAWN_SPEED, d.y * RESPAWN_SPEED, d.z * RESPAWN_SPEED);
  }
}
