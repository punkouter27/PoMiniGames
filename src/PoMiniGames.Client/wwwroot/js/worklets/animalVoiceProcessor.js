/* global AudioWorkletProcessor, registerProcessor, sampleRate */
// animalVoiceProcessor.js — Bio-Acoustic Procedural Animal Synthesizer (MetaSounds Grain Player equivalent).
// Off-main-thread AudioWorklet combining:
//   1. Rosenberg glottal-pulse oscillator with subharmonic fold jitter (roughness) & pitch glide/vibrato
//   2. 3-band dynamic formant bandpass filter bank (F1, F2, F3 scaled by vocal-tract mass/age/arousal)
//   3. Hann-windowed micro-grain generator (bird syrinx warbles, wing-rush, hoof/foot thumps, growls)
//
// Zero heap allocations inside process(). Fixed pool of 8 voices with energy-priority stealing.

const MAX_VOICES = 8;
const TWO_PI = Math.PI * 2;

function createVoice() {
    return {
        active: false,
        ageSec: 0,
        durSec: 0.5,
        phase: 0,
        subPhase: 0,
        vibPhase: 0,
        grainPhase: 0,
        grainRateHz: 0,
        grainMix: 0,
        f0Start: 220,
        f0Peak: 330,
        f0End: 180,
        peakAt: 0.35,
        vibRateHz: 5.0,
        vibDepth: 0.015,
        roughness: 0.1,
        gain: 0.25,
        pan: 0,
        noiseMix: 0.1,
        // 3 formant biquad/SVF states (bp, lp)
        f1Hz: 500, f1Q: 4.5, f1Bp: 0, f1Lp: 0,
        f2Hz: 1100, f2Q: 6.0, f2Bp: 0, f2Lp: 0,
        f3Hz: 2400, f3Q: 5.0, f3Bp: 0, f3Lp: 0,
        rng: 1337,
    };
}

class AnimalVoiceProcessor extends AudioWorkletProcessor {
    constructor() {
        super();
        this.voices = Array.from({ length: MAX_VOICES }, (_, i) => {
            const v = createVoice();
            v.rng = (0x9E3779B9 ^ (i * 2654435761)) >>> 0;
            return v;
        });
        this.port.onmessage = (e) => {
            const msg = e.data;
            if (msg && msg.type === 'trigger' && msg.params) {
                this._trigger(msg.params);
            }
        };
    }

    _nextNoise(v) {
        let s = v.rng;
        s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
        v.rng = s;
        return (s / 2147483648) - 1;
    }

    _trigger(p) {
        // Choose free voice, or steal the lowest remaining energy voice.
        let slot = this.voices[0];
        let bestScore = Infinity;
        for (let i = 0; i < MAX_VOICES; i++) {
            const v = this.voices[i];
            if (!v.active) { slot = v; break; }
            const rem = 1 - Math.min(1, v.ageSec / Math.max(0.05, v.durSec));
            const score = v.gain * rem;
            if (score < bestScore) { bestScore = score; slot = v; }
        }
        slot.active = true;
        slot.ageSec = 0;
        slot.durSec = Math.max(0.04, p.durSec ?? 0.5);
        slot.phase = 0;
        slot.subPhase = 0;
        slot.vibPhase = 0;
        slot.grainPhase = 0;
        slot.grainRateHz = p.grainRateHz ?? 0;
        slot.grainMix = p.grainMix ?? 0;
        slot.f0Start = p.f0Start ?? 220;
        slot.f0Peak = p.f0Peak ?? slot.f0Start;
        slot.f0End = p.f0End ?? slot.f0Start;
        slot.peakAt = Math.max(0.05, Math.min(0.95, p.peakAt ?? 0.35));
        slot.vibRateHz = p.vibRateHz ?? 5.0;
        slot.vibDepth = p.vibDepth ?? 0.015;
        slot.roughness = p.roughness ?? 0.1;
        slot.gain = Math.max(0, Math.min(1, p.gain ?? 0.25));
        slot.pan = Math.max(-1, Math.min(1, p.pan ?? 0));
        slot.noiseMix = Math.max(0, Math.min(1, p.noiseMix ?? 0.12));
        slot.f1Hz = p.f1Hz ?? 500; slot.f1Q = p.f1Q ?? 4.5;
        slot.f2Hz = p.f2Hz ?? 1100; slot.f2Q = p.f2Q ?? 6.0;
        slot.f3Hz = p.f3Hz ?? 2400; slot.f3Q = p.f3Q ?? 5.0;
        slot.f1Bp = slot.f1Lp = slot.f2Bp = slot.f2Lp = slot.f3Bp = slot.f3Lp = 0;
    }

    process(_inputs, outputs) {
        const output = outputs[0];
        if (!output || output.length === 0) return true;
        const left = output[0];
        const right = output[1] || left;
        const len = left.length;
        const sr = sampleRate;
        const dt = 1 / sr;

        for (let i = 0; i < len; i++) {
            left[i] = 0;
            if (right !== left) right[i] = 0;
        }

        for (let vi = 0; vi < MAX_VOICES; vi++) {
            const v = this.voices[vi];
            if (!v.active) continue;

            // Block-rate SVF coefficients for F1, F2, F3
            const f1c = Math.min(0.85, 2 * Math.sin(Math.PI * Math.min(sr * 0.42, v.f1Hz) / sr));
            const f1q = 1 / Math.max(0.5, v.f1Q);
            const f2c = Math.min(0.85, 2 * Math.sin(Math.PI * Math.min(sr * 0.42, v.f2Hz) / sr));
            const f2q = 1 / Math.max(0.5, v.f2Q);
            const f3c = Math.min(0.85, 2 * Math.sin(Math.PI * Math.min(sr * 0.42, v.f3Hz) / sr));
            const f3q = 1 / Math.max(0.5, v.f3Q);

            const panAngle = (v.pan + 1) * 0.25 * Math.PI;
            const gL = Math.cos(panAngle) * v.gain;
            const gR = Math.sin(panAngle) * v.gain;

            for (let i = 0; i < len; i++) {
                v.ageSec += dt;
                const u = v.ageSec / v.durSec;
                if (u >= 1) { v.active = false; break; }

                // Smooth attack / release envelope
                const atk = Math.min(1, u / Math.max(0.02, v.peakAt * 0.4));
                const rel = Math.min(1, (1 - u) / 0.28);
                const env = atk * rel;

                // Pitch contour (rise to peak, settle to end) + vibrato after rise
                let f0;
                if (u < v.peakAt) {
                    const t = u / v.peakAt;
                    f0 = v.f0Start + (v.f0Peak - v.f0Start) * t;
                } else {
                    const t = (u - v.peakAt) / Math.max(0.01, 1 - v.peakAt);
                    f0 = v.f0Peak + (v.f0End - v.f0Peak) * t;
                }
                v.vibPhase += v.vibRateHz * dt;
                if (v.vibPhase > 1) v.vibPhase -= 1;
                const vibRamp = Math.min(1, u / 0.4);
                f0 *= 1 + Math.sin(v.vibPhase * TWO_PI) * v.vibDepth * vibRamp;

                // Rosenberg glottal pulse (0..0.4 opening cosine, 0.4..0.56 closing sine, rest closed)
                v.phase += f0 * dt;
                if (v.phase >= 1) v.phase -= 1;
                let glottal = 0;
                if (v.phase < 0.4) glottal = 0.5 * (1 - Math.cos(Math.PI * v.phase / 0.4));
                else if (v.phase < 0.56) glottal = Math.cos(Math.PI * 0.5 * (v.phase - 0.4) / 0.16);

                // Subharmonic fold jitter (wolf growl / mule bray roughness)
                let rough = 0;
                if (v.roughness > 0.01) {
                    v.subPhase += f0 * 0.5 * dt;
                    if (v.subPhase >= 1) v.subPhase -= 1;
                    rough = Math.sin(v.subPhase * TWO_PI) * v.roughness * 0.45;
                }

                const noise = this._nextNoise(v);
                // Hann-windowed micro-grain generator (bird chirps, wing-rush, hoof cadence)
                let grain = 0;
                if (v.grainMix > 0.01 && v.grainRateHz > 0) {
                    v.grainPhase += v.grainRateHz * dt;
                    if (v.grainPhase >= 1) v.grainPhase -= 1;
                    const win = 0.5 * (1 - Math.cos(TWO_PI * v.grainPhase));
                    grain = (Math.sin(v.phase * TWO_PI) * 0.55 + noise * 0.45) * win * v.grainMix;
                }

                const exc = (glottal * (1 - v.noiseMix) + noise * v.noiseMix + rough) * (1 - v.grainMix * 0.5) + grain;

                // Parallel 3-band formant filter bank (SVF bandpass)
                v.f1Lp += f1c * v.f1Bp;
                const f1Hp = exc - v.f1Lp - f1q * v.f1Bp;
                v.f1Bp += f1c * f1Hp;

                v.f2Lp += f2c * v.f2Bp;
                const f2Hp = exc - v.f2Lp - f2q * v.f2Bp;
                v.f2Bp += f2c * f2Hp;

                v.f3Lp += f3c * v.f3Bp;
                const f3Hp = exc - v.f3Lp - f3q * v.f3Bp;
                v.f3Bp += f3c * f3Hp;

                const sample = Math.tanh((v.f1Bp * 0.55 + v.f2Bp * 0.35 + v.f3Bp * 0.18) * env * 1.4);
                left[i] += sample * gL;
                if (right !== left) right[i] += sample * gR;
            }
        }
        return true;
    }
}

registerProcessor('po-animal-voice', AnimalVoiceProcessor);
