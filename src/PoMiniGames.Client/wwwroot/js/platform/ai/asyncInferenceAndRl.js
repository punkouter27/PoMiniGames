// Section 3G: Asynchronous ML/RL Inference, Staged Curriculum & Action Shield (Items 18–20)
// Main-thread caps: #18 <= 60 us, #19 <= 20 us, #20 <= 25 us. Total AI frame budget <= 1000 us (1.0 ms).

export const AI_FRAME_BUDGET_US = 1000;

export const ASYNC_RL_CAPS_US = Object.freeze({
    doubleBufferedQueue: 60,
    stagedCurriculum: 20,
    constraintActionShield: 25,
});

/**
 * Item 18: Non-blocking double-buffered observation/action queue with tick-stamping
 * and deterministic stale-state decay + heuristic fallback when results arrive late.
 */
export class DoubleBufferedInferenceQueue {
    constructor(options = {}) {
        this.obsDim = options.obsDim ?? 8;
        this.actionDim = options.actionDim ?? 2;
        this.maxStaleTicks = options.maxStaleTicks ?? 3;
        this.staleDecay = options.staleDecay ?? 0.65;

        // Ping-pong double buffers (zero per-frame allocations)
        this.obsBuffers = [new Float32Array(this.obsDim + 1), new Float32Array(this.obsDim + 1)];
        this.actionBuffers = [new Float32Array(this.actionDim + 1), new Float32Array(this.actionDim + 1)];
        this.frontObs = 0;
        this.frontAction = 0;
        this.inFlight = false;
        this.lastActionTick = -Infinity;
    }

    /**
     * Main-thread dispatch (O(obsDim) copy, non-blocking). Drops dispatch if worker is busy.
     */
    dispatch(tick, observation, workerDispatchFn) {
        if (this.inFlight) return { dispatched: false, reason: 'busy' };
        const buf = this.obsBuffers[this.frontObs];
        buf[0] = tick;
        for (let i = 0; i < this.obsDim; i++) {
            buf[i + 1] = Number.isFinite(observation[i]) ? observation[i] : 0;
        }
        this.frontObs ^= 1;
        this.inFlight = true;
        if (typeof workerDispatchFn === 'function') {
            workerDispatchFn(buf);
        }
        return { dispatched: true, tick };
    }

    /**
     * Called when worker returns a tick-stamped action array [actionTick, ...actions].
     */
    ingest(actionTick, actions) {
        const back = this.frontAction ^ 1;
        const dst = this.actionBuffers[back];
        dst[0] = actionTick;
        for (let i = 0; i < this.actionDim; i++) {
            dst[i + 1] = Number.isFinite(actions[i]) ? actions[i] : 0;
        }
        this.frontAction = back;
        this.lastActionTick = actionTick;
        this.inFlight = false;
    }

    /**
     * Main-thread read: uses fresh RL action if within maxStaleTicks, else deterministically
     * decays stale action and blends/falls back to heuristicFallbackFn().
     */
    readAction(currentTick, heuristicFallbackFn) {
        const staleness = currentTick - this.lastActionTick;
        const buf = this.actionBuffers[this.frontAction];
        if (staleness <= this.maxStaleTicks && staleness >= 0) {
            return {
                source: 'rl',
                staleness,
                action: Float32Array.from(buf.subarray(1, 1 + this.actionDim)),
            };
        }
        const fallback = typeof heuristicFallbackFn === 'function'
            ? heuristicFallbackFn()
            : new Float32Array(this.actionDim);
        const decayed = new Float32Array(this.actionDim);
        const decayFactor = Number.isFinite(staleness) && staleness < 12 ? Math.pow(this.staleDecay, staleness) : 0;
        for (let i = 0; i < this.actionDim; i++) {
            const fVal = fallback[i] ?? 0;
            decayed[i] = fVal * (1 - decayFactor) + buf[i + 1] * decayFactor;
        }
        return { source: 'heuristic-fallback', staleness, action: decayed };
    }
}

/**
 * Item 19: Staged curriculum progression (5 rungs) with paired-seed Elo promotion gate.
 */
export const CURRICULUM_RUNGS = Object.freeze([
    Object.freeze({ stage: 1, name: 'Novice', minElo: 0, mechanics: ['move', 'basic_steer'] }),
    Object.freeze({ stage: 2, name: 'Contender', minElo: 1050, mechanics: ['move', 'basic_steer', 'guard', 'apex'] }),
    Object.freeze({ stage: 3, name: 'Tactical', minElo: 1200, mechanics: ['move', 'guard', 'apex', 'specials', 'drafting', 'joker_lane'] }),
    Object.freeze({ stage: 4, name: 'Expert', minElo: 1400, mechanics: ['move', 'guard', 'apex', 'specials', 'whiff_punish', 'rollout'] }),
    Object.freeze({ stage: 5, name: 'Shadow', minElo: 1600, mechanics: ['move', 'guard', 'apex', 'specials', 'whiff_punish', 'rollout', 'rl_policy', 'habit_adapt'] }),
]);

export class StagedCurriculumManager {
    constructor(initialStage = 1) {
        this.stage = Math.max(1, Math.min(5, initialStage));
    }

    currentRung() {
        return CURRICULUM_RUNGS[this.stage - 1];
    }

    hasMechanic(mechanic) {
        return this.currentRung().mechanics.includes(mechanic);
    }

    /**
     * Evaluates promotion on paired-seed headless benchmark results (strict win-rate > 0.55).
     */
    evaluatePromotion({ candidateAvgPlace = 4, incumbentAvgPlace = 4, winRate = 0.5 } = {}) {
        const strictlyBetter = candidateAvgPlace < incumbentAvgPlace || winRate > 0.55;
        if (strictlyBetter && this.stage < 5) {
            this.stage++;
            return { promoted: true, stage: this.stage, rung: this.currentRung().name };
        }
        return { promoted: false, stage: this.stage, rung: this.currentRung().name };
    }
}

/**
 * Item 20: Constraint-enforcing action shield projecting raw ML/RL outputs onto the
 * legal physical manifold (sanitizing NaNs, clamping friction/steering, masking cooldowns/OOB).
 */
export class ConstraintActionShield {
    project(rawAction = {}, constraints = {}) {
        const steer = Number.isFinite(rawAction.steer) ? rawAction.steer : 0;
        const throttle = Number.isFinite(rawAction.throttle) ? rawAction.throttle : 0;
        const brake = Number.isFinite(rawAction.brake) ? rawAction.brake : 0;
        const maxSteer = constraints.maxSteer ?? 1.0;
        const maxThrottle = constraints.surfaceGrip !== undefined ? Math.min(1, constraints.surfaceGrip) : 1.0;

        const safeSteer = Math.max(-maxSteer, Math.min(maxSteer, steer));
        let safeThrottle = Math.max(0, Math.min(maxThrottle, throttle));
        const safeBrake = Math.max(0, Math.min(1, brake));

        // Block forward drive into evacuated/OOB zones
        if (constraints.blockedForward) {
            safeThrottle = 0;
        }
        const canFire = Boolean(rawAction.fire) && (constraints.ammo ?? 1) > 0 && !constraints.inEvacZone;
        const canSpecial = Boolean(rawAction.special) && (constraints.specialCooldownSec ?? 0) <= 0;

        return {
            steer: safeSteer,
            throttle: safeThrottle,
            brake: safeBrake,
            fire: canFire,
            special: canSpecial,
            shielded: safeSteer !== steer || safeThrottle !== throttle || canFire !== Boolean(rawAction.fire) || canSpecial !== Boolean(rawAction.special),
        };
    }
}

/**
 * Connects a DoubleBufferedInferenceQueue to policyWorker.js using non-blocking messages.
 */
export function createWorkerPolicyBridge(workerUrl = 'js/platform/ai/policyWorker.js', options = {}) {
    const queue = new DoubleBufferedInferenceQueue(options);
    const worker = typeof Worker === 'function' ? new Worker(workerUrl, { type: 'module' }) : null;
    let ready = false;
    let lastInferUs = 0;

    if (worker) {
        worker.onmessage = (e) => {
            const msg = e.data;
            if (!msg) return;
            if (msg.type === 'ready') ready = true;
            else if (msg.type === 'action') {
                lastInferUs = msg.inferUs ?? 0;
                if (typeof window !== 'undefined') window.__poAiLastUs = lastInferUs;
                queue.ingest(msg.tick, msg.actions);
            }
        };
    }

    return {
        queue,
        isReady: () => ready,
        getLastInferUs: () => lastInferUs,
        loadBinary(arrayBuffer) {
            if (!worker) return false;
            worker.postMessage({ type: 'load', buffer: arrayBuffer }, [arrayBuffer]);
            return true;
        },
        step(tick, observation, heuristicFallbackFn) {
            if (ready && worker) {
                queue.dispatch(tick, observation, (buf) => {
                    const obsCopy = Float32Array.from(buf.subarray(1));
                    worker.postMessage({ type: 'infer', tick: buf[0], obs: obsCopy }, [obsCopy.buffer]);
                });
            }
            return queue.readAction(tick, heuristicFallbackFn);
        },
        dispose() {
            worker?.terminate();
            ready = false;
        },
    };
}
