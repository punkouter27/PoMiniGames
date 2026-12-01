/* global AudioWorkletProcessor, registerProcessor, sampleRate */
// AudioWorklet processor for modal resonator impacts & granular surface scrub.

class PoPhysicalModelProcessor extends AudioWorkletProcessor {
    constructor() {
        super();
        this.voices = [];
        this.scrubIntensity = 0;
        this.scrubRoughness = 0.5;
        this.noiseSeed = 0x12345678;
        this.bpState1 = 0;
        this.bpState2 = 0;

        this.port.onmessage = (ev) => {
            const msg = ev.data;
            if (!msg) return;
            if (msg.type === 'modal') {
                if (this.voices.length >= 16) this.voices.shift();
                const modes = (msg.modes || []).map((m) => ({
                    omega: (2 * Math.PI * msg.baseFreqHz * m.ratio) / sampleRate,
                    phase: 0,
                    env: m.amp * (msg.velocity ?? 0.8) * 0.3,
                    decayMul: Math.exp(-6.907755 / Math.max(0.02, m.decaySec * sampleRate)),
                }));
                this.voices.push({ modes, pan: Math.max(-1, Math.min(1, msg.pan ?? 0)) });
            } else if (msg.type === 'scrub') {
                this.scrubIntensity = Math.max(0, Math.min(1, msg.intensity ?? 0));
                this.scrubRoughness = Math.max(0.05, Math.min(1, msg.roughness ?? 0.5));
            }
        };
    }

    #nextNoise() {
        this.noiseSeed = (Math.imul(this.noiseSeed, 1664525) + 1013904223) >>> 0;
        return (this.noiseSeed / 0xFFFFFFFF) * 2 - 1;
    }

    process(_inputs, outputs) {
        const outL = outputs[0]?.[0];
        const outR = outputs[0]?.[1];
        if (!outL || !outR) return true;
        outL.fill(0);
        outR.fill(0);

        for (let v = this.voices.length - 1; v >= 0; v--) {
            const voice = this.voices[v];
            const panAngle = (voice.pan + 1) * 0.25 * Math.PI;
            const gL = Math.cos(panAngle);
            const gR = Math.sin(panAngle);
            let alive = false;

            for (let i = 0; i < outL.length; i++) {
                let s = 0;
                for (let m = 0; m < voice.modes.length; m++) {
                    const mode = voice.modes[m];
                    if (mode.env < 1e-4) continue;
                    alive = true;
                    s += Math.sin(mode.phase) * mode.env;
                    mode.phase += mode.omega;
                    mode.env *= mode.decayMul;
                }
                outL[i] += s * gL;
                outR[i] += s * gR;
            }
            if (!alive) this.voices.splice(v, 1);
        }

        if (this.scrubIntensity > 0.005) {
            const f = Math.min(0.45, 0.04 + this.scrubRoughness * 0.25);
            for (let i = 0; i < outL.length; i++) {
                const n = this.#nextNoise();
                this.bpState1 += f * (n - this.bpState2 - 0.5 * this.bpState1);
                this.bpState2 += f * this.bpState1;
                const grain = this.bpState1 * this.scrubIntensity * 0.25;
                outL[i] += grain;
                outR[i] += grain;
            }
        }

        for (let i = 0; i < outL.length; i++) {
            outL[i] = Math.tanh(outL[i]);
            outR[i] = Math.tanh(outR[i]);
        }
        return true;
    }
}

registerProcessor('po-physical-model', PoPhysicalModelProcessor);
