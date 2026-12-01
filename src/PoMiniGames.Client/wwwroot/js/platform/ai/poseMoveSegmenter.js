// Local AI/ML Inference #16: MediaPipe 33-point Pose Landmarker move-frame analyzer
// for PoFighter Studio. Detects limb velocity peaks from recorded webcam/video frames,
// auto-tags startup / active / recovery windows, and emits normalized hurtbox & hitbox
// rectangles ready for PoFighter's moves.js frameData format.

// Standard MediaPipe Pose 33-landmark indices
export const POSE_LANDMARK = Object.freeze({
    NOSE: 0,
    LEFT_SHOULDER: 11,
    RIGHT_SHOULDER: 12,
    LEFT_ELBOW: 13,
    RIGHT_ELBOW: 14,
    LEFT_WRIST: 15,
    RIGHT_WRIST: 16,
    LEFT_HIP: 23,
    RIGHT_HIP: 24,
    LEFT_KNEE: 25,
    RIGHT_KNEE: 26,
    LEFT_ANKLE: 27,
    RIGHT_ANKLE: 28,
});

const STRIKE_LANDMARKS = Object.freeze({
    punch: [POSE_LANDMARK.LEFT_WRIST, POSE_LANDMARK.RIGHT_WRIST],
    kick: [POSE_LANDMARK.LEFT_ANKLE, POSE_LANDMARK.RIGHT_ANKLE],
});

/**
 * Analyzes a sequence of MediaPipe 33-landmark pose frames to automatically segment
 * fighting-game frame data (startup, active, recovery) and compute hurt/hit boxes.
 */
export class PoseMoveSegmenter {
    constructor(options = {}) {
        this.fps = options.fps ?? 30;
        this.activeThresholdRatio = options.activeThresholdRatio ?? 0.62;
    }

    /**
     * @param {Array<Array<{x:number,y:number,z?:number,visibility?:number}>>} frames
     * @param {'punch'|'kick'} moveKind
     */
    analyzeClip(frames, moveKind = 'punch') {
        if (!Array.isArray(frames) || frames.length < 3) {
            throw new Error('PoseMoveSegmenter.analyzeClip requires at least 3 pose frames');
        }
        const indices = STRIKE_LANDMARKS[moveKind] ?? STRIKE_LANDMARKS.punch;
        const speeds = new Float32Array(frames.length);
        const strikePoints = new Array(frames.length);
        let peakSpeed = 0;
        let peakFrame = 1;

        for (let f = 1; f < frames.length; f++) {
            const prev = frames[f - 1];
            const curr = frames[f];
            let bestSpd = 0;
            let bestPt = { x: 0.5, y: 0.5 };
            for (const idx of indices) {
                const a = prev[idx];
                const b = curr[idx];
                if (!a || !b) continue;
                const spd = Math.hypot(b.x - a.x, b.y - a.y) * this.fps;
                if (spd > bestSpd) {
                    bestSpd = spd;
                    bestPt = { x: b.x, y: b.y };
                }
            }
            speeds[f] = bestSpd;
            strikePoints[f] = bestPt;
            if (bestSpd > peakSpeed) {
                peakSpeed = bestSpd;
                peakFrame = f;
            }
        }

        const threshold = peakSpeed * this.activeThresholdRatio;
        let activeStart = peakFrame;
        let activeEnd = peakFrame;
        while (activeStart > 1 && speeds[activeStart - 1] >= threshold) activeStart--;
        while (activeEnd < frames.length - 1 && speeds[activeEnd + 1] >= threshold) activeEnd++;

        const startup = Math.max(1, activeStart);
        const active = Math.max(1, activeEnd - activeStart + 1);
        const recovery = Math.max(1, frames.length - 1 - activeEnd);

        const peakLandmarks = frames[peakFrame];
        const hurtbox = this.computeHurtbox(peakLandmarks);
        const pt = strikePoints[peakFrame] ?? { x: hurtbox.x + hurtbox.w, y: hurtbox.y + hurtbox.h * 0.35 };
        const hitboxRadius = moveKind === 'kick' ? 0.085 : 0.065;
        const hitbox = {
            x: Math.max(0, pt.x - hitboxRadius),
            y: Math.max(0, pt.y - hitboxRadius),
            w: hitboxRadius * 2,
            h: hitboxRadius * 2,
        };

        return {
            moveKind,
            totalFrames: frames.length,
            peakFrame,
            peakSpeed,
            frameData: { startup, active, recovery },
            hurtbox,
            hitbox,
        };
    }

    computeHurtbox(landmarks) {
        let minX = 1; let minY = 1; let maxX = 0; let maxY = 0;
        let count = 0;
        for (const lm of landmarks) {
            if (!lm || (lm.visibility !== undefined && lm.visibility < 0.3)) continue;
            if (lm.x < minX) minX = lm.x;
            if (lm.y < minY) minY = lm.y;
            if (lm.x > maxX) maxX = lm.x;
            if (lm.y > maxY) maxY = lm.y;
            count++;
        }
        if (count === 0) return { x: 0.35, y: 0.15, w: 0.3, h: 0.7 };
        return {
            x: minX,
            y: minY,
            w: Math.max(0.05, maxX - minX),
            h: Math.max(0.05, maxY - minY),
        };
    }
}
