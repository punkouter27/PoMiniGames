// training.js — the training room.
//
// 1-player only: the page's 🥋 Training button re-inits the engine with
// options.training. BOB (you) against a dummy wearing the current rung's
// president — same body, same size, same reach as the fight you are about to
// take — with no clock, no KO and no ladder consequence.
//
// Nothing here changes combat. The room only (a) hands fighter 2 to a dummy that
// stands still, (b) refuses the KO and tops health back up once a combo is over,
// and (c) prints what just happened in the numbers the player cannot otherwise see.

import { ATTACKS, MAX_HP } from './constants.js';

/** Health comes back this long after the last hit on a fighter: "the combo is over". */
const REFILL_AFTER_SECS = 1.0;

const IDLE_INTENT = Object.freeze({
  move: 0, side: 0, punch: false, kick: false,
  punchHeld: false, kickHeld: false, block: false, super: false,
});

/**
 * The dummy: does nothing. Free hits, to learn ranges. Same intent contract as ai.js.
 * A fresh instance per spawn, not a shared object: personalityEffects.js writes
 * `__freezeUntil` onto whatever controller a fighter has.
 */
class DummyController {
  isHuman = false;
  mode = 'idle';
  _t = 0;
  _next = 1.2;
  update(ctx) {
    const dt = 1 / 60;
    this._t += dt;
    if (this.mode === 'guard') {
      return { ...IDLE_INTENT, block: true };
    }
    if (this.mode === 'jab' && ctx?.distance !== undefined && ctx.distance < 1.8 && this._t >= this._next) {
      this._next = this._t + 1.1;
      return { ...IDLE_INTENT, punch: true, punchHeld: false };
    }
    if (this.mode === 'kick' && ctx?.distance !== undefined && ctx.distance < 2.1 && this._t >= this._next) {
      this._next = this._t + 1.8;
      return { ...IDLE_INTENT, kick: true, kickHeld: false };
    }
    return IDLE_INTENT;
  }
  dispose() {}
}

const frames = (secs) => Math.round(secs * 60);

class TrainingMethods {
  _makeTraining() {
    return {
      lastHitOn: new Map(),   // fighter → sim time of the last hit it took
      note: { hit: '', combo: '' },
    };
  }

  /** Controller for a fighter slot while the room is open, or null for the default. */
  _trainingController(index) {
    return this.training && index === 2 ? new DummyController() : null;
  }

  _initTraining() {
    if (!this.training || this._trainHud) return;
    const hud = document.createElement('div');
    hud.className = 'pb-train';
    // No aria-live: this readout rewrites on every landed hit.
    hud.innerHTML = `
      <div class="pb-train__title">TRAINING</div>
      <div class="pb-train__row pb-train__hit"></div>
      <div class="pb-train__row pb-train__combo"></div>
      <div class="pb-train__framebar" aria-hidden="true">
        <span class="pb-fb-seg pb-fb-start"></span>
        <span class="pb-fb-seg pb-fb-active"></span>
        <span class="pb-fb-seg pb-fb-rec"></span>
      </div>
      <div class="pb-train__tape" aria-label="Recent inputs"></div>
      <div class="pb-train__frames"></div>`;
    this.container.appendChild(hud);
    this._trainHud = hud;
    this.training.tape = [];
    this.training.lastAtk = 'punch';
    this._renderFrameBar('punch');
    this._renderTrainingHud();
  }

  _renderFrameBar(attackName) {
    const hud = this._trainHud;
    if (!hud) return;
    const A = ATTACKS[attackName] || ATTACKS.punch;
    const total = A.windup + A.active + A.recover;
    const s = hud.querySelector('.pb-fb-start');
    const a = hud.querySelector('.pb-fb-active');
    const r = hud.querySelector('.pb-fb-rec');
    if (s) s.style.transform = `scaleX(${(A.windup / total).toFixed(3)})`;
    if (a) a.style.transform = `scaleX(${(A.active / total).toFixed(3)})`;
    if (r) r.style.transform = `scaleX(${(A.recover / total).toFixed(3)})`;
    const label = hud.querySelector('.pb-train__frames');
    if (label) {
      const P = ATTACKS.punch, K = ATTACKS.kick;
      label.textContent =
        `Frames (start / active / rec) · Punch ${frames(P.windup)}/${frames(P.active)}/${frames(P.recover)}`
        + ` · Kick ${frames(K.windup)}/${frames(K.active)}/${frames(K.recover)}`;
    }
  }

  _pushTrainingTape(icon) {
    const tr = this.training;
    if (!tr || !this._trainHud) return;
    tr.tape = tr.tape || [];
    tr.tape.push(icon);
    if (tr.tape.length > 8) tr.tape.shift();
    const el = this._trainHud.querySelector('.pb-train__tape');
    if (el) el.textContent = tr.tape.join(' ');
  }

  _renderTrainingHud() {
    const tr = this.training;
    const hud = this._trainHud;
    if (!hud) return;
    hud.hidden = !tr;
    if (!tr) return;
    hud.querySelector('.pb-train__hit').textContent = tr.note.hit || 'Land a hit to see its numbers.';
    hud.querySelector('.pb-train__combo').textContent = tr.note.combo;
  }

  /** Per sim tick while fighting: refill once a combo is over. */
  _tickTraining() {
    const tr = this.training;
    if (!tr || !this.fighters) return;
    for (const f of this.fighters) {
      if (f.state === 'ko') continue;
      const last = tr.lastHitOn.get(f) ?? -99;
      const player = this.combat.getPlayer(f.playerId);
      if (player && this.t - last > REFILL_AFTER_SECS && player.health < MAX_HP) {
        player.health = MAX_HP;
        player.alive = true;
        f.regionDmg.head = f.regionDmg.torso = f.regionDmg.arms = f.regionDmg.legs = 0;
        this._applyDamageWear(f);
        this.hudDirty = true;
      }
    }
  }

  /** Called just before a landed hit applies its damage: the room never lets it kill. */
  _trainingCushion(defender, dmg) {
    const player = this.combat.getPlayer(defender.playerId);
    if (player && player.health - dmg <= 0) player.health = MAX_HP;
  }

  _onTrainingHit(attacker, defender, dmg, region, chargeMul, attack) {
    const tr = this.training;
    tr.lastHitOn.set(defender, this.t);
    const charge = Math.round(((chargeMul - 1) / 3) * 100);
    tr.note.hit = `${attack.name} ${Math.round(dmg)} dmg · ${region}`
      + (charge > 0 ? ` · charge ${charge}%` : ' · tap');
    const run = attacker.comboN;
    if (run >= 2) {
      tr._comboDmg = (tr._comboAttacker === attacker ? tr._comboDmg : 0) + dmg;
      tr._comboAttacker = attacker;
      tr.note.combo = `Combo ${run} hits · ${Math.round(tr._comboDmg)} damage`;
    } else {
      tr._comboDmg = dmg;
      tr._comboAttacker = attacker;
    }
    this._renderFrameBar(attack.name);
    this._pushTrainingTape(attack.name === 'kick' ? '🦵' : attack.name === 'grab' ? '🤼' : '👊');
    this._renderTrainingHud();
  }

  /** Switch the training dummy between 'idle', 'guard', 'jab', and 'kick'. */
  setTrainingDummy(mode) {
    if (!this.training) return;
    this.training.dummyMode = mode || 'idle';
    const d = this.fighters?.[1]?.controller;
    if (d && 'mode' in d) { d.mode = this.training.dummyMode; d._next = d._t + 0.6; }
  }

  /** Page: put both fighters back on their marks, fresh. */
  resetTraining() {
    if (!this.training || !this.fighters) return;
    for (const f of this.fighters) {
      if (f.state === 'ko') continue;
      f.rig.root.position.set(f.side === 'left' ? -1.6 : 1.6, 0, 0);
      f.vel.set(0, 0, 0);
      f.knockback.set(0, 0, 0);
      f.spinVel = 0;
      f.spinYaw = 0;
      this.training.lastHitOn.set(f, -99);
    }
    this._snapCameraToFraming();
  }

  _disposeTraining() {
    if (this._trainHud) { this._trainHud.remove(); this._trainHud = null; }
  }
}

export const Training = TrainingMethods.prototype;
