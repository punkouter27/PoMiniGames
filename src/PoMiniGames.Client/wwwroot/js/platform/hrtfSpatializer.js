// Spatial & Procedural Audio #12: Binaural HRTF spatializer with Woodworth ITD,
// head-shadow ILD filtering, distance rolloff, and early-reflection room taps.
// Targets PoCapitol House FPS & crowd localization, PoCabinet, and PoMarbleRace.

const HEAD_RADIUS_M = 0.0875;
const SPEED_OF_SOUND = 343.0;

/**
 * Computes physically grounded binaural cues (Woodworth interaural time delay,
 * head-shadow low-pass cutoff, ear gains, and inverse-distance rolloff) from
 * listener-relative source coordinates (x = right, y = up, z = forward).
 */
export function computeBinauralCues(relX, relY, relZ, options = {}) {
    const refDist = options.refDistance ?? 1.5;
    const maxDist = options.maxDistance ?? 60.0;
    const rolloff = options.rolloffFactor ?? 1.0;

    const dist = Math.max(0.05, Math.hypot(relX, relY, relZ));
    const azimuth = Math.atan2(relX, Math.max(1e-5, Math.hypot(relY, relZ)) * (relZ >= 0 ? 1 : -1));
    const sinAz = Math.max(-1, Math.min(1, relX / dist));
    const absAz = Math.asin(Math.abs(sinAz));

    // Woodworth's formula for spherical-head ITD (seconds)
    const itdSec = (HEAD_RADIUS_M / SPEED_OF_SOUND) * (absAz + Math.sin(absAz)) * Math.sign(sinAz);

    // Distance attenuation (clamped inverse-distance model)
    const clampedDist = Math.max(refDist, Math.min(maxDist, dist));
    const distGain = refDist / (refDist + rolloff * (clampedDist - refDist));

    // Interaural level difference (head shadow) + front/back pinna darkening
    const frontFactor = relZ >= 0 ? 1.0 : 0.88;
    const leftGain = distGain * (1.0 - Math.max(0, sinAz) * 0.48) * frontFactor;
    const rightGain = distGain * (1.0 - Math.max(0, -sinAz) * 0.48) * frontFactor;

    // Far-ear head-shadow lowpass cutoff (Hz)
    const leftCutoffHz = sinAz > 0 ? Math.max(1400, 14000 * (1 - sinAz * 0.85)) : 18000;
    const rightCutoffHz = sinAz < 0 ? Math.max(1400, 14000 * (1 + sinAz * 0.85)) : 18000;

    return {
        distance: dist,
        azimuth,
        itdSec,
        leftDelaySec: itdSec > 0 ? itdSec : 0,
        rightDelaySec: itdSec < 0 ? -itdSec : 0,
        leftGain,
        rightGain,
        leftCutoffHz,
        rightCutoffHz,
        earlyReflectionGain: Math.min(0.35, distGain * 0.25),
    };
}

/**
 * Manages listener pose and AudioWorklet-backed (or pure WebAudio) HRTF sources.
 */
export class HrtfSpatializer {
    constructor(audioContext = null) {
        this.ctx = audioContext;
        this.listenerPos = { x: 0, y: 0, z: 0 };
        this.listenerFwd = { x: 0, y: 0, z: -1 };
        this.listenerRight = { x: 1, y: 0, z: 0 };
        this.listenerUp = { x: 0, y: 1, z: 0 };
        this.sources = new Map();
        this.workletLoaded = false;
    }

    async loadWorklet(url = '/js/worklets/hrtfProcessor.js') {
        if (!this.ctx || !this.ctx.audioWorklet || this.workletLoaded) return false;
        await this.ctx.audioWorklet.addModule(url);
        this.workletLoaded = true;
        return true;
    }

    setListenerPose(pos, forward, up = { x: 0, y: 1, z: 0 }) {
        this.listenerPos = { ...pos };
        const fLen = Math.hypot(forward.x, forward.y, forward.z) || 1;
        this.listenerFwd = { x: forward.x / fLen, y: forward.y / fLen, z: forward.z / fLen };
        // right = forward x up
        const rx = this.listenerFwd.y * up.z - this.listenerFwd.z * up.y;
        const ry = this.listenerFwd.z * up.x - this.listenerFwd.x * up.z;
        const rz = this.listenerFwd.x * up.y - this.listenerFwd.y * up.x;
        const rLen = Math.hypot(rx, ry, rz) || 1;
        this.listenerRight = { x: rx / rLen, y: ry / rLen, z: rz / rLen };
        this.listenerUp = {
            x: this.listenerRight.y * this.listenerFwd.z - this.listenerRight.z * this.listenerFwd.y,
            y: this.listenerRight.z * this.listenerFwd.x - this.listenerRight.x * this.listenerFwd.z,
            z: this.listenerRight.x * this.listenerFwd.y - this.listenerRight.y * this.listenerFwd.x,
        };
    }

    worldToListener(pos) {
        const dx = pos.x - this.listenerPos.x;
        const dy = pos.y - this.listenerPos.y;
        const dz = pos.z - this.listenerPos.z;
        return {
            x: dx * this.listenerRight.x + dy * this.listenerRight.y + dz * this.listenerRight.z,
            y: dx * this.listenerUp.x + dy * this.listenerUp.y + dz * this.listenerUp.z,
            z: dx * this.listenerFwd.x + dy * this.listenerFwd.y + dz * this.listenerFwd.z,
        };
    }

    updateSource(id, worldPos, options = {}) {
        const rel = this.worldToListener(worldPos);
        const cues = computeBinauralCues(rel.x, rel.y, rel.z, options);
        let entry = this.sources.get(id);
        if (!entry) {
            entry = { id, node: null, cues };
            this.sources.set(id, entry);
        } else {
            entry.cues = cues;
        }
        if (entry.node && entry.node.port) {
            entry.node.port.postMessage({ type: 'cues', cues });
        }
        return cues;
    }

    removeSource(id) {
        const entry = this.sources.get(id);
        if (entry?.node && typeof entry.node.disconnect === 'function') {
            entry.node.disconnect();
        }
        return this.sources.delete(id);
    }
}
