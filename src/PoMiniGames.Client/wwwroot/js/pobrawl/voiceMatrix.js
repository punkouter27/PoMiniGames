// PoBrawl Section 5D: 5x5 Emotion-by-Intensity Voice/SFX Matrix (6 Deliverables)
// 10. 25-cell matrix: 5 emotions (Angry, Happy, Hurt, Insult, Celebrate) x 5 intensities (01-05),
//     mapped from normalized event magnitude [0.0, 1.0].
// 11. Deterministic asset naming: [Prefix]_[EntityID]_[Emotion]_[01-05]
//     (Prefix: VOX|SFX, EntityID: UpperCamelCase, Emotion: exact enum, Intensity: 01..05).
// 12. Standardized audio ingestion rules: .ogg (Vorbis) or .wav (PCM), 48 kHz, -16 LUFS, -1.0 dBTP.
// 13. O(1) runtime lookup table built at boot from manifest (zero runtime filesystem probing).
// 14. Deterministic procedural audio synth fallback (pitch-envelope, formant/filter sweep, amplitude contour).
// 15. Concurrency limits, per-entity cooldowns, and high-intensity (04-05) priority interruption.

export const VOICE_PREFIXES = Object.freeze(['VOX', 'SFX']);
export const VOICE_EMOTIONS = Object.freeze(['Angry', 'Happy', 'Hurt', 'Insult', 'Celebrate']);
export const VOICE_INTENSITIES = Object.freeze(['01', '02', '03', '04', '05']);

export const AUDIO_INGEST_SPEC = Object.freeze({
    allowedFormats: Object.freeze(['.ogg', '.wav']),
    sampleRateHz: 48000,
    targetLufs: -16.0,
    lufsTolerance: 1.0,
    maxTruePeakDbtp: -1.0,
});

const ASSET_KEY_RE = /^(VOX|SFX)_([A-Z][a-zA-Z0-9]*)_(Angry|Happy|Hurt|Insult|Celebrate)_(0[1-5])$/;

/**
 * Deliverable 10: Maps normalized event magnitude [0.0, 1.0] to intensity tier '01'..'05'.
 */
export function magnitudeToIntensityTier(magnitude) {
    const m = Math.max(0, Math.min(1, Number(magnitude) || 0));
    if (m >= 0.85) return '05';
    if (m >= 0.65) return '04';
    if (m >= 0.45) return '03';
    if (m >= 0.22) return '02';
    return '01';
}

export function toUpperCamelEntityId(rawId) {
    return String(rawId || 'Fighter')
        .replace(/[^a-zA-Z0-9]+(.)/g, (_, c) => c.toUpperCase())
        .replace(/^./, (c) => c.toUpperCase())
        .replace(/[^a-zA-Z0-9]/g, '');
}

export function normalizeEmotion(rawEmotion) {
    const lower = String(rawEmotion || '').toLowerCase();
    return VOICE_EMOTIONS.find((e) => e.toLowerCase() === lower) ?? null;
}

/**
 * Deliverable 11: Builds and validates deterministic `[Prefix]_[EntityID]_[Emotion]_[01-05]` keys.
 */
export function formatVoiceAssetKey(prefix, entityId, emotion, intensity) {
    if (!VOICE_PREFIXES.includes(prefix)) throw new Error(`Invalid prefix: ${prefix}`);
    const ent = toUpperCamelEntityId(entityId);
    const emo = normalizeEmotion(emotion);
    if (!emo) throw new Error(`Invalid emotion: ${emotion}`);
    const tier = typeof intensity === 'number'
        ? String(Math.max(1, Math.min(5, Math.round(intensity)))).padStart(2, '0')
        : String(intensity).padStart(2, '0');
    if (!VOICE_INTENSITIES.includes(tier)) throw new Error(`Invalid intensity tier: ${intensity}`);
    const key = `${prefix}_${ent}_${emo}_${tier}`;
    if (!ASSET_KEY_RE.test(key)) throw new Error(`Asset key failed contract: ${key}`);
    return key;
}

export function validateVoiceAssetKey(key) {
    return ASSET_KEY_RE.test(String(key || ''));
}

/**
 * Deliverable 12: Validates audio ingestion metadata against .ogg/.wav, 48 kHz, -16 LUFS, -1.0 dBTP.
 */
export function validateAudioIngestMetadata(meta) {
    const errors = [];
    const ext = String(meta?.extension || '').toLowerCase();
    if (!AUDIO_INGEST_SPEC.allowedFormats.includes(ext)) {
        errors.push(`Unsupported format "${ext}" (expected .ogg or .wav)`);
    }
    if (Number(meta?.sampleRateHz) !== AUDIO_INGEST_SPEC.sampleRateHz) {
        errors.push(`Sample rate ${meta?.sampleRateHz} Hz != 48000 Hz`);
    }
    const lufs = Number(meta?.integratedLufs);
    if (!Number.isFinite(lufs) || Math.abs(lufs - AUDIO_INGEST_SPEC.targetLufs) > AUDIO_INGEST_SPEC.lufsTolerance) {
        errors.push(`Integrated loudness ${lufs} LUFS outside -16 +/- 1 LUFS`);
    }
    const peak = Number(meta?.truePeakDbtp);
    if (!Number.isFinite(peak) || peak > AUDIO_INGEST_SPEC.maxTruePeakDbtp) {
        errors.push(`True peak ${peak} dBTP exceeds -1.0 dBTP ceiling`);
    }
    return { valid: errors.length === 0, errors };
}

const EMOTION_SYNTH_PROFILES = Object.freeze({
    Angry: { f0Start: 195, f0End: 135, formantHz: 780, attackSec: 0.012, durBase: 0.24 },
    Happy: { f0Start: 220, f0End: 310, formantHz: 1150, attackSec: 0.018, durBase: 0.28 },
    Hurt: { f0Start: 260, f0End: 120, formantHz: 620, attackSec: 0.008, durBase: 0.22 },
    Insult: { f0Start: 180, f0End: 235, formantHz: 960, attackSec: 0.015, durBase: 0.30 },
    Celebrate: { f0Start: 240, f0End: 380, formantHz: 1320, attackSec: 0.015, durBase: 0.36 },
});

/**
 * Deliverable 14: Deterministic procedural audio synthesizer fallback parameterized
 * by Emotion and 01-05 intensity (pitch envelope, formant sweep, amplitude contour).
 */
export function synthesizeEmotionFallback(emotion, intensityTier = '03', sampleRate = AUDIO_INGEST_SPEC.sampleRateHz) {
    const emo = normalizeEmotion(emotion) ?? 'Angry';
    const level = Math.max(1, Math.min(5, Number(intensityTier) || 3));
    const prof = EMOTION_SYNTH_PROFILES[emo];
    const intensityScale = 0.55 + (level - 1) * 0.14; // 0.55..1.11
    const durationSec = prof.durBase * (0.8 + level * 0.12);
    const n = Math.max(256, Math.floor(durationSec * sampleRate));
    const pcm = new Float32Array(n);

    let phase = 0;
    let lp = 0;
    for (let i = 0; i < n; i++) {
        const t = i / sampleRate;
        const u = i / n;
        const f0 = (prof.f0Start + (prof.f0End - prof.f0Start) * u) * (0.92 + level * 0.04);
        phase += (2 * Math.PI * f0) / sampleRate;

        // Glottal-like harmonics + formant filter sweep
        const raw = (Math.sin(phase) + 0.45 * Math.sin(phase * 2) + 0.2 * Math.sin(phase * 3)) * 0.5;
        const cutoff = prof.formantHz * (0.85 + 0.3 * Math.sin(Math.PI * u)) * (0.85 + level * 0.08);
        const alpha = Math.min(1, (2 * Math.PI * cutoff) / sampleRate);
        lp += (raw - lp) * alpha;

        // Attack-decay amplitude contour
        const atk = Math.min(1, t / prof.attackSec);
        const rel = Math.pow(1 - u, 1.35);
        pcm[i] = Math.tanh(lp * atk * rel * intensityScale * 1.4);
    }

    return { emotion: emo, intensity: String(level).padStart(2, '0'), sampleRate, pcm };
}

/**
 * Deliverables 13 & 15: O(1) boot-time manifest lookup table + playback scheduler with
 * concurrency limits, per-entity cooldowns, and high-intensity (04-05) priority interruption.
 */
export class BrawlVoiceMatrix {
    constructor(options = {}) {
        this.maxConcurrent = options.maxConcurrent ?? 3;
        this.cooldownMs = options.cooldownMs ?? 450;
        this.lookup = new Map(); // O(1) key -> { url, loaded, metadata }
        this.activeVoices = [];  // [{ key, entityId, priority, startedMs, endsMs }]
        this.lastEntityPlayMs = new Map();
    }

    /**
     * Populates the O(1) lookup table once at boot from a manifest array.
     * @param {Array<{key:string, url:string, exists?:boolean, metadata?:object}>} manifestEntries
     */
    loadManifest(manifestEntries = []) {
        this.lookup.clear();
        for (const entry of manifestEntries) {
            if (!validateVoiceAssetKey(entry.key)) continue;
            this.lookup.set(entry.key, {
                key: entry.key,
                url: entry.url,
                exists: entry.exists !== false,
                metadata: entry.metadata ?? null,
            });
        }
        return this.lookup.size;
    }

    /**
     * O(1) lookup with zero filesystem probing.
     */
    resolve(prefix, entityId, emotion, magnitudeOrTier) {
        const tier = typeof magnitudeOrTier === 'number' && magnitudeOrTier <= 1
            ? magnitudeToIntensityTier(magnitudeOrTier)
            : typeof magnitudeOrTier === 'number'
                ? String(Math.max(1, Math.min(5, Math.round(magnitudeOrTier)))).padStart(2, '0')
                : String(magnitudeOrTier).padStart(2, '0');
        const key = formatVoiceAssetKey(prefix, entityId, emotion, tier);
        const asset = this.lookup.get(key) ?? null;
        return { key, tier, priority: Number(tier), asset };
    }

    /**
     * Requests playback enforcing concurrency limits, per-entity cooldowns, and
     * high-intensity (04-05) priority interruption over lower-intensity (01-03) chatter.
     */
    trigger({ prefix = 'VOX', entityId, emotion, magnitude = 0.5, nowMs = 0, durationMs = 380 } = {}) {
        const { key, tier, priority, asset } = this.resolve(prefix, entityId, emotion, magnitude);
        const isHighPriority = priority >= 4;

        // Prune finished voices
        this.activeVoices = this.activeVoices.filter((v) => nowMs < v.endsMs);

        // Per-entity cooldown (high-intensity 04-05 cues bypass normal chatter cooldown)
        const lastMs = this.lastEntityPlayMs.get(entityId) ?? -Infinity;
        if (!isHighPriority && nowMs - lastMs < this.cooldownMs) {
            return { played: false, reason: 'cooldown', key, tier };
        }

        // Concurrency cap & priority interruption
        let preemptedKey = null;
        if (this.activeVoices.length >= this.maxConcurrent) {
            let lowestIdx = -1;
            let lowestPrio = Infinity;
            for (let i = 0; i < this.activeVoices.length; i++) {
                if (this.activeVoices[i].priority < lowestPrio) {
                    lowestPrio = this.activeVoices[i].priority;
                    lowestIdx = i;
                }
            }
            if (isHighPriority && lowestIdx >= 0 && lowestPrio < priority) {
                preemptedKey = this.activeVoices[lowestIdx].key;
                this.activeVoices.splice(lowestIdx, 1);
            } else {
                return { played: false, reason: 'concurrency-limit', key, tier };
            }
        }

        const mode = asset && asset.exists ? 'asset' : 'procedural-fallback';
        const synth = mode === 'procedural-fallback' ? synthesizeEmotionFallback(emotion, tier) : null;

        this.activeVoices.push({ key, entityId, priority, startedMs: nowMs, endsMs: nowMs + durationMs });
        this.lastEntityPlayMs.set(entityId, nowMs);

        return { played: true, mode, key, tier, priority, url: asset?.url ?? null, preemptedKey, synth };
    }
}
