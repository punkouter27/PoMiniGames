// Spatial & Procedural Audio #14: Physical-modeling DSP synth engine
// (FAUST-style modal resonator banks, Karplus-Strong plucked strings, and
// granular gravel/tyre-scrub generators) paired with physicalModelProcessor.js.
// Targets PoMarbleRace, PoCabinet, PoVoxelStrike, and PoBrawl.

export const MODAL_MATERIAL_BANKS = Object.freeze({
    glass: Object.freeze({
        modes: [
            { ratio: 1.0, decaySec: 0.42, amp: 1.0 },
            { ratio: 2.756, decaySec: 0.30, amp: 0.65 },
            { ratio: 5.404, decaySec: 0.18, amp: 0.40 },
            { ratio: 8.933, decaySec: 0.11, amp: 0.22 },
        ],
        baseFreqHz: 1180,
    }),
    metal: Object.freeze({
        modes: [
            { ratio: 1.0, decaySec: 0.75, amp: 1.0 },
            { ratio: 1.58, decaySec: 0.58, amp: 0.72 },
            { ratio: 2.34, decaySec: 0.44, amp: 0.50 },
            { ratio: 3.91, decaySec: 0.28, amp: 0.30 },
        ],
        baseFreqHz: 420,
    }),
    stone: Object.freeze({
        modes: [
            { ratio: 1.0, decaySec: 0.14, amp: 1.0 },
            { ratio: 1.87, decaySec: 0.09, amp: 0.55 },
            { ratio: 3.12, decaySec: 0.05, amp: 0.28 },
        ],
        baseFreqHz: 310,
    }),
    wood: Object.freeze({
        modes: [
            { ratio: 1.0, decaySec: 0.19, amp: 1.0 },
            { ratio: 2.21, decaySec: 0.12, amp: 0.48 },
            { ratio: 3.85, decaySec: 0.07, amp: 0.20 },
        ],
        baseFreqHz: 260,
    }),
});

/**
 * Offline / deterministic modal-bank impact synthesizer (also mirrored in the AudioWorklet).
 */
export function renderModalImpact(material = 'glass', options = {}) {
    const bank = MODAL_MATERIAL_BANKS[material] ?? MODAL_MATERIAL_BANKS.glass;
    const sampleRate = options.sampleRate ?? 48000;
    const durationSec = options.durationSec ?? 0.35;
    const pitchScale = options.pitchScale ?? 1.0;
    const velocity = Math.max(0.05, Math.min(1.0, options.velocity ?? 0.8));
    const n = Math.max(64, Math.floor(durationSec * sampleRate));
    const out = new Float32Array(n);

    for (const mode of bank.modes) {
        const freq = bank.baseFreqHz * mode.ratio * pitchScale;
        const omega = (2 * Math.PI * freq) / sampleRate;
        const decay = -6.907755 / Math.max(0.02, mode.decaySec);
        const amp = mode.amp * velocity * 0.35;
        for (let i = 0; i < n; i++) {
            const t = i / sampleRate;
            out[i] += Math.sin(omega * i) * Math.exp(decay * t) * amp;
        }
    }
    return out;
}

/**
 * Karplus-Strong physical string / resonant impact generator.
 */
export function renderKarplusStrong(freqHz = 220, options = {}) {
    const sampleRate = options.sampleRate ?? 48000;
    const durationSec = options.durationSec ?? 0.5;
    const damping = Math.max(0.9, Math.min(0.999, options.damping ?? 0.992));
    const period = Math.max(2, Math.round(sampleRate / Math.max(30, freqHz)));
    const n = Math.max(period * 2, Math.floor(durationSec * sampleRate));
    const ring = new Float32Array(period);
    const out = new Float32Array(n);

    // Deterministic excitation burst
    let seed = 0x9E3779B9;
    for (let i = 0; i < period; i++) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        ring[i] = (seed / 0xFFFFFFFF) * 2 - 1;
    }

    let ptr = 0;
    for (let i = 0; i < n; i++) {
        const cur = ring[ptr];
        const next = ring[(ptr + 1) % period];
        out[i] = cur;
        ring[ptr] = 0.5 * (cur + next) * damping;
        ptr = (ptr + 1) % period;
    }
    return out;
}

/**
 * Controller for the physical-modeling AudioWorklet node.
 */
export class PhysicalModelSynth {
    constructor(audioContext = null) {
        this.ctx = audioContext;
        this.node = null;
        this.workletLoaded = false;
    }

    async init(workletUrl = '/js/worklets/physicalModelProcessor.js') {
        if (!this.ctx || !this.ctx.audioWorklet) return false;
        if (!this.workletLoaded) {
            await this.ctx.audioWorklet.addModule(workletUrl);
            this.workletLoaded = true;
        }
        this.node = new AudioWorkletNode(this.ctx, 'po-physical-model', {
            numberOfInputs: 0,
            numberOfOutputs: 1,
            outputChannelCount: [2],
        });
        return true;
    }

    triggerImpact(material = 'glass', velocity = 0.8, pitchScale = 1.0, pan = 0) {
        const bank = MODAL_MATERIAL_BANKS[material] ?? MODAL_MATERIAL_BANKS.glass;
        if (this.node?.port) {
            this.node.port.postMessage({
                type: 'modal',
                baseFreqHz: bank.baseFreqHz * pitchScale,
                modes: bank.modes,
                velocity,
                pan,
            });
        }
        return { material, velocity, pitchScale, pan };
    }

    setSurfaceScrub(intensity = 0, roughness = 0.5) {
        if (this.node?.port) {
            this.node.port.postMessage({ type: 'scrub', intensity, roughness });
        }
    }
}
