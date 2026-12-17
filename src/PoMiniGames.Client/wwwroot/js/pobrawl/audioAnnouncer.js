// audioAnnouncer.js — the ring-announcer half of the AudioBus (audio.js): the round-start
// intro themes and the stingers. No voice: the calls are captions (commentary.js). A
// prototype mixin like the BrawlGame subsystems (mixin.js): `this` is the AudioBus, so these
// methods use its graph, gains and clock directly.

import { SFX_FILTER_OPEN, clamp, autoDisconnect, noteToFreq, MOTIFS } from './audioCore.js';

// Background music & intro themes removed across all PoMiniGames apps.

// A super calls superStinger twice (the show bus with the owner, personalityEffects without):
// a second call inside this window is the same super.
const SUPER_DEDUPE_SEC = 0.3;

class AudioAnnouncerMethods {
  // Super stinger: tape-stop, sub drop under the freeze, then the owner's leitmotif as a
  // brass stinger (charId given — the show bus calls first, with the owner), or the old
  // detuned minor chord without one. personalityEffects.js calls again with no owner a
  // moment later; inside SUPER_DEDUPE_SEC that is the same super, so it never doubles.
  superStinger(charId = null) {
    if (!this._ensure() || this.muted) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    if (now - this._superAt < SUPER_DEDUPE_SEC) return;
    this._superAt = now;

    // 1. Tape stop: falling bandpassed noise.
    const stopDur = 0.42;
    const tape = this._noiseSource(stopDur);
    const tbp = ctx.createBiquadFilter();
    tbp.type = 'bandpass';
    tbp.Q.value = 1.4;
    tbp.frequency.setValueAtTime(4200, now);
    tbp.frequency.exponentialRampToValueAtTime(180, now + stopDur);
    const tg = ctx.createGain();
    tg.gain.setValueAtTime(0.0001, now);
    tg.gain.linearRampToValueAtTime(0.16, now + 0.03);
    tg.gain.exponentialRampToValueAtTime(0.001, now + stopDur);
    tape.connect(tbp).connect(tg).connect(this.sfxGain);
    tape.start(now, tape._offset); tape.stop(now + stopDur);
    autoDisconnect(tape, [tape, tbp, tg]);

    // 2. Sub drop under the hit-pause.
    const sub = ctx.createOscillator();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(180, now);
    sub.frequency.exponentialRampToValueAtTime(31, now + 0.7);
    const sg = ctx.createGain();
    sg.gain.setValueAtTime(0.0001, now);
    sg.gain.linearRampToValueAtTime(0.5, now + 0.02);
    sg.gain.exponentialRampToValueAtTime(0.001, now + 1.0);
    sub.connect(sg).connect(this.sfxGain);
    sub.start(now); sub.stop(now + 1.05);
    autoDisconnect(sub, [sub, sg]);

    // 3a. The owner's motif, fast, in brass doubled a fifth under — 0.18 s in, out of the
    // tape stop — with its last note held as the stinger's tail.
    const chordAt = now + 0.18;
    const motif = charId && MOTIFS[charId];
    if (motif) {
      this.playMotif(charId, { at: chordAt, sixteenth: 0.075, timbre: 'brass', peak: 0.11, hold: 0.9 });
      this.playMotif(charId, { at: chordAt, sixteenth: 0.075, timbre: 'brass', peak: 0.06, transpose: -7, hold: 0.9 });
      this._pulse(1.0);
      this.crowdSwell(1.0);
      return;
    }

    // 3b. Chord: minor triad, three detuned saws per note, opening lowpass; 0.18 s in.
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(320, chordAt);
    lp.frequency.exponentialRampToValueAtTime(5200, chordAt + 0.5);
    const cg = ctx.createGain();
    cg.gain.setValueAtTime(0.0001, chordAt);
    cg.gain.linearRampToValueAtTime(0.13, chordAt + 0.08);
    cg.gain.exponentialRampToValueAtTime(0.001, chordAt + 1.5);
    lp.connect(cg).connect(this.sfxGain);
    for (const hz of [110, 130.81, 329.63]) {         // A2, C3, E4
      for (const cents of [-7, 0, 7]) {
        const o = ctx.createOscillator();
        o.type = 'sawtooth';
        o.frequency.value = hz;
        o.detune.value = cents;
        o.connect(lp);
        o.start(chordAt); o.stop(chordAt + 1.55);
        autoDisconnect(o, [o]);
      }
    }
    // Shared filter/gain torn down off a sentinel that outlives every note.
    const last = ctx.createConstantSource();
    last.start(chordAt); last.stop(chordAt + 1.6);
    autoDisconnect(last, [last, lp, cg]);

    this._pulse(1.0);
    this.crowdSwell(1.0);
  }

  // Background music removed across all PoMiniGames apps (SFX, crowd, and voices remain active).
  startMusic() {}

  setMusicTension() {}

  stopMusic() {}

  playIntroTheme() {}

  stopIntroTheme() {}

  // Combo melody: each hit in a run rings one step up A minor pentatonic (the
  // music loop's key), a mallet voice layered on the impact. The impact itself lands
  // on the frame of contact; only this mallet snaps to the conductor's next 8th/16th
  // (setConductor), never more than ~120 ms late, so a run rings out in time.
  comboNote(n, worldPos = null) {
    if (n < 2 || !this._ensure() || this.muted) return;
    const ctx = this.ctx;
    const now = ctx.currentTime + this._gridDelay();
    const PENTA = [0, 3, 5, 7, 10];               // A C D E G
    const deg = Math.min(n - 2, 11);              // tops out two octaves up
    const semis = PENTA[deg % 5] + 12 * Math.floor(deg / 5);
    const f0 = 440 * Math.pow(2, semis / 12);
    const spat = this._connectSpat(this._spatializer(worldPos));
    const voice = (hz, peak, decay) => {
      const o = ctx.createOscillator();
      o.type = 'sine';
      o.frequency.value = hz;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, now);
      g.gain.linearRampToValueAtTime(peak, now + 0.004);
      g.gain.exponentialRampToValueAtTime(0.0008, now + decay);
      o.connect(g).connect(spat);
      o.start(now); o.stop(now + decay + 0.03);
      return [o, g];
    };
    const lift = Math.min(1, 0.55 + deg * 0.06);
    const [o1, g1] = voice(f0, 0.07 * lift, 0.42);
    const [o2, g2] = voice(f0 * 2.76, 0.022 * lift, 0.16);
    autoDisconnect(o2, [o2, g2]);
    // The longer fundamental owns tearing down the shared spatializer.
    autoDisconnect(o1, [o1, g1, spat, spat.output].filter(Boolean));
  }

  // Run of 4+ expiring: a rising Am(add9) arpeggio resolving the combo phrase.
  comboFinisher(n) {
    if (n < 4 || !this._ensure() || this.muted) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const notes = [220, 261.63, 329.63, 493.88, 440];  // A3 C4 E4 B4 A4
    const peak = Math.min(0.075, 0.04 + n * 0.004);
    notes.forEach((hz, i) => {
      const t0 = now + i * 0.055;
      const o = ctx.createOscillator();
      o.type = 'triangle';
      o.frequency.value = hz;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.linearRampToValueAtTime(peak, t0 + 0.006);
      g.gain.exponentialRampToValueAtTime(0.0008, t0 + 0.7);
      o.connect(g).connect(this.sfxGain);
      o.start(t0); o.stop(t0 + 0.75);
      autoDisconnect(o, [o, g]);
    });
    this.crowdSwell(0.5);
  }

  // One lub-dub; game.js owns the tempo (shared with the screen-edge pulse).
  heartbeat(strength = 1) {
    if (!this._ensure() || this.muted) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const s = clamp(strength, 0, 1);
    const thump = (t0, peak) => {
      const o = ctx.createOscillator();
      o.type = 'sine';
      o.frequency.setValueAtTime(62, t0);
      o.frequency.exponentialRampToValueAtTime(38, t0 + 0.12);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.linearRampToValueAtTime(peak, t0 + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0008, t0 + 0.2);
      // Straight to master so it survives the concussion lowpass.
      o.connect(g).connect(this.master);
      o.start(t0); o.stop(t0 + 0.22);
      autoDisconnect(o, [o, g]);
    };
    thump(now, 0.3 * s);
    thump(now + 0.17, 0.2 * s);
  }

  /** 0..1 — how close the nearer fighter is to a KO. Sinks the music under a lowpass. */
  setDanger(level) {
    if (!this.musicLP || !this.ctx) return;
    const d = clamp(level, 0, 1);
    // Exponential sweep, 20 kHz → ~700 Hz.
    const hz = d < 0.01 ? SFX_FILTER_OPEN : 700 * Math.pow(SFX_FILTER_OPEN / 700, 1 - d);
    this.musicLP.frequency.setTargetAtTime(hz, this.ctx.currentTime, 0.25);
  }

  // VS splash: riser into a sub boom + clang at 0.45 s, when the splash CSS slams
  // the name cards together.
  vsSting() {
    // Running-only: nodes queued on a suspended context would fire mid-fight on resume.
    if (!this._ensure() || this.muted || this.ctx.state !== 'running') return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const hitAt = now + 0.45;

    const riseDur = 0.45;
    const rise = this._noiseSource(riseDur);
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.setValueAtTime(900, now);
    hp.frequency.exponentialRampToValueAtTime(5200, hitAt);
    const rg = ctx.createGain();
    rg.gain.setValueAtTime(0.0001, now);
    rg.gain.exponentialRampToValueAtTime(0.14, hitAt - 0.01);
    rg.gain.linearRampToValueAtTime(0.0001, hitAt + 0.02);
    rise.connect(hp).connect(rg).connect(this.sfxGain);
    rise.start(now, rise._offset); rise.stop(hitAt + 0.03);
    autoDisconnect(rise, [rise, hp, rg]);

    const sub = ctx.createOscillator();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(120, hitAt);
    sub.frequency.exponentialRampToValueAtTime(34, hitAt + 0.5);
    const sg = ctx.createGain();
    sg.gain.setValueAtTime(0.0001, hitAt);
    sg.gain.linearRampToValueAtTime(0.5, hitAt + 0.015);
    sg.gain.exponentialRampToValueAtTime(0.0008, hitAt + 0.8);
    sub.connect(sg).connect(this.sfxGain);
    sub.start(hitAt); sub.stop(hitAt + 0.85);
    autoDisconnect(sub, [sub, sg]);

    // Clang: three inharmonic square partials through a bandpass.
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 1400;
    bp.Q.value = 2.2;
    const cg = ctx.createGain();
    cg.gain.setValueAtTime(0.0001, hitAt);
    cg.gain.linearRampToValueAtTime(0.06, hitAt + 0.005);
    cg.gain.exponentialRampToValueAtTime(0.0008, hitAt + 0.9);
    bp.connect(cg).connect(this.sfxGain);
    for (const hz of [311, 523, 887]) {
      const o = ctx.createOscillator();
      o.type = 'square';
      o.frequency.value = hz;
      o.connect(bp);
      o.start(hitAt); o.stop(hitAt + 0.95);
      autoDisconnect(o, [o]);
    }
    const last = ctx.createConstantSource();
    last.start(hitAt); last.stop(hitAt + 1.0);
    autoDisconnect(last, [last, bp, cg]);
    this._pulse(0.6);
  }
}

export const AudioAnnouncer = AudioAnnouncerMethods.prototype;
