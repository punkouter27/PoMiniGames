// renderBudget.js — the 3D render budget, pinned at the top rung.
//
// Every game and scene runs at high quality, always (qualityTiers.js). This used to be an
// adaptive ladder that read the 95th-percentile frame time and stepped particles, shadows,
// AO and post down on a slow machine; its rung changes were visible jumps and, in engines
// that rebuild on them, stalls. The RenderBudget an engine holds now stays on the top rung
// and never fires onChange. The pure core (percentile, stepBudget) stays for engines that
// read p95 from it.

/**
 * Cheapest first. Resolution is NOT a rung: every rung keeps `maxDpr: 2, resScale: 1`, because the
 * owner would rather see a lower frame rate than a softer picture (a dropped rung used to render
 * PoCabinet at 40% of native and stretch it). The fields stay so engines that read them keep
 * working. `maxDpr` caps devicePixelRatio, `resScale` multiplies what is left;
 * `particles` is a share of the engine's full particle budget; `shadowDistance` a share of
 * its shadow reach; `staticShadows` means the shadow map updates every few frames, not
 * every frame; `tier` is the engine-level name the rung belongs to.
 */
export const LADDER = Object.freeze([
    Object.freeze({ tier: 'low',    maxDpr: 2,   resScale: 1,    particles: 0.25, shadowDistance: 0.5, staticShadows: true,  ao: false, post: false }),
    Object.freeze({ tier: 'low',    maxDpr: 2,   resScale: 1,    particles: 0.35, shadowDistance: 0.6, staticShadows: true,  ao: false, post: true }),
    Object.freeze({ tier: 'medium', maxDpr: 2,   resScale: 1,    particles: 0.6,  shadowDistance: 0.8, staticShadows: false, ao: false, post: true }),
    Object.freeze({ tier: 'medium', maxDpr: 2,   resScale: 1,    particles: 0.75, shadowDistance: 0.9, staticShadows: false, ao: true,  post: true }),
    Object.freeze({ tier: 'high',   maxDpr: 2,   resScale: 1,    particles: 1,    shadowDistance: 1,   staticShadows: false, ao: true,  post: true }),
    Object.freeze({ tier: 'high',   maxDpr: 2,   resScale: 1,    particles: 1,    shadowDistance: 1,   staticShadows: false, ao: true,  post: true }),
]);

/** The highest rung each PoQuality tier may reach. */
export const TIER_TOP = Object.freeze({ low: 1, medium: 3, high: 5 });

/** Particle share a tier's engine already assumes, so engines can scale relative to it. */
export const TIER_NOMINAL_PARTICLES = Object.freeze({ low: 0.35, medium: 0.75, high: 1 });

const RING = 90;
const EVAL_EVERY = 30;
const DROP_READS = 2;
const RAISE_READS = 5;
/**
 * A p95 at or under targetMs × this is "holding the refresh rate", which counts as headroom.
 * Under vsync a 60 Hz display paces every frame at ~16.7 ms however little work it holds, so
 * the old raise test (p95 < 0.85 × 16.7 = 14.2 ms) could never pass there: one early stall
 * (a splat or shader compile) dropped the ladder and it stayed down for the whole session,
 * rendering below native resolution while the FPS chip read a perfect 60. 1.1 sits above
 * vsync jitter and below the 1.25 drop line.
 */
const HOLDING = 1.1;
/** A raise that is dropped again within this many reads is a failed probe: back off. */
const PROBE_READS = 4;
/** Cap on the back-off doublings: 5 × 2^4 = 80 reads ≈ 40 s at 60 FPS between probes. */
const MAX_BACKOFF = 4;

/**
 * p-th percentile (0..1) of the first `n` entries of `values`, without sorting the source.
 * `scratch` is reused when given, so the live path allocates nothing.
 */
export function percentile(values, n, p, scratch) {
    const count = Math.max(0, Math.min(n | 0, values.length));
    if (count === 0) return 0;
    const buf = scratch && scratch.length >= count ? scratch : new Float64Array(count);
    for (let i = 0; i < count; i++) buf[i] = values[i];
    const view = buf.subarray ? buf.subarray(0, count) : buf.slice(0, count);
    view.sort();
    const idx = Math.min(count - 1, Math.max(0, Math.ceil(p * count) - 1));
    return view[idx];
}

/**
 * A fresh budget state.
 * @param {{targetMs?:number, tier?:string, rung?:number}} [opts]
 */
export function createBudgetState(opts = {}) {
    const tier = TIER_TOP[opts.tier] !== undefined ? opts.tier : 'high';
    const top = TIER_TOP[tier];
    return {
        targetMs: Number(opts.targetMs) > 0 ? Number(opts.targetMs) : 1000 / 60,
        tier,
        rung: Math.min(top, Math.max(0, opts.rung ?? top)),
        ring: new Float64Array(RING),
        scratch: new Float64Array(RING),
        filled: 0,
        cursor: 0,
        sinceEval: 0,
        slowReads: 0,
        fastReads: 0,
        lastP95: 0,
        /** Reads since the last raise (Infinity: no raise to judge). */
        sinceRaise: Infinity,
        /** Failed raises in a row; each doubles the reads the next raise needs. */
        backoff: 0,
    };
}

/**
 * Feed one frame. Returns the new rung index when it changed, else -1.
 * Frames over 250 ms (tab switch, shader compile, GC pause) are not evidence and are skipped.
 * @param {ReturnType<typeof createBudgetState>} s
 * @param {number} frameMs
 * @param {string} [tier] the live PoQuality tier (the ceiling)
 */
export function stepBudget(s, frameMs, tier) {
    let changed = -1;
    // The ceiling moves first: a lower tier applies at once, never waiting for a read.
    if (tier && TIER_TOP[tier] !== undefined && tier !== s.tier) {
        s.tier = tier;
        const top = TIER_TOP[tier];
        if (s.rung > top) { s.rung = top; changed = top; }
        s.slowReads = 0; s.fastReads = 0;
    }
    // Frames over 2000 ms (tab switch, suspend, debugger) are not evidence and are skipped;
    // sustained low-FPS frames (e.g. 250-500 ms under heavy GPU load) must still count so the
    // ladder can step down instead of staying pinned at high quality.
    if (!(frameMs > 0) || frameMs > 2000) return changed;
    s.ring[s.cursor] = frameMs;
    s.cursor = (s.cursor + 1) % RING;
    if (s.filled < RING) s.filled++;
    if (++s.sinceEval < EVAL_EVERY || s.filled < EVAL_EVERY) return changed;
    s.sinceEval = 0;

    const p95 = percentile(s.ring, s.filled, 0.95, s.scratch);
    s.lastP95 = p95;
    const top = TIER_TOP[s.tier];
    s.sinceRaise++;
    if (p95 > s.targetMs * 1.25) {
        s.fastReads = 0;
        const needDrops = p95 > s.targetMs * 4 ? 1 : DROP_READS;
        if (++s.slowReads >= needDrops && s.rung > 0) {
            // Dropped straight back after a raise: that rung is too dear, wait longer next time.
            if (s.sinceRaise <= PROBE_READS) s.backoff = Math.min(MAX_BACKOFF, s.backoff + 1);
            s.sinceRaise = Infinity;
            s.rung--; s.slowReads = 0; changed = s.rung;
            // A drop invalidates the history: the next read should judge the new rung.
            s.filled = 0; s.cursor = 0;
        }
    } else if (p95 <= s.targetMs * HOLDING) {
        s.slowReads = 0;
        // A raise that held: the machine has the headroom, so forget earlier failed probes.
        if (s.sinceRaise > PROBE_READS && s.sinceRaise !== Infinity) { s.backoff = 0; s.sinceRaise = Infinity; }
        if (++s.fastReads >= (RAISE_READS << s.backoff) && s.rung < top) {
            s.rung++; s.fastReads = 0; changed = s.rung;
            s.sinceRaise = 0;
            s.filled = 0; s.cursor = 0;
        }
    } else {
        s.slowReads = 0; s.fastReads = 0;
    }
    return changed;
}

/**
 * The live wrapper an engine holds. Call frame(ms) once per rendered frame; onChange fires
 * with the new rung (LADDER entry, plus `index`) whenever it moves.
 */
export class RenderBudget {
    /** @param {{targetMs?:number, onChange?:(rung:object)=>void, tier?:()=>string}} [opts] */
    constructor(opts = {}) {
        this.state = createBudgetState({ targetMs: opts.targetMs, tier: 'high' });
        this.onChange = typeof opts.onChange === 'function' ? opts.onChange : null;
    }

    get rung() { return { ...LADDER[this.state.rung], index: this.state.rung }; }
    get p95() { return this.state.lastP95; }

    /** Always 1: the top rung is the engine's full particle budget. */
    get particleScale() { return 1; }

    /** Records the frame time for p95; the rung never moves. */
    frame(frameMs) {
        const s = this.state;
        if (!(frameMs > 0) || frameMs > 2000) return false;
        s.ring[s.cursor] = frameMs;
        s.cursor = (s.cursor + 1) % s.ring.length;
        if (s.filled < s.ring.length) s.filled++;
        if (++s.sinceEval >= 30) { s.sinceEval = 0; s.lastP95 = percentile(s.ring, s.filled, 0.95, s.scratch); }
        return false;
    }

    /** Kept for callers: the tier is always high, so there is nowhere to snap to. */
    snapTo() { }

    /** Start judging afresh (after a load, a pause, a camera cut). */
    reset() {
        const s = this.state;
        s.filled = 0; s.cursor = 0; s.sinceEval = 0; s.slowReads = 0; s.fastReads = 0;
    }
}

/**
 * Apply a rung's pixel ratio and shadow policy to a three.js WebGLRenderer.
 * Static shadows: the map is re-rendered on every 4th call of tickShadows() instead of every frame.
 * @returns {number} the pixel ratio set
 */
export function applyToRenderer(renderer, rung, baseDpr) {
    if (!renderer || !rung) return 1;
    const dpr = Math.min(Number(baseDpr) || (typeof window !== 'undefined' ? window.devicePixelRatio : 1) || 1, rung.maxDpr) * rung.resScale;
    try { renderer.setPixelRatio(dpr); } catch { /* lost context */ }
    if (renderer.shadowMap) {
        renderer.shadowMap.autoUpdate = !rung.staticShadows;
        if (rung.staticShadows) renderer.shadowMap.needsUpdate = true;
    }
    return dpr;
}

/** With static shadows, refresh the map every `every` frames. Call once per frame. */
export function tickShadows(renderer, frameNo, every = 4) {
    const sm = renderer?.shadowMap;
    if (sm && sm.enabled && !sm.autoUpdate && frameNo % every === 0) sm.needsUpdate = true;
}

if (typeof window !== 'undefined') {
    window.PoRenderBudget = { LADDER, TIER_TOP, RenderBudget, applyToRenderer, tickShadows };
}
