// Spatial & Procedural Audio #13: Procedural Impulse-Response Convolution &
// Acoustic-Zone Mixer. Synthesizes deterministic stereo impulse responses for
// grandstand, rotunda, crypt, house_room, paper_dojo, neon_alley, gym, and open
// spaces with glitch-free crossfading across PoCabinet, PoCapitol, and PoFighter.

export const ACOUSTIC_ZONE_PRESETS = Object.freeze({
    open: Object.freeze({ rt60: 0.35, preDelayMs: 6, dampHz: 7000, wet: 0.08, erDensity: 4 }),
    grandstand: Object.freeze({ rt60: 1.45, preDelayMs: 28, dampHz: 4200, wet: 0.28, erDensity: 12 }),
    rotunda: Object.freeze({ rt60: 3.1, preDelayMs: 36, dampHz: 3200, wet: 0.42, erDensity: 18 }),
    crypt: Object.freeze({ rt60: 2.2, preDelayMs: 18, dampHz: 2400, wet: 0.38, erDensity: 16 }),
    house_room: Object.freeze({ rt60: 0.55, preDelayMs: 5, dampHz: 5200, wet: 0.22, erDensity: 10 }),
    paper_dojo: Object.freeze({ rt60: 0.85, preDelayMs: 10, dampHz: 4800, wet: 0.24, erDensity: 10 }),
    neon_alley: Object.freeze({ rt60: 1.35, preDelayMs: 22, dampHz: 5600, wet: 0.30, erDensity: 14 }),
    gym: Object.freeze({ rt60: 1.85, preDelayMs: 20, dampHz: 3800, wet: 0.34, erDensity: 15 }),
});

function mulberry32(seed) {
    let a = seed >>> 0;
    return () => {
        a |= 0; a = (a + 0x6D2B79F5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/**
 * Generates a deterministic stereo impulse response (Float32Array left & right)
 * for a named acoustic zone, with early reflection taps + exponentially decaying
 * low-pass damped velvet/Gaussian tail.
 */
export function synthesizeImpulseResponse(zoneName, sampleRate = 48000) {
    const preset = ACOUSTIC_ZONE_PRESETS[zoneName] ?? ACOUSTIC_ZONE_PRESETS.open;
    const length = Math.max(256, Math.floor(preset.rt60 * sampleRate));
    const left = new Float32Array(length);
    const right = new Float32Array(length);
    const rand = mulberry32(zoneName.split('').reduce((acc, c) => acc * 31 + c.charCodeAt(0), 1337));

    const preDelaySamples = Math.min(length - 1, Math.floor((preset.preDelayMs / 1000) * sampleRate));
    // Early reflections
    for (let k = 0; k < preset.erDensity; k++) {
        const tap = preDelaySamples + Math.floor(((k + 1) / (preset.erDensity + 1)) * Math.min(length - preDelaySamples - 1, sampleRate * 0.08));
        const gain = (0.7 / Math.sqrt(k + 1)) * (rand() > 0.5 ? 1 : -1);
        left[tap] += gain * (0.7 + rand() * 0.3);
        right[Math.min(length - 1, tap + Math.floor(rand() * 14))] += gain * (0.7 + rand() * 0.3);
    }

    // Late reverberation tail with one-pole air absorption damping
    const decayRate = -6.907755 / Math.max(0.05, preset.rt60); // ln(0.001) / RT60
    const alpha = Math.min(1, (2 * Math.PI * preset.dampHz) / sampleRate);
    let lpL = 0;
    let lpR = 0;
    for (let i = preDelaySamples; i < length; i++) {
        const t = (i - preDelaySamples) / sampleRate;
        const env = Math.exp(decayRate * t);
        const nL = (rand() * 2 - 1) * env;
        const nR = (rand() * 2 - 1) * env;
        lpL += (nL - lpL) * alpha;
        lpR += (nR - lpR) * alpha;
        left[i] += lpL * 0.35;
        right[i] += lpR * 0.35;
    }

    return { left, right, sampleRate, preset, zoneName };
}

/**
 * Crossfading acoustic-zone mixer for WebAudio ConvolverNodes (or headless verification).
 */
export class AcousticZoneMixer {
    constructor(audioContext = null) {
        this.ctx = audioContext;
        this.currentZone = 'open';
        this.targetZone = 'open';
        this.crossfadeProgress = 1.0;
        this.irCache = new Map();
    }

    getOrSynthesizeIR(zoneName, sampleRate = this.ctx?.sampleRate ?? 48000) {
        const key = `${zoneName}@${sampleRate}`;
        if (!this.irCache.has(key)) {
            this.irCache.set(key, synthesizeImpulseResponse(zoneName, sampleRate));
        }
        return this.irCache.get(key);
    }

    setZone(zoneName, fadeSec = 0.45) {
        const resolved = ACOUSTIC_ZONE_PRESETS[zoneName] ? zoneName : 'open';
        if (resolved === this.targetZone) return this.getOrSynthesizeIR(resolved);
        this.currentZone = this.targetZone;
        this.targetZone = resolved;
        this.crossfadeProgress = fadeSec <= 0 ? 1.0 : 0.0;
        return this.getOrSynthesizeIR(resolved);
    }

    stepCrossfade(dt, fadeSec = 0.45) {
        if (this.crossfadeProgress >= 1.0) return 1.0;
        this.crossfadeProgress = Math.min(1.0, this.crossfadeProgress + dt / Math.max(0.01, fadeSec));
        if (this.crossfadeProgress >= 1.0) this.currentZone = this.targetZone;
        return this.crossfadeProgress;
    }

    getWetMix() {
        const a = ACOUSTIC_ZONE_PRESETS[this.currentZone]?.wet ?? 0.1;
        const b = ACOUSTIC_ZONE_PRESETS[this.targetZone]?.wet ?? 0.1;
        return a + (b - a) * this.crossfadeProgress;
    }
}
