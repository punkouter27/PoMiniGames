// aim.js — spitter aim prediction: a tiny MLP over the player's recent velocity.
//
// Pure module (no three, no DOM) so scripts/povoxelstrike/train-aim.mjs imports the very same
// feature layout and forward pass it trains. The weights live in aimWeights.js, written by
// that script from synthetic player-motion traces that mimic the game's movement.
//
//   input  31 = 10 velocity samples (vx, vy, vz)/VNORM, oldest first, then flight time/TF_NORM
//   hidden 16 (tanh)
//   output  3 = where the player will have moved over the flight time (dx, dy, dz)/OUT_NORM
//
// Falls back to a plain linear lead whenever the history is short or the weights are unusable.

import { AIM_WEIGHTS } from './aimWeights.js';
import { BallisticInterceptPredictor } from '../platform/ai/searchAndPrediction.js';
import { TacticalInfluenceGrid } from '../platform/ai/spatialEvaluation.js';

export const voxelInterceptPredictor = new BallisticInterceptPredictor();
export const voxelInfluenceGrid = new TacticalInfluenceGrid(24, 24, 4.0);

export const AIM_HIST = 10;          // velocity samples fed to the net
export const AIM_SAMPLE_DT = 0.05;   // seconds between samples (20 Hz)
export const AIM_IN = AIM_HIST * 3 + 1;
export const AIM_HIDDEN = 16;
export const AIM_OUT = 3;
export const VNORM = 16;             // RUN_SPEED in game.js
export const TF_NORM = 2;
export const OUT_NORM = 20;
export const AIM_WEIGHT_COUNT = AIM_HIDDEN * AIM_IN + AIM_HIDDEN + AIM_OUT * AIM_HIDDEN + AIM_OUT;

/** Forward pass: feat (AIM_IN) -> out (AIM_OUT), normalized units. */
export function forward(w, feat, out, hid = new Float32Array(AIM_HIDDEN)) {
  let o = 0;
  for (let h = 0; h < AIM_HIDDEN; h++) {
    let s = 0;
    for (let i = 0; i < AIM_IN; i++) s += w[o + i] * feat[i];
    o += AIM_IN;
    hid[h] = Math.tanh(s + w[AIM_HIDDEN * AIM_IN + h]);
  }
  const w2 = AIM_HIDDEN * AIM_IN + AIM_HIDDEN;
  for (let k = 0; k < AIM_OUT; k++) {
    let s = w[w2 + AIM_OUT * AIM_HIDDEN + k];
    for (let h = 0; h < AIM_HIDDEN; h++) s += w[w2 + k * AIM_HIDDEN + h] * hid[h];
    out[k] = s;
  }
  return out;
}

/** Build the feature vector from the ring (vx/vy/vz arrays, oldest first) and flight time. */
export function featurize(vx, vy, vz, tf, feat = new Float32Array(AIM_IN)) {
  for (let i = 0; i < AIM_HIST; i++) {
    feat[i * 3] = vx[i] / VNORM; feat[i * 3 + 1] = vy[i] / VNORM; feat[i * 3 + 2] = vz[i] / VNORM;
  }
  feat[AIM_IN - 1] = tf / TF_NORM;
  return feat;
}

const weightsOk = AIM_WEIGHTS.length === AIM_WEIGHT_COUNT && AIM_WEIGHTS.every(Number.isFinite);

export class AimPredictor {
  constructor(weights = weightsOk ? AIM_WEIGHTS : null) {
    this.w = weights;
    this.vx = new Float32Array(AIM_HIST); this.vy = new Float32Array(AIM_HIST); this.vz = new Float32Array(AIM_HIST);
    this.count = 0;
    this.acc = 0;
    this.last = null; // {x,y,z} at the last sample
    this._feat = new Float32Array(AIM_IN);
    this._out = new Float32Array(AIM_OUT);
    this._hid = new Float32Array(AIM_HIDDEN);
    this.usedNet = false;
  }

  /** Feed the player's position each sim frame; samples are cut at AIM_SAMPLE_DT. */
  push(dt, x, y, z) {
    if (!this.last) { this.last = { x, y, z }; return; }
    this.acc += dt;
    if (this.acc < AIM_SAMPLE_DT) return;
    let vx = (x - this.last.x) / this.acc, vy = (y - this.last.y) / this.acc, vz = (z - this.last.z) / this.acc;
    this.last.x = x; this.last.y = y; this.last.z = z; this.acc = 0;
    // A teleport (respawn, revive) is not motion: clamp so one sample cannot poison the lead.
    const sp = Math.hypot(vx, vz);
    if (sp > VNORM * 1.6) { vx *= VNORM * 1.6 / sp; vz *= VNORM * 1.6 / sp; }
    vy = Math.max(-25, Math.min(25, vy));
    this.vx.copyWithin(0, 1); this.vy.copyWithin(0, 1); this.vz.copyWithin(0, 1);
    this.vx[AIM_HIST - 1] = vx; this.vy[AIM_HIST - 1] = vy; this.vz[AIM_HIST - 1] = vz;
    this.count = Math.min(AIM_HIST, this.count + 1);
  }

  /** Expected displacement over `tf` seconds, written into out {x,y,z}. Always clamped. */
  predict(tf, out) {
    const n = AIM_HIST;
    let dx, dy = 0, dz;
    this.usedNet = false;
    if (this.w && this.count >= AIM_HIST) {
      featurize(this.vx, this.vy, this.vz, tf, this._feat);
      forward(this.w, this._feat, this._out, this._hid);
      dx = this._out[0] * OUT_NORM; dy = this._out[1] * OUT_NORM; dz = this._out[2] * OUT_NORM;
      this.usedNet = Number.isFinite(dx + dy + dz);
    }
    if (!this.usedNet) {
      // Linear lead from the last three samples.
      const k = Math.min(3, this.count);
      let ax = 0, az = 0;
      for (let i = n - k; i < n && k > 0; i++) { ax += this.vx[i]; az += this.vz[i]; }
      dx = k ? ax / k * tf : 0; dz = k ? az / k * tf : 0; dy = 0;
    }
    // Clamp: nobody outruns RUN_SPEED, and vertical lead is small (a jump arc, not a launch).
    const h = Math.hypot(dx, dz), cap = VNORM * tf * 1.05;
    if (h > cap) { dx *= cap / h; dz *= cap / h; }
    out.x = dx; out.y = Math.max(-2, Math.min(3, dy)); out.z = dz;
    return out;
  }
}
