// Section 2C: Procedural & Reactive Audio Suite (Items 17–20)
// Zero-allocation audio-parameter mappers (< 15 ms trigger latency) coupled to
// continuous simulation state (speed, slip, kinetic energy, tension, Doppler, zones).

import { PhysicalModelSynth } from '../faustPhysicalDsp.js';
import { HrtfSpatializer } from '../hrtfSpatializer.js';
import { AcousticZoneMixer } from '../acousticZones.js';
export { BioAcousticSynthesizer, computeAnimalVoiceParams, ANIMAL_SPECIES_PROFILES } from '../animalAudio.js';

const SURFACE_AUDIO = Object.freeze({
    tarmac: { baseHz: 420, squealBias: 1.0, roughness: 0.25 },
    wet: { baseHz: 1150, squealBias: 0.35, roughness: 0.55 },
    gravel: { baseHz: 680, squealBias: 0.1, roughness: 0.92 },
    sand: { baseHz: 520, squealBias: 0.05, roughness: 0.85 },
    ice: { baseHz: 1680, squealBias: 0.65, roughness: 0.15 },
    glass: { baseHz: 1320, squealBias: 0.45, roughness: 0.12 },
});

/**
 * Item 17: Continuous velocity- & slip-coupled surface contact synth mapper.
 */
export class SurfaceContactSynth {
    constructor(radiusMeters = 0.075) {
        this.radiusMeters = Math.max(0.01, radiusMeters);
        this.smoothRollHz = 0;
        this.smoothSqueal = 0;
    }

    evaluate({ speed = 0, slipRatio = 0, load = 1.0, surface = 'tarmac' } = {}) {
        const prof = SURFACE_AUDIO[surface] ?? SURFACE_AUDIO.tarmac;
        const absSpeed = Math.max(0, Number(speed) || 0);
        const absSlip = Math.max(0, Math.min(1, Math.abs(Number(slipRatio) || 0)));
        const clampedLoad = Math.max(0, Math.min(2, Number(load) || 0));

        // Rolling modulation frequency: f = v / (2 * pi * r)
        const targetRollHz = absSpeed / (2 * Math.PI * this.radiusMeters);
        this.smoothRollHz += (targetRollHz - this.smoothRollHz) * 0.25;

        const frictionCenterHz = prof.baseHz * (0.7 + Math.min(2.0, absSpeed * 0.08));
        const targetSqueal = Math.max(0, (absSlip - 0.12) * 1.4) * prof.squealBias * Math.min(1, clampedLoad);
        this.smoothSqueal += (targetSqueal - this.smoothSqueal) * 0.2;

        return {
            rollModHz: this.smoothRollHz,
            frictionCenterHz,
            roughness: prof.roughness,
            squealGain: Math.min(1, this.smoothSqueal),
            bedGain: Math.min(1, (absSpeed / 18) * Math.sqrt(clampedLoad)),
        };
    }
}

/**
 * Item 18: Energy- & mass-scaled modal physical impact bank with voice-stealing priority.
 */
export class EnergyModalImpactBank {
    constructor(maxVoices = 8, audioContext = null) {
        this.maxVoices = maxVoices;
        this.synth = new PhysicalModelSynth(audioContext);
        this.activeVoices = [];
    }

    trigger({ mass = 1.0, impactSpeed = 4.0, material = 'glass', pan = 0, nowMs = 0 } = {}) {
        // Kinetic energy E = 0.5 * m * v^2
        const energyJ = 0.5 * Math.max(0.05, mass) * impactSpeed * impactSpeed;
        const velocity = Math.min(1, Math.max(0.05, Math.log1p(energyJ) / Math.log1p(80)));
        const pitchScale = Math.max(0.65, Math.min(1.45, 1.0 / Math.cbrt(Math.max(0.1, mass))));

        // Prune expired voices (> 320 ms old)
        this.activeVoices = this.activeVoices.filter((v) => nowMs - v.startedMs < 320);

        if (this.activeVoices.length >= this.maxVoices) {
            // Voice stealing: drop the quietest active voice only if this impact is louder
            let minIdx = 0;
            for (let i = 1; i < this.activeVoices.length; i++) {
                if (this.activeVoices[i].velocity < this.activeVoices[minIdx].velocity) minIdx = i;
            }
            if (velocity <= this.activeVoices[minIdx].velocity) {
                return { played: false, stolen: false, energyJ, velocity };
            }
            this.activeVoices.splice(minIdx, 1);
            this.synth.triggerImpact(material, velocity, pitchScale, pan);
            this.activeVoices.push({ material, velocity, pitchScale, startedMs: nowMs });
            return { played: true, stolen: true, energyJ, velocity, pitchScale };
        }

        this.synth.triggerImpact(material, velocity, pitchScale, pan);
        this.activeVoices.push({ material, velocity, pitchScale, startedMs: nowMs });
        return { played: true, stolen: false, energyJ, velocity, pitchScale };
    }
}

/**
 * Item 19: Simulation-driven adaptive tension & crowd-energy mixer with bar-quantized
 * stem crossfades and -8 dB / 180 ms transient bed ducking.
 */
export class AdaptiveTensionDirector {
    constructor(bpm = 128) {
        this.bpm = bpm;
        this.barSec = (60 / bpm) * 4;
        this.duckRemainingSec = 0;
        this.duckDepthDb = -8;
        this.duckDurationSec = 0.18;
        this.currentStems = { pad: 1, bass: 0, drums: 0, lead: 0 };
        this.pendingStems = null;
    }

    evaluateTension({ rankRatio = 0.5, clockUrgency = 0, healthDeficit = 0, comboCount = 0, crowdPressure = 0 } = {}) {
        const raw =
            (1 - Math.max(0, Math.min(1, rankRatio))) * 0.35 +
            Math.max(0, Math.min(1, clockUrgency)) * 0.30 +
            Math.max(0, Math.min(1, healthDeficit)) * 0.25 +
            Math.min(1, comboCount / 6) * 0.20 +
            Math.min(1, crowdPressure) * 0.25;
        const tension = Math.max(0, Math.min(1, raw));

        this.pendingStems = {
            pad: 1.0,
            bass: tension > 0.2 ? Math.min(1, (tension - 0.15) * 1.4) : 0,
            drums: tension > 0.45 ? Math.min(1, (tension - 0.4) * 1.8) : 0,
            lead: tension > 0.72 ? Math.min(1, (tension - 0.68) * 2.5) : 0,
        };
        return { tension, crowdSwell: Math.min(1, 0.2 + tension * 0.8), pendingStems: this.pendingStems };
    }

    triggerTransientDuck() {
        this.duckRemainingSec = this.duckDurationSec;
    }

    step(dt, songTimeSec = 0) {
        if (this.duckRemainingSec > 0) {
            this.duckRemainingSec = Math.max(0, this.duckRemainingSec - dt);
        }
        // Apply pending stem crossfades on bar boundaries (within 35 ms of bar line)
        const barPhase = songTimeSec % this.barSec;
        if (this.pendingStems && (barPhase < 0.035 || this.barSec - barPhase < 0.035)) {
            this.currentStems = { ...this.pendingStems };
            this.pendingStems = null;
        }
        const duckGain = this.duckRemainingSec > 0 ? Math.pow(10, this.duckDepthDb / 20) : 1.0;
        return { stems: this.currentStems, bedDuckGain: duckGain };
    }
}

/**
 * Item 20: Listener-tracked binaural HRTF, radial-velocity Doppler pitch shift,
 * and acoustic-zone IR reverb morpher.
 */
export class SpatialZoneMorpher {
    constructor(audioContext = null) {
        this.hrtf = new HrtfSpatializer(audioContext);
        this.zones = new AcousticZoneMixer(audioContext);
        this.speedOfSound = 343.0;
    }

    updateListener(pos, forward, zoneName = 'open', dt = 1 / 60) {
        this.hrtf.setListenerPose(pos, forward);
        this.zones.setZone(zoneName, 0.45);
        this.zones.stepCrossfade(dt, 0.45);
        return { zone: zoneName, wetMix: this.zones.getWetMix() };
    }

    evaluateSource(id, sourcePos, relativeRadialVelocity = 0) {
        const cues = this.hrtf.updateSource(id, sourcePos);
        // Doppler shift: f' / f = c / (c + v_radial), clamped to [0.75, 1.35]
        const vClamped = Math.max(-80, Math.min(80, relativeRadialVelocity));
        const dopplerRatio = Math.max(0.75, Math.min(1.35, this.speedOfSound / (this.speedOfSound + vClamped)));
        return { ...cues, dopplerRatio, wetMix: this.zones.getWetMix() };
    }
}
