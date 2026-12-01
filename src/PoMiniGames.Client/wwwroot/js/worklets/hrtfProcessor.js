/* global AudioWorkletProcessor, registerProcessor, sampleRate */
// AudioWorklet processor for binaural HRTF ITD delay + head-shadow ILD filtering.

class PoHrtfProcessor extends AudioWorkletProcessor {
    constructor() {
        super();
        this.maxDelaySamples = Math.ceil(sampleRate * 0.005); // 5 ms ring buffer
        this.delayBuf = new Float32Array(this.maxDelaySamples);
        this.writeIdx = 0;

        this.leftDelaySamples = 0;
        this.rightDelaySamples = 0;
        this.leftGain = 1;
        this.rightGain = 1;
        this.leftAlpha = 1;
        this.rightAlpha = 1;
        this.lpLeft = 0;
        this.lpRight = 0;

        this.port.onmessage = (ev) => {
            const cues = ev.data?.cues;
            if (!cues) return;
            this.leftDelaySamples = Math.min(this.maxDelaySamples - 2, Math.max(0, cues.leftDelaySec * sampleRate));
            this.rightDelaySamples = Math.min(this.maxDelaySamples - 2, Math.max(0, cues.rightDelaySec * sampleRate));
            this.leftGain = cues.leftGain;
            this.rightGain = cues.rightGain;
            this.leftAlpha = Math.min(1, (2 * Math.PI * cues.leftCutoffHz) / sampleRate);
            this.rightAlpha = Math.min(1, (2 * Math.PI * cues.rightCutoffHz) / sampleRate);
        };
    }

    #readDelay(delaySamples) {
        let idx = this.writeIdx - delaySamples;
        while (idx < 0) idx += this.maxDelaySamples;
        const i0 = Math.floor(idx) % this.maxDelaySamples;
        const i1 = (i0 + 1) % this.maxDelaySamples;
        const frac = idx - Math.floor(idx);
        return this.delayBuf[i0] * (1 - frac) + this.delayBuf[i1] * frac;
    }

    process(inputs, outputs) {
        const input = inputs[0]?.[0];
        const outL = outputs[0]?.[0];
        const outR = outputs[0]?.[1];
        if (!input || !outL || !outR) return true;

        for (let i = 0; i < input.length; i++) {
            this.delayBuf[this.writeIdx] = input[i];
            const rawL = this.#readDelay(this.leftDelaySamples);
            const rawR = this.#readDelay(this.rightDelaySamples);
            this.lpLeft += (rawL - this.lpLeft) * this.leftAlpha;
            this.lpRight += (rawR - this.lpRight) * this.rightAlpha;
            outL[i] = this.lpLeft * this.leftGain;
            outR[i] = this.lpRight * this.rightGain;
            this.writeIdx = (this.writeIdx + 1) % this.maxDelaySamples;
        }
        return true;
    }
}

registerProcessor('po-hrtf', PoHrtfProcessor);
