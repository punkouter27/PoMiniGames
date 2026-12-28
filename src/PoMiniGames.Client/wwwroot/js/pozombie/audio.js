// Procedural WebAudio sound effects for PoZombie (zero external MP3 files required).

export function createZombieAudio() {
    let ctx = null;
    let muted = false;

    const ensure = () => {
        if (muted) return null;
        if (!ctx && typeof AudioContext !== 'undefined') {
            ctx = new AudioContext();
        }
        if (ctx && ctx.state === 'suspended') {
            ctx.resume().catch(() => {});
        }
        return ctx;
    };

    const noiseBurst = (dur, freq, gainAmt, q = 1.0) => {
        const ac = ensure();
        if (!ac) return;
        const n = Math.floor(ac.sampleRate * dur);
        const buf = ac.createBuffer(1, n, ac.sampleRate);
        const d = buf.getChannelData(0);
        for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / n);
        const src = ac.createBufferSource();
        src.buffer = buf;
        const filt = ac.createBiquadFilter();
        filt.type = 'bandpass';
        filt.frequency.value = freq;
        filt.Q.value = q;
        const gain = ac.createGain();
        gain.gain.setValueAtTime(gainAmt, ac.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, ac.currentTime + dur);
        src.connect(filt).connect(gain).connect(ac.destination);
        src.start();
    };

    const tone = (freq0, freq1, dur, gainAmt, type = 'triangle') => {
        const ac = ensure();
        if (!ac) return;
        const osc = ac.createOscillator();
        osc.type = type;
        osc.frequency.setValueAtTime(freq0, ac.currentTime);
        osc.frequency.exponentialRampToValueAtTime(Math.max(40, freq1), ac.currentTime + dur);
        const gain = ac.createGain();
        gain.gain.setValueAtTime(gainAmt, ac.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, ac.currentTime + dur);
        osc.connect(gain).connect(ac.destination);
        osc.start();
        osc.stop(ac.currentTime + dur);
    };

    return {
        unlock: () => { ensure(); },
        setMuted: (m) => { muted = !!m; },
        playShot: (weaponId) => {
            if (weaponId === 'knife') {
                noiseBurst(0.11, 2400, 0.16, 1.4);
                tone(460, 140, 0.09, 0.08, 'triangle');
            } else {
                // Crisp 9mm pistol crack
                noiseBurst(0.10, 1180, 0.24, 1.0);
                tone(260, 72, 0.085, 0.16, 'triangle');
            }
        },
        playKnifeSwitch: () => {
            tone(880, 1920, 0.12, 0.14, 'sawtooth');
            noiseBurst(0.09, 3200, 0.12, 1.8);
        },
        playHeadshot: () => {
            tone(1180, 1760, 0.09, 0.18, 'sine');
            tone(880, 1320, 0.11, 0.12, 'triangle');
        },
        playHit: () => {
            noiseBurst(0.05, 320, 0.12, 0.8);
        },
        playReload: () => {
            tone(420, 620, 0.07, 0.12, 'square');
            setTimeout(() => tone(620, 860, 0.08, 0.12, 'square'), 160);
        },
        playHurt: () => {
            tone(130, 48, 0.22, 0.26, 'sawtooth');
            noiseBurst(0.15, 240, 0.2, 0.7);
        },
        playPickup: () => {
            tone(520, 780, 0.1, 0.16, 'sine');
            setTimeout(() => tone(780, 1040, 0.14, 0.16, 'sine'), 80);
        },
        playWave: () => {
            tone(190, 140, 0.45, 0.22, 'sawtooth');
            setTimeout(() => tone(240, 165, 0.55, 0.18, 'sawtooth'), 180);
        },
        dispose: () => {
            if (ctx) {
                ctx.close().catch(() => {});
                ctx = null;
            }
        },
    };
}
