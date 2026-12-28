// Spatial & Procedural Reactive WebAudio engine for PoZombie:
//   - Item #11: HRTF 3D spatialized dry-leaf footsteps, wooden stair creaks, and directional snarls
//   - Item #12: Formant-synthesized undead vocalizations (Shambler/Runner/Brute) + forest crows/owls
//   - Item #13: Porch-vs-forest acoustic reverb shift, low-HP/low-ammo heartbeat, dry slide-lock click
//   - Item #16: Pure advanced procedural tactical walkie-talkie radio callouts (zero external MP3s)

export function createZombieAudio() {
    let ctx = null;
    let masterGain = null;
    let reverbSend = null;
    let reverbDelay = null;
    let reverbFeedback = null;
    let ambienceNode = null;
    let ambienceFilter = null;
    let ambienceGain = null;
    let muted = false;
    let heartbeatTimer = 0;
    let birdTimer = 5.5;
    let activePreset = 'autumn';
    let radioCurve = null;

    const getRadioCurve = () => {
        if (radioCurve) return radioCurve;
        const n = 256;
        radioCurve = new Float32Array(n);
        for (let i = 0; i < n; i++) {
            const x = (i * 2) / n - 1;
            radioCurve[i] = Math.tanh(x * 2.4);
        }
        return radioCurve;
    };

    const ensure = () => {
        if (muted) return null;
        if (!ctx && typeof AudioContext !== 'undefined') {
            ctx = new AudioContext();
            masterGain = ctx.createGain();
            masterGain.gain.value = 0.9;
            masterGain.connect(ctx.destination);

            // Porch-vs-forest dual-tap acoustic echo bus.
            reverbSend = ctx.createGain();
            reverbSend.gain.value = 0.16;
            reverbDelay = ctx.createDelay(0.5);
            reverbDelay.delayTime.value = 0.14;
            reverbFeedback = ctx.createGain();
            reverbFeedback.gain.value = 0.24;
            const reverbFilter = ctx.createBiquadFilter();
            reverbFilter.type = 'lowpass';
            reverbFilter.frequency.value = 2600;
            reverbSend.connect(reverbDelay);
            reverbDelay.connect(reverbFilter);
            reverbFilter.connect(reverbFeedback);
            reverbFeedback.connect(reverbDelay);
            reverbFilter.connect(masterGain);

            // Soft looping wind/rain ambient bed.
            const len = ctx.sampleRate * 2;
            const buf = ctx.createBuffer(1, len, ctx.sampleRate);
            const ch = buf.getChannelData(0);
            let last = 0;
            for (let i = 0; i < len; i++) {
                last = (last + 0.04 * (Math.random() * 2 - 1)) / 1.04;
                ch[i] = last * 3.0;
            }
            ambienceNode = ctx.createBufferSource();
            ambienceNode.buffer = buf;
            ambienceNode.loop = true;
            ambienceFilter = ctx.createBiquadFilter();
            ambienceFilter.type = 'bandpass';
            ambienceFilter.frequency.value = 480;
            ambienceFilter.Q.value = 0.6;
            ambienceGain = ctx.createGain();
            ambienceGain.gain.value = 0.04;
            ambienceNode.connect(ambienceFilter).connect(ambienceGain).connect(masterGain);
            ambienceNode.start();
        }
        if (ctx && ctx.state === 'suspended') {
            ctx.resume().catch(() => {});
        }
        return ctx;
    };

    const connectOutput = (ac, src, pos = null) => {
        if (pos && ac.createPanner) {
            const p = ac.createPanner();
            p.panningModel = 'HRTF';
            p.distanceModel = 'inverse';
            p.refDistance = 1.6;
            p.maxDistance = 34;
            p.rolloffFactor = 1.35;
            if (p.positionX) {
                p.positionX.value = pos.x;
                p.positionY.value = pos.y;
                p.positionZ.value = pos.z;
            } else {
                p.setPosition(pos.x, pos.y, pos.z);
            }
            src.connect(p);
            p.connect(masterGain);
            if (reverbSend) p.connect(reverbSend);
        } else {
            src.connect(masterGain);
            if (reverbSend) src.connect(reverbSend);
        }
    };

    const noiseBurst = (dur, freq, gainAmt, q = 1.0, pos = null) => {
        const ac = ensure();
        if (!ac || !masterGain) return;
        const n = Math.max(64, Math.floor(ac.sampleRate * dur));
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
        src.connect(filt).connect(gain);
        connectOutput(ac, gain, pos);
        src.start();
    };

    const tone = (freq0, freq1, dur, gainAmt, type = 'triangle', pos = null) => {
        const ac = ensure();
        if (!ac || !masterGain) return;
        const osc = ac.createOscillator();
        osc.type = type;
        osc.frequency.setValueAtTime(freq0, ac.currentTime);
        osc.frequency.exponentialRampToValueAtTime(Math.max(40, freq1), ac.currentTime + dur);
        const gain = ac.createGain();
        gain.gain.setValueAtTime(gainAmt, ac.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, ac.currentTime + dur);
        osc.connect(gain);
        connectOutput(ac, gain, pos);
        osc.start();
        osc.stop(ac.currentTime + dur);
    };

    // Item #12: Formant-filtered undead vocalization scaled by archetype mass & kind.
    const playZombieVocal = (pos, archId = 'shambler', kind = 'groan') => {
        const ac = ensure();
        if (!ac || !masterGain) return;
        const dur = kind === 'attack' ? 0.34 : kind === 'cripple' ? 0.48 : 0.65;
        const baseF = archId === 'brute' ? 76 : archId === 'runner' ? 168 : 108;
        const osc = ac.createOscillator();
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(baseF * (kind === 'cripple' ? 1.35 : 1.0), ac.currentTime);
        osc.frequency.exponentialRampToValueAtTime(Math.max(42, baseF * 0.72), ac.currentTime + dur);

        const f1 = ac.createBiquadFilter();
        f1.type = 'bandpass';
        f1.frequency.value = archId === 'brute' ? 320 : archId === 'runner' ? 680 : 440;
        f1.Q.value = 3.2;

        const f2 = ac.createBiquadFilter();
        f2.type = 'bandpass';
        f2.frequency.value = archId === 'brute' ? 760 : archId === 'runner' ? 1580 : 1080;
        f2.Q.value = 4.0;

        const gain = ac.createGain();
        const peak = kind === 'attack' ? 0.22 : 0.14;
        gain.gain.setValueAtTime(0.001, ac.currentTime);
        gain.gain.linearRampToValueAtTime(peak, ac.currentTime + 0.06);
        gain.gain.exponentialRampToValueAtTime(0.001, ac.currentTime + dur);

        osc.connect(f1).connect(gain);
        osc.connect(f2).connect(gain);
        connectOutput(ac, gain, pos);
        osc.start();
        osc.stop(ac.currentTime + dur);
    };

    const playForestBird = (playerPos, isNight) => {
        const bx = (playerPos?.x ?? 0) + (Math.random() < 0.5 ? -14 : 14) + (Math.random() - 0.5) * 6;
        const bz = (playerPos?.z ?? -4) - 18 - Math.random() * 8;
        const pos = { x: bx, y: 6.5, z: bz };
        if (isNight) {
            // Distant owl hoot
            tone(395, 345, 0.34, 0.07, 'sine', pos);
            setTimeout(() => tone(380, 320, 0.42, 0.06, 'sine', pos), 420);
        } else {
            // Two-pulse distant autumn crow caw
            tone(960, 680, 0.16, 0.055, 'sawtooth', pos);
            setTimeout(() => tone(920, 640, 0.18, 0.05, 'sawtooth', pos), 220);
        }
    };

    // Distinct multi-syllable formant patterns for pure procedural tactical radio callouts.
    const CALLOUT_PATTERNS = {
        'wave-1': [
            { f0: 128, f1: 520, f2: 1480, dur: 0.11 },
            { f0: 118, f1: 420, f2: 1180, dur: 0.14 },
            { f0: 124, f1: 600, f2: 1720, dur: 0.10 },
        ],
        'wave-2': [
            { f0: 140, f1: 640, f2: 1620, dur: 0.10 },
            { f0: 132, f1: 480, f2: 1260, dur: 0.11 },
            { f0: 146, f1: 720, f2: 1840, dur: 0.14 },
        ],
        'wave-3': [
            { f0: 158, f1: 700, f2: 1920, dur: 0.09 },
            { f0: 148, f1: 520, f2: 1420, dur: 0.11 },
            { f0: 164, f1: 780, f2: 2040, dur: 0.10 },
            { f0: 138, f1: 460, f2: 1240, dur: 0.15 },
        ],
        'knife-only': [
            { f0: 142, f1: 540, f2: 1760, dur: 0.09 },
            { f0: 126, f1: 400, f2: 1080, dur: 0.13 },
            { f0: 112, f1: 360, f2: 980, dur: 0.17 },
        ],
        bloodmoon: [
            { f0: 96, f1: 340, f2: 880, dur: 0.16 },
            { f0: 88, f1: 300, f2: 760, dur: 0.18 },
            { f0: 92, f1: 410, f2: 1020, dur: 0.15 },
        ],
    };

    const playCallout = (key) => {
        const ac = ensure();
        if (!ac || !masterGain) return;
        const pattern = CALLOUT_PATTERNS[key] ?? CALLOUT_PATTERNS['wave-1'];
        const t0 = ac.currentTime;

        // Shared radio voice-channel bus: warm bandpass (320-2150 Hz) + mid-presence + soft saturation.
        const hp = ac.createBiquadFilter();
        hp.type = 'highpass';
        hp.frequency.value = 320;
        const mid = ac.createBiquadFilter();
        mid.type = 'peaking';
        mid.frequency.value = 950;
        mid.Q.value = 1.1;
        mid.gain.value = 2.5;
        const lp = ac.createBiquadFilter();
        lp.type = 'lowpass';
        lp.frequency.value = 2150;
        const shaper = ac.createWaveShaper();
        shaper.curve = getRadioCurve();
        const busGain = ac.createGain();
        busGain.gain.value = 0.18;
        hp.connect(mid).connect(lp).connect(shaper).connect(busGain).connect(masterGain);

        // Softened opening PTT squelch burst
        const sqDur = 0.055;
        const sqLen = Math.max(64, Math.floor(ac.sampleRate * sqDur));
        const sqBuf = ac.createBuffer(1, sqLen, ac.sampleRate);
        const sqD = sqBuf.getChannelData(0);
        for (let i = 0; i < sqLen; i++) sqD[i] = (Math.random() * 2 - 1) * (1 - i / sqLen);
        const sqSrc = ac.createBufferSource();
        sqSrc.buffer = sqBuf;
        const sqG = ac.createGain();
        sqG.gain.setValueAtTime(0.22, t0);
        sqG.gain.exponentialRampToValueAtTime(0.001, t0 + sqDur);
        sqSrc.connect(sqG).connect(hp);
        sqSrc.start(t0);

        // Multi-syllable formant-filtered radio cadence
        let cursor = t0 + 0.06;
        for (let i = 0; i < pattern.length; i++) {
            const syl = pattern[i];
            const osc = ac.createOscillator();
            osc.type = 'sawtooth';
            osc.frequency.setValueAtTime(syl.f0, cursor);
            osc.frequency.exponentialRampToValueAtTime(syl.f0 * 0.88, cursor + syl.dur);

            const f1 = ac.createBiquadFilter();
            f1.type = 'bandpass';
            f1.frequency.value = syl.f1;
            f1.Q.value = 4.5;

            const f2 = ac.createBiquadFilter();
            f2.type = 'bandpass';
            f2.frequency.value = syl.f2;
            f2.Q.value = 5.5;

            const g = ac.createGain();
            g.gain.setValueAtTime(0.001, cursor);
            g.gain.linearRampToValueAtTime(0.45, cursor + 0.018);
            g.gain.exponentialRampToValueAtTime(0.001, cursor + syl.dur);

            osc.connect(f1).connect(g);
            osc.connect(f2).connect(g);
            g.connect(hp);
            osc.start(cursor);
            osc.stop(cursor + syl.dur + 0.01);
            cursor += syl.dur + 0.032;
        }

        // Smooth warm closing Roger-beep
        const beep = ac.createOscillator();
        beep.type = 'sine';
        beep.frequency.setValueAtTime(1320, cursor);
        beep.frequency.setValueAtTime(1580, cursor + 0.038);
        const bg = ac.createGain();
        bg.gain.setValueAtTime(0.14, cursor);
        bg.gain.exponentialRampToValueAtTime(0.001, cursor + 0.085);
        beep.connect(bg).connect(hp);
        beep.start(cursor);
        beep.stop(cursor + 0.09);
    };

    return {
        unlock: () => { ensure(); },
        setMuted: (m) => { muted = !!m; },
        updateListener: (pos, fwd, up) => {
            if (!ctx?.listener) return;
            const l = ctx.listener;
            if (l.positionX) {
                l.positionX.value = pos.x;
                l.positionY.value = pos.y;
                l.positionZ.value = pos.z;
                l.forwardX.value = fwd.x;
                l.forwardY.value = fwd.y;
                l.forwardZ.value = fwd.z;
                l.upX.value = up.x;
                l.upY.value = up.y;
                l.upZ.value = up.z;
            }
        },
        setAcousticZone: (isPorch) => {
            if (!ctx || !reverbSend || !reverbDelay || !reverbFeedback) return;
            const t = ctx.currentTime;
            reverbDelay.delayTime.setTargetAtTime(isPorch ? 0.068 : 0.19, t, 0.25);
            reverbFeedback.gain.setTargetAtTime(isPorch ? 0.28 : 0.18, t, 0.25);
            reverbSend.gain.setTargetAtTime(isPorch ? 0.24 : 0.13, t, 0.25);
        },
        stepAmbience: (dt, presetId, playerPos) => {
            activePreset = presetId || activePreset;
            if (ctx && ambienceFilter && ambienceGain) {
                const isRain = activePreset === 'rain';
                const targetGain = isRain ? 0.12 : activePreset === 'bloodmoon' ? 0.055 : 0.038;
                const targetFreq = isRain ? 1850 : activePreset === 'dusk' ? 380 : 480;
                ambienceGain.gain.setTargetAtTime(targetGain, ctx.currentTime, 0.35);
                ambienceFilter.frequency.setTargetAtTime(targetFreq, ctx.currentTime, 0.35);
            }
            birdTimer -= dt;
            if (birdTimer <= 0) {
                birdTimer = 7.5 + Math.random() * 6.5;
                if (ctx) playForestBird(playerPos, activePreset === 'dusk' || activePreset === 'bloodmoon');
            }
        },
        stepTension: (dt, hp, ammo, isMelee) => {
            if (!ctx) return;
            const lowHp = hp <= 30;
            const lowAmmo = !isMelee && ammo <= 8;
            if (!lowHp && !lowAmmo) { heartbeatTimer = 0; return; }
            heartbeatTimer -= dt;
            if (heartbeatTimer <= 0) {
                heartbeatTimer = lowHp ? 0.62 : 0.92;
                const vol = lowHp ? 0.22 : 0.10;
                tone(64, 42, 0.12, vol, 'sine');
                setTimeout(() => tone(56, 38, 0.14, vol * 0.72, 'sine'), 170);
            }
        },
        playShot: (weaponId) => {
            if (weaponId === 'knife') {
                noiseBurst(0.11, 2400, 0.16, 1.4);
                tone(460, 140, 0.09, 0.08, 'triangle');
            } else {
                noiseBurst(0.10, 1180, 0.24, 1.0);
                tone(260, 72, 0.085, 0.16, 'triangle');
            }
        },
        playDrySlideLock: () => {
            noiseBurst(0.035, 3600, 0.18, 2.8);
            setTimeout(() => noiseBurst(0.04, 2900, 0.16, 3.0), 65);
        },
        playShellClink: (pos) => {
            tone(4600, 4200, 0.045, 0.055, 'sine', pos);
            setTimeout(() => tone(6100, 5800, 0.035, 0.035, 'sine', pos), 40);
        },
        playWoodImpact: (pos) => {
            noiseBurst(0.065, 620, 0.16, 1.1, pos);
            tone(185, 92, 0.07, 0.12, 'triangle', pos);
        },
        playFootstep: (pos, isPorch, isPlayer = false) => {
            const gain = isPlayer ? 0.11 : 0.09;
            if (isPorch) {
                tone(165, 95, 0.065, gain * 1.1, 'triangle', isPlayer ? null : pos);
                noiseBurst(0.045, 780, gain * 0.55, 1.0, isPlayer ? null : pos);
            } else {
                noiseBurst(0.075, 2200 + Math.random() * 700, gain, 1.15, isPlayer ? null : pos);
            }
        },
        playZombieVocal,
        playCallout,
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
            try { ambienceNode?.stop(); } catch { /* noop */ }
            ambienceNode = null;
            if (ctx) {
                ctx.close().catch(() => {});
                ctx = null;
            }
            masterGain = null;
            reverbSend = null;
            reverbDelay = null;
            reverbFeedback = null;
        },
    };
}
