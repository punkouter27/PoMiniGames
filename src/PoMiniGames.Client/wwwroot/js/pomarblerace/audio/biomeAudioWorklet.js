// biomeAudioWorklet.js — Procedural biome wildlife & animal vocalizations (#11).
// Runs on the Web Audio render thread: vocal-tract formant resonators, FM syrinx bird/frog
// calls, insect grain clouds, and wind ambience tuned per Grand Circuit biome theme.
// Ducking follows `packEnergy` so distant wildlife scatters naturally as the 101-marble pack roars past.

const TWO_PI = 6.28318530718;

const BIOMES = {
  alpine: { windGain: 0.044, windFreq: 780, callRate: 0.24, mode: 'glacier' },
  forest: { windGain: 0.018, windFreq: 420, callRate: 0.44, mode: 'jungle' },
  canyon: { windGain: 0.030, windFreq: 540, callRate: 0.28, mode: 'desert' },
  quarry: { windGain: 0.036, windFreq: 620, callRate: 0.18, mode: 'desert' },
  autumn: { windGain: 0.022, windFreq: 480, callRate: 0.34, mode: 'jungle' },
  jungle: { windGain: 0.015, windFreq: 420, callRate: 0.42, mode: 'jungle' },
  glacier: { windGain: 0.042, windFreq: 760, callRate: 0.22, mode: 'glacier' },
  desert: { windGain: 0.028, windFreq: 540, callRate: 0.28, mode: 'desert' },
  foundry: { windGain: 0.032, windFreq: 180, callRate: 0.20, mode: 'foundry' },
  neon: { windGain: 0.018, windFreq: 310, callRate: 0.16, mode: 'neon' },
};

class BiomeFaunaProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.biome = 'neon';
    this.packEnergy = 0;
    this.nearPuddle = 0;
    this.active = false;
    this.windLpL = 0; this.windLpL2 = 0;
    this.windLpR = 0; this.windLpR2 = 0;
    this.gustPh = 0; this.panPh = 0;
    this.creekLp = 0; this.creekPh = 0; this.creekF = 620; this.creekTimer = 0;
    this.nextCallSamples = Math.floor(sampleRate * 1.8);
    this.voices = []; // active formant/FM animal calls
    this.rngState = 0x9e3779b9;
    this.port.onmessage = (e) => {
      const m = e.data;
      if (!m) return;
      if (m.type === 'biome' && BIOMES[m.id]) this.biome = m.id;
      if (m.type === 'state') {
        if (m.packEnergy != null) this.packEnergy = Math.max(0, Math.min(1, m.packEnergy));
        if (m.nearPuddle != null) this.nearPuddle = Math.max(0, Math.min(1, m.nearPuddle));
        if (m.active != null) this.active = !!m.active;
      }
    };
  }

  _rand() {
    let x = this.rngState >>> 0;
    x ^= x << 13; x ^= x >>> 17; x ^= x << 5;
    this.rngState = x >>> 0;
    return this.rngState / 4294967296;
  }

  _spawnCall() {
    if (this.voices.length >= 3) return;
    const cfg = BIOMES[this.biome] || BIOMES.neon;
    const pan = this._rand() * 1.6 - 0.8;
    const r = this._rand();
    if (cfg.mode === 'jungle') {
      if (r < 0.52) {
        // Macaw / tropical bird FM syrinx chirp (rising then falling two-syllable call)
        this.voices.push({
          kind: 'bird', t: 0, dur: 0.34 + this._rand() * 0.24,
          f0: 1450 + this._rand() * 750, f1: 2400 + this._rand() * 900,
          modRate: 28 + this._rand() * 24, ph: 0, mph: 0, pan, gain: 0.045,
        });
      } else {
        // Tree-frog formant pulse train
        this.voices.push({
          kind: 'frog', t: 0, dur: 0.28 + this._rand() * 0.22,
          f0: 620 + this._rand() * 260, modRate: 18 + this._rand() * 10,
          ph: 0, mph: 0, lp: 0, pan, gain: 0.036,
        });
      }
    } else if (cfg.mode === 'glacier') {
      // Distant arctic wolf vocal-tract formant howl (smooth pitch arc + vibrato)
      this.voices.push({
        kind: 'howl', t: 0, dur: 1.6 + this._rand() * 0.9,
        f0: 290 + this._rand() * 110, f1: 490 + this._rand() * 130,
        ph: 0, mph: 0, bp: 0, lp: 0, pan, gain: 0.048,
      });
    } else if (cfg.mode === 'desert') {
      // Red-tailed hawk descending scream with subtle canyon echo tail
      this.voices.push({
        kind: 'hawk', t: 0, dur: 0.9 + this._rand() * 0.45,
        f0: 2350 + this._rand() * 450, f1: 1180 + this._rand() * 220,
        ph: 0, mph: 0, pan, gain: 0.032,
      });
    } else if (cfg.mode === 'foundry') {
      // Distant forge steam vent hiss
      this.voices.push({
        kind: 'steam', t: 0, dur: 0.7 + this._rand() * 0.5,
        f0: 680 + this._rand() * 320, lp: 0, pan, gain: 0.028,
      });
    } else {
      // Neon night distant cicada/city shimmer ping
      this.voices.push({
        kind: 'cicada', t: 0, dur: 0.45 + this._rand() * 0.3,
        f0: 3200 + this._rand() * 900, modRate: 44 + this._rand() * 18,
        ph: 0, mph: 0, pan, gain: 0.015,
      });
    }
  }

  process(_inputs, outputs) {
    const out = outputs[0];
    if (!out || !out[0]) return true;
    const chL = out[0];
    const chR = out[1] || chL;
    const sr = sampleRate;
    const cfg = BIOMES[this.biome] || BIOMES.neon;
    // Scatter/duck wildlife when the pack gets loud/close
    const envScale = (this.active ? 1.0 : 0.65) * (1.0 - this.packEnergy * 0.58);
    const windCut = Math.min(0.42, cfg.windFreq / sr);

    for (let i = 0; i < chL.length; i++) {
      // Dual-channel decorrelated stereo-swirling canyon wind gusts (#19)
      const wL = this._rand() * 2 - 1;
      const wR = this._rand() * 2 - 1;
      this.gustPh += (TWO_PI * 0.11) / sr;
      this.panPh += (TWO_PI * 0.065) / sr;
      const gust = 0.72 + 0.34 * Math.sin(this.gustPh) + 0.18 * Math.sin(this.gustPh * 2.37);
      const cutDyn = windCut * (0.85 + 0.35 * gust);
      this.windLpL += (wL - this.windLpL) * cutDyn;
      this.windLpL2 += (this.windLpL - this.windLpL2) * (cutDyn * 0.7);
      this.windLpR += (wR - this.windLpR) * (cutDyn * 1.08);
      this.windLpR2 += (this.windLpR - this.windLpR2) * (cutDyn * 0.74);
      const wPan = 0.5 + 0.25 * Math.sin(this.panPh);
      const wGain = cfg.windGain * gust * (0.7 + this.packEnergy * 0.55);
      let l = (this.windLpL - this.windLpL2 * 0.4) * wGain * (1.1 - wPan * 0.3);
      let r = (this.windLpR - this.windLpR2 * 0.4) * wGain * (0.8 + wPan * 0.3);

      // Subtle creek/water trickle ambience near puddle basins (#19)
      if (this.nearPuddle > 0.04) {
        this.creekLp += (wL - this.creekLp) * 0.26;
        if (--this.creekTimer <= 0) {
          this.creekF = 540 + this._rand() * 680;
          this.creekTimer = Math.floor(sr * (0.045 + this._rand() * 0.08));
        }
        this.creekPh += (TWO_PI * this.creekF) / sr;
        const trickle = ((wL - this.creekLp) * 0.55 + Math.sin(this.creekPh) * 0.16) * this.nearPuddle * 0.022;
        l += trickle * 0.9;
        r += trickle * 1.1;
      }

      if (--this.nextCallSamples <= 0) {
        if (this._rand() < cfg.callRate * envScale + 0.15) this._spawnCall();
        this.nextCallSamples = Math.floor(sr * (1.6 + this._rand() * 3.8));
      }

      for (let v = this.voices.length - 1; v >= 0; v--) {
        const vc = this.voices[v];
        const u = vc.t / vc.dur;
        if (u >= 1) { this.voices.splice(v, 1); continue; }
        let s = 0;
        if (vc.kind === 'bird') {
          const env = Math.sin(Math.PI * u) * (u < 0.5 ? 1 : 0.8);
          const f = vc.f0 + (vc.f1 - vc.f0) * Math.sin(Math.PI * u);
          vc.mph += (TWO_PI * vc.modRate) / sr;
          vc.ph += (TWO_PI * (f + Math.sin(vc.mph) * 145)) / sr;
          // Natural 2-formant bird syrinx timbre (less raw synth feel)
          s = (Math.sin(vc.ph) * 0.72 + Math.sin(vc.ph * 1.98) * 0.22 + wL * 0.04) * env * vc.gain;
        } else if (vc.kind === 'frog') {
          vc.mph += (TWO_PI * vc.modRate) / sr;
          const gate = Math.max(0, Math.sin(vc.mph));
          const env = Math.sin(Math.PI * u) * gate * gate;
          vc.ph += (TWO_PI * vc.f0) / sr;
          s = (Math.sin(vc.ph) + 0.35 * Math.sin(vc.ph * 2.02)) * env * vc.gain;
        } else if (vc.kind === 'howl') {
          const env = Math.pow(Math.sin(Math.PI * u), 1.4);
          const arc = Math.sin(Math.PI * Math.pow(u, 0.72));
          vc.mph += (TWO_PI * 4.8) / sr;
          const f = vc.f0 + (vc.f1 - vc.f0) * arc + Math.sin(vc.mph) * 5.0;
          vc.ph += (TWO_PI * f) / sr;
          // Simple vocal-tract formant harmonic stack
          const raw = Math.sin(vc.ph) * 0.65 + Math.sin(vc.ph * 2) * 0.25 + Math.sin(vc.ph * 3) * 0.1 + wL * 0.04;
          vc.lp += (raw - vc.lp) * 0.16;
          s = vc.lp * env * vc.gain;
        } else if (vc.kind === 'hawk') {
          const env = Math.pow(1 - u, 1.3) * Math.min(1, u * 14);
          const f = vc.f0 + (vc.f1 - vc.f0) * u;
          vc.ph += (TWO_PI * f) / sr;
          s = (Math.sin(vc.ph) * 0.72 + Math.sin(vc.ph * 2.01) * 0.18 + Math.sin(vc.ph * 3.03) * 0.06 + wL * 0.08) * env * vc.gain;
        } else if (vc.kind === 'steam') {
          const env = Math.sin(Math.PI * u);
          vc.lp += (wL - vc.lp) * 0.22;
          s = (wL - vc.lp) * env * vc.gain;
        } else if (vc.kind === 'cicada') {
          vc.mph += (TWO_PI * vc.modRate) / sr;
          const pulse = Math.max(0, Math.sin(vc.mph));
          vc.ph += (TWO_PI * vc.f0) / sr;
          s = Math.sin(vc.ph) * pulse * Math.sin(Math.PI * u) * vc.gain;
        }
        s *= envScale * 0.85;
        const a = (vc.pan + 1) * 0.25 * Math.PI;
        l += s * Math.cos(a);
        r += s * Math.sin(a);
        vc.t += 1 / sr;
      }

      chL[i] = Math.tanh(l);
      if (chR !== chL) chR[i] = Math.tanh(r);
    }
    return true;
  }
}

registerProcessor('biome-fauna-processor', BiomeFaunaProcessor);
