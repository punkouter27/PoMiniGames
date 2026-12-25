// rivals.js — Game mixin: rival personalities. Every CPU marble has a fixed temperament, derived
// from its index alone (marble #37 is the same bully every race, on every map, in every browser):
//
//   steady    rides the pack and never steers (the plurality, so the field still flows as before)
//   cautious  drifts back toward the middle of the channel, away from the walls
//   liner     takes the inside of the next bend, the short way round
//   bully     leans on the marble just ahead of it in the standings
//   wildcard  picks a new line every few seconds, for no reason at all
//
// Each pushes with the SAME lateral force a human gets (input.js _pushMarble), scaled down to
// RIVAL_STEER_SHARE of it, so a personality changes where a marble runs, never how fast it can
// go. Rules only, no randomness at run time beyond the wildcard's seeded line changes. Applied
// on the simulating browser only — an online guest renders the host's stream and never runs it.
// Mixed into Game.prototype by game.js.
import * as THREE from 'three-eco/webgpu';
import { STEER_ACCEL, RIVAL_STEER_SHARE, RIVAL_DEADBAND, RIVAL_GAIN, RIVAL_LOOKAHEAD, TERRAIN_GRIP } from '../tuning.js';
import { ConstraintActionShield } from '../../platform/ai/asyncInferenceAndRl.js';

const _actionShield = new ConstraintActionShield();

// #14/#15 Trained 10 -> 8 -> 1 INT8 quantized terrain-aware rival steering MLP (offline EA via
// scripts/pomarblerace/train-rival-policy.mjs on obstacle-free terrains, initFit=-1.4482 -> bestFit=-0.7422, $0 cloud cost).
const TRAINED_SCALE = 0.01681;
const TRAINED_W1 = new Int8Array([30,71,-57,40,12,31,-51,-1,-47,-9,83,-26,-72,8,-19,18,32,-12,1,9,-25,76,29,39,-43,68,-43,12,49,-21,10,38,-25,-27,-54,-25,56,-59,30,11,-14,45,-26,-18,7,30,-15,-9,-15,-10,113,24,-7,8,-85,-35,17,-2,3,-1,-41,30,-4,-5,13,33,-44,-18,-75,-64,-71,-57,39,30,-80,21,24,-9,-14,-3]);
const TRAINED_B1 = new Float32Array([0.376,0.835,-0.772,-0.999,-0.419,0.141,-0.134,0.19]);
const TRAINED_W2 = new Int8Array([-55,-50,15,-10,-46,-109,3,120]);
const TRAINED_B2 = new Float32Array([0.817]);

const _obs = new Float32Array(10);
/** Fast synchronous INT8 forward pass (zero allocation, <0.15ms/frame for 100 marbles). */
export function runQuantizedRivalMlp(obs) {
  let out = TRAINED_B2[0];
  for (let h = 0; h < 8; h++) {
    let sum = TRAINED_B1[h];
    const row = h * 10;
    for (let i = 0; i < 10; i++) sum += TRAINED_W1[row + i] * TRAINED_SCALE * obs[i];
    if (sum > 0) out += TRAINED_W2[h] * TRAINED_SCALE * sum;
  }
  return Math.tanh(out);
}

/** Personality names, with each one's share of the pack (they sum to 1). */
export const PERSONALITIES = [
  ['steady', 0.4], ['cautious', 0.2], ['liner', 0.15], ['bully', 0.15], ['wildcard', 0.1],
];

// Stable 32-bit hash of an integer (lowbias32), so a marble's temperament is a pure function of
// its index.
function hash(n) {
  let x = (n + 0x9e3779b9) >>> 0;
  x ^= x >>> 16; x = Math.imul(x, 0x7feb352d);
  x ^= x >>> 15; x = Math.imul(x, 0x846ca68b);
  x ^= x >>> 16;
  return x >>> 0;
}

/** The personality of marble `index` (a pure function of the index). */
export function personalityOf(index) {
  const u = hash(index) / 4294967296;
  let acc = 0;
  for (const [name, share] of PERSONALITIES) {
    acc += share;
    if (u < acc) return name;
  }
  return 'steady';
}

const _c = new THREE.Vector3();
const _r = new THREE.Vector3();
const _d = new THREE.Vector3();
const _d2 = new THREE.Vector3();
const _u = new THREE.Vector3();

export class RivalsMixin {
  // Signed position across the channel, -1 at the left wall, +1 at the right, measured along the
  // same right vector the steering pushes along, so "steer toward target" is always the right sign.
  _rivalLateral(m) {
    const t = this.track;
    t.centerAt(m.s, _c);
    t.rightAt(m.s, _r);
    const p = m.body.position;
    const off = (p.x - _c.x) * _r.x + (p.y - _c.y) * _r.y + (p.z - _c.z) * _r.z;
    return off / Math.max(1, t.halfWidthAt(m.s));
  }

  // Where this marble wants to be across the channel, -1..1, or null for "leave it be".
  _rivalTarget(m, ahead) {
    switch (m.personality) {
      case 'cautious':
        return 0;
      case 'liner': {
        // The bend ahead turns toward whichever side its far tangent leans to; the inside is there.
        const t = this.track;
        t.dirAt(m.s, _d);
        t.dirAt(m.s + RIVAL_LOOKAHEAD, _d2);
        t.rightAt(m.s, _r);
        const turn = _d2.x * _r.x + _d2.y * _r.y + _d2.z * _r.z;   // > 0: bends right
        if (Math.abs(turn) < 0.05) return null;                     // straight: no inside to take
        return turn > 0 ? 0.6 : -0.6;
      }
      case 'bully':
        // Lean on the marble just ahead, if it is close enough to reach.
        if (!ahead || ahead.finished || ahead.eliminated || ahead.s - m.s > 10) return null;
        return this._rivalLateral(ahead);
      case 'wildcard': {
        // A new line every 2-4 s of race clock, from the marble's own hash: repeatable per race.
        const slot = Math.floor(this.raceClock / (2 + (hash(m.index) % 3)));
        return ((hash(m.index * 7919 + slot) / 4294967296) * 1.4) - 0.7;
      }
      default:
        return null;
    }
  }

  // Applied once per frame while racing, before the step (alongside _applySteer).
  _steerRivals(sdt) {
    if (this.phase !== 'racing' || this.isGuest || !this.marbleSet) return;
    const order = this.marbleSet.leaderboard();
    const cap = STEER_ACCEL * RIVAL_STEER_SHARE;
    for (let k = 0; k < order.length; k++) {
      const m = order[k];
      // Humans steer themselves: the player (outside the demo) and an online guest.
      if (!this.demo && m.index === this.chosen) continue;
      if (this.online && m.index === this.guestIndex) continue;
      if (m.finished || m.eliminated) continue;
      m.personality ||= personalityOf(m.index);
      if (m.personality === 'steady') continue;
      // On a side lane the main line's frame says nothing useful; in the air, a push is a no-op
      // a human could not make either.
      if (!m.proj || m.proj.lane >= 0 || !this._touch.has(m.body)) continue;
      const lat = this._rivalLateral(m);
      // #14 Build 10-feature observation for local quantized INT8 hazard-aware rival policy.
      const t = this.track;
      t.dirAt(m.s, _d);
      t.dirAt(m.s + RIVAL_LOOKAHEAD, _d2);
      t.rightAt(m.s, _r);
      const curve = Math.max(-1, Math.min(1, (_d2.x * _r.x + _d2.y * _r.y + _d2.z * _r.z) * 3.0));
      const v = m.body.velocity;
      const vxNorm = Math.max(-1, Math.min(1, (v.x * _r.x + v.y * _r.y + v.z * _r.z) / 30));
      const haz = t.puddles?.find((pd) => pd.s0 > m.s && pd.s0 - m.s < 45);
      const surf = t.terrainAt ? t.terrainAt(m.s + 18) : t.surfaceAt?.(m.s + 18);
      const ahead = k > 0 ? order[k - 1] : null;
      const aheadLat = ahead && !ahead.finished && !ahead.eliminated && ahead.s - m.s < 18 ? this._rivalLateral(ahead) : lat;
      _obs[0] = lat;
      _obs[1] = vxNorm;
      _obs[2] = curve;
      _obs[3] = haz ? Math.min(1, (haz.s0 - m.s) / 45) : 1;
      _obs[4] = haz ? Math.max(-1, Math.min(1, -haz.lat)) : 0;
      _obs[5] = haz ? 1 : 0;
      _obs[6] = 0;
      _obs[7] = surf === 'mud' || surf === 'sand' ? 1 : surf === 'ice' ? 0.5 : 0;
      _obs[8] = aheadLat;
      _obs[9] = (m.body.mass || 1) - 1;
      const nnSteer = runQuantizedRivalMlp(_obs);

      const target = this._rivalTarget(m, ahead);
      const ruleSteer = target === null ? 0 : (() => {
        const err = target - lat;
        return Math.abs(err) < RIVAL_DEADBAND ? 0 : Math.max(-1, Math.min(1, err * RIVAL_GAIN));
      })();

      // #17 Slipstream drafting on straights & clean pass pull-out when closing on the marble ahead.
      let draftBias = 0;
      if (ahead && !ahead.finished && !ahead.eliminated && Math.abs(curve) < 0.14) {
        const gapS = ahead.s - m.s;
        if (gapS > 6 && gapS < 18) {
          const wakeStrength = this._slipstream?.sample?.(m.s, lat) || 0;
          const pull = wakeStrength > 0.1 ? 0.22 : 0.34;
          draftBias = Math.max(-0.45, Math.min(0.45, (aheadLat - lat) * pull));
        } else if (gapS > 0.5 && gapS <= 6 && m.personality !== 'bully' && Math.abs(aheadLat - lat) < 0.26) {
          // Swing toward the clearer side to complete the overtake.
          const passSide = aheadLat >= 0 ? -1 : 1;
          draftBias = passSide * 0.42;
        }
      }

      // #17 Side-by-side neighbor spacing repulsion to reduce unnecessary scraping.
      let avoidBias = 0;
      if (m.personality !== 'bully') {
        for (let dj = -2; dj <= 2; dj++) {
          if (dj === 0) continue;
          const other = order[k + dj];
          if (!other || other.finished || other.eliminated) continue;
          if (Math.abs(other.s - m.s) >= 5) continue;
          const dLat = lat - this._rivalLateral(other);
          const absD = Math.abs(dLat);
          if (absD < 0.22) {
            const pushSign = absD > 0.005 ? (dLat > 0 ? 1 : -1) : (m.index < other.index ? -1 : 1);
            avoidBias += pushSign * (0.22 - absD) * 2.1;
          }
        }
        avoidBias = Math.max(-0.55, Math.min(0.55, avoidBias));
      }

      const combined = (target === null ? nnSteer * 0.45 : ruleSteer * 0.65 + nnSteer * 0.35) + draftBias + avoidBias;
      const shielded = _actionShield.project({ steer: combined, throttle: 1 }, { maxSteer: 1 });
      const rawDir = shielded.steer;

      // #16 Exponential low-pass steering inertia eliminates high-frequency jitter on lumpy trimesh.
      const prevSteer = m._steerNow || 0;
      const smoothK = Math.min(1, sdt * 10);
      m._steerNow = prevSteer + (rawDir - prevSteer) * smoothK;
      const dir = m._steerNow;
      if (Math.abs(dir) < 0.04) continue;
      const rb = _r;
      const curSurf = m._inPuddle ? 'water' : (t.terrainAt ? t.terrainAt(m.s) : 'asphalt');
      const grip = TERRAIN_GRIP[curSurf] ?? 1.0;
      const dv = (cap * grip / m.body.mass) * dir * sdt;
      const dvx = rb.x * dv, dvy = rb.y * dv, dvz = rb.z * dv;
      m.body.velocity.x += dvx;
      m.body.velocity.y += dvy;
      m.body.velocity.z += dvz;
      if (m.body.angularVelocity && t.upAt && grip > 0.15) {
        const up = t.upAt(m.s, _u);
        const scale = (grip * 0.55) / Math.max(0.2, m.radius || 1);
        m.body.angularVelocity.x += (up.y * dvz - up.z * dvy) * scale;
        m.body.angularVelocity.y += (up.z * dvx - up.x * dvz) * scale;
        m.body.angularVelocity.z += (up.x * dvy - up.y * dvx) * scale;
      }
    }
  }
}
