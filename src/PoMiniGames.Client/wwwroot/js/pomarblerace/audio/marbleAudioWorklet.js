// marbleAudioWorklet.js — Procedural glass-marble-on-terrain AudioWorklet (#16–#20).
// Synthesizes on the dedicated Web Audio render thread (zero audio assets):
//   · Surface codes: 0=asphalt, 1=gravel, 2=cobble, 3=mud, 4=sand, 5=ice, 6=timber, 7=moss, 8=water, 9=air
//   · Cobble / timber rhythmic impulse trains locked to exact cobble/plank spacing
//   · Gravel stochastic Poisson pebble clinks (1.8–6 kHz) boosted by lateral slip
//   · Mud low-mid formant squelch & sticky pops; Ice high-Q crystalline skate-shriek + sub-ice groan
//   · Puddle Minnaert bubble-cavity plop (220→680 Hz) + splash spray hiss
//   · Airborne silence + stereo wind rush scaled by |v|² when jumping off natural ramps
//   · Soda-lime glass modal partials [1.0, 2.76, 5.40, 8.93] + Doppler rival pass whooshes.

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
    this.speed = 0;
    this.slip = 0;
    this.packDensity = 0;
    this.contactLoad = 1;
    this.surface = 0;
    this.b0 = 0; this.b1 = 0; this.b2 = 0;
    this.lp = 0;
    this.windLp = 0;
    this.stepPhase = 0;
    this.shriekPh = 0;
    this.groanPh = 0;
    this.squelchPh = 0;
    this.grains = Array.from({ length: 8 }, () => ({ active: false, t: 0, dur: 0.035, f: 500, ph: 0, gain: 0, kind: 0 }));
    this.grainTimer = 0;
    this.rollEnv = 0;
    this.airEnv = 0;
    this.port.onmessage = (e) => {
      const m = e.data;
      if (!m) return;
      if (m.type === 'impact') this._triggerImpact(m.energy || 0.5, m.material || 'marble');
      else if (m.type === 'splash') this._triggerSplash(m.intensity || 0.7, m.pan || 0);
      else if (m.type === 'roll') {
        this.speed = m.speed || 0;
        this.slip = m.slip || 0;
        this.surface = m.surface | 0;
        if (m.packDensity != null) this.packDensity = Math.max(0, Math.min(1, m.packDensity));
        if (m.contactLoad != null) this.contactLoad = Math.max(0, Math.min(1.5, m.contactLoad));
      } else if (m.type === 'pass') this._triggerPass(m);
    };
  }

  _triggerImpact(energy, material) {
    if (this.voices.length >= 10) this.voices.shift();
    const ratios = MODAL_RATIOS[material] || MODAL_RATIOS.marble;
    const baseFreq = material === 'marble' ? 1480 + Math.random() * 520 + energy * 380
      : material === 'ice' ? 1850 + Math.random() * 480
        : material === 'timber' ? 210 + Math.random() * 65
          : material === 'mud' ? 140 + Math.random() * 45
            : material === 'cobble' ? 390 + Math.random() * 140
              : material === 'gravel' ? 2100 + Math.random() * 1800
                : 580 + Math.random() * 240;
    const decay = material === 'marble' ? 0.99945 : material === 'ice' ? 0.9995 : material === 'timber' ? 0.9986 : material === 'mud' ? 0.9972 : 0.9988;
    const modes = ratios.map((r, idx) => ({
      freq: baseFreq * r,
      phase: 0,
      amp: (energy * (material === 'mud' ? 0.14 : 0.16)) / (1 + idx * 0.85),
      decay: Math.pow(decay, 1 + idx * 0.55),
    }));
    this.voices.push({ modes });
  }

  // #17 Minnaert rising-pitch bubble-cavity plop + velocity-scaled splash spray hiss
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
    const spdNorm = Math.min(1, this.speed / 85);
    const inAir = this.surface === 9;
    const targetRoll = inAir ? 0 : 1;
    const targetAir = inAir ? 1 : 0;

    // Surface filter tuning
    const cutoff = this.surface === 5 ? 0.34 : this.surface === 3 ? 0.09 : this.surface === 4 ? 0.24 : this.surface === 8 ? 0.38 : this.surface === 6 ? 0.14 : 0.18;

    for (let i = 0; i < chL.length; i++) {
      this.rollEnv += (targetRoll - this.rollEnv) * (inAir ? 0.003 : 0.004);
      this.airEnv += (targetAir - this.airEnv) * 0.002;
      const white = Math.random() * 2 - 1;
      this.b0 = 0.997 * this.b0 + white * 0.029;
      this.b1 = 0.985 * this.b1 + white * 0.032;
      this.b2 = 0.950 * this.b2 + white * 0.048;
      const pink = (this.b0 + this.b1 + this.b2 + white * 0.02) * 0.5;
      this.lp += (pink - this.lp) * (cutoff + spdNorm * 0.22);

      let sample = this.lp * spdNorm * 0.048 * this.contactLoad * this.rollEnv;

      // #16 Spacing-locked rhythmic clatter on Cobble (2) & Timber planks (6)
      if (!inAir && spdNorm > 0.05 && (this.surface === 2 || this.surface === 6)) {
        const spacing = this.surface === 6 ? 5.6 : 4.2;
        this.stepPhase += (this.speed / spacing) / sr;
        if (this.stepPhase >= 1) {
          this.stepPhase -= 1;
          const g = this.grains.find((x) => !x.active);
          if (g) {
            g.active = true; g.t = 0;
            g.dur = this.surface === 6 ? 0.055 : 0.032;
            g.f = this.surface === 6 ? (165 + Math.random() * 55) : (340 + Math.random() * 140);
            g.ph = 0;
            g.gain = (0.045 + spdNorm * 0.05) * this.contactLoad;
            g.kind = this.surface === 6 ? 1 : 2;
          }
        }
      }

      // #16 Loose Gravel Poisson pebble clinks (1.8–5.8 kHz) & #17 Mud squelch grains
      if (!inAir && spdNorm > 0.06 && --this.grainTimer <= 0) {
        const g = this.grains.find((x) => !x.active);
        if (g) {
          g.active = true; g.t = 0;
          if (this.surface === 1) {
            g.dur = 0.018 + Math.random() * 0.016;
            g.f = 1800 + Math.random() * 3800;
            g.gain = (0.018 + spdNorm * 0.025 + this.slip * 0.03) * this.contactLoad;
            g.kind = 3;
          } else if (this.surface === 3) {
            g.dur = 0.055 + Math.random() * 0.04;
            g.f = 220 + Math.random() * 240;
            g.gain = 0.026 + spdNorm * 0.02;
            g.kind = 4;
          } else if (this.surface === 8) {
            g.dur = 0.025;
            g.f = 2400 + Math.random() * 2800;
            g.gain = 0.02 + spdNorm * 0.024;
            g.kind = 5;
          } else {
            g.dur = 0.028;
            g.f = this.surface === 4 ? 1100 + Math.random() * 900 : 580 + Math.random() * 420;
            g.gain = 0.012 + spdNorm * 0.016 + this.packDensity * 0.012;
            g.kind = 0;
          }
          g.ph = 0;
        }
        const rate = this.surface === 1 ? (24 + spdNorm * 58 + this.slip * 40)
          : this.surface === 3 ? (6 + spdNorm * 14)
            : this.surface === 8 ? (28 + spdNorm * 55)
              : (12 + spdNorm * 32);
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
        sample += tone * win * g.gain * this.rollEnv;
        g.t += 1 / sr;
      }

      // #19 Crystalline Ice skate-shriek + hollow sub-ice groan
      if (this.surface === 5 && spdNorm > 0.12) {
        this.shriekPh += (TWO_PI * (3400 + spdNorm * 1400 + this.slip * 800)) / sr;
        this.groanPh += (TWO_PI * (108 + spdNorm * 22)) / sr;
        sample += (Math.sin(this.shriekPh) * 0.008 * Math.min(1, this.slip * 1.4 + 0.15)
          + Math.sin(this.groanPh) * 0.012) * spdNorm * this.rollEnv;
      }

      // #20 Airborne stereo wind rush scaled by speed²
      let wind = 0;
      if (this.airEnv > 0.01) {
        this.windLp += (white - this.windLp) * (0.04 + spdNorm * 0.16);
        wind = (white - this.windLp * 0.7) * spdNorm * spdNorm * 0.095 * this.airEnv;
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

      // #17 Puddle splash: Minnaert rising bubble plop + spray hiss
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

      chL[i] = Math.tanh(sample + wind * 0.95 + pl + sl);
      if (chR !== chL) chR[i] = Math.tanh(sample + wind * 1.05 + pr + srr);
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
