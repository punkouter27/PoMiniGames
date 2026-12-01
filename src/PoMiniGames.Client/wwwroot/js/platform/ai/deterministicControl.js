// Section 3A: Deterministic & Heuristic Control (Items 1–3)
// Per-frame main-thread caps: #1 <= 65 us, #2 <= 45 us, #3 <= 55 us.

export const DETERMINISTIC_CAPS_US = Object.freeze({
    purePursuit: 65,
    frameDataGuard: 45,
    seededPersonality: 55,
});

/**
 * Item 1: Speed-adaptive pure-pursuit & friction-circle race controller.
 * Clamps combined longitudinal & lateral acceleration to <= mu * g.
 */
export class PurePursuitFrictionController {
    constructor(options = {}) {
        this.wheelbase = options.wheelbase ?? 2.6;
        this.minLookahead = options.minLookahead ?? 6.0;
        this.lookaheadGain = options.lookaheadGain ?? 0.35;
        this.maxSteerRad = options.maxSteerRad ?? 0.52;
        this.gravity = 9.81;
    }

    compute({ speed = 0, targetDx = 10, targetDz = 0, surfaceMu = 1.0, desiredAccel = 4.0 } = {}) {
        const lookahead = Math.max(this.minLookahead, this.minLookahead + Math.abs(speed) * this.lookaheadGain);
        const dist = Math.max(0.5, Math.hypot(targetDx, targetDz));
        const alpha = Math.atan2(targetDz, Math.max(0.1, targetDx));
        const curvature = (2 * Math.sin(alpha)) / Math.max(lookahead, dist);
        const rawSteer = Math.atan(this.wheelbase * curvature);
        const steer = Math.max(-this.maxSteerRad, Math.min(this.maxSteerRad, rawSteer));

        // Physical friction-circle clamp: sqrt(a_long^2 + a_lat^2) <= mu * g
        const maxTotalAccel = Math.max(0.5, surfaceMu * this.gravity);
        const latAccel = Math.min(maxTotalAccel * 0.96, speed * speed * Math.abs(curvature));
        const maxLongAccel = Math.sqrt(Math.max(0, maxTotalAccel * maxTotalAccel - latAccel * latAccel));
        const clampedAccel = Math.max(-maxLongAccel, Math.min(maxLongAccel, desiredAccel));

        const throttle = clampedAccel > 0 ? Math.min(1, clampedAccel / Math.max(1, maxTotalAccel)) : 0;
        const brake = clampedAccel < 0 ? Math.min(1, -clampedAccel / Math.max(1, maxTotalAccel)) : 0;

        return { steer: steer / this.maxSteerRad, throttle, brake, latAccel, maxTotalAccel };
    }
}

/**
 * Item 2: Frame-data-aware spacing & whiff-punish reactive guard controller.
 * Enforces human-plausible reaction delay (150-260 ms by difficulty).
 */
export class FrameDataGuardController {
    constructor(difficulty = 'normal') {
        this.reactionMs = difficulty === 'hard' ? 150 : difficulty === 'easy' ? 260 : 200;
    }

    decide({
        distance = 2.0,
        attackReach = 1.6,
        oppPhase = 'idle', // 'idle' | 'startup' | 'active' | 'recovery'
        oppHitLevel = 'mid', // 'high' | 'mid' | 'low' | 'overhead'
        oppRecoveryFrames = 0,
        elapsedSinceCueMs = 220,
    } = {}) {
        // Respect human-plausible reaction latency
        if (oppPhase !== 'idle' && elapsedSinceCueMs < this.reactionMs) {
            return { action: 'neutral', guard: 'none', punishable: false };
        }
        // Whiff punish during opponent recovery when in reach
        if (oppPhase === 'recovery' && oppRecoveryFrames >= 6 && distance <= attackReach * 1.15) {
            return { action: 'whiff_punish', guard: 'none', punishable: true };
        }
        // Guard incoming active/late-startup attacks by hit level
        if ((oppPhase === 'startup' || oppPhase === 'active') && distance <= attackReach * 1.25) {
            const guard = oppHitLevel === 'low' ? 'low' : 'high';
            return { action: 'block', guard, punishable: false };
        }
        if (distance > attackReach * 1.3) {
            return { action: 'advance', guard: 'none', punishable: false };
        }
        return { action: 'poke', guard: 'none', punishable: false };
    }
}

/**
 * Item 3: Deterministic hash-seeded personality & slipstream draft steering.
 */
export class SeededPersonalitySteerer {
    constructor(maxSteerShare = 0.55) {
        this.maxSteerShare = maxSteerShare;
    }

    static personalityFor(index) {
        let x = ((index | 0) + 0x9E3779B9) >>> 0;
        x ^= x >>> 16; x = Math.imul(x, 0x7FEB352D);
        x ^= x >>> 15; x = Math.imul(x, 0x846CA68B);
        x ^= x >>> 16;
        const u = (x >>> 0) / 4294967296;
        if (u < 0.30) return 'steady';
        if (u < 0.48) return 'cautious';
        if (u < 0.65) return 'liner';
        if (u < 0.80) return 'bully';
        if (u < 0.90) return 'draft_hunter';
        return 'wildcard';
    }

    steer({ index = 0, lateral = 0, apexSide = 0, leaderLateral = 0, tick = 0 } = {}) {
        const persona = SeededPersonalitySteerer.personalityFor(index);
        let raw = 0;
        if (persona === 'cautious') raw = -lateral * 0.6;
        else if (persona === 'liner') raw = (apexSide - lateral) * 0.8;
        else if (persona === 'bully' || persona === 'draft_hunter') raw = (leaderLateral - lateral) * 0.75;
        else if (persona === 'wildcard') {
            const phase = Math.sin((tick * 0.03) + index * 1.7);
            raw = (phase * 0.7 - lateral) * 0.6;
        }
        const clamped = Math.max(-this.maxSteerShare, Math.min(this.maxSteerShare, raw));
        return { persona, steer: clamped };
    }
}
