// cinematics.js — the end-of-match sequence and the cinematic camera: KO ragdoll
// hand-off, the slow-mo fall, the celebration, the result report, and
// every camera framing mode. Mixed into BrawlGame's prototype (`this` is the live
// game) — see mixin.js.

import * as THREE from 'three-eco/webgpu';
import { RING_HALF } from './arena.js';
import { setExpression } from './fighters.js';
import { REGIONS } from './combat.js';
import { recordRound, matchVerdict, wouldDecide, firstRoundKo } from './rounds.js';
import { TIME_LIMIT, MAX_HP } from './constants.js';
import { roundFeats } from './feats.js';
import { cornerAdvice } from './corner.js';
import { PERSONALITIES } from './personalities.js';
import { clearSightline, ringPosts } from './sightline.js';

const _koHead = new THREE.Vector3();
// A scorecard's damage map in the order the page draws it.
const takenOf = (st) => ['head', 'torso', 'arms', 'legs'].map((r) => Math.round(st.taken?.[r] || 0));
// The corner posts, padded out to their turnbuckles: what the fight camera steers round.
const POSTS = ringPosts();

// The lens the landscape framing was shot for, and the widest vertical FOV a
// portrait frame may open to before the fish-eye stretch at the edges reads as a bug.
export const BASE_FOV = 55;
const PORTRAIT_FOV_MAX = 78;
// Below this aspect the camera holds the horizontal view it has AT this aspect; 1.25
// keeps both fighters whole on their countdown marks and still fills a phone mid-fight.
const HOLD_ASPECT = 1.25;
// Camera-mode priority. Escalating to a higher priority (normal→super→ko) is
// always allowed; stepping DOWN waits CAMERA_MIN_DWELL so a fast super→normal→super
// loop can't strobe the camera every other frame. The super branch in
// _updateCamera also gates on `_superFighter`, which is cleared when the beat
// finishes, so a delayed step-down still shows the normal view (the camera just
// keeps reporting mode='super' until the dwell elapses).
const CAMERA_PRIORITY = { normal: 0, super: 1, ko: 2 };
const CAMERA_MIN_DWELL = 1.2;
// Side hysteresis for the framing perpendicular (see _updateCamera): the camera keeps its
// side until the perpendicular points this far behind the pair, then cuts across.
const PERP_FLIP_Z = 0.3;

class CinematicsMethods {
  /**
   * Human-driven modes (1P, 2P, online; training is 1P) keep a plain side view: a fixed boom
   * on the audience side that slides and zooms with the pair but never orbits, swings on a
   * hit or circles a super, so each player can always find their fighter. The cinematic
   * framing (director, super orbit) is for CPU-vs-CPU modes. The KO shot still plays — the
   * fight is over by then.
   */
  _sideView() {
    const m = this.options?.mode;
    return m === '1p' || m === '2p' || m === 'online';
  }

  // Single chokepoint for cameraMode writes. Escalations (priority up) and
  // equal-priority re-sets always land; de-escalations (priority down) are
  // deferred by CAMERA_MIN_DWELL so a busy fight can't ping-pong the camera
  // between normal and the cinematic modes. Pass { force: true } for paths
  // that must reset unconditionally — round start, match result, init.
  _setCameraMode(mode, opts = {}) {
    const t = this.t;
    if (opts.force || t === undefined) {
      this.cameraMode = mode;
      this.cameraModeT = 0;
      this._camModeSwitchAt = t || 0;
      return;
    }
    const cur = CAMERA_PRIORITY[this.cameraMode] ?? 0;
    const next = CAMERA_PRIORITY[mode] ?? 0;
    if (next >= cur || t - (this._camModeSwitchAt ?? 0) >= CAMERA_MIN_DWELL) {
      this.cameraMode = mode;
      this.cameraModeT = 0;
      this._camModeSwitchAt = t;
      this.audio?.updateCameraZone?.(this.camera?.position, null, mode, 1 / 60);
    }
  }

  // Deferred KO ragdoll: the KO event only queues pendingKO; the body swap
  // happens here, outside world.step.
  _buildPendingKO() {
    for (const f of this.fighters) {
      if (!f.pendingKO || f.state !== 'ko') continue;
      this._removeFighterPhysics(f);
      // Shape the launch from the killing blow; the final hit's spin carries into the tumble.
      const ko = f.pendingKO;
      const knockDir = ko.knockDir.clone();
      let velocity = ko.velocity;
      let launch = { upMul: 1, flip: 1.2, spin: THREE.MathUtils.clamp((ko.spin || 0) * 0.8, -4, 4) };
      // Punch KOs: ~22% crumple in place; ~23% slump forward against the winner's collider.
      const punchRoll = ko.attackName === 'punch' ? this.rng.random() : 1;
      if (punchRoll < 0.22) {
        launch = { upMul: 0.35, flip: 0.5, spin: launch.spin * 0.4, knockMul: 0.06, velMul: 0.1 };
        velocity = { x: 0, z: 0 };
      } else if (punchRoll < 0.45) {
        knockDir.negate(); // fall INTO the attacker
        launch = { upMul: 0.45, flip: -2.2, spin: launch.spin * 0.5, knockMul: 0.35, velMul: 0.1 };
        velocity = { x: 0, z: 0 };
      } else if (ko.region === REGIONS.HEAD && ko.attackName === 'punch' && (ko.hitY ?? 0) > 1.45) {
        launch = { ...launch, upMul: 1.9, flip: -5 };          // uppercut loft + backflip
      } else if (ko.region === REGIONS.LEGS) {
        launch = { ...launch, upMul: 1.35, flip: 6.5 };        // swept — forward flip
      } else if (ko.region === REGIONS.TORSO && ko.attackName === 'kick') {
        launch = { ...launch, upMul: 0.85, flip: 2.5 };        // driven flat and fast
      }
      f.koRagdoll.activate(knockDir, {
        velocity,
        rng: this.rng,
        launch,
      });
      f.pendingKO = null;
    }
  }

  _tickKoFall(dt) {
    for (const f of this.fighters) {
      // A free-for-all body that settled has left the solver and keeps its pose (ffaMode.js).
      if (f.state !== 'ko' || f.ffaRetired) continue;
      if (f.koRagdoll && f.koRagdoll.active) {
        f.koRagdoll.drive();
        continue;
      }
      // No ragdoll: rigid root tilt.
      const root = f.rig.root;
      root.rotation.x = THREE.MathUtils.lerp(root.rotation.x, -1.35, Math.min(1, dt * 5));
      root.position.y = THREE.MathUtils.lerp(root.position.y, 0.15, Math.min(1, dt * 5));
    }
  }

  _endMatch(winner, bannerText) {
    this.winner = winner;
    this.phase = 'result';
    this._notifyKoPhase?.(false);
    this.audio?.bell?.(1.0);
    this.phaseT = 0;
    const wf = winner ? this.fighters[winner - 1] : null;
    if (wf) { setExpression(wf.rig, 'grin'); wf.expressionT = 0; }
    this._startCelebration(wf && this.rng.random() < 0.55 ? wf : null);
    this._setBanner(bannerText);
    if (this._roundOver(winner)) return;
    this._reportResult();
  }

  // The KO fall (and the instant replay, replay.js) is over: on to the result.
  _koResult() {
    this.timeScale = 1;
    this.phase = 'result';
    this._notifyKoPhase?.(false);
    this.phaseT = 0;
    this._startCelebration(this.pendingCelebration);
    if (this._roundOver(this.winner)) return;
    this._reportResult();
  }

  // ── Three rounds (rounds.js) ──────────────────────────────────────────────
  // The 1P ladder and 2P local fight three rounds (a KO ends it early). Everything the page hears is
  // still one OnMatchEnd per MATCH: a round that leaves it open stays inside the
  // engine — the banner names the round's winner, the pips fill, and after a beat
  // the next round respawns both fighters fresh.

  /** Does this mode fight three rounds? */
  _roundsMode() {
    const m = this.options?.mode;
    return (m === '1p' && !this.training) || m === '2p';
  }

  /** Would a round won by `winner` end the match? Always true outside the three-round modes. */
  _roundDecides(winner) {
    return !this.match || wouldDecide(this.match, winner, this.fighters?.some((f) => f.state === 'ko'));
  }

  /**
   * A round just ended with `winner` (1, 2, or 0 for a bell too close to call).
   * Returns true when the match goes on — the caller must NOT report a result —
   * and false when this was the last round (or the mode has no rounds), having
   * set `this.winner` to the MATCH winner.
   */
  _roundOver(winner) {
    // Before anything respawns: the feats are read off this round's scorecards.
    this._collectFeats(winner);
    const m = this.match;
    if (!m) return false;
    recordRound(m, winner, this.fighters.map((f) => f.stats),
      { ko: this.fighters.some((f) => f.state === 'ko'), secs: this.clock });
    const verdict = matchVerdict(m);
    if (verdict) {
      this.winner = verdict.winner;
      return false;
    }
    this._roundBreak = true;
    const name = winner ? this.fighters[winner - 1].rig.config.name.toUpperCase() : null;
    this._setBanner(name ? `ROUND ${m.played} · ${name}` : `ROUND ${m.played} · DRAW`);
    this._caption(name ? `Round ${m.played} to ${this.fighters[winner - 1].rig.config.name}.`
      : `Round ${m.played} is too close to call.`);
    this._cornerSay(winner);
    this._show('round', { winner, ko: this.fighters.some((f) => f.state === 'ko') });
    // Hold the normal framing on the round's winner, as the result does.
    this._setCameraMode('normal', { force: true });
    return true;
  }

  // ── Feats and the corner (feats.js, corner.js) ────────────────────────────

  /**
   * Every round end, every mode: add what each corner just earned to the match's feats. They
   * are reported once, with the result (_reportResult). The training room earns nothing.
   */
  _collectFeats(winner) {
    if (!this._matchFeats || this.training || this.ffa || !this.fighters) return;
    const ko = this.fighters.some((f) => f.state === 'ko');
    this.fighters.forEach((f, i) => {
      const earned = roundFeats({
        won: winner === i + 1, ko, secs: this.clock, hp: this._hp(f), maxHp: MAX_HP,
        me: f.stats, opp: this.fighters[1 - i].stats,
      });
      for (const id of earned) this._matchFeats[i].add(id);
    });
  }

  /**
   * Between rounds on the 1P ladder: one line from the player's corner about the round that
   * just ended (corner.js). It stays up through the break and the count and goes at the bell.
   * The page hears it too (OnCornerAdvice) so its live region can say it.
   */
  _cornerSay(winner) {
    if (this.options?.mode !== '1p' || this.training || !this.match) return;
    const [me, opp] = this.fighters;
    const line = cornerAdvice({
      me: me.stats, opp: opp.stats, won: winner === 1,
      oppName: opp.rig.config.name, phrases: PERSONALITIES[opp.charId]?.aiPatterns,
    });
    if (!line) return;
    if (!this._cornerEl) {
      const el = document.createElement('div');
      el.className = 'pb-corner';
      // The host is one image to a screen reader; the page announces the line instead.
      el.setAttribute('aria-hidden', 'true');
      el.innerHTML = '<span class="pb-corner__tag">Your corner</span><span class="pb-corner__line"></span>';
      this.container.appendChild(el);
      this._cornerEl = el;
    }
    this._cornerEl.querySelector('.pb-corner__line').textContent = line;
    this._cornerEl.classList.add('pb-corner--on');
    this._cornerLine = line;
    try {
      this.dotnet?.invokeMethodAsync('OnCornerAdvice', line).catch(() => {});
      this.dotnet?.invokeMethodAsync('OnCornerTip', line).catch(() => {});
    } catch { /* the page's reference is already disposed */ }
  }

  /** The bell, or a new bout: the corner has had its say. */
  _hideCorner() {
    this._cornerEl?.classList.remove('pb-corner--on');
    this._cornerLine = null;
  }

  /** The round break is over: both fighters back fresh, the score kept. */
  _nextRound() {
    this._roundBreak = false;
    // Trump's KO stacks are "for the rest of the match": they outlive the respawn.
    const stacks = this.fighters.map((f) => f.personality?.koStacks || 0);
    this.resetMatch({ nextRound: true });
    this.fighters.forEach((f, i) => {
      if (stacks[i] && f.personality) f.personality.koStacks = stacks[i];
    });
  }

  // Victory hops + entrance gesture replay. Cleared in _startCountdown.
  _startCelebration(f) {
    this.celebrant = f || null;
    this.celebrationT = 0;
    if (f && f.animator && f.entranceKey && f.state !== 'ko') {
      f.animator.play(f.entranceKey);
    }
  }

  _tickCelebration(dt) {
    const f = this.celebrant;
    if (!f || f.state === 'ko') return;
    this.celebrationT += dt;
    // 4·h·t·(1−t) is a gravity parabola, so the hops read as jumps, not a sine bob.
    const HOP_PERIOD = 0.55, HOP_HEIGHT = 0.38;
    const ph = (this.celebrationT % HOP_PERIOD) / HOP_PERIOD;
    f.rig.root.position.y = 4 * HOP_HEIGHT * ph * (1 - ph);
  }

  _reportResult() {
    if (this.ffa) { this._ffaReportResult(); return; }
    const name = this.winner === 0
      ? 'DRAW'
      : `${this.fighters[this.winner - 1].rig.config.name.toUpperCase()} WINS!`;
    this._setBanner(name);
    // Result holds the normal framing so the player can read it without the view moving.
    this._setCameraMode('normal', { force: true });
    // A best-of-three reports the whole match's scorecard, not its last round's.
    const st = this.match ? this.match.stats : this.fighters.map((f) => f.stats);
    // The time the page files on the fastest-KO board. In a best-of-three only a ROUND ONE
    // knockout by the match winner counts; anything else reports the full clock, which the
    // page reads as "no KO time" (it is how a decision at the bell already reports).
    const koSecs = this.match
      ? (this.winner && firstRoundKo(this.match, this.winner)) || TIME_LIMIT
      : this.clock;
    if (this.dotnet) {
      // Recap is ONE object, not more positional args: invokeMethodAsync fails silently
      // on an arity mismatch (see OnHud), while an object grows by adding properties.
      // camelCase here binds to PascalCase on the C# record.
      this.dotnet.invokeMethodAsync('OnMatchEnd', this.winner, Math.round(koSecs * 100) / 100, {
        p1Hits: st[0].hits,
        p2Hits: st[1].hits,
        p1Blocks: st[0].blocks,
        p2Blocks: st[1].blocks,
        p1BestCombo: st[0].bestCombo,
        p2BestCombo: st[1].bestCombo,
        p1BiggestHit: Math.round(st[0].biggestHit),
        p2BiggestHit: Math.round(st[1].biggestHit),
        // Three rounds: rounds each corner took (0 in the one-round modes).
        p1Rounds: this.match ? this.match.wins[0] : 0,
        p2Rounds: this.match ? this.match.wins[1] : 0,
        // Punch stats (rounds.js blankStats): strikes started, guards timed on the wind-up,
        // knockdowns scored, grabs landed.
        p1Thrown: st[0].thrown, p2Thrown: st[1].thrown,
        p1Perfects: st[0].perfects, p2Perfects: st[1].perfects,
        p1Knockdowns: st[0].knockdowns, p2Knockdowns: st[1].knockdowns,
        p1Grabs: st[0].grabs, p2Grabs: st[1].grabs,
        // The damage map: health each corner LOST, as [head, torso, arms, legs].
        p1Taken: takenOf(st[0]), p2Taken: takenOf(st[1]),
        // Feat ids each corner earned this match (feats.js).
        p1Feats: [...(this._matchFeats?.[0] || [])], p2Feats: [...(this._matchFeats?.[1] || [])],
        // A poster of this fight is waiting on Brawl HQ (keepsake.js).
        poster: !!this._ksActive,
      }).catch(() => {});
    }
    this._show('result', { winner: this.winner, ko: this.fighters.some((f) => f.state === 'ko') });
    // The Full-show shatter and pyro.
    this._presentResult();
  }

  // Portrait-aware framing. FOV is VERTICAL, so a narrow frame loses width. Below
  // HOLD_ASPECT the horizontal view is held: FOV widens up to PORTRAIT_FOV_MAX, then
  // the boom pulls out (`reach`) for the rest. No-op at HOLD_ASPECT and above.
  // _snapCameraToFraming and the spring's normal branch must both read these helpers.
  _portraitFraming() {
    const aspect = this._hostH ? this._hostW / this._hostH : 16 / 9;
    if (aspect >= HOLD_ASPECT) return { fov: BASE_FOV, reach: 1 };
    const wantHalfTan = Math.tan(THREE.MathUtils.degToRad(BASE_FOV / 2)) * HOLD_ASPECT; // horizontal
    const fov = Math.min(PORTRAIT_FOV_MAX, THREE.MathUtils.radToDeg(2 * Math.atan(wantHalfTan / aspect)));
    const gotHalfTan = Math.tan(THREE.MathUtils.degToRad(fov / 2)) * aspect;
    return { fov, reach: wantHalfTan / gotHalfTan };
  }

  /** Container resized (or first sized): re-derive the base FOV from its aspect. */
  _fitFov() {
    this.fovBase = this._portraitFraming().fov;
    this.camera.fov = this.fovBase;
    this.camera.updateProjectionMatrix();
  }

  _framingDistance(sep) {
    return THREE.MathUtils.clamp(2.2 + sep * 0.31, 2.5, 5) * this._portraitFraming().reach;
  }

  _framingHeightBias() {
    if (!this._hostH) return 1;
    const aspect = this._hostW / this._hostH;
    if (aspect >= 1.1) return 1;
    return THREE.MathUtils.clamp(0.72 + (aspect / 1.1) * 0.28, 0.72, 1);
  }

  // Place the boom exactly where the spring would settle (+Z side, zero velocity) at
  // countdown, so the round doesn't open with a spring lurch on top of shader compile.
  _snapCameraToFraming() {
    if (!this.fighters || this.fighters.length < 2) return;
    const [d1, d2] = this._duo();
    const p1 = d1.rig.root.position;
    const p2 = d2.rig.root.position;
    const mid = p1.clone().add(p2).multiplyScalar(0.5);
    const axis = p2.clone().sub(p1);
    axis.y = 0;
    const sep = Math.max(axis.length(), 0.5);
    if (axis.lengthSq() > 1e-6) axis.normalize(); else axis.set(1, 0, 0);
    // Same perpendicular the spring boom uses, forced onto the +Z side.
    const perp = new THREE.Vector3(axis.z, 0, -axis.x);
    if (perp.z < 0) perp.negate();
    if (this._sideView()) perp.set(0, 0, 1);
    // _updateCamera holds its side from here: +1 when the raw perpendicular (axis.z, 0,
    // -axis.x) already faced +Z, -1 when it was flipped onto it.
    this._camSide = -axis.x >= 0 ? 1 : -1;
    // Must match the framing maths in _updateCamera's normal branch.
    // The side-view branch looks at the midpoint at the same height, so the snap fits both.
    const distance = this._framingDistance(sep);
    this.camera.position.copy(mid).addScaledVector(perp, distance);
    this.camera.position.y = 1.55 + sep * 0.06;
    this.camera.lookAt(mid.x, mid.y + 1 * this._framingHeightBias(), mid.z);
    this._camVel.set(0, 0, 0);
    this.fovPunch = 0;
    this._fitFov();
  }

  _updateCamera(dt) {
    const [f1, f2] = this._duo();
    const p1 = f1.rig.root.position, p2 = f2.rig.root.position;
    const mid = p1.clone().add(p2).multiplyScalar(0.5);
    const axis = p2.clone().sub(p1);
    axis.y = 0;
    const sep = Math.max(axis.length(), 0.5);
    if (axis.lengthSq() > 1e-6) axis.normalize(); else axis.set(1, 0, 0);

    // Audience side (+Z) only. _snapCameraToFraming enforces the same rule and the
    // spring boom has to match it: choosing perp from camera.position each frame flips
    // sign as the camera crosses mid, sending the view through 180° on every step.
    // With hysteresis: when the pair lines up front-to-back the perpendicular points
    // along ±X and a bare `z < 0` test flips on every shuffle, throwing the target to the
    // far side of the ring — the boom and the director's follow then travel straight
    // through the fighters (a blurred view of the mat from between them) and back again,
    // which flickers. The side holds until the pair has clearly turned past that line,
    // and the change is a cut (_camSideCut), never a move across the ring.
    const perp = new THREE.Vector3(axis.z, 0, -axis.x);
    const side = this._camSide || 1;
    this._camSide = perp.z * side < -PERP_FLIP_Z ? -side : side;
    if (this._camSide !== side) this._camSideCut = true;
    perp.multiplyScalar(this._camSide);

    let distance = this._framingDistance(sep);
    let height = 1.55 + sep * 0.06;
    let lookAt = mid.clone();
    lookAt.y += 1 * this._framingHeightBias();
    // The lens the active branch wants; the shared FOV easing/punch below works around it.
    let fovAim = this.fovBase;
    // Broadcast director (director.js): CPU-only modes, 'normal' camera, fighting phase.
    // Evaluated before the branches so it can let go when KO/super take over.
    const directed = this._directorLive();

    if (this.ffa && this.ffaHuman) {
      // 1P FFA: keep the camera locked onto the human player (Bob) at all times.
      this._camVel.set(0, 0, 0);
      const bob = this.fighters.find((f) => f.human) || f1;
      const bp = bob.rig.root.position;
      const target = new THREE.Vector3(
        THREE.MathUtils.clamp(bp.x, -(RING_HALF + 1.0), RING_HALF + 1.0),
        2.25,
        THREE.MathUtils.clamp(bp.z + 5.2, 0.8, RING_HALF + 5.6));
      this.camera.position.lerp(target, 1 - Math.exp(-dt * 8));
      this.camera.lookAt(bp.x, bp.y + 1.0, bp.z);
    } else if (this.cameraMode === 'ko') {
      this._camVel.set(0, 0, 0); // hand off cleanly from the spring boom
      const loser = this.fighters.find((f) => f.state === 'ko') || f2;
      const lp = loser.rig.root.position;
      this.cameraModeT += dt;
      const k = 1 - Math.exp(-dt * 2.4);
      if (this.koShot === 'overhead') {
        // Overhead face shot tracking the falling head, descending slowly.
        loser.rig.joints.head.getWorldPosition(_koHead);
        const target = new THREE.Vector3(
          _koHead.x + 0.55,
          Math.max(_koHead.y + 1.1, 2.5 - Math.min(0.9, this.cameraModeT * 0.45)),
          // Stay on the audience side even for an off-ring ragdoll.
          Math.max(_koHead.z + 0.4, RING_HALF + 0.6));
        this.camera.position.lerp(target, k);
        this.camera.lookAt(_koHead.x, _koHead.y, _koHead.z);
        this.camera.fov = this.fovBase - 8 + Math.max(0, 4 - this.cameraModeT * 1.4);
      } else {
        // Cinematic KO shot: low, tight on the loser, slow push-in.
        const axis2 = p1.clone().sub(p2).normalize();
        const camSide = new THREE.Vector3(-axis2.z, 0, axis2.x);
        // Keep the camera inside the ring footprint. A body on the ropes would pin a clamped
        // camera right on top of it (and out of frame), so shoot from the open side instead.
        const lim = RING_HALF + 0.5;
        const place = (dir) => {
          const t = lp.clone().addScaledVector(dir, 3.0);
          t.x = THREE.MathUtils.clamp(t.x, -lim, lim);
          t.z = THREE.MathUtils.clamp(t.z, -lim, lim);
          t.y = 1.2;
          return t;
        };
        // Latched for the rest of the shot: flipping back and forth would swing the boom
        // through the body.
        const near = place(camSide), far = place(camSide.clone().negate());
        // The winner standing on the line from a camera spot to the body.
        const wp = this.fighters.find((f) => f !== loser)?.rig.root.position;
        const blocked = (t) => {
          if (!wp) return false;
          const dx = lp.x - t.x, dz = lp.z - t.z, len2 = dx * dx + dz * dz || 1;
          const u = ((wp.x - t.x) * dx + (wp.z - t.z) * dz) / len2;
          return u > 0.05 && u < 0.97 && Math.hypot(t.x + dx * u - wp.x, t.z + dz * u - wp.z) < 0.8;
        };
        if (this.cameraModeT <= dt) {
          // Chosen once, as the shot starts: the side the body can be seen from. If the
          // winner is in the way of both, the boom goes up and looks over them.
          this._koFlip = blocked(near) && !blocked(far);
          this._koHigh = blocked(near) && blocked(far);
        }
        if (!this._koFlip && Math.hypot(near.x - lp.x, near.z - lp.z) < 2.2) this._koFlip = true;
        const target = this._koFlip ? far : near;
        if (this._koHigh) target.y = 2.9;
        this.camera.position.lerp(target, k);
        this.camera.lookAt(lp.x, 0.3, lp.z);
        this.camera.fov = this.fovBase + Math.max(0, 4 - this.cameraModeT * 1.4);
      }
      this.camera.updateProjectionMatrix();
    } else if (this.cameraMode === 'super' && this._superFighter && !this._sideView()) {
      // Super hero shot: low orbit around the firing fighter (a static close-up reads as stuck).
      this._camVel.set(0, 0, 0);
      this.cameraModeT += dt;
      const sf = this._superFighter;
      const sp = sf.rig.root.position;
      const k2 = 1 - this._superT / this._superDur;    // 0 → 1 across the beat
      // Start from the current framing side, arc ~50° while pushing in 3.1 → 1.9.
      const base = Math.atan2(this.camera.position.z - sp.z, this.camera.position.x - sp.x);
      const ang = (this._superAngle ??= base) + k2 * 0.9;
      const dist = 3.1 - 1.2 * k2;
      const target = new THREE.Vector3(
        sp.x + Math.cos(ang) * dist,
        1.05 + 0.35 * k2,
        sp.z + Math.sin(ang) * dist);
      // Audience-side and ring-envelope clamps, as in the other modes.
      target.z = Math.max(target.z, 0.6);
      target.x = THREE.MathUtils.clamp(target.x, -(RING_HALF + 1.0), RING_HALF + 1.0);
      // Hard lerp, not the spring: its overshoot is tuned for hit reactions.
      this.camera.position.lerp(target, 1 - Math.exp(-dt * 9));
      this.camera.lookAt(sp.x, sp.y + 1.05, sp.z);
      // Long lens: narrowing FOV while pushing in compresses the background.
      this.camera.fov = this.fovBase - 12 * k2;
      this.camera.updateProjectionMatrix();
    } else if (directed) {
      fovAim = this._directCamera(dt, mid, axis, perp, sep);
    } else if (this._sideView()) {
      // Plain side view: the boom sits straight out on +Z from the pair's midpoint, so the
      // view never rotates. Soft damped hit-impulse kick survives (_camVel decays cleanly).
      const target = new THREE.Vector3(
        THREE.MathUtils.clamp(mid.x, -(RING_HALF + 1.0), RING_HALF + 1.0),
        height,
        mid.z + distance);
      const sdt = Math.min(dt, 1 / 20);
      this._camVel.multiplyScalar(Math.exp(-sdt * 14));
      this.camera.position.lerp(target, 1 - Math.exp(-dt * 6));
      if (!this._calm()) this.camera.position.addScaledVector(this._camVel, sdt * 0.35);
      this.camera.lookAt(this.camera.position.x, lookAt.y, mid.z);
    } else {
      // Slightly underdamped spring boom; hit impulses go straight into _camVel (_camImpulse).
      const target = mid.clone().add(perp.multiplyScalar(distance));
      target.y = height;
      // A corner post on the line to the pair: step the boom sideways until it clears
      // (sightline.js). Before the clamp, so the ring envelope still has the last word.
      this._postSide = clearSightline(target, lookAt, POSTS, { prefer: this._postSide || 1 }) || this._postSide || 0;
      target.x = THREE.MathUtils.clamp(target.x, -(RING_HALF + 1.0), RING_HALF + 1.0);
      if (this._camSideCut) {
        // Changed sides: cut straight to the new framing rather than swing through the pair.
        this.camera.position.copy(target);
        this._camVel.set(0, 0, 0);
      }
      const sdt = Math.min(dt, 1 / 20);
      const K = 26, C = 8.5;
      this._camVel.x += ((target.x - this.camera.position.x) * K - this._camVel.x * C) * sdt;
      this._camVel.y += ((target.y - this.camera.position.y) * K - this._camVel.y * C) * sdt;
      this._camVel.z += ((target.z - this.camera.position.z) * K - this._camVel.z * C) * sdt;
      this.camera.position.addScaledVector(this._camVel, sdt);
      // Hard-clamp too, in case the spring overshoots.
      this.camera.position.x = THREE.MathUtils.clamp(this.camera.position.x, -(RING_HALF + 1.0), RING_HALF + 1.0);
      this.camera.position.z = Math.max(this.camera.position.z, 0.2);
      this.camera.lookAt(lookAt.x, lookAt.y, lookAt.z);
    }

    // FOV punch decays per frame; 'super' drives its own FOV so skips both branches.
    // Calm mode (reduced motion) drops the punch outright.
    if (this._calm()) this.fovPunch = 0;
    if (this.fovPunch > 0.01 && this.cameraMode !== 'super') {
      this.camera.fov = fovAim + this.fovPunch;
      this.camera.updateProjectionMatrix();
      this.fovPunch *= Math.max(0, 1 - dt * 9);
    } else if (this.cameraMode !== 'ko' && this.cameraMode !== 'super') {
      this.camera.fov = THREE.MathUtils.lerp(this.camera.fov, fovAim, Math.min(1, dt * 6));
      this.camera.updateProjectionMatrix();
    }

    // Camera shake (armed by Feel.shake): damped high-frequency offset on the camera.
    if (this.shakeT > 0) {
      if (this._calm()) {
        this.shakeT = 0;
        this.shakeAmp = 0;
      } else {
        const sAmp = (this.shakeAmp || 0) * Math.min(1, this.shakeT / 0.14);
        const phase = (this.t || 0) * 97.3;
        this.camera.position.x += Math.sin(phase) * sAmp;
        this.camera.position.y += Math.cos(phase * 1.37) * sAmp * 0.8;
        this.shakeT = Math.max(0, this.shakeT - dt);
        if (this.shakeT === 0) this.shakeAmp = 0;
      }
    }

    // A side change is consumed by whichever branch ran this frame (the KO/super shots
    // place themselves and ignore it).
    this._camSideCut = false;

  }
}

export const Cinematics = CinematicsMethods.prototype;
