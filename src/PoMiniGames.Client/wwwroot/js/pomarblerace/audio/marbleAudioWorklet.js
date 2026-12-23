// marbleAudioWorklet.js — Procedural glass-marble-on-terrain AudioWorklet (#11–#17).
// Synthesizes on the dedicated Web Audio render thread (zero audio assets):
//   · Surface codes: 0=asphalt, 1=gravel, 2=cobble, 3=mud, 4=sand, 5=ice, 6=timber, 7=moss, 8=water, 9=air
//   · #11 Slow-motion time-scale sync (cadence & pitch track visual RACE_TIME_SCALE)
//   · #12 Dual glass-sphere resonant body modes (1780 Hz + 2380 Hz SVF resonators)
//   · #13 Stochastic stereo 101-marble pack clatter chorus scaled by density & rel speed
//   · #14 Live vertical G-force contactLoad driving rolling weight & body resonance
//   · #15 Ramp-lip unload tap, spin-coupled air whistle & multi-bounce landing settle
//   · #16 Continuous puddle wading gurgle + 1.8 s wet-rolling exit sheen fade
//   · #17 Hertz-contact impact brightness & mass-scaled pitch (f ∝ m^-1/3)
//   · Doppler rival pass whooshes.

const MODAL_RATIOS = {
  marble: [1.0, 2.76, 5.40, 8.93],
  gravel: [1.0, 2.18, 4.12, 6.80],
  cobble: [1.0, 1.62, 2.91, 4.45],
  timber: [1.0, 1.48, 2.32, 3.65],
  mud: [1.0, 1.32, 1.85],
  sand: [1.0, 1.4],
  ice: [1.0, 2.45, 4.82, 7.6],
  water: [1.0, 1.72, 2.85],
  moss: [1.0, 1.5],
  asphalt: [1.0, 1.62, 2.81, 4.10],
  surface: [1.0, 1.62, 2.81, 4.10],
};

const TWO_PI = 6.28318530718;

class MarbleSynthProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.voices = [];
    this.passes = [];
    this.splashes = [];
    this.pendingBounces = [];
    this.chorusVoices = [];
    this.speed = 0;
    this.timeScale = 0.25;
    this.spin = 0;
    this.slip = 0;
    this.packDensity = 0;
    this.packRelSpeed = 0;
    this.contactLoad = 1;
    this.surface = 0;
    this.wetTail = 0;
    this.b0 = 0; this.b1 = 0; this.b2 = 0;
    this.lp = 0;
    this.wetLp = 0;
    this.wadeLp = 0;
    this.windLp = 0;
    // Dual glass-sphere SVF resonators (#12)
    this.g1Low = 0; this.g1Band = 0;
    this.g2Low = 0; this.g2Band = 0;
    this.stepPhase = 0;
    this.shriekPh = 0;
    this.groanPh = 0;
    this.whistlePh = 0;
    this.bubblePh = 0; this.bubbleF = 280; this.bubbleAmp = 0; this.bubbleTimer = 0;
    this.chorusTimer = 0;
    this.grains = Array.from({ length: 8 }, () => ({ active: false, t: 0, dur: 0.035, f: 500, ph: 0, gain: 0, kind: 0 }));
    this.grainTimer = 0;
    this.rollEnv = 0;
    this.airEnv = 0;
    this.clockSamples = 0;
    this.port.onmessage = (e) => {
      const m = e.data;
      if (!m) return;
      if (m.type === 'impact') this._triggerImpact(m.energy || 0.5, m.material || 'marble', m.mass || 1.0);
      else if (m.type === 'splash') this._triggerSplash(m.intensity || 0.7, m.pan || 0);
      else if (m.type === 'liftoff') this._triggerLiftoff(m.speed || 0, m.spin || 0);
      else if (m.type === 'landing') this._triggerLanding(m.terrain || 'asphalt', m.intensity || 0.6);
      else if (m.type === 'roll') {
        this.speed = m.speed || 0;
        this.slip = m.slip || 0;
        this.surface = m.surface | 0;
        if (m.timeScale != null) this.timeScale = Math.max(0.08, Math.min(2.0, m.timeScale));
        if (m.spin != null) this.spin = Math.max(0, m.spin);
        if (m.packDensity != null) this.packDensity = Math.max(0, Math.min(1, m.packDensity));
        if (m.packRelSpeed != null) this.packRelSpeed = Math.max(0, Math.min(80, m.packRelSpeed));
        if (m.contactLoad != null) this.contactLoad = Math.max(0.2, Math.min(1.8, m.contactLoad));
      } else if (m.type === 'pass') this._triggerPass(m);
    };
  }

  // #17 Hertz-contact impact brightness & mass-scaled pitch (f ∝ m^-1/3)
  _triggerImpact(energy, material, mass = 1.0) {
    if (this.voices.length >= 12) this.voices.shift();
    const clampedE = Math.max(0.04, Math.min(1.2, energy));
    const massPitch = Math.pow(Math.max(0.45, Math.min(2.2, mass || 1.0)), -1 / 3);
    const ratios = MODAL_RATIOS[material] || MODAL_RATIOS.marble;
    const baseFreq = (material === 'marble' ? 1480 + Math.random() * 520 + clampedE * 340
      : material === 'ice' ? 1850 + Math.random() * 480
        : material === 'timber' ? 210 + Math.random() * 65
          : material === 'mud' ? 140 + Math.random() * 45
            : material === 'cobble' ? 390 + Math.random() * 140
              : material === 'gravel' ? 2100 + Math.random() * 1600
                : 580 + Math.random() * 240) * massPitch;
    const decay = material === 'marble' ? 0.99945 : material === 'ice' ? 0.9995 : material === 'timber' ? 0.9986 : material === 'mud' ? 0.9972 : 0.9988;
    const modes = ratios.map((r, idx) => ({
      freq: baseFreq * r,
      phase: 0,
      // Shorter Hertz contact time at higher speed excites upper partials much harder
      amp: (Math.pow(clampedE, 0.45 + idx * 0.35) * (material === 'mud' ? 0.14 : 0.16)) / (1 + idx * 0.78),
      decay: Math.pow(decay, 1 + idx * 0.55),
    }));
    this.voices.push({ modes });
  }

  // #15 Crisp final rim-unload tap when leaving a ramp lip
  _triggerLiftoff(speed = 25, spin = 0) {
    const e = Math.min(0.65, 0.16 + speed / 120 + spin * 0.008);
    this._triggerImpact(e, 'cobble', 0.92);
  }

  // #15 Multi-bounce settle sequence (3–4 diminishing micro-bounces) on ramp landing
  _triggerLanding(terrain = 'asphalt', intensity = 0.6) {
    const e0 = Math.max(0.18, Math.min(1.0, intensity));
    this._triggerImpact(e0, terrain, 1.0);
    const now = this.clockSamples;
    const offsets = [0.055, 0.105, 0.148];
    let e = e0 * 0.52;
    for (const sec of offsets) {
      this.pendingBounces.push({ at: now + Math.floor(sec * sampleRate), e, terrain });
      e *= 0.52;
    }
  }

  // Minnaert rising-pitch bubble-cavity plop + velocity-scaled splash spray hiss
  _triggerSplash(intensity = 0.7, pan = 0) {
    if (this.splashes.length >= 4) this.splashes.shift();
    this.splashes.push({
      t: 0,
      dur: 0.28 + intensity * 0.26,
      bubblePh: 0,
      bubbleF0: 210 + Math.random() * 90,
      bubbleF1: 640 + Math.random() * 220,
      lp: 0,
      pan: Math.max(-1, Math.min(1, pan)),
      gain: Math.min(1, 0.25 + intensity * 0.65) * 0.34,
    });
  }

  _triggerPass(m) {
    if (this.passes.length >= 3) this.passes.shift();
    const rel = Math.max(3, Math.min(80, m.rel || 10));
    const dur = Math.max(0.32, Math.min(0.95, 1.0 - rel * 0.009));
    const ratio = 1 + rel / 70;
    const centre = 520 + Math.random() * 160;
    const pan = Math.max(-1, Math.min(1, m.pan || 0));
    this.passes.push({
      t: 0, dur, f0: centre * ratio, f1: centre / ratio,
      hum0: 150 * ratio, hum1: 150 / ratio, hp: 0,
      pan0: pan * 0.5, pan1: pan, gain: Math.max(0.05, Math.min(1, m.gain == null ? 1 : m.gain)) * 0.38,
      low: 0, band: 0,
    });
  }

  process(_inputs, outputs) {
    const out = outputs[0];
    if (!out || !out[0]) return true;
    const chL = out[0];
    const chR = out[1] || chL;
    const sr = sampleRate;

    // #11 Slow-motion visual-speed sync: calm pitch & ~0.4× tactile cadence at 0.25× motion
    const effSpeed = this.speed * Math.sqrt(this.timeScale);
    const cadenceSpeed = this.speed * Math.max(0.22, this.timeScale * 1.6);
    const spdNorm = Math.min(1, effSpeed / 48);
    const inAir = this.surface === 9;
    const inWater = this.surface === 8;
    const targetRoll = inAir ? 0 : 1;
    const targetAir = inAir ? 1 : 0;

    // Surface filter tuning
    const cutoff = this.surface === 5 ? 0.34 : this.surface === 3 ? 0.09 : this.surface === 4 ? 0.24 : inWater ? 0.38 : this.surface === 6 ? 0.14 : 0.18;
    // Dual glass-sphere SVF coefficients (#12)
    const gf1 = 2 * Math.sin(Math.PI * Math.min(0.45, 1780 / sr));
    const gf2 = 2 * Math.sin(Math.PI * Math.min(0.45, 2380 / sr));
    const gDamp = 0.14; // Q ≈ 7.1

    for (let i = 0; i < chL.length; i++) {
      this.clockSamples++;
      // Process scheduled landing micro-bounces (#15)
      if (this.pendingBounces.length) {
        for (let bi = this.pendingBounces.length - 1; bi >= 0; bi--) {
          if (this.clockSamples >= this.pendingBounces[bi].at) {
            const b = this.pendingBounces.splice(bi, 1)[0];
            this._triggerImpact(b.e, b.terrain, 0.94 + Math.random() * 0.12);
          }
        }
      }

      this.rollEnv += (targetRoll - this.rollEnv) * (inAir ? 0.003 : 0.004);
      this.airEnv += (targetAir - this.airEnv) * 0.002;
      // #16 Wet rolling sheen decays smoothly over ~1.8 s after leaving water
      if (inWater) this.wetTail = 1.0;
      else if (this.wetTail > 0) this.wetTail = Math.max(0, this.wetTail - (1 / (sr * 1.8)));

      const white = Math.random() * 2 - 1;
      this.b0 = 0.997 * this.b0 + white * 0.029;
      this.b1 = 0.985 * this.b1 + white * 0.032;
      this.b2 = 0.950 * this.b2 + white * 0.048;
      const pink = (this.b0 + this.b1 + this.b2 + white * 0.02) * 0.5;
      this.lp += (pink - this.lp) * (cutoff + spdNorm * 0.18 + this.contactLoad * 0.04);

      const load = this.contactLoad;
      let sample = this.lp * spdNorm * 0.052 * load * this.rollEnv;
      let excite = 0;

      // Spacing-locked rhythmic clatter on Cobble (2) & Timber planks (6), synced to slow-mo cadence (#11)
      if (!inAir && spdNorm > 0.04 && (this.surface === 2 || this.surface === 6)) {
        const spacing = this.surface === 6 ? 5.6 : 4.2;
        this.stepPhase += (cadenceSpeed / spacing) / sr;
        if (this.stepPhase >= 1) {
          this.stepPhase -= 1;
          const g = this.grains.find((x) => !x.active);
          if (g) {
            g.active = true; g.t = 0;
            g.dur = this.surface === 6 ? 0.062 : 0.036;
            g.f = this.surface === 6 ? (160 + Math.random() * 55) : (340 + Math.random() * 140);
            g.ph = 0;
            g.gain = (0.045 + spdNorm * 0.052) * load;
            g.kind = this.surface === 6 ? 1 : 2;
          }
        }
      }

      // Loose Gravel Poisson pebble clinks & Mud squelch grains
      if (!inAir && spdNorm > 0.05 && --this.grainTimer <= 0) {
        const g = this.grains.find((x) => !x.active);
        if (g) {
          g.active = true; g.t = 0;
          if (this.surface === 1) {
            g.dur = 0.018 + Math.random() * 0.018;
            g.f = 1800 + Math.random() * 3400;
            g.gain = (0.02 + spdNorm * 0.026 + this.slip * 0.03) * load;
            g.kind = 3;
          } else if (this.surface === 3) {
            g.dur = 0.06 + Math.random() * 0.04;
            g.f = 220 + Math.random() * 240;
            g.gain = 0.028 + spdNorm * 0.022;
            g.kind = 4;
          } else if (inWater) {
            g.dur = 0.028;
            g.f = 1800 + Math.random() * 2600;
            g.gain = 0.022 + spdNorm * 0.025;
            g.kind = 5;
          } else {
            g.dur = 0.03;
            g.f = this.surface === 4 ? 1100 + Math.random() * 900 : 580 + Math.random() * 420;
            g.gain = (0.012 + spdNorm * 0.016) * load;
            g.kind = 0;
          }
          g.ph = 0;
        }
        const rateScale = Math.max(0.32, Math.sqrt(this.timeScale) * 1.45);
        const rate = (this.surface === 1 ? (24 + spdNorm * 58 + this.slip * 40)
          : this.surface === 3 ? (6 + spdNorm * 14)
            : inWater ? (24 + spdNorm * 48)
              : (12 + spdNorm * 30)) * rateScale;
        this.grainTimer = Math.max(90, Math.floor(sr / rate));
      }

      // Render active rolling micro-grains
      for (let gi = 0; gi < this.grains.length; gi++) {
        const g = this.grains[gi];
        if (!g.active) continue;
        const u = g.t / g.dur;
        if (u >= 1) { g.active = false; continue; }
        const win = g.kind === 1 || g.kind === 2 ? Math.pow(1 - u, 2.2) : (0.5 - 0.5 * Math.cos(TWO_PI * u));
        const freq = g.kind === 4 ? g.f * (1 - u * 0.55) : g.f;
        g.ph += (TWO_PI * freq) / sr;
        const tone = g.kind === 5 ? white * 0.85 : (Math.sin(g.ph) * 0.65 + white * 0.35);
        const gSig = tone * win * g.gain * this.rollEnv;
        sample += gSig;
        excite += gSig * 0.7;
        g.t += 1 / sr;
      }

      // #12 Glass-sphere resonant body modes excited by surface micro-roughness
      const gInput = (excite + this.lp * spdNorm * 0.14) * load * this.rollEnv;
      this.g1Low += gf1 * this.g1Band;
      const g1High = gInput - this.g1Low - gDamp * this.g1Band;
      this.g1Band += gf1 * g1High;
      this.g2Low += gf2 * this.g2Band;
      const g2High = gInput - this.g2Low - gDamp * this.g2Band;
      this.g2Band += gf2 * g2High;
      sample += (this.g1Band * 0.14 + this.g2Band * 0.09);

      // #16 Continuous puddle wading gurgle & wet-rolling exit sheen
      if (inWater && spdNorm > 0.04) {
        this.wadeLp += (white - this.wadeLp) * (0.12 + spdNorm * 0.18);
        sample += (white - this.wadeLp) * spdNorm * 0.055 * this.rollEnv;
        if (--this.bubbleTimer <= 0) {
          this.bubbleF = 190 + Math.random() * 340;
          this.bubbleAmp = 0.032 + spdNorm * 0.03;
          this.bubbleTimer = Math.floor(sr * (0.04 + Math.random() * 0.09));
        }
        if (this.bubbleAmp > 0.0005) {
          this.bubblePh += (TWO_PI * this.bubbleF) / sr;
          this.bubbleF *= 1.00045;
          sample += Math.sin(this.bubblePh) * this.bubbleAmp * this.rollEnv;
          this.bubbleAmp *= 0.9991;
        }
      } else if (!inAir && this.wetTail > 0.01 && spdNorm > 0.04) {
        this.wetLp += (white - this.wetLp) * 0.34;
        sample += (white - this.wetLp) * spdNorm * this.wetTail * 0.032 * this.rollEnv;
      }

      // Crystalline Ice skate-shriek + hollow sub-ice groan
      if (this.surface === 5 && spdNorm > 0.12) {
        this.shriekPh += (TWO_PI * (3400 + spdNorm * 1200 + this.slip * 600)) / sr;
        this.groanPh += (TWO_PI * (108 + spdNorm * 22)) / sr;
        sample += (Math.sin(this.shriekPh) * 0.007 * Math.min(1, this.slip * 1.4 + 0.15)
          + Math.sin(this.groanPh) * 0.011) * spdNorm * this.rollEnv;
      }

      // #15 Airborne stereo wind rush scaled by speed² + Magnus spin whistle
      let wind = 0;
      if (this.airEnv > 0.01) {
        this.windLp += (white - this.windLp) * (0.04 + spdNorm * 0.14);
        this.whistlePh += (TWO_PI * (380 + Math.min(45, this.spin) * 14)) / sr;
        const spinWhistle = Math.sin(this.whistlePh) * Math.min(1, this.spin / 26) * 0.014;
        wind = ((white - this.windLp * 0.7) * spdNorm * spdNorm * 0.095 + spinWhistle) * this.airEnv;
      }

      // #13 Dynamic stereo 101-marble pack clatter chorus
      let cl = 0, cr = 0;
      if (this.packDensity > 0.04 && --this.chorusTimer <= 0) {
        const dens = this.packDensity;
        if (this.chorusVoices.length < 6) {
          const massTone = 0.85 + Math.random() * 0.42;
          this.chorusVoices.push({
            ph: 0,
            f: (1750 + Math.random() * 1100) * massTone,
            amp: (0.012 + dens * 0.022) * (0.5 + Math.min(1, this.packRelSpeed / 30) * 0.5),
            pan: Math.random() * 1.8 - 0.9,
          });
        }
        this.chorusTimer = Math.max(240, Math.floor(sr / (6 + dens * 28)));
      }
      for (let ci = this.chorusVoices.length - 1; ci >= 0; ci--) {
        const cv = this.chorusVoices[ci];
        cv.ph += (TWO_PI * cv.f) / sr;
        const s = (Math.sin(cv.ph) * 0.72 + Math.sin(cv.ph * 2.76) * 0.28) * cv.amp;
        const a = (cv.pan + 1) * 0.25 * Math.PI;
        cl += s * Math.cos(a);
        cr += s * Math.sin(a);
        cv.amp *= 0.9965;
        if (cv.amp < 0.0004) this.chorusVoices.splice(ci, 1);
      }

      // Modal glass-on-terrain impacts
      for (let v = this.voices.length - 1; v >= 0; v--) {
        const voice = this.voices[v];
        let maxAmp = 0;
        for (let k = 0; k < voice.modes.length; k++) {
          const mode = voice.modes[k];
          mode.phase += (TWO_PI * mode.freq) / sr;
          if (mode.phase > TWO_PI) mode.phase -= TWO_PI;
          sample += Math.sin(mode.phase) * mode.amp;
          mode.amp *= mode.decay;
          if (mode.amp > maxAmp) maxAmp = mode.amp;
        }
        if (maxAmp < 0.0003) this.voices.splice(v, 1);
      }

      // Puddle splash: Minnaert rising bubble plop + spray hiss
      let sl = 0, srr = 0;
      for (let v = this.splashes.length - 1; v >= 0; v--) {
        const sp = this.splashes[v];
        const u = sp.t / sp.dur;
        if (u >= 1) { this.splashes.splice(v, 1); continue; }
        const bf = sp.bubbleF0 * Math.pow(sp.bubbleF1 / sp.bubbleF0, Math.min(1, u * 3.0));
        sp.bubblePh += (TWO_PI * bf) / sr;
        const bEnv = u < 0.35 ? Math.sin((u / 0.35) * Math.PI) : 0;
        sp.lp += (white - sp.lp) * (0.28 - u * 0.18);
        const hEnv = Math.pow(1 - u, 1.5);
        const sig = (Math.sin(sp.bubblePh) * bEnv * 0.65 + (white - sp.lp) * hEnv * 0.7) * sp.gain;
        const a = (sp.pan + 1) * 0.25 * Math.PI;
        sl += sig * Math.cos(a);
        srr += sig * Math.sin(a);
        sp.t += 1 / sr;
      }

      // Doppler rival passes
      let pl = 0, pr = 0;
      for (let v = this.passes.length - 1; v >= 0; v--) {
        const p = this.passes[v];
        const u = p.t / p.dur;
        if (u >= 1) { this.passes.splice(v, 1); continue; }
        const env = Math.pow(Math.sin(Math.PI * u), 2);
        const fc = p.f0 * Math.pow(p.f1 / p.f0, u);
        const f = 2 * Math.sin(Math.PI * Math.min(0.45, fc / sr));
        p.low += f * p.band;
        const high = white - p.low - 0.32 * p.band;
        p.band += f * high;
        p.hp += (TWO_PI * (p.hum0 * Math.pow(p.hum1 / p.hum0, u))) / sr;
        if (p.hp > TWO_PI) p.hp -= TWO_PI;
        const s = (p.band * 0.9 + Math.sin(p.hp) * 0.22) * env * p.gain;
        const pan = p.pan0 + (p.pan1 - p.pan0) * u;
        const a = (pan + 1) * 0.25 * Math.PI;
        pl += s * Math.cos(a);
        pr += s * Math.sin(a);
        p.t += 1 / sr;
      }

      chL[i] = Math.tanh(sample + wind * 0.95 + pl + sl + cl);
      if (chR !== chL) chR[i] = Math.tanh(sample + wind * 1.05 + pr + srr + cr);
    }
    return true;
  }
}

registerProcessor('marble-synth-processor', MarbleSynthProcessor);

// Keep minimal music processor registration for compatibility with any caller.
class MarbleMusicProcessor extends AudioWorkletProcessor {
  process(_inputs, outputs) {
    const out = outputs[0];
    if (out?.[0]) out[0].fill(0);
    if (out?.[1]) out[1].fill(0);
    return true;
  }
}
registerProcessor('marble-music-processor', MarbleMusicProcessor);
