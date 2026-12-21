// fighterTick.js — one fighter's turn in the sim: what the AI is told about the
// fight (_aiContext), the per-fighter state machine (_tickFighter: movement,
// energy, idle / charge / block / swing / hitstun / down / getup), and the two
// transitions into a strike (_enterCharge, _enterAttack), the grab's start (_enterGrab; its
// landing is hitResolution.js _tryGrab) and the taunt (_canTaunt, _enterTaunt, _finishTaunt).
//
// Mixed into BrawlGame's prototype like the other subsystems (see mixin.js), so
// `this` is the live game. The rules it applies are pure and live beside it:
// energy.js (the bar), knockdown.js (the canvas), combat.js (region damage and
// which hand throws). game.js keeps the match loop that calls into here.

import * as THREE from 'three-eco/webgpu';
import { RING_HALF, twangRope } from './arena.js';
import { AiController } from './ai.js';
import { regionEffect, pickPunchArm } from './combat.js';
import { PERSONALITIES } from './personalities.js';
import { MAX_HP, ATTACKS, TIME_LIMIT, HITSTUN, GRAB, TAUNT } from './constants.js';
import { tickEnergy, drainCharge, paySwing, canAttack, chargeMultiplier } from './energy.js';
import {
  KNOCKDOWN, COUNT, decayDaze, shouldRise, getUpChoice, isFloored,
  planDramaticCount, createGetUpStruggle, stepGetUpEffort, groggyDuration,
} from './knockdown.js';

// Scratch vectors reused on every 60 Hz _tickFighter call.
const _ftDesired = new THREE.Vector3();
const _ftToward = new THREE.Vector3();
const _ftLunge = new THREE.Vector3();

// Lateral orbit speed for the circle keys, in the same units as the 2.4 / 1.9
// forward / backward walk. Slightly under the advance so that closing distance
// is still the faster way to cross the ring and circling reads as positioning
// rather than a second, better run.
const CIRCLE_SPEED = 2.0;

// A rise with nothing held: the referee's count stands a CPU fighter up on a plain get-up.
const CALM_RISE = Object.freeze({ move: 0, side: 0, punch: false, kick: false, block: false });

// The share of punches thrown at the head rather than the body.
const HEAD_SHOT_CHANCE = 0.5;

class FighterTickMethods {
  _aiContext(f, opp, dt) {
    const dist = f.rig.root.position.distanceTo(opp.rig.root.position);
    const oppAttack = (opp.state === 'punch' || opp.state === 'kick') ? opp.attack : null;
    // A charging opponent reads as windup — the coil is the tell to block.
    const oppInWindup = opp.state === 'charge'
      || (!!oppAttack && opp.stateT < oppAttack.windup);
    const oppInActive = !!oppAttack && opp.stateT >= oppAttack.windup
      && opp.stateT <= oppAttack.windup + oppAttack.active;
    const oppInRecover = !!oppAttack && opp.stateT > oppAttack.windup + oppAttack.active;
    // Seconds until the opponent's live swing stops being able to hurt us, with
    // the per-swing timing muls _tryHit uses (Eisenhower stretches his wind-up).
    const oppSwingLeft = oppAttack
      ? Math.max(0, oppAttack.windup * (opp.swingWindupMul ?? 1)
        + oppAttack.active * (opp.swingActiveMul ?? 1) - opp.stateT)
      : 0;
    // ── Ring sense ────────────────────────────────────────────────────
    // Metres of canvas ahead of us along a direction before the ring clamp.
    // Without it every retreat and every gassed back-off walked the CPU
    // straight into the ropes; with it the AI can tell "give ground" from
    // "slide out sideways". `side` +1 follows _circleAxis (see _tickFighter).
    const pos = f.rig.root.position;
    const room = (dx, dz) => {
      let t = Infinity;
      if (dx > 1e-4) t = Math.min(t, (RING_HALF - pos.x) / dx);
      else if (dx < -1e-4) t = Math.min(t, (-RING_HALF - pos.x) / dx);
      if (dz > 1e-4) t = Math.min(t, (RING_HALF - pos.z) / dz);
      else if (dz < -1e-4) t = Math.min(t, (-RING_HALF - pos.z) / dz);
      return Math.max(0, t === Infinity ? RING_HALF * 2 : t);
    };
    const tx = opp.rig.root.position.x - pos.x;
    const tz = opp.rig.root.position.z - pos.z;
    const tl = Math.hypot(tx, tz) || 1;
    const ux = tx / tl, uz = tz / tl;
    return {
      dt,
      distance: dist,
      // Ring and scoreboard, for the AI's footwork and risk (ai.js). Rooms are
      // metres to the ropes going backward / circling +side / circling −side.
      backRoom: room(-ux, -uz),
      sideRoomPos: room(-uz, ux),
      sideRoomNeg: room(uz, -ux),
      ropeDist: RING_HALF - Math.max(Math.abs(pos.x), Math.abs(pos.z)),
      selfHp: this._hp(f) / MAX_HP,
      opponentHp: this._hp(opp) / MAX_HP,
      clock: this.clock || 0,
      timeLimit: this.training ? Infinity : TIME_LIMIT,
      // Frame data the guard and the punish need: how long the opponent's
      // swing can still hurt, whether they are coiling (and for how long), and
      // how long a blocked or stunned opponent stays unable to answer.
      opponentSwingLeft: oppSwingLeft,
      opponentCharging: opp.state === 'charge',
      opponentChargeT: opp.state === 'charge' ? opp.stateT : 0,
      opponentBlockStun: opp.blockStunT || 0,
      opponentHitstunLeft: opp.state === 'hitstun'
        ? Math.max(0, HITSTUN + (opp.hitstunBonus || 0) - opp.stateT) : 0,
      selfState: f.state,
      // The canvas (knockdown.js). A floored opponent cannot be hit; `opponentRiseIn`
      // is how long until they are standing if they rise as early as they can —
      // the number a strike timed on the get-up is aimed at. `selfDownT` is how
      // long we have been lying there ourselves, for the AI's own get-up timing.
      opponentFloored: isFloored(opp.state),
      opponentRiseIn: opp.state === 'getup' ? Math.max(0, (opp.getupTime || KNOCKDOWN.getup) - opp.stateT)
        : opp.state === 'down' ? Math.max(0, KNOCKDOWN.downMin - opp.stateT) + KNOCKDOWN.getup
        : 0,
      selfDownT: f.state === 'down' ? f.stateT : 0,
      // How full our own coil is (0..1): ai.js lets go at its rung's maxCharge.
      selfCharge: f.state === 'charge' ? f.chargeAmt : 0,
      // The super fires only from idle (the 'idle' case of _tickFighter), so
      // the AI asks only when it will actually go off — a request from the
      // guard was dropped on the floor while ai.js still spent its cooldown.
      canSuper: f.state === 'idle' && !(f.blockStunT > 0)
        && (f.personality?.superMeter || 0) >= 1.0 && !!PERSONALITIES[f.charId]?.onSuper,
      // Sign of (opponent.x − self.x): +1 when the opponent is to our right,
      // −1 when to our left. The keyboard controller uses this to keep the
      // left/right keys screen-relative regardless of which side we're on.
      towardX: Math.sign(opp.rig.root.position.x - f.rig.root.position.x) || 1,
      kickRange: ATTACKS.kick.reach * opp.rig.config.heightScale + 0.3,
      opponentWindup: oppInWindup,
      opponentActive: oppInActive,
      opponentRecover: oppInRecover,
      opponentState: opp.state,
      ownAttacks: ATTACKS,
      // Super meter full? Only the AI reads this; players fire on the key.
      superMeterFull: (f.personality?.superMeter || 0) >= 1.0,
      // Energy gate. The engine enforces this regardless — a
      // gassed fighter's punch/kick intent is simply dropped in _tickFighter —
      // but the AI needs to KNOW, or it spends the whole recovery mashing
      // attack inputs into a closed gate and standing there wide open. Reading
      // it lets the CPU do what a player should do here: put the guard up and
      // earn the bar back.
      selfExhausted: !!f.gassed,
      selfEnergy: f.energy,
      // The same gate read from the other side. A gassed opponent cannot throw
      // anything until the bar recovers, and the guard is the fastest way back
      // up it — so this is the AI's cue to load a full coil (ai.js `punishGas`)
      // and ask the player whether they have learned to block yet.
      opponentExhausted: !!opp.gassed,
      // Grab is removed; leave grabReach undefined so AI never attempts it.
      grabReach: undefined,
      opponentGrabbing: opp.state === 'grab',
      opponentTaunting: opp.state === 'taunt',
      opponentTauntLeft: opp.state === 'taunt' ? Math.max(0, TAUNT.secs - opp.stateT) : 0,
      canTaunt: this._canTaunt(f, opp),
    };
  }

  _tickFighter(f, opp, intent, dt) {
    f.stateT += dt;

    // ── Energy regen ──────────────────────────────────────────────────
    // See energy.js: guarding refills fast, standing refills slowly, swinging refills
    // nothing, and the charge state is exempt because it is actively DRAINING
    // the pool into the strike — regenerating there would refund the wind-up.
    //
    // No hudDirty here on purpose: _pushHud already flushes every 0.25 s, so a
    // continuous change reaches the HUD four times a second without flagging a
    // push on every single frame.
    //
    // Biden's "THE BIG GUY" super is exempt for its lock window: its payload
    // is a *guaranteed* max-power strike, so neither regen nor the gassed
    // bookkeeping may touch the bar before he throws it.
    const bigGuyLocked = !!(f.personality?._bigGuyLockUntil
      && this.t < f.personality._bigGuyLockUntil);
    const effect = regionEffect(f.regionDmg);
    // Bruised ribs breathe slower: torso damage scales every regen (energy.js).
    // Hoover "The Great Engineer": +15% energy regen while guarding.
    const hooverGuardMul = (f.personality?.id === 'hoover' && f.state === 'block')
      ? (PERSONALITIES.hoover?.passive?.guardEnergyMul || 1.15) : 1.0;
    if (tickEnergy(f, dt, { regenMul: effect.regenMul * hooverGuardMul, locked: bigGuyLocked })) {
      this.hudDirty = true;
      if (f.gassed) f.stats.gassed += 1;
    }
    // Daze drains while nobody is hitting you (knockdown.js).
    if (f.daze > 0) f.daze = decayDaze(f.daze, dt);
    // Post-rise "wobbly legs" recovery window after beating a late count (7-9).
    if (f.groggyT > 0) {
      f.groggyT = Math.max(0, f.groggyT - dt);
      f.animator?.setGroggy?.(f.groggyT / Math.max(0.1, f.groggyMax || 1));
    } else if (f.animator?._groggy > 0) {
      f.animator.setGroggy(0);
    }
    // Neutral-corner spacing & hype stamina bonus while the opponent is down for a count.
    if (!this.ffa && !this.training && opp?.state === 'down' && f.state !== 'down' && f.state !== 'ko') {
      const dxN = f.rig.root.position.x - opp.rig.root.position.x;
      const dzN = f.rig.root.position.z - opp.rig.root.position.z;
      const distN = Math.hypot(dxN, dzN) || 1e-4;
      if (distN < 2.35) {
        const push = (2.35 - distN) * Math.min(1, dt * 2.4);
        f.rig.root.position.x += (dxN / distN) * push;
        f.rig.root.position.z += (dzN / distN) * push;
      } else {
        f.energy = Math.min(1, f.energy + dt * 0.08);
      }
    }
    const pos = f.rig.root.position;
    const moveSpeed = intent.move > 0 ? 2.4 : 1.9;
    const moveAccel = f.rig.config.moveAccel * 0.5; // tune base accel

    f.speedAmt = 0;

    // ── Movement with momentum ────────────────────────────────────────
    // Compute a desired world velocity from intent, lerp `vel` toward it,
    // and integrate. Knockback is added directly and decays.
    const desired = _ftDesired.set(0, 0, 0);
    // On the canvas or rising: no steering (a get-up roll is an impulse, see _getUp).
    const incapacitated = f.state === 'ko' || isFloored(f.state);
    // Charging roots the fighter — all the weight is loaded into the coil.
    // So do a grab (it commits to the reach) and a taunt (that is the risk of it).
    const rooted = f.state === 'charge' || f.state === 'grab' || f.state === 'taunt';
    const canSteer = !incapacitated && !rooted;

    // Unit vector toward the opponent. Hoisted out of the move branch below
    // because circling needs it too: an orbit is defined by the line between
    // the fighters, so both axes of movement derive from it.
    _ftToward.subVectors(opp.rig.root.position, pos);
    _ftToward.y = 0;
    if (_ftToward.lengthSq() > 1e-6) _ftToward.normalize();

    // Speed modifiers, hoisted for the same reason — a slowed or dashing
    // fighter should circle slowed or dashing too.
    // Biden "The Big Guy" slow-on-charge: halved moveMul while the slow
    // window is live. Defaults to 1.0 (no slowdown).
    // JFK "PT-109 Survivor" dash speed boost: +30% for 4 s when below 50%.
    // FDR "Four-Term Foundation" startup boost: +10% for first 3 s.
    // Reagan/Bush active mode speedMul.
    const slow = (f.slowMul || 1.0) * (f.groggyT > 0 ? 0.74 : 1.0);
    let passiveMul = 1.0;
    const per = f.personality;
    if (per?.jfkDashUntil && this.t < per.jfkDashUntil) passiveMul *= 1.30;
    if (per?.fdrStartupUntil && this.t < per.fdrStartupUntil
        && PERSONALITIES.fdr?.startupBoost) {
      passiveMul *= PERSONALITIES.fdr.startupBoost.speedMul || 1.10;
    }
    if (per?.activeMode && this.t < per.modeExpiresAt) {
      const trg = PERSONALITIES[per.id]?.onTriggerParams;
      if (trg?.speedMul) passiveMul *= trg.speedMul;
    }

    if (intent.move !== 0 && canSteer) {
      desired.addScaledVector(_ftToward,
        intent.move * moveSpeed * effect.moveMul * slow * passiveMul);
      f.speedAmt = Math.min(1, Math.abs(intent.move));
    }

    // ── Circling (camera depth) ───────────────────────────────────────
    // `intent.side` is a HELD direction along the CAMERA's forward axis
    // (W/↑ = +1, into the screen; S/↓ = −1, out toward the viewer). Because the
    // fighters stand side-on to the camera, walking that axis carries you
    // around your opponent. Screen-relative, deliberately: an axis derived
    // from the fighters' line flips on screen whenever they swap sides.
    // It feeds `desired` (the same lerped velocity `move` uses), not an
    // impulse — a held impulse accumulates against its own decay.
    // The CPU has no screen: it circles on the axis perpendicular to the line
    // between the fighters (_circleAxis). On the camera axis its orbit turned
    // with every director cut, and near-parallel shots made it a lunge or a
    // retreat; its ring sense (_aiContext sideRoom*) is measured on this axis.
    if (intent.side !== 0 && canSteer) {
      const camFwd = f.controller instanceof AiController
        ? this._circleAxis(_ftToward) : this._cameraForward();
      desired.addScaledVector(camFwd,
        intent.side * CIRCLE_SPEED * effect.moveMul * slow * passiveMul);
      f.speedAmt = Math.max(f.speedAmt, Math.min(1, Math.abs(intent.side)));
    }
    // Move slowly even in hitstun/attack windup — the player is "shuffling".
    if (f.state === 'hitstun') desired.multiplyScalar(0.2);
    // FFA personality steering around downed bodies (light/cautious circle; heavyweights bulldoze).
    if (this.ffa && canSteer) this._ffaBodySteer(f, desired);

    // Lerp velocity toward desired — mass-scaled accel; heavier fighters feel weightier.
    const a = moveAccel * (1 / f.rig.config.mass);
    const k = 1 - Math.exp(-dt * a);
    f.vel.lerp(desired, k);

    // Knockback impulse decays.
    f.knockback.multiplyScalar(Math.max(0, 1 - dt * 8));

    // Integrate position.
    pos.x += (f.vel.x + f.knockback.x) * dt;
    pos.z += (f.vel.z + f.knockback.z) * dt;

    // ── Taunt ────────────────────────────────────────────────────────
    // Block tapped twice (input.js) or the CPU showing off (ai.js). Only from a standing
    // fighter with the opponent out of strike range: see _canTaunt.
    if (intent.taunt && this._canTaunt(f, opp)) this._enterTaunt(f);

    // 85 ms input buffer so strikes pressed slightly before recovery/cancel windows still land.
    if (f.controller?.isHuman) {
      if (intent.punch) { f._bufAction = 'punch'; f._bufUntil = this.t + 0.085; }
      else if (intent.kick) { f._bufAction = 'kick'; f._bufUntil = this.t + 0.085; }
      // Contextual HUD tips for human players: Grab when opponent turtles, Daze warning when rattled.
      if (opp && opp.state === 'block' && opp.stateT > 0.55) {
        window.PoHudHint?.showOnce('pobrawl:grab', 'Guard held! Press T or Punch+Kick together to Grab through it.', 4600);
      }
      if (f.daze >= Math.round(KNOCKDOWN.dazeAt * 0.7) && (!f._dazeHintAt || this.t - f._dazeHintAt > 6)) {
        f._dazeHintAt = this.t;
        window.PoHudHint?.show('DAZED — Guard or step back to recover!', 1800, 'warn');
      }
    }
    const bufferedPunch = f._bufAction === 'punch' && this.t <= (f._bufUntil || 0);
    const bufferedKick = f._bufAction === 'kick' && this.t <= (f._bufUntil || 0);

    // ── State machine ────────────────────────────────────────────────
    switch (f.state) {
      case 'idle': {
        // Energy regenerates slowly here and fast in the 'block' case; the
        // wind-up spends it and every release costs a flat toll on top. The
        // regen itself is applied once, above the state machine.
        // A punch needs the striking (right) arm — a fighter that lost it can
        // only kick. Kick input still works with no arms.
        // The energy gate sits ahead of both: a gassed fighter throws nothing.
        const hasEnergy = this._canAttack(f);
        // Both buttons on the same tick: the grab (constants.js GRAB). It needs a hand.
        if (intent.punch && intent.kick && hasEnergy && this._canGrab(f)) {
          f._bufAction = null;
          this._enterGrab(f, intent);
          break;
        }
        const wantsPunch = intent.punch || bufferedPunch;
        const wantsKick = intent.kick || bufferedKick;
        const canPunch = wantsPunch && hasEnergy && this._canPunch(f);
        if (canPunch || (wantsKick && hasEnergy)) {
          f._bufAction = null;
          const name = canPunch ? 'punch' : 'kick';
          this._enterCharge(f, name);
          break;
        }
        // Signature super activation: only from idle so the pose read is clean
        // ("He lines up. He fires."). No-op if the meter isn't full or this
        // fighter has no onSuper config. A HUMAN fighter has no super key and
        // fires the instant the meter fills; the AI keeps its own gate (ai.js:
        // rung-scaled chance plus a cooldown) because that pacing is a
        // DIFFICULTY knob.
        if (intent.super || this._autoSuperReady(f)) this._fireSuper(f);
        if (intent.block) {
          f.state = 'block';
          // Stamp the moment the guard went up — this is what separates a read
          // from a camp when a strike lands on it. See PERFECT_GUARD_WINDOW.
          f.guardAt = this.t;
          f.animator.setBlocking(true);
        }
        break;
      }
      case 'charge': {
        // Winding up: charge accrues while the button is held (capped at
        // CHARGE_TIME; you can hold at max forever). Release throws the
        // attack scaled by the stored charge.
        const held = f.chargeName === 'punch' ? intent.punchHeld : intent.kickHeld;
        // Two fingers never land on the same tick: the other button inside GRAB.chord of
        // the first turns the coil that just started into the grab.
        const other = f.chargeName === 'punch' ? intent.kick : intent.punch;
        if (other && f.stateT <= GRAB.chord && this._canGrab(f)) {
          f.animator.setCharge(null, 0);
          this._enterGrab(f, intent);
          break;
        }
        // Holding POURS the pool into the strike: the bar
        // drains at the same rate the coil loads, so a fighter watching their
        // own energy bar can see exactly what the swing is costing them, and a
        // full-power release is only available to someone who banked a full
        // bar by guarding for it. The drain is clamped to what is actually left,
        // so the coil simply stops growing on an empty bar rather than loading
        // power that was never paid for.
        // Biden's "THE BIG GUY" coil arrives pre-loaded (_enterCharge) and paid
        // for, so it pours nothing more out of the bar.
        drainCharge(f, dt, bigGuyLocked);
        f.animator.setCharge(f.chargeName, f.chargeAmt);
        // The coil in the hand: a pulse train that rises with it (haptics.js).
        this.haptics?.charge(f, f.chargeAmt);
        // Sweet-spot charge cue: bright burst + snap when coil hits peak power (>= 0.92).
        if (f.chargeAmt >= 0.92 && !f.chargeCued) {
          f.chargeCued = true;
          this.audio.whoosh();
          const anchor = f.rig.joints[f.chargeName === 'punch' ? 'fistR' : 'footR'];
          if (anchor) {
            const p = new THREE.Vector3();
            anchor.getWorldPosition(p);
            this._spawnSparks(p, 0xfff3b0, 8, 1.15);
          }
          if (f.controller?.isHuman) this.haptics?.perfectGuard?.(f);
        }
        // Spark motes at the loaded fist/foot once the charge means something.
        f.chargeSparkT -= dt;
        if (f.chargeAmt > 0.25 && f.chargeSparkT <= 0) {
          f.chargeSparkT = 0.16 - 0.08 * f.chargeAmt;
          const anchor = f.rig.joints[f.chargeName === 'punch' ? 'fistR' : 'footR'];
          if (anchor) {
            const p = new THREE.Vector3();
            anchor.getWorldPosition(p);
            this._spawnSparks(p, 0xffd257, 2, 0.4 + 0.5 * f.chargeAmt);
          }
        }
        if (!held) {
          const amt = f.chargeAmt;
          f.animator.setCharge(null, 0);
          this._enterAttack(f, f.chargeName, amt);
        }
        break;
      }
      case 'block': {
        if (!intent.block) {
          f.state = 'idle';
          f.animator.setBlocking(false);
        }
        break;
      }
      case 'punch':
      case 'kick': {
        const a = ATTACKS[f.state];
        const inActive = f.stateT >= a.windup && f.stateT <= a.windup + a.active;
        // Queued for the end of the tick when _tickFighting is collecting
        // (see _pendingHits there), so a same-frame trade is fair to both.
        if (inActive && !f.hasHit) {
          // The free-for-all tests every standing body in reach, the target first.
          for (const def of this._hitCandidates(f, opp)) {
            if (this._pendingHits) this._pendingHits.push([f, def, a]);
            else if (!f.hasHit) this._tryHit(f, def, a);
          }
        }

        // Cancel windows: if the player input another action and we're past the
        // configured stateT threshold for that target, transition immediately.
        // Attack cancels re-enter the charge state so a held follow-up charges too.
        if ((intent.punch || bufferedPunch) && this._canAttack(f) && this._canPunch(f) && f.stateT >= a.cancelInto.punch) {
          f._bufAction = null;
          this._enterCharge(f, 'punch');
        } else if ((intent.kick || bufferedKick) && this._canAttack(f) && f.stateT >= a.cancelInto.kick) {
          f._bufAction = null;
          this._enterCharge(f, 'kick');
        } else if (intent.block && f.stateT >= a.cancelInto.block) {
          f.state = 'block'; f.stateT = 0; f.guardAt = this.t;
          f.animator.setBlocking(true);
        } else if (f.stateT >= a.windup + a.active + a.recover) {
          f.state = 'idle'; f.stateT = 0; f.attack = null;
        }
        break;
      }
      case 'grab': {
        // Reach, hold, recover. The landing is hitResolution.js _tryGrab, queued with this
        // tick's strikes so a swing thrown on the same frame beats it.
        const inActive = f.stateT >= GRAB.windup && f.stateT <= GRAB.windup + GRAB.active;
        if (inActive && !f.hasHit) {
          if (this._pendingHits) this._pendingHits.push([f, opp, GRAB]);
          else this._tryGrab(f, opp);
        }
        // Grabbing air leaves the long recovery; a throw that landed is over sooner.
        if (f.stateT >= GRAB.windup + GRAB.active + (f.grabHit ? GRAB.recover : GRAB.whiff)) {
          f.state = 'idle'; f.stateT = 0;
        }
        break;
      }
      case 'taunt': {
        if (f.stateT >= TAUNT.secs) this._finishTaunt(f, opp);
        break;
      }
      case 'hitstun': {
        // hitstunBonus: a rattled head stuns longer (hitResolution.js _landHit).
        if (f.stateT >= HITSTUN + (f.hitstunBonus || 0)) f.state = 'idle';
        break;
      }
      case 'down': {
        // Online the sim decides when and how a fighter rises (netplay.js follows it).
        if (this.online) break;
        // A real bout: the referee counts every knockdown, and the blow that dropped them
        // decides whether they beat it (knockdown.js COUNT). What is held as they rise
        // still picks how they rise.
        if (!this.training) { this._refCounted(f, opp, intent, dt); break; }
        // The training room keeps the free get-up game: any input after
        // DOWN_MIN starts the rise, and what is held picks how (knockdown.js).
        const wants = intent.move !== 0 || intent.side !== 0
          || intent.punch || intent.kick || intent.block;
        if (shouldRise(f.stateT, wants)) this._getUp(f, opp, intent);
        break;
      }
      case 'getup': {
        if (this.online) break;
        // A strike pressed on the way up is remembered for the moment the feet land.
        if (intent.punch) f.wakeStrike = 'punch';
        else if (intent.kick) f.wakeStrike = 'kick';
        if (f.stateT < f.getupTime) break;
        f.state = 'idle';
        f.stateT = 0;
        f.daze = 0;
        f.dazeImmuneUntil = this.t + KNOCKDOWN.immunity;
        const strike = f.wakeStrike;
        f.wakeStrike = null;
        if (intent.block) {
          // Rising INTO the guard stamps it now, so a strike timed to meet the
          // rise lands inside the perfect-guard window: the answer to a meaty.
          f.state = 'block';
          f.guardAt = this.t;
          f.animator.setBlocking(true);
        } else if (strike && this._canAttack(f) && (strike === 'kick' || this._canPunch(f))) {
          this._enterCharge(f, strike, true);
        }
        break;
      }
    }
  }

  // Start winding an attack up. The fighter is rooted until the button is
  // released (see the 'charge' case in _tickFighter), then _enterAttack
  // throws the strike scaled by the stored charge.
  // `wake` marks a strike pressed on the way up off the canvas (the wake-up KO feat).
  _enterCharge(f, name, wake = false) {
    this.haptics?.chargeEnd(f);
    f.state = 'charge';
    f.stateT = 0;
    f.chargeName = name;
    f.wakeSwing = wake;
    // Coil starts EMPTY and is filled out of the energy bar while the button is
    // held (see the 'charge' case) — except inside Biden's "THE BIG GUY" lock,
    // whose whole payload is a guaranteed full-power strike: resetting it here
    // threw that charge away on the very swing the super armed.
    const bigGuy = f.personality?._bigGuyLockUntil && this.t < f.personality._bigGuyLockUntil;
    f.chargeAmt = bigGuy ? 1 : 0;
    f.chargeCued = false;
    f.chargeSparkT = 0;
    f.animator.setBlocking(false);
    f.animator.setCharge(name, f.chargeAmt);
    this._show('chargeStart', { f, name });
  }

  _enterAttack(f, name, chargeAmt = 0) {
    // A punch needs the striking (right) arm; if it was torn off mid-charge,
    // drop back to idle rather than swinging a missing limb.
    if (name === 'punch' && !this._canPunch(f)) {
      f.state = 'idle';
      f.stateT = 0;
      f.chargeName = null;
      f.animator.setCharge(null, 0);
      return;
    }
    f.state = name;
    f.stateT = 0;
    f.hasHit = false;
    f.attack = ATTACKS[name];
    f.chargeName = null;
    f.chargeMul = chargeMultiplier(chargeAmt);
    // Which hand (combat.js pickPunchArm): taps go left-right-left, a coil is the
    // right. `strike` names the hitbox set and the animation track for the swing.
    // Online the sim picks the hand and prices it (rollbackSim.js); netplay.js hands it in.
    f.strike = name;
    f.armMul = 1;
    if (name === 'punch' && this.online) {
      if (f.netArm === 'L' && !f.armsLost?.has('L')) f.strike = 'punchL';
    } else if (name === 'punch') {
      const pickArm = pickPunchArm({
        armsLost: f.armsLost, chargeAmt,
        lastArm: f.lastPunchArm, sinceLast: this.t - (f.lastPunchT ?? -99),
      });
      if (pickArm) {
        f.strike = pickArm.arm === 'L' ? 'punchL' : 'punch';
        f.armMul = pickArm.dmgMul;
        f.lastPunchArm = pickArm.arm;
        f.lastPunchT = this.t;
      }
    }
    this._show('release', { f, name, chargeAmt });
    // Per-swing timing multipliers (Eisenhower "Operation Overlord": 1.5×
    // windup, 0.5× active; cleared at swing completion). Read by _tryHit
    // for the phase boundary check.
    f.swingWindupMul = 1.0;
    f.swingActiveMul = 1.0;
    if (f.personality?.id === 'eisenhower' && PERSONALITIES.eisenhower?.onSwingP) {
      f.swingWindupMul = PERSONALITIES.eisenhower.onSwingP.overWindupMul || 1.0;
      f.swingActiveMul = PERSONALITIES.eisenhower.onSwingP.overActiveMul || 1.0;
    }
    // Clinton "Sax Solo" super: faster punch/kick windup while active.
    if (f.personality?.id === 'clinton' && f.personality._saxSoloUntil && this.t < f.personality._saxSoloUntil) {
      f.swingWindupMul *= PERSONALITIES.clinton?.onSuper?.saxSoloWindupMul || 0.65;
    }
    // The flat swing toll. The wind-up has already drained
    // whatever charge this strike carries; this is the additional per-swing cost
    // that makes tap-spam unsustainable, since a jab banks almost no charge but
    // still pays the toll. Scaled by the attack's own energyMul — a punch pays
    // half a kick's, which is what makes it the tempo move. Blocking and
    // standing are what refill the bar — see energy.js and the regen
    // in _tickFighter.
    this._paySwing(f, f.attack.energyMul ?? 1);
    // Scorecard: a strike thrown (rounds.js blankStats).
    f.stats.thrown += 1;
    if (name === 'kick') f.stats.kicks += 1;
    if (chargeAmt >= 0.5) f.stats.coils += 1;
    // Head or body: half of all punches go up at the face (animation.js punchHigh), the
    // rest at the chest. Decided on the match RNG, so a replay throws the same punch.
    // Online the server rules on hits, so the picture keeps to the plain punch.
    f.headShot = !this.online && (f.strike === 'punch' || f.strike === 'punchL') && this.rng.random() < HEAD_SHOT_CHANCE;
    f.animator.play(f.headShot ? `${f.strike}High` : f.strike);

    // ── On-swing personality flags (consumed at hit landing) ─────────
    // Trump "THE WALL" haymaker: 18% of swings commit to a heavy right with
    // 1.5× damage and 1.3× knockback. We tag the swing here; the hit handler
    // multiplies base damage by the mul and clears the flag.
    const per = f.personality;
    if (per?.id === 'trump' && PERSONALITIES.trump?.onSwingP
        && !per._haymakerSuppressedThisSwing
        && this.rng.random() < PERSONALITIES.trump.onSwingP.haymakerChance) {
      f._trumpHaymaker = true;
    }
    // Nixon "Tricky Dick": 25% of swings carry a dirty tag — when the hit
    // is blocked, ~40% of the time the block lets the damage slip through.
    // SUPER override: when "I Am Not a Crook" is active, ALL swings in the
    // remaining counter carry the dirty tag (decays per swing via the
    // superDirtySwingsLeft counter).
    const nixonDirtyChance = per?.id === 'nixon'
      ? (per.superDirtySwingsLeft > 0
          ? 1.0
          : PERSONALITIES.nixon.onSwingP.dirtyChance)
      : 0;
    if (per?.id === 'nixon' && PERSONALITIES.nixon?.onSwingP
        && !f._dirtySwing
        && this.rng.random() < nixonDirtyChance) {
      f._dirtySwing = true;
      if (per.superDirtySwingsLeft > 0) {
        per.superDirtySwingsLeft = Math.max(0, per.superDirtySwingsLeft - 1);
      }
    }
    // Bush Sr. "VOODOO ECONOMICS": next 3 swings after a super each carry
    // 1.4× damage on top of whatever else is going on. The flag flips off
    // one swing at a time.
    if (per?.id === 'bushsr' && per.superPumpSwingsLeft > 0) {
      f._bushsrSuperPump = true;
      per.superPumpSwingsLeft = Math.max(0, per.superPumpSwingsLeft - 1);
    }
    // Ford "Ford Stumble": 15% of swings self-stun for 0.6 s — abort the
    // committed swing mid-air and route the fighter to 'idle' briefly.
    if (per?.id === 'ford' && PERSONALITIES.ford?.onSwingP) {
      const cfg = PERSONALITIES.ford.onSwingP;
      if (this.rng.random() < cfg.stumbleChance) {
        per.stumbleUntil = this.t + cfg.stumbleSelfStunSecs;
        f.state = 'idle';
        f.stateT = 0;
        f.attack = null;
        f.animator.play('stumble');
        return;
      }
    }
    // Trail color: cool steel normally, hot gold on a well-charged release, so
    // gold reads as earned bonus power rather than lighting up every tap.
    if (f.trail) f.trail.color.setHex(chargeAmt > 0.65 ? 0xffd257 : 0xcfe0ff);
    this.audio.whoosh();
    if (name === 'kick' || chargeAmt > 0.65) this.audio.effort(f.charId, chargeAmt);
    // Attack lunge: a real step into the strike, scaled by charge. This is
    // where the "reach" lives, since the hitboxes track the actual limb.
    const opp = this._opponentOf(f);
    if (opp) {
      _ftLunge.subVectors(opp.rig.root.position, f.rig.root.position);
      _ftLunge.y = 0;
      if (_ftLunge.lengthSq() > 1e-6) {
        _ftLunge.normalize();
        // FDR "Fireside Chat" reach bonus: his next swing's lunge is scaled
        // by the per-fighter fdrNextSwingReachMul (set during a chat iframe).
        const reachMul = Math.max(1.0, f.personality?.fdrNextSwingReachMul || 1.0);
        if (reachMul > 1.0) f.personality.fdrNextSwingReachMul = 1.0; // consumed
        const lunge = (name === 'kick' ? 2.2 : 1.8) * (1 + 1.4 * chargeAmt) * reachMul;
        f.knockback.addScaledVector(_ftLunge, lunge);
      }
    }
  }

  /** The swing toll (energy.js paySwing), counting the times it runs the bar dry. */
  _paySwing(f, energyMul) {
    const was = f.gassed;
    paySwing(f, energyMul);
    if (f.gassed && !was) f.stats.gassed += 1;
    this.hudDirty = true;
  }

  // ── The grab (constants.js GRAB) ──────────────────────────────────────────

  /** Local modes allow grabbing when the fighter has at least one arm attached. */
  _canGrab(f) {
    if (this.online || !f) return false;
    return !(f.armsLost?.has('L') && f.armsLost?.has('R'));
  }

  /**
   * Reach for the opponent. Away held as it starts is the back throw: they go over the hip
   * and land behind the thrower, toward whatever was at the thrower's own back.
   */
  _enterGrab(f, intent) {
    this.haptics?.chargeEnd(f);
    f.state = 'grab';
    f.stateT = 0;
    f.hasHit = false;
    f.grabHit = false;
    // A human holds away; the CPU says so outright (its `move` passes through the ring check).
    f.grabBack = intent?.grabBack ?? (intent?.move || 0) < 0;
    f.attack = null;
    f.chargeName = null;
    f.chargeAmt = 0;
    f.wakeSwing = false;
    f.animator.setBlocking(false);
    f.animator.setCharge(null, 0);
    f.animator.play('grab');
    this._paySwing(f, GRAB.energyMul);
    f.stats.thrown += 1;
    this.audio.whoosh();
    // A half-step in: the reach is short on purpose, the lunge is not what closes it.
    const opp = this._opponentOf(f);
    if (opp) {
      _ftLunge.subVectors(opp.rig.root.position, f.rig.root.position);
      _ftLunge.y = 0;
      if (_ftLunge.lengthSq() > 1e-6) f.knockback.addScaledVector(_ftLunge.normalize(), 1.4);
    }
  }

  // ── The taunt (constants.js TAUNT) ────────────────────────────────────────

  /**
   * May `f` taunt right now? Standing (idle or guarding), not frozen, off cooldown, and the
   * opponent on their feet but out of strike range: showing off over a floored fighter
   * would be free, and the point is that it is not.
   */
  _canTaunt(f, opp) {
    if (this.online || this.phase !== 'fighting') return false;
    if (f.state !== 'idle' && f.state !== 'block') return false;
    if (f.blockStunT > 0 || this.t < (f.tauntCdUntil ?? -99)) return false;
    if (!opp || opp.state === 'ko' || isFloored(opp.state)) return false;
    const dist = f.rig.root.position.distanceTo(opp.rig.root.position);
    return dist > ATTACKS.kick.reach * opp.rig.config.heightScale + 0.3 + TAUNT.clear;
  }

  /** Start the gesture: TAUNT.secs with no guard, no steps and no swing. */
  _enterTaunt(f) {
    this.haptics?.chargeEnd(f);
    f.state = 'taunt';
    f.stateT = 0;
    f.tauntCdUntil = this.t + TAUNT.cooldown;
    f.attack = null;
    f.animator.setBlocking(false);
    f.animator.setCharge(null, 0);
    f.animator.play(f.entranceKey);
    this.audio.crowdSwell(0.35);
    const tauntSpecies = f.charId === 'lbj' || f.charId === 'trump' || f.charId === 'taft' ? 'elephant'
      : f.charId === 'teddy' || f.charId === 'jackson' || f.charId === 'nixon' ? 'bull' : 'mule';
    const tauntCall = tauntSpecies === 'elephant' ? 'trumpet' : tauntSpecies === 'bull' ? 'snort' : 'bray';
    this.audio.animalCall?.(tauntSpecies, tauntCall, { arousal: 0.72, worldPos: f.rig.root.position });
    this._show('taunt', { f });
  }

  /** The gesture finished untouched: the bar is back, the meter jumps, the hall roars. */
  _finishTaunt(f, opp) {
    f.state = 'idle';
    f.stateT = 0;
    f.stats.taunts += 1;
    f.energy = 1;
    f.gassed = false;
    // _tickSuperMeter zeroes this again for a fighter with no signature move (BOB).
    if (f.personality) {
      f.personality.superMeter = Math.min(1, (f.personality.superMeter || 0) + TAUNT.meter);
    }
    const p = f.rig.root.position;
    this._spawnCallout(new THREE.Vector3(p.x, 1.9, p.z), 'SHOWBOAT!');
    this._commentate('taunt', f, opp);
    this.audio.crowdSwell(0.9);
    this.excited = Math.max(this.excited, 0.9);
    this._pressBurst(4);
    this._show('tauntDone', { f });
    this.hudDirty = true;
  }

  // The CPU's circling axis: the line between the fighters turned 90° (left of
  // `toward`, a unit XZ vector). +1 on `intent.side` follows it.
  _circleAxis(toward) {
    return new THREE.Vector3(-toward.z, 0, toward.x);
  }

  // The camera's forward direction, flattened to the ground plane: the axis the
  // circle keys walk along. +1 on `intent.side` follows this vector (into the
  // screen, away from the viewer); −1 walks back against it, toward the viewer.
  // The fallback covers the first frames before the camera is aimed; a zero
  // vector would drop the input silently.
  _cameraForward() {
    const dir = new THREE.Vector3();
    this.camera.getWorldDirection(dir);
    dir.y = 0;
    return dir.lengthSq() > 1e-6 ? dir.normalize() : new THREE.Vector3(0, 0, -1);
  }

  // Should this fighter's signature super fire on its own this frame? True
  // only for HUMAN-driven fighters with a full meter (there is no super key).
  // AI fighters fire through `intent.super`, keeping ai.js's rung-scaled
  // pacing. `_fireSuper` no-ops without an onSuper config (BOB has none).
  _autoSuperReady(f) {
    return f?.controller?.isHuman === true
      && (f.personality?.superMeter || 0) >= 1.0;
  }

  // Can this fighter still throw a punch? Either hand will do (combat.js
  // pickPunchArm): the left tears off first (see _severArm), which leaves the
  // right; once that is gone too the fighter can only kick.
  _canPunch(f) {
    return !f.armsLost || f.armsLost.size < 2;
  }

  /**
   * The energy gate. False means this fighter may not START a
   * punch or kick — not a weaker one, none at all — because they have gassed
   * themselves out. Blocking and movement are deliberately still allowed: the
   * guard is the way back up the bar, so the punishment is "you must defend
   * now", not "you are a statue".
   *
   * Checked on the three routes a fighter takes into a normal attack: the idle
   * branch and the two mid-swing cancel-into-punch/kick windows.
   *
   * Deliberately NOT checked in _enterAttack. Supers go straight there, and a
   * signature move is a rare earned payoff that should never be swallowed by
   * the stamina economy — Biden's "THE BIG GUY" in particular sets energy to
   * 1.0 and swings on the same frame, before the gassed flag has been
   * recomputed, so a flag check there would eat exactly the strike the super
   * exists to guarantee.
   */
  _canAttack(f) {
    return canAttack(f);
  }

  // ── The canvas ────────────────────────────────────────────────────────────
  // Rules and numbers are knockdown.js; these two apply them to a live fighter.

  /**
   * Put `f` on the canvas. Called by hitResolution.js when a landed, non-lethal
   * hit fills the daze pool. The fighter cannot be hit until they are back up.
   */
  _knockDown(f, attacker, knockDir, blowDmg = NaN, region = 'head') {
    // The free-for-all has no count: down is out (ffaMode.js).
    if (this.ffa) { this._ffaKnockout(f, attacker, knockDir); return; }
    this.haptics?.chargeEnd(f);
    f.roundKnockdowns = (f.roundKnockdowns || 0) + 1;
    f.state = 'down';
    f.stateT = 0;
    f.daze = 0;
    f.downProgress = 0;
    f._stumbledOnce = false;
    f._prevPressEdge = false;
    // Directional & rope-assisted knockdown style (#8).
    const p = f.rig.root.position;
    const nearRopes = Math.abs(p.x) > RING_HALF - 1.05 || Math.abs(p.z) > RING_HALF - 1.05;
    f.downStyle = nearRopes ? 'ropes' : (region === 'torso' ? 'gut' : 'back');
    if (nearRopes) twangRope?.(this.arena, p, 0.9);
    // Fatigue-weighted count & dramatic false-start collapse (#3, #4).
    const fatigueCtx = {
      roundKnockdowns: Math.max(0, f.roundKnockdowns - 1),
      hpRatio: this._hp(f) / MAX_HP,
      headDmg: f.regionDmg?.head || 0,
      legDmg: f.regionDmg?.legs || 0,
    };
    f.refCount = undefined;
    if (f.controller?.isHuman && !this.training) {
      f.downStruggle = createGetUpStruggle(blowDmg, fatigueCtx);
      f.refRiseAt = null;
      f.refStumbleAt = null;
    } else {
      f.downStruggle = null;
      const plan = planDramaticCount(blowDmg, () => this.rng.random(), fatigueCtx);
      f.refRiseAt = plan.riseAt;
      f.refStumbleAt = plan.stumbleAt;
    }
    f.attack = null;
    f.chargeName = null;
    f.chargeAmt = 0;
    f.wakeStrike = null;
    f.blockStunT = 0;
    f.getupTime = KNOCKDOWN.getup + regionEffect(f.regionDmg).getupPenalty;
    f.animator.setCharge(null, 0);
    f.animator.setBlocking(false);
    f.animator.setDown(true, f.downStyle);
    // Carried off their feet: a slide along the blow before the canvas takes them.
    const massRatio = (attacker?.rig.config.mass || 1) / (f.rig.config.mass || 1);
    f.knockback.add(knockDir.clone().multiplyScalar(KNOCKDOWN.slide * massRatio));
    if (attacker) attacker.stats.knockdowns = (attacker.stats.knockdowns || 0) + 1;
    f.controller.notifyKnockdown?.();
    this._spawnCallout(new THREE.Vector3(p.x, 1.5, p.z), 'KNOCKDOWN!');
    this._commentate('knockdown', attacker || f, f);
    this._jumboCaption('DOWN!', 1.4);
    this._showRefCount?.('DOWN', { urgent: f.roundKnockdowns >= 2, subtitle: f.roundKnockdowns >= 2 ? `KNOCKDOWN #${f.roundKnockdowns}` : 'KNOCKDOWN!', struggle: f.downStruggle });
    this._ringRipple(p.x, p.z, 0.8);
    this.audio.impact({ power: 1.6, worldPos: p, kind: 'kick' });
    this.audio.crowdSwell(0.7);
    this.excited = Math.max(this.excited, 0.85);
    this._pressBurst(5);
    this._rumble(f, 1, 0.6, 320);
    this._show('knockdown', { f, attacker });
    this.hudDirty = true;
    // 3-Knockdown TKO rule (#4) in offline bouts.
    if (!this.training && !this.online && !this.ffa && f.roundKnockdowns >= COUNT.tkoKnockdowns) {
      this._tkoWaveOff(f);
    }
  }

  /** Automatic 3-knockdown TKO wave-off with triple bell. */
  _tkoWaveOff(f) {
    this.audio?.tkoWaveOff?.();
    this._showRefCount?.('TKO', { urgent: true, subtitle: '3-KNOCKDOWN RULE!' });
    this._countedOut(f, 'TKO!');
  }

  /** Start to rise, the way the intent asks (knockdown.js getUpChoice). */
  _getUp(f, opp, intent) {
    const choice = getUpChoice(intent);
    const beat = f.refCount || 0;
    const gDur = groggyDuration(beat);
    f.groggyT = gDur;
    f.groggyMax = gDur;
    f.downStruggle = null;
    f.downProgress = 1;
    f.state = 'getup';
    f.stateT = 0;
    f.wakeStrike = choice.strike;
    f.animator.setDown(false);
    if (opp?.state !== 'down') this._hideRefCount?.();
    if (beat >= 7) {
      const p = f.rig.root.position;
      this._spawnCallout(new THREE.Vector3(p.x, 1.6, p.z), 'SHAKEN!');
      this.audio?.crowdSwell?.(0.95);
    }
    if (choice.roll) {
      // Same axes as walking: toward / away along the line between the fighters,
      // sideways on the camera's depth axis for a human and the orbit axis for the CPU.
      const toward = opp.rig.root.position.clone().sub(f.rig.root.position);
      toward.y = 0;
      if (toward.lengthSq() > 1e-6) toward.normalize(); else toward.set(1, 0, 0);
      const sideAxis = f.controller instanceof AiController
        ? this._circleAxis(toward) : this._cameraForward();
      const dir = toward.multiplyScalar(choice.roll.move).add(sideAxis.multiplyScalar(choice.roll.side));
      if (dir.lengthSq() > 1e-6) f.knockback.add(dir.normalize().multiplyScalar(KNOCKDOWN.rollImpulse));
    }
  }

  // ── The referee's count (knockdown.js COUNT) ─────────────────────────────
  // Every offline knockdown outside the training room: a number a second, up to ten.

  /** Count a downed fighter over with interactive human effort, false-start collapses, and double-KD handling. */
  _refCounted(f, opp, intent, dt) {
    if (f.refCount === undefined) { f.refCount = 0; f.refT = 0; f.refNextAt = COUNT.step; }
    const bothDown = this.fighters?.length === 2
      && this.fighters[0].state === 'down' && this.fighters[1].state === 'down';
    const isPrimaryCounter = !bothDown || f === this.fighters[0];

    // Interactive human get-up timing bar (#1).
    if (f.downStruggle) {
      const anyPress = !!(intent?.punch || intent?.kick || intent?.block || intent?.taunt);
      const edge = anyPress && !f._prevPressEdge;
      f._prevPressEdge = anyPress;
      const res = stepGetUpEffort(f.downStruggle, dt, edge);
      f.downProgress = res.effort;
      f.animator?.setDownProgress?.(res.effort, f.downStyle);
      this._updateGetUpMeter?.(f.downStruggle);
      if (res.lastHit === 'slip') {
        f.animator?.triggerCollapse?.();
        this.audio?.impact?.({ power: 0.7, worldPos: f.rig.root.position, kind: 'punch' });
      }
      if (res.ready && (f.refCount || 0) >= 2) {
        this._getUp(f, opp, intent || CALM_RISE);
        f.refCount = undefined;
        return;
      }
    } else {
      // Smooth CPU staged struggle progression (#2).
      const targetRise = f.refRiseAt ?? 10;
      const ratio = Math.min(0.95, (f.refT || 0) / Math.max(1, targetRise * COUNT.step));
      f.downProgress += (ratio - (f.downProgress || 0)) * Math.min(1, dt * 3.5);
      f.animator?.setDownProgress?.(f.downProgress, f.downStyle);
    }

    f.refT += dt;
    if (f.refT < f.refNextAt) return;
    f.refNextAt += COUNT.step;
    f.refCount += 1;

    // Dramatic false-start collapse ("Bambi legs") (#3).
    let sub = bothDown ? 'DOUBLE KNOCKDOWN!' : '';
    if (!f.downStruggle && f.refStumbleAt != null && f.refCount === f.refStumbleAt && !f._stumbledOnce) {
      f._stumbledOnce = true;
      f.downProgress = 0.22;
      f.animator?.triggerCollapse?.();
      this._ringRipple(f.rig.root.position.x, f.rig.root.position.z, 0.55);
      this.audio?.impact?.({ power: 0.9, worldPos: f.rig.root.position, kind: 'kick' });
      this.audio?.crowdGasp?.();
      sub = 'STUMBLED!';
    }

    this._jumboCaption(String(f.refCount), 0.7);
    if (isPrimaryCounter) {
      this.audio?.refCount?.(f.refCount, f.refCount >= 7);
      if (f.controller?.isHuman) {
        this.audio?.heartbeatPulse?.(0.5 + 0.5 * (1 - (f.downStruggle?.effort || 0)));
      }
      this._showRefCount?.(String(f.refCount), {
        urgent: f.refCount >= 7,
        subtitle: sub,
        struggle: f.downStruggle || (opp?.downStruggle ?? null),
      });
    }
    if (!f.downStruggle && f.refRiseAt != null && f.refCount >= f.refRiseAt) {
      this._getUp(f, opp, intent || CALM_RISE);
      f.refCount = undefined;
      return;
    }
    if (f.refCount >= COUNT.max) {
      if (bothDown && (opp?.refCount || 0) >= COUNT.max) {
        this._hideRefCount?.();
        this._endMatch(0, 'DOUBLE KO!');
      } else {
        this._countedOut(f);
      }
    }
  }

  /** Ten and they are out: the same knockout presentation a killing blow gets. */
  _countedOut(f, banner = 'K.O.!') {
    const winner = this.fighters.indexOf(f) === 0 ? 2 : 1;
    f.refCount = 0;
    f.downStruggle = null;
    this._hideRefCount?.();
    f.state = 'ko';
    f.animator.frozen = true;
    f.animator.play(null);
    f.pendingKO = {
      knockDir: new THREE.Vector3(0, 0, -1),
      velocity: f.vel.clone(),
      head: true,
      region: 'head',
      attackName: 'punch',
      hitY: 0.4,
      spin: 0,
    };
    this.winner = winner;
    this.phase = 'ko';
    this._notifyKoPhase?.(true);
    this.audio?.bell?.(1.0);
    this.phaseT = 0;
    this.timeScale = 0.35;
    this.koShot = this.rng.random() < 0.4 ? 'overhead' : 'side';
    this._setCameraMode('ko');
    this.cameraModeT = 0;
    this._caption(banner);
    this._jumboCaption(banner, 2.4);
    this._setBanner(banner);
    this._triggerFlash();
    this.audio?.ko?.();
    this.audio?.crowdSwell?.(1.0);
    this._show('ko', { winner });
    this.hudDirty = true;
  }
}

export const FighterTick = FighterTickMethods.prototype;
