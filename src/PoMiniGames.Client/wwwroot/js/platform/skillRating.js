// platform/skillRating.js — a per-game rolling skill estimate of the human, Glicko-2-lite.
//
// One rating per game in localStorage (`pominigames:skill:<game>`): { r, rd, n } — rating on the
// 1500 scale, rating deviation (how unsure we are), matches counted. update() is the Glicko
// update for one match (volatility left out, so it is Glicko-1 with an RD that also grows a
// little over the days since the last match).
//
// This only FINE-TUNES a CPU inside the difficulty the player picked on the start modal; it never
// changes that pick. reactionScale() is a multiplier on the CPU's reaction time inside
// ±SPREAD (15 %): a player who keeps winning meets a CPU that reacts up to 15 % faster, one who
// keeps losing, up to 15 % slower. Beating an easy CPU counts for little (opponentFor), so easy
// stays easy. Nothing leaves the browser; every storage access is guarded.

const KEY = game => `pominigames:skill:${game}`;
const BASE = 1500, RD_MAX = 350, RD_MIN = 60, Q = Math.LN10 / 400;
export const SPREAD = 0.15;
const DAY = 86400000;

/** The opponent rating a difficulty stands for. */
export const opponentFor = difficulty => (difficulty === 'easy' ? 1300 : difficulty === 'hard' ? 1700 : 1500);

const fresh = () => ({ r: BASE, rd: RD_MAX, n: 0, t: 0 });

export function load(game) {
    try {
        const v = JSON.parse(localStorage.getItem(KEY(game)) ?? 'null');
        if (v && Number.isFinite(v.r) && Number.isFinite(v.rd)) return { r: v.r, rd: v.rd, n: v.n | 0, t: v.t || 0 };
    } catch { /* blocked or corrupt: start over */ }
    return fresh();
}

function save(game, s) {
    try { localStorage.setItem(KEY(game), JSON.stringify({ r: Math.round(s.r * 10) / 10, rd: Math.round(s.rd * 10) / 10, n: s.n, t: s.t })); } catch { /* storage unavailable */ }
}

const g = rd => 1 / Math.sqrt(1 + (3 * Q * Q * rd * rd) / (Math.PI * Math.PI));

/** Pure Glicko-1 step: state { r, rd, n }, score 1 / 0.5 / 0 against an opponent of rating `opp` (RD 100). */
export function update(state, score, opp, now = Date.now()) {
    const days = state.t ? Math.max(0, (now - state.t) / DAY) : 0;
    const rd0 = Math.min(RD_MAX, Math.sqrt(state.rd * state.rd + 8 * 8 * days));
    const gj = g(100);
    const e = 1 / (1 + 10 ** (-gj * (state.r - opp) / 400));
    const d2 = 1 / (Q * Q * gj * gj * e * (1 - e));
    const denom = 1 / (rd0 * rd0) + 1 / d2;
    return {
        r: state.r + (Q / denom) * gj * (score - e),
        rd: Math.max(RD_MIN, Math.sqrt(1 / denom)),
        n: state.n + 1, t: now,
    };
}

/** Records a finished match for `game`. score: 1 won, 0.5 draw, 0 lost. */
export function record(game, score, difficulty = 'normal') {
    save(game, update(load(game), score, opponentFor(difficulty)));
}

/**
 * Multiplier (1 − SPREAD … 1 + SPREAD) on the CPU's reaction time: below 1 for a player who is
 * out-rating the field. 1 until a few matches are counted, so a new player meets the plain CPU.
 */
export function reactionScale(game) {
    const s = load(game);
    if (s.n < 3) return 1;
    const strength = Math.max(-1, Math.min(1, (s.r - BASE) / 300));
    const sure = Math.max(0.3, 1 - (s.rd - RD_MIN) / (RD_MAX - RD_MIN) * 0.7);   // an unsure rating moves the CPU less
    return 1 - SPREAD * strength * sure;
}
