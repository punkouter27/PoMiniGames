// animalAudio.js — Bio-Acoustic Procedural Animal Synthesizer API (Item 17).
// Pure-math vocal-tract & grain parameter mapper + lazy AudioWorklet bridge
// (js/worklets/animalVoiceProcessor.js) with graceful WebAudio fallback.
// Supports: wolf, deer, rabbit, bird, flock, mule, wampus, eagle, elephant, bull, hawk, grizzly, rattlesnake, mustang.

export const ANIMAL_SPECIES_PROFILES = Object.freeze({
    wolf: Object.freeze({
        bodyMassKg: 42, f0Base: 320, f1: 480, f2: 1050, f3: 2350,
        calls: {
            howl: { durSec: 2.1, f0Mul: [0.82, 1.32, 0.86], peakAt: 0.34, vibRateHz: 5.2, vibDepth: 0.02, roughness: 0.08, noiseMix: 0.12, grainRateHz: 0, grainMix: 0 },
            growl: { durSec: 0.75, f0Mul: [0.35, 0.32, 0.28], peakAt: 0.25, vibRateHz: 18, vibDepth: 0.04, roughness: 0.75, noiseMix: 0.35, grainRateHz: 24, grainMix: 0.25 },
        },
    }),
    deer: Object.freeze({
        bodyMassKg: 75, f0Base: 250, f1: 560, f2: 1220, f3: 2550,
        calls: {
            bark: { durSec: 0.22, f0Mul: [1.08, 1.15, 0.62], peakAt: 0.22, vibRateHz: 6.5, vibDepth: 0.015, roughness: 0.22, noiseMix: 0.28, grainRateHz: 0, grainMix: 0 },
            grunt: { durSec: 0.45, f0Mul: [0.55, 0.50, 0.42], peakAt: 0.30, vibRateHz: 9.0, vibDepth: 0.02, roughness: 0.48, noiseMix: 0.22, grainRateHz: 14, grainMix: 0.2 },
        },
    }),
    rabbit: Object.freeze({
        bodyMassKg: 2.0, f0Base: 760, f1: 920, f2: 2150, f3: 3600,
        calls: {
            thump: { durSec: 0.14, f0Mul: [0.16, 0.12, 0.07], peakAt: 0.12, vibRateHz: 0, vibDepth: 0, roughness: 0.05, noiseMix: 0.65, grainRateHz: 14, grainMix: 0.85 },
            squeak: { durSec: 0.18, f0Mul: [1.1, 1.35, 0.95], peakAt: 0.35, vibRateHz: 12, vibDepth: 0.025, roughness: 0.1, noiseMix: 0.12, grainRateHz: 22, grainMix: 0.3 },
        },
    }),
    bird: Object.freeze({
        bodyMassKg: 0.08, f0Base: 1950, f1: 2100, f2: 3800, f3: 5400,
        calls: {
            chirp: { durSec: 0.24, f0Mul: [0.9, 1.45, 1.05], peakAt: 0.45, vibRateHz: 22, vibDepth: 0.045, roughness: 0.02, noiseMix: 0.05, grainRateHz: 18, grainMix: 0.55 },
            alarm: { durSec: 0.32, f0Mul: [1.2, 1.6, 1.15], peakAt: 0.3, vibRateHz: 32, vibDepth: 0.06, roughness: 0.08, noiseMix: 0.08, grainRateHz: 28, grainMix: 0.7 },
        },
    }),
    flock: Object.freeze({
        bodyMassKg: 0.12, f0Base: 1550, f1: 900, f2: 2100, f3: 3900,
        calls: {
            wingRush: { durSec: 0.85, f0Mul: [0.5, 0.6, 0.4], peakAt: 0.35, vibRateHz: 8, vibDepth: 0.02, roughness: 0.1, noiseMix: 0.82, grainRateHz: 12, grainMix: 0.92 },
        },
    }),
    mule: Object.freeze({
        bodyMassKg: 320, f0Base: 195, f1: 420, f2: 980, f3: 2250,
        calls: {
            bray: { durSec: 0.68, f0Mul: [0.85, 1.55, 0.65], peakAt: 0.38, vibRateHz: 14, vibDepth: 0.05, roughness: 0.58, noiseMix: 0.2, grainRateHz: 16, grainMix: 0.32 },
            servo: { durSec: 0.28, f0Mul: [1.2, 1.75, 1.1], peakAt: 0.45, vibRateHz: 24, vibDepth: 0.02, roughness: 0.3, noiseMix: 0.12, grainRateHz: 32, grainMix: 0.45 },
        },
    }),
    wampus: Object.freeze({
        bodyMassKg: 95, f0Base: 160, f1: 360, f2: 880, f3: 1900,
        calls: {
            warble: { durSec: 0.95, f0Mul: [0.75, 1.85, 0.55], peakAt: 0.52, vibRateHz: 9.5, vibDepth: 0.12, roughness: 0.42, noiseMix: 0.18, grainRateHz: 11, grainMix: 0.48 },
        },
    }),
    eagle: Object.freeze({
        bodyMassKg: 5.5, f0Base: 1650, f1: 2200, f2: 3900, f3: 5600,
        calls: {
            screech: { durSec: 0.62, f0Mul: [1.35, 1.05, 0.72], peakAt: 0.22, vibRateHz: 28, vibDepth: 0.04, roughness: 0.28, noiseMix: 0.16, grainRateHz: 24, grainMix: 0.3 },
        },
    }),
    elephant: Object.freeze({
        bodyMassKg: 4800, f0Base: 145, f1: 380, f2: 1120, f3: 2450,
        calls: {
            trumpet: { durSec: 0.85, f0Mul: [0.92, 1.62, 1.25], peakAt: 0.38, vibRateHz: 14, vibDepth: 0.055, roughness: 0.52, noiseMix: 0.24, grainRateHz: 20, grainMix: 0.35 },
        },
    }),
    bull: Object.freeze({
        bodyMassKg: 820, f0Base: 115, f1: 310, f2: 820, f3: 1850,
        calls: {
            snort: { durSec: 0.38, f0Mul: [0.95, 0.72, 0.48], peakAt: 0.18, vibRateHz: 18, vibDepth: 0.05, roughness: 0.72, noiseMix: 0.68, grainRateHz: 26, grainMix: 0.55 },
        },
    }),
    hawk: Object.freeze({
        bodyMassKg: 1.4, f0Base: 2150, f1: 2600, f2: 4300, f3: 6000,
        calls: {
            swoop: { durSec: 0.48, f0Mul: [1.45, 0.92, 0.62], peakAt: 0.2, vibRateHz: 18, vibDepth: 0.035, roughness: 0.18, noiseMix: 0.22, grainRateHz: 16, grainMix: 0.25 },
        },
    }),
    grizzly: Object.freeze({
        bodyMassKg: 340, f0Base: 125, f1: 340, f2: 880, f3: 1920,
        calls: {
            roar: { durSec: 0.88, f0Mul: [0.85, 1.28, 0.64], peakAt: 0.3, vibRateHz: 22, vibDepth: 0.07, roughness: 0.82, noiseMix: 0.38, grainRateHz: 28, grainMix: 0.45 },
        },
    }),
    rattlesnake: Object.freeze({
        bodyMassKg: 2.2, f0Base: 2400, f1: 3200, f2: 5200, f3: 7000,
        calls: {
            rattle: { durSec: 0.42, f0Mul: [1.0, 1.08, 0.92], peakAt: 0.25, vibRateHz: 52, vibDepth: 0.06, roughness: 0.9, noiseMix: 0.88, grainRateHz: 48, grainMix: 0.92 },
        },
    }),
    mustang: Object.freeze({
        bodyMassKg: 460, f0Base: 410, f1: 720, f2: 1680, f3: 2950,
        calls: {
            whinny: { durSec: 0.72, f0Mul: [1.15, 1.55, 0.78], peakAt: 0.28, vibRateHz: 13, vibDepth: 0.06, roughness: 0.34, noiseMix: 0.2, grainRateHz: 18, grainMix: 0.28 },
        },
    }),
});

/**
 * Pure-math continuous bio-acoustic parameter mapper.
 * Scales fundamental pitch & vocal-tract formants by bodyMass^(-1/3), age, arousal, fear & distance.
 */
export function computeAnimalVoiceParams(species = 'wolf', callKind = null, state = {}) {
    const prof = ANIMAL_SPECIES_PROFILES[species] ?? ANIMAL_SPECIES_PROFILES.wolf;
    const callKeys = Object.keys(prof.calls);
    const call = prof.calls[callKind] ?? prof.calls[callKeys[0]];

    const massRatio = Math.max(0.25, Number(state.bodyMassKg ?? prof.bodyMassKg) / prof.bodyMassKg);
    const tractScale = 1 / Math.cbrt(massRatio); // larger mass -> lower pitch & formants
    const age = Math.max(0.1, Math.min(2.0, Number(state.age ?? 1.0)));
    const agePitch = 1.25 - 0.3 * Math.min(1.5, age);
    const arousal = Math.max(0, Math.min(1, Number(state.arousal ?? 0.5)));
    const fear = Math.max(0, Math.min(1, Number(state.fear ?? 0.0)));
    const distance = Math.max(0, Number(state.distance ?? 10));
    const pan = Math.max(-1, Math.min(1, Number(state.pan ?? 0)));

    const f0Scale = tractScale * agePitch * (0.9 + arousal * 0.25 + fear * 0.22);
    const distAtten = 1 / (1 + distance * 0.045);
    const baseGain = (0.18 + arousal * 0.22 + fear * 0.14) * distAtten;

    return {
        species,
        callKind: callKind ?? callKeys[0],
        durSec: call.durSec * (1.0 - fear * 0.2),
        f0Start: prof.f0Base * call.f0Mul[0] * f0Scale,
        f0Peak: prof.f0Base * call.f0Mul[1] * f0Scale,
        f0End: prof.f0Base * call.f0Mul[2] * f0Scale,
        peakAt: call.peakAt,
        vibRateHz: call.vibRateHz * (1 + arousal * 0.25),
        vibDepth: call.vibDepth * (1 + fear * 0.6),
        roughness: Math.min(1, call.roughness + arousal * 0.25),
        noiseMix: Math.min(1, call.noiseMix + fear * 0.12),
        grainRateHz: call.grainRateHz * (1 + arousal * 0.2),
        grainMix: call.grainMix,
        f1Hz: prof.f1 * tractScale * (0.95 + arousal * 0.18),
        f1Q: 4.5,
        f2Hz: prof.f2 * tractScale * (0.95 + arousal * 0.22),
        f2Q: 6.0,
        f3Hz: prof.f3 * tractScale,
        f3Q: 5.0,
        gain: Math.max(0, Math.min(1, baseGain)),
        pan,
    };
}

/**
 * Lazy AudioWorklet host for bio-acoustic animal vocalizations (<15 ms trigger latency).
 */
export class BioAcousticSynthesizer {
    constructor(audioContext = null, workletUrl = 'js/worklets/animalVoiceProcessor.js') {
        this.ctx = audioContext;
        this.workletUrl = workletUrl;
        this.node = null;
        this.ready = false;
        this.loading = null;
        this.maxVoices = 8;
        this.triggeredCount = 0;
    }

    async init(audioContext = null, destination = null) {
        if (audioContext) this.ctx = audioContext;
        if (!this.ctx?.audioWorklet?.addModule) return false;
        if (this.ready) return true;
        if (this.loading) return this.loading;
        this.loading = this.ctx.audioWorklet.addModule(this.workletUrl)
            .then(() => {
                if (!this.ctx) return false;
                this.node = new AudioWorkletNode(this.ctx, 'po-animal-voice', {
                    numberOfInputs: 0,
                    numberOfOutputs: 1,
                    outputChannelCount: [2],
                });
                this.node.connect(destination ?? this.ctx.destination);
                this.ready = true;
                return true;
            })
            .catch(() => {
                this.ready = false;
                return false;
            });
        return this.loading;
    }

    trigger(species, callKind, state = {}) {
        const params = computeAnimalVoiceParams(species, callKind, state);
        if (this.ready && this.node?.port) {
            this.node.port.postMessage({ type: 'trigger', params });
            this.triggeredCount++;
            return { played: true, backend: 'worklet', params };
        }
        return { played: false, backend: 'fallback-needed', params };
    }

    dispose() {
        try { this.node?.disconnect(); } catch { /* already gone */ }
        this.node = null;
        this.ready = false;
        this.loading = null;
    }
}
