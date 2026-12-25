// enemies.js — the three archetypes, spawn director, and threat perception.
//
//   Swarmer — fast, weak, melee; flows around solids (steering probes, no navmesh)
//   Brute   — slow, heavy melee; carves through a structure that blocks its path
//   Spitter — keeps its distance, fires a slow carving projectile at line of sight
//
// Navigation is deliberately steering-based: probe ahead at a few angles and take the
// first clear one. Destruction re-routes enemies for free because the probes read the
// live voxel grids. Threat perception: an enemy under fast-falling debris flees its
// ground shadow — killable by collapse (that is the game), but not for standing still.
//
// The escalation curve is continuous (endless survival): spawn interval
// shrinks and the archetype mix hardens with elapsed time; there are no wave breaks.
//
// Roaming enemies are off in the Siege by default. The fortress guns are the threat
// there, and chasing blocks would pull the player's attention away from the walls --
// the thing the whole game is about. The debris-crush kill path and the threat-perception
// code are load-bearing for the destruction sandbox, so the enemies stay behind
// `opts.enabled`: the start card's Survival mode turns the horde on, on top of the guns.
// Solo only — an online run is co-presence, and each client would be fighting its own
// private horde.

import * as THREE from 'three-eco/webgpu';
import { mergeGeometries } from 'three-eco/addons/utils/BufferGeometryUtils.js';
import { createActorMaterial } from './materials.js';
import { InfluenceField } from './influence.js';
import { AimPredictor } from './aim.js';

const ARCHETYPES = {
  swarmer: {
    hp: 40, speed: 7.5, radius: 0.55, height: 1.1, color: 0xd94f3d,
    meleeRange: 1.4, meleeDamage: 4, meleeInterval: 0.7, score: 25,
  },
  brute: {
    hp: 220, speed: 3.2, radius: 1.1, height: 2.6, color: 0x8a4fd9,
    meleeRange: 2.4, meleeDamage: 15, meleeInterval: 1.5, score: 75, // 25 base + 50 brute bonus
    carveRadius: 2.6, carveInterval: 2.2,
  },
  spitter: {
    hp: 60, speed: 4.5, radius: 0.7, height: 1.7, color: 0x3da58a,
    preferredRange: [22, 34], spitInterval: 3, spitDamage: 8, spitSpeed: 26, score: 25,
  },
};

const CRUSH_MIN_SPEED = 5;
const FLEE_PROBE_RADIUS = 10;

// Intensity director (see _tickDirector). Phases: build -> peak -> relax, plus a push when
// the player has been coasting. Multipliers act on the continuous escalation curve and are
// bounded, so the long-run curve (interval floor, alive cap) still holds.
const DIRECTOR_HZ = 2;
const DIRECTOR_WINDOW_S = 10;
const PEAK_ENTER = 0.7;
const PEAK_MAX_S = 14;
const RELAX_S = 7;
const RELAX_COOLDOWN_S = 18;
const LOW_ENTER = 0.15;
const LOW_SUSTAIN_S = 9;
const NEAR_MISS_M = 2.6;
const RING = 32;

// Spitter aim (aim.js): lead strength and scatter by escalation, so a fresh run is forgiving.
const AIM_RAMP_S = 600;
const LEAD_MIN = 0.45;
const LEAD_MAX = 0.9;
const SCATTER_MAX = 2.2; // metres of aim error at the start of a run
const SCATTER_MIN = 0.6; // and after AIM_RAMP_S

export class EnemyManager {
  /**
   * @param opts { enabled, demo, onPlayerDamage(amount), onKill(type, byCrush),
   *               onCarve(removed, clusterVoxels),
   *               fx?: { spit(pos), enemyDeath(type, pos) } }
   */
  constructor(scene, structures, debris, terrain, opts) {
    this.scene = scene;
    this.structures = structures;
    this.debris = debris;
    this.terrain = terrain;
    this.opts = opts;
    this.enemies = [];   // { type, def, mesh, hp, attackClock, carveClock, spitClock, flash }
    this.projectiles = []; // { mesh, vel, life }
    this.spawnClock = 3;   // grace period before the first spawn
    this.clock = 0;        // run seconds the horde has been live (director + aim ramp)
    this.aiMs = 0;         // smoothed main-thread cost of the AI per frame (debug)
    // Notices the player's hurts and escapes for the director without game.js knowing.
    const hurt = opts.onPlayerDamage;
    this.opts = { ...opts, onPlayerDamage: (amount) => { this._note(this.dmgRing, amount); hurt(amount); } };
    this.dmgRing = makeRing(); this.killRing = makeRing(); this.missRing = makeRing();
    this.director = {
      phase: 'build', intensity: 0, phaseT: 0, lowT: 0, sinceRelax: RELAX_COOLDOWN_S,
      intervalMul: 1, aliveBonus: 0, tickClock: 0,
    };
    // Influence map (worker) and the spitter aim net. Both optional at runtime: a missing
    // worker leaves `field.ready` false and every consumer below falls back.
    this.field = opts.enabled ? new InfluenceField(structures, terrain) : null;
    this.aim = new AimPredictor();
    this._s = { threat: 0, attract: 0, gx: 0, gz: 0 };
    this._lead = { x: 0, y: 0, z: 0 };
    this.geometries = {
      swarmer: buildEnemyGeometry('swarmer'),
      brute: buildEnemyGeometry('brute'),
      spitter: buildEnemyGeometry('spitter'),
    };
    this.projectileGeometry = new THREE.SphereGeometry(0.28, 8, 6);
    this.projectileMaterial = new THREE.MeshBasicMaterial({ color: 0x7dffb0 });
  }

  // ── Spawn director (continuous escalation) ─────────────────────────────

  updateSpawning(dt, elapsed, playerPos, cameraForward) {
    if (!this.opts.enabled) return;
    this.clock += dt;
    this._tickDirector(dt);
    this.spawnClock -= dt;
    if (this.spawnClock > 0) return;
    const d = this.director;
    const maxAlive = Math.min(40, 6 + elapsed / 15) + d.aliveBonus;
    if (d.phase === 'relax' || this.enemies.length >= maxAlive) { this.spawnClock = 0.5; return; }
    // The curve sets the floor/ceiling of the pace; the director leans on it. The multiplier
    // is bounded, and the 0.8 s floor keeps the push from running away.
    this.spawnClock = Math.max(0.8, Math.max(1.1, 5 - elapsed / 45) * d.intervalMul);

    // Mix hardens over time: spitters join at 20 s, brutes at 45 s.
    const roll = Math.random();
    let type = 'swarmer';
    if (elapsed > 45 && roll < 0.18) type = 'brute';
    else if (elapsed > 20 && roll < 0.42) type = 'spitter';
    this.spawn(type, playerPos, cameraForward);
  }

  _note(ring, value = 1) {
    ring.t[ring.i] = this.clock; ring.v[ring.i] = value;
    ring.i = (ring.i + 1) % RING;
  }

  _sum(ring, window) {
    let sum = 0;
    for (let k = 0; k < RING; k++) if (ring.v[k] > 0 && this.clock - ring.t[k] <= window) sum += ring.v[k];
    return sum;
  }

  /**
   * Intensity director, 2 Hz. Intensity is how hot the last ten seconds were (damage taken,
   * kills, near misses), 0..1. Phases: build (the curve as it was) -> peak (intensity high:
   * hold the pace, do not pile on) -> relax (a brief breather: spawns paused) -> build. When
   * intensity stays low for a while the director pushes: shorter intervals, a few extra bodies.
   */
  _tickDirector(dt) {
    const d = this.director;
    d.tickClock += dt;
    if (d.tickClock < 1 / DIRECTOR_HZ) return;
    const step = d.tickClock; d.tickClock = 0;
    d.phaseT += step; d.sinceRelax += step;
    const raw = this._sum(this.dmgRing, DIRECTOR_WINDOW_S) * 0.025
      + this._sum(this.killRing, DIRECTOR_WINDOW_S) * 0.09
      + this._sum(this.missRing, DIRECTOR_WINDOW_S) * 0.14;
    const target = 1 - Math.exp(-raw);
    d.intensity += (target - d.intensity) * 0.5;

    if (d.phase === 'build') {
      if (d.intensity >= PEAK_ENTER) { d.phase = 'peak'; d.phaseT = 0; }
    } else if (d.phase === 'peak') {
      if (d.phaseT > PEAK_MAX_S || (d.phaseT > 3 && d.intensity < PEAK_ENTER * 0.6)) {
        // Only breathe if one has not just happened; otherwise drop straight back to build.
        d.phase = d.sinceRelax >= RELAX_COOLDOWN_S ? 'relax' : 'build'; d.phaseT = 0;
        if (d.phase === 'relax') d.sinceRelax = 0;
      }
    } else if (d.phase === 'relax' && d.phaseT > RELAX_S) {
      d.phase = 'build'; d.phaseT = 0;
    }
    d.lowT = d.intensity < LOW_ENTER && d.phase === 'build' ? d.lowT + step : 0;
    const pushing = d.lowT > LOW_SUSTAIN_S;
    d.intervalMul = d.phase === 'peak' ? 1.3 : d.phase === 'relax' ? 2.5 : pushing ? 0.6 : 1;
    d.aliveBonus = pushing ? 3 : 0;
  }

  spawn(type, playerPos, cameraForward) {
    const def = ARCHETYPES[type];
    // Map-edge ring, preferring points outside the view frustum: behind the
    // camera, or far enough ahead that a pop-in is below noticing.
    let pos = null;
    for (let attempt = 0; attempt < 12; attempt++) {
      const a = Math.random() * Math.PI * 2;
      const x = Math.cos(a) * 82, z = Math.sin(a) * 82;
      const candidate = new THREE.Vector3(x, this.terrain.heightAt(x, z) + def.height / 2, z);
      const toC = candidate.clone().sub(playerPos).normalize();
      if (!cameraForward || toC.dot(cameraForward) < 0.25 || candidate.distanceTo(playerPos) > 60) {
        pos = candidate;
        break;
      }
    }
    if (!pos) pos = new THREE.Vector3(82, this.terrain.heightAt(82, 0) + def.height / 2, 0);

    const mesh = new THREE.Mesh(this.geometries[type], createActorMaterial({ color: def.color, vertexColors: true }));
    mesh.position.copy(pos);
    mesh.castShadow = true;
    this.scene.add(mesh);
    this.enemies.push({
      type, def, mesh, hp: def.hp,
      attackClock: 0, carveClock: 0, spitClock: 1 + Math.random() * 2, flash: 0, bob: 0,
    });
  }

  // ── Frame update ───────────────────────────────────────────────────────

  update(dt, playerPos, aimDir) {
    const t0 = performance.now();
    this.aim.push(dt, playerPos.x, playerPos.y, playerPos.z);
    if (this.field) {
      const a = aimDir && (aimDir.x !== 0 || aimDir.z !== 0) ? aimDir : null;
      this.field.update(dt, { player: playerPos, aim: a, debris: this.debris.pieces, enemies: this.enemies });
    }
    for (let i = this.enemies.length - 1; i >= 0; i--) {
      const e = this.enemies[i];
      e.attackClock -= dt; e.carveClock -= dt; e.spitClock -= dt;
      if (e.flash > 0) { e.flash -= dt; if (e.flash <= 0) e.mesh.material.color.setHex(e.def.color); }

      const toPlayer = playerPos.clone().sub(e.mesh.position); toPlayer.y = 0;
      const dist = toPlayer.length();

      const flee = this._fleeVector(e);
      if (flee) {
        this._steerMove(e, flee, dt, 1.25); // evacuation overrides everything
      } else if (e.type === 'spitter') {
        this._updateSpitter(e, playerPos, toPlayer, dist, dt);
      } else {
        this._updateMelee(e, playerPos, toPlayer, dist, dt);
      }
      // Follow the block terrain (same auto-step settle as the player), plus the
      // decaying melee lunge bob on top.
      if (e.bob > 0) e.bob = Math.max(0, e.bob - dt * 1.5);
      const groundY = this.terrain.heightAt(e.mesh.position.x, e.mesh.position.z) + e.def.height / 2;
      e.mesh.position.y += (groundY + e.bob - e.mesh.position.y) * Math.min(1, 10 * dt);
      e.mesh.rotation.y = Math.atan2(toPlayer.x, toPlayer.z);
    }
    this._updateProjectiles(dt, playerPos);
    this.aiMs += (performance.now() - t0 - this.aiMs) * 0.05;
  }

  _updateMelee(e, playerPos, toPlayer, dist, dt) {
    if (dist <= e.def.meleeRange) {
      if (e.attackClock <= 0) {
        e.attackClock = e.def.meleeInterval;
        this.opts.onPlayerDamage(e.def.meleeDamage);
        e.bob = 0.3; // lunge bob, decayed in update()
      }
      return;
    }
    const dir = toPlayer.normalize();
    if (e.type === 'swarmer' && dist > 6 && this.field?.ready) this._biasByField(e, dir, dist);
    const moved = this._steerMove(e, dir, dt, 1);
    // A brute that cannot route around what blocks it goes THROUGH it.
    if (!moved && e.type === 'brute' && e.carveClock <= 0) {
      e.carveClock = e.def.carveInterval;
      const probe = e.mesh.position.clone().addScaledVector(dir, e.def.radius + 1.2);
      probe.y = this.terrain.heightAt(probe.x, probe.z) + 1.2;
      const s = this.structures.find(st => st.solidAtWorld(probe));
      if (s) this._carve(s, probe, e.def.carveRadius);
    }
  }

  _updateSpitter(e, playerPos, toPlayer, dist, dt) {
    const [near, far] = e.def.preferredRange;
    const dir = toPlayer.clone().normalize();
    if (dist < near) this._steerMove(e, dir.clone().negate(), dt, 1);
    else if (dist > far) this._steerMove(e, dir, dt, 1);
    else if (this.field?.ready) this._spitterWithSpot(e, playerPos, dir, dt);
    else {
      // Hold the band; strafe when the shot is blocked to reacquire line of sight.
      if (!this._hasLineOfSight(e, playerPos)) {
        const strafe = new THREE.Vector3(-dir.z, 0, dir.x);
        this._steerMove(e, strafe, dt, 0.8);
      } else if (e.spitClock <= 0) {
        e.spitClock = e.def.spitInterval;
        this._spit(e, playerPos);
      }
    }
  }

  /**
   * Influence-map spitter: every ~2 s rank a ring of candidate firing spots around the
   * player by threat (low is good), keep the best two that have line of sight, and walk to
   * the winner. Falls back to the plain strafe-for-LOS behaviour when none qualifies.
   */
  _spitterWithSpot(e, playerPos, dir, dt) {
    e.spotClock = (e.spotClock ?? 0) - dt;
    if (e.spotClock <= 0) {
      e.spotClock = 1.6 + Math.random() * 0.8;
      e.spot = this._pickSpot(e, playerPos);
    }
    const los = this._hasLineOfSight(e, playerPos);
    if (e.spot) {
      const to = new THREE.Vector3(e.spot.x - e.mesh.position.x, 0, e.spot.z - e.mesh.position.z);
      if (to.lengthSq() > 2.25) this._steerMove(e, to.normalize(), dt, 0.9);
    } else if (!los) {
      this._steerMove(e, new THREE.Vector3(-dir.z, 0, dir.x), dt, 0.8);
    }
    if (los && e.spitClock <= 0) { e.spitClock = e.def.spitInterval; this._spit(e, playerPos); }
  }

  _pickSpot(e, playerPos) {
    const [near, far] = e.def.preferredRange;
    const r = (near + far) / 2;
    const base = Math.random() * Math.PI * 2;
    const cands = [];
    for (let k = 0; k < 8; k++) {
      const a = base + k * Math.PI / 4;
      const x = THREE.MathUtils.clamp(playerPos.x + Math.cos(a) * r, -86, 86);
      const z = THREE.MathUtils.clamp(playerPos.z + Math.sin(a) * r, -86, 86);
      if (this.field.isSolid(x, z) || !this.field.sample(x, z, this._s)) continue;
      const travel = Math.hypot(x - e.mesh.position.x, z - e.mesh.position.z);
      cands.push({ x, z, score: -this._s.threat * 2 - travel * 0.012 });
    }
    cands.sort((p, q) => q.score - p.score);
    for (let k = 0; k < Math.min(2, cands.length); k++) {
      const c = cands[k];
      const from = new THREE.Vector3(c.x, this.terrain.heightAt(c.x, c.z) + e.def.height * 0.8, c.z);
      if (this._clearBetween(from, playerPos)) return c;
    }
    return null;
  }

  /** Bend a swarmer heading by the influence gradient: flank and take cover, not a straight line. */
  _biasByField(e, dir, dist) {
    const p = e.mesh.position;
    if (!this.field.sample(p.x, p.z, this._s)) return;
    const s = this._s, g = Math.hypot(s.gx, s.gz);
    if (g < 1e-4) return;
    // Stronger when standing in the line of fire; fades out on the final approach.
    const w = Math.min(1, g * 10) * (0.6 + s.threat) * THREE.MathUtils.clamp((dist - 6) / 10, 0, 1);
    dir.x += s.gx / g * w; dir.z += s.gz / g * w;
    dir.normalize();
  }

  _hasLineOfSight(e, playerPos) {
    const from = e.mesh.position.clone(); from.y += e.def.height * 0.3;
    return this._clearBetween(from, playerPos);
  }

  _clearBetween(from, playerPos) {
    const to = playerPos.clone(); to.y += 0.3;
    const dir = to.clone().sub(from);
    const dist = dir.length();
    dir.normalize();
    for (const s of this.structures) {
      const hit = s.raycast(from, dir, dist);
      if (hit) return false;
    }
    return true;
  }

  _spit(e, playerPos) {
    const from = e.mesh.position.clone(); from.y += e.def.height * 0.3;
    const target = this._aimPoint(from, playerPos, e.def.spitSpeed);
    const vel = target.sub(from).normalize().multiplyScalar(e.def.spitSpeed);
    const mesh = new THREE.Mesh(this.projectileGeometry, this.projectileMaterial);
    mesh.position.copy(from);
    this.scene.add(mesh);
    this.projectiles.push({ mesh, vel, life: 4, damage: e.def.spitDamage });
    this.opts.fx?.spit(from);
  }

  /**
   * Where to throw: the player's predicted position at the projectile flight time
   * (MLP over the last ten velocity samples, linear lead as the fallback), scaled by a lead
   * factor and perturbed by an aim error that both ease with escalation. Never perfect:
   * the error floor and the 0.9 lead cap keep a moving player beatable.
   */
  _aimPoint(from, playerPos, speed) {
    const esc = Math.min(1, this.clock / AIM_RAMP_S);
    const lead = LEAD_MIN + (LEAD_MAX - LEAD_MIN) * esc;
    const scatter = SCATTER_MAX + (SCATTER_MIN - SCATTER_MAX) * esc;
    const target = playerPos.clone(); target.y += 0.2;
    let tf = target.distanceTo(from) / speed;
    for (let it = 0; it < 2; it++) { // flight time depends on where we aim: two passes settle it
      this.aim.predict(tf, this._lead);
      const px = target.x + this._lead.x * lead - from.x, pz = target.z + this._lead.z * lead - from.z;
      tf = Math.min(2, Math.hypot(px, pz, target.y + this._lead.y - from.y) / speed);
    }
    this.aim.predict(tf, this._lead);
    target.x += this._lead.x * lead + (Math.random() + Math.random() - 1) * scatter;
    target.z += this._lead.z * lead + (Math.random() + Math.random() - 1) * scatter;
    target.y += this._lead.y * lead * 0.5;
    // Clamp total error: never aim further than the player could have got in flight.
    const off = Math.hypot(target.x - playerPos.x, target.z - playerPos.z), cap = 16 * tf + scatter;
    if (off > cap) {
      target.x = playerPos.x + (target.x - playerPos.x) * cap / off;
      target.z = playerPos.z + (target.z - playerPos.z) * cap / off;
    }
    return target;
  }

  _updateProjectiles(dt, playerPos) {
    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      const p = this.projectiles[i];
      p.life -= dt;
      p.mesh.position.addScaledVector(p.vel, dt);
      let dead = p.life <= 0
        || p.mesh.position.y < this.terrain.heightAt(p.mesh.position.x, p.mesh.position.z);

      const dp = p.mesh.position.distanceTo(playerPos);
      p.closest = Math.min(p.closest ?? Infinity, dp);
      if (!dead && dp < 1.1) {
        this.opts.onPlayerDamage(p.damage);
        p.closest = 0;
        dead = true;
      }
      if (!dead) {
        const s = this.structures.find(st => st.solidAtWorld(p.mesh.position));
        if (s) { this._carve(s, p.mesh.position, 0.9); dead = true; } // spit carves a nick (PRD §F6)
      }
      if (dead) {
        if (p.closest >= 1.1 && p.closest < NEAR_MISS_M) this._note(this.missRing); // it flew past
        this.scene.remove(p.mesh); this.projectiles.splice(i, 1);
      }
    }
  }

  /**
   * Steering: try the desired direction, then ±35°/±70°/±105° alternates; take the
   * first whose probe point is clear of structure voxels. Returns false when fully
   * boxed in (the brute's cue to start carving).
   */
  _steerMove(e, desired, dt, speedFactor) {
    const speed = e.def.speed * speedFactor;
    for (const angle of [0, 0.6, -0.6, 1.2, -1.2, 1.8, -1.8]) {
      const dir = desired.clone().applyAxisAngle(UP, angle);
      const probe = e.mesh.position.clone().addScaledVector(dir, e.def.radius + 0.9);
      probe.y = this.terrain.heightAt(probe.x, probe.z) + Math.max(0.6, e.def.height * 0.4);
      if (this.structures.some(s => s.solidAtWorld(probe))) continue;
      e.mesh.position.addScaledVector(dir, speed * dt);
      e.mesh.position.x = THREE.MathUtils.clamp(e.mesh.position.x, -88, 88);
      e.mesh.position.z = THREE.MathUtils.clamp(e.mesh.position.z, -88, 88);
      return true;
    }
    return false;
  }

  /** Threat perception: flee the ground shadow of fast-falling debris overhead. */
  _fleeVector(e) {
    for (const piece of this.debris.pieces) {
      if (piece.frozen || piece.body.velocity.y > -3) continue;
      const dx = piece.body.position.x - e.mesh.position.x;
      const dz = piece.body.position.z - e.mesh.position.z;
      // Only debris still ABOVE this enemy is a falling threat — settled ground pieces aren't.
      if (piece.body.position.y < e.mesh.position.y + e.def.height
        || dx * dx + dz * dz > FLEE_PROBE_RADIUS ** 2) continue;
      const away = new THREE.Vector3(-dx, 0, -dz);
      return away.lengthSq() < 0.01 ? new THREE.Vector3(1, 0, 0) : away.normalize();
    }
    return null;
  }

  _carve(structure, point, radius) {
    const { removed, clusters } = structure.carveSphere(point, radius);
    let clusterVoxels = 0;
    for (const c of clusters) { clusterVoxels += c.voxels.length; this.debris.spawnCluster(structure, c); }
    if (removed.length > 0) {
      this.opts.onCarve?.(removed.length, clusterVoxels);
      // A brute pounding a wall fatigues it like any other impact, just smaller:
      // the collapse should track the beating, not only the bite marks.
      structure.applyImpact(point, radius * 1.2, 0.22);
    }
    this.debris.wakeNear(point, radius + 3); // a brute tunnels out someone's floor too
  }

  // ── Damage in ──────────────────────────────────────────────────────────

  damage(enemy, amount, byCrush) {
    if (!this.enemies.includes(enemy)) return;
    enemy.hp -= amount;
    enemy.flash = 0.12;
    enemy.mesh.material.color.setHex(0xffffff);
    if (enemy.hp <= 0) this._kill(enemy, byCrush);
  }

  applyBlast(center, radius, maxDamage) {
    for (const e of [...this.enemies]) {
      const dist = e.mesh.position.distanceTo(center);
      if (dist < radius) this.damage(e, maxDamage * (1 - dist / radius), false);
    }
  }

  /** Debris crush check (debris is impartial — this is the enemy half). */
  checkCrush(pieces) {
    for (const piece of pieces) {
      if (piece.frozen) continue;
      const speed = piece.body.velocity.length();
      if (speed < CRUSH_MIN_SPEED) continue;
      const reach = Math.max(piece.dims[0], piece.dims[1], piece.dims[2]) * piece.scale * 0.5;
      for (const e of [...this.enemies]) {
        const d = e.mesh.position.distanceTo(piece.body.position);
        if (d < reach + e.def.radius) {
          this.damage(e, Math.min(200, piece.body.mass * speed * 0.08), true);
        }
      }
    }
  }

  _kill(enemy, byCrush) {
    const i = this.enemies.indexOf(enemy);
    if (i >= 0) this.enemies.splice(i, 1);
    // Dissolve: the enemy bursts into voxel particles in its own color — brutes into
    // more, bigger chunks.
    const big = enemy.type === 'brute';
    this.debris.burstAt(enemy.mesh.position.clone(), new THREE.Color(enemy.def.color),
      big ? 34 : 20, big ? 0.5 : 0.32);
    this.opts.fx?.enemyDeath(enemy.type, enemy.mesh.position);
    this.scene.remove(enemy.mesh);
    enemy.mesh.material.dispose();
    this._note(this.killRing);
    this.opts.onKill(enemy.type, byCrush);
  }

  raycast(raycaster) {
    const meshes = this.enemies.map(e => e.mesh);
    const hits = raycaster.intersectObjects(meshes, false);
    if (hits.length === 0) return null;
    const enemy = this.enemies.find(e => e.mesh === hits[0].object);
    return enemy ? { enemy, distance: hits[0].distance, point: hits[0].point } : null;
  }

  get count() { return this.enemies.length; }

  dispose() {
    for (const e of this.enemies) { this.scene.remove(e.mesh); e.mesh.material.dispose(); }
    for (const p of this.projectiles) this.scene.remove(p.mesh);
    this.enemies.length = 0;
    this.projectiles.length = 0;
    for (const g of Object.values(this.geometries)) g.dispose();
    this.projectileGeometry.dispose();
    this.projectileMaterial.dispose();
    this.field?.dispose();
  }
}

function makeRing() { return { t: new Float32Array(RING), v: new Float32Array(RING), i: 0 }; }

// Merged, vertex-colored humanoid soldier geometries centered at y=0 and facing +Z
// (matches `e.mesh.rotation.y = Math.atan2(toPlayer.x, toPlayer.z)`). One draw call per enemy.
function buildEnemyGeometry(type) {
  const parts = [];
  const paint = (geo, r, g, b) => {
    const ni = geo.index ? geo.toNonIndexed() : geo;
    const count = ni.attributes.position.count;
    const cols = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      cols[i * 3] = r; cols[i * 3 + 1] = g; cols[i * 3 + 2] = b;
    }
    ni.setAttribute('color', new THREE.BufferAttribute(cols, 3));
    if (ni !== geo) geo.dispose();
    parts.push(ni);
  };
  const place = (geo, x, y, z, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) => {
    geo.scale(sx, sy, sz);
    if (rx) geo.rotateX(rx);
    if (ry) geo.rotateY(ry);
    if (rz) geo.rotateZ(rz);
    geo.translate(x, y, z);
    return geo;
  };
  // Color multipliers against `def.color` so white hit-flashes still tint the whole soldier.
  const armor = [1.0, 1.0, 1.0];
  const plate = [0.76, 0.78, 0.84];
  const dark = [0.32, 0.34, 0.38];
  const visor = [0.12, 0.22, 0.32];
  const skin = [0.92, 0.78, 0.68];

  if (type === 'swarmer') {
    // Agile crouched raider trooper (height ~1.1, spanning -0.55..+0.55).
    paint(place(new THREE.CylinderGeometry(0.18, 0.14, 0.38, 10), 0, 0.04, 0.02, 0.28, 0, 0, 1.12, 1, 0.78), ...armor);
    paint(place(new THREE.BoxGeometry(0.32, 0.24, 0.24), 0, 0.06, 0.03, 0.28), ...plate);
    paint(place(new THREE.SphereGeometry(0.145, 12, 10), 0, 0.34, 0.12, 0, 0, 0, 0.96, 1.08, 1.02), ...skin);
    paint(place(new THREE.SphereGeometry(0.165, 12, 8, 0, Math.PI * 2, 0, Math.PI * 0.58), 0, 0.37, 0.11), ...plate);
    paint(place(new THREE.BoxGeometry(0.21, 0.065, 0.06), 0, 0.35, 0.24), ...visor);
    for (const s of [-1, 1]) {
      paint(place(new THREE.SphereGeometry(0.085, 8, 7), s * 0.22, 0.17, 0.05), ...plate);
      paint(place(new THREE.CapsuleGeometry(0.055, 0.28, 3, 7), s * 0.25, 0.08, 0.24, 1.05, 0, -s * 0.18), ...armor);
      paint(place(new THREE.SphereGeometry(0.062, 8, 6), s * 0.28, -0.02, 0.42), ...dark);
      paint(place(new THREE.CapsuleGeometry(0.068, 0.28, 3, 7), s * 0.12, -0.26, -0.04, s * 0.18), ...armor);
      paint(place(new THREE.BoxGeometry(0.12, 0.09, 0.2), s * 0.12, -0.49, 0.02), ...dark);
    }
  } else if (type === 'brute') {
    // Heavy juggernaut trooper (height ~2.6, spanning -1.3..+1.3).
    paint(place(new THREE.CylinderGeometry(0.56, 0.46, 0.98, 12), 0, 0.2, 0, 0.08, 0, 0, 1.15, 1, 0.78), ...armor);
    paint(place(new THREE.BoxGeometry(0.96, 0.66, 0.62), 0, 0.26, 0.04, 0.06), ...plate);
    paint(place(new THREE.BoxGeometry(0.68, 0.64, 0.38), 0, 0.28, -0.44), ...dark); // dorsal reactor pack
    paint(place(new THREE.CylinderGeometry(0.46, 0.42, 0.22, 10), 0, -0.32, 0, 0, 0, 0, 1.12, 1, 0.78), ...dark);
    paint(place(new THREE.SphereGeometry(0.32, 14, 12), 0, 0.88, 0.04, 0, 0, 0, 0.96, 1.06, 1.0), ...plate);
    paint(place(new THREE.SphereGeometry(0.35, 14, 8, 0, Math.PI * 2, 0, Math.PI * 0.56), 0, 0.92, 0.02), ...armor);
    paint(place(new THREE.BoxGeometry(0.36, 0.09, 0.12), 0, 0.88, 0.32), ...visor);
    for (const s of [-1, 1]) {
      paint(place(new THREE.SphereGeometry(0.3, 10, 8), s * 0.68, 0.62, 0, 0, 0, 0, 1.1, 0.88, 1.05), ...plate); // pauldrons
      paint(place(new THREE.CapsuleGeometry(0.18, 0.66, 4, 8), s * 0.76, 0.12, 0.1, 0.28, 0, -s * 0.12), ...armor);
      paint(place(new THREE.SphereGeometry(0.21, 9, 8), s * 0.82, -0.32, 0.22), ...dark); // heavy gauntlets
      paint(place(new THREE.CapsuleGeometry(0.22, 0.68, 4, 8), s * 0.28, -0.78, 0), ...armor);
      paint(place(new THREE.BoxGeometry(0.34, 0.2, 0.5), s * 0.28, -1.19, 0.08), ...dark);
    }
  } else {
    // Spitter: tactical plasma marksman with targeting optic & rifle (height ~1.7, spanning -0.85..+0.85).
    paint(place(new THREE.CylinderGeometry(0.24, 0.19, 0.56, 12), 0, 0.16, 0, 0, 0, 0, 1.08, 1, 0.74), ...armor);
    paint(place(new THREE.BoxGeometry(0.42, 0.38, 0.3), 0, 0.2, 0.02), ...plate);
    paint(place(new THREE.CylinderGeometry(0.12, 0.12, 0.38, 10), 0, 0.2, -0.22), ...dark); // plasma canister
    paint(place(new THREE.CylinderGeometry(0.08, 0.09, 0.12, 8), 0, 0.49, 0), ...skin);
    paint(place(new THREE.SphereGeometry(0.17, 12, 10), 0, 0.64, 0.02, 0, 0, 0, 0.92, 1.1, 1.0), ...skin);
    paint(place(new THREE.SphereGeometry(0.19, 12, 8, 0, Math.PI * 2, 0, Math.PI * 0.56), 0, 0.67, 0.01), ...plate);
    paint(place(new THREE.BoxGeometry(0.24, 0.07, 0.06), 0, 0.65, 0.17), ...visor);
    for (const s of [-1, 1]) {
      paint(place(new THREE.SphereGeometry(0.1, 8, 7), s * 0.28, 0.38, 0), ...plate);
      paint(place(new THREE.CapsuleGeometry(0.07, 0.54, 3, 8), s * 0.24, -0.44, 0), ...armor);
      paint(place(new THREE.BoxGeometry(0.16, 0.12, 0.28), s * 0.24, -0.78, 0.06), ...dark);
    }
    // Raised arms & forward-pointing (+Z) plasma rifle.
    paint(place(new THREE.CapsuleGeometry(0.06, 0.38, 3, 7), -0.2, 0.26, 0.24, 1.38, 0.24), ...armor);
    paint(place(new THREE.CapsuleGeometry(0.06, 0.36, 3, 7), 0.28, 0.28, 0.22, 1.48, -0.1), ...armor);
    paint(place(new THREE.BoxGeometry(0.1, 0.12, 0.58), 0.18, 0.28, 0.42), ...dark);
    paint(place(new THREE.CylinderGeometry(0.032, 0.038, 0.46, 8), 0.18, 0.28, 0.78, Math.PI / 2), ...plate);
  }

  const merged = mergeGeometries(parts, false);
  for (const g of parts) g.dispose();
  merged.computeVertexNormals();
  return merged;
}

const UP = new THREE.Vector3(0, 1, 0);
