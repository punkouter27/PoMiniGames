// pofighter/predictor.js — guess the human's next action from their last two (a Markov chain).
//
// The human's play is reduced to one symbol per action CHOICE (edges, not frames), over the
// fighter's filmed moves that a player can choose between:
//   0 punch · 1 kick · 2 jump · 3 crouch · 4 walk forward · 5 walk back · 6 stand
// An order-2 table of decayed counts (Float32Array, 7×7×7) says what followed each pair, with an
// order-1 table as the back-off. push() runs once per choice, predict() once per CPU decision
// (about 30 Hz at most); neither allocates, so both stay far under 0.1 ms.
//
// This is only a read. versus.js decides whether to act on it, scaled by the difficulty the
// player picked: easy barely listens, hard acts on a confident read. It never invents an
// action: the CPU still only chooses among the moves every fighter has.

import { FrameDataGuardController } from '../platform/ai/deterministicControl.js';
import { OpponentHabitSketch } from '../platform/ai/memoryStructures.js';

export const SYMBOLS = 7;

/** Combines frame-data spacing/whiff-punish control with EWMA opponent habit tracking. */
export function createFighterTacticalBrain(difficulty = 'normal') {
    const guard = new FrameDataGuardController(difficulty);
    const habits = new OpponentHabitSketch(0.22);
    return { guard, habits };
}
export const SYM_OF = Object.freeze({ punchMid: 0, kick: 1, jump: 2, crouch: 3, walkF: 4, walkB: 5, idle: 6 });
export const PLAN_OF = ['punchMid', 'kick', 'jumpIn', 'crouch', 'approach', 'back', 'idle'];

const N = SYMBOLS;
const DECAY = 0.94;          // per recorded choice, per row: recent play dominates
const MIN_EVIDENCE = 2;      // decayed observations a row needs before it speaks

export class MarkovPredictor {
    constructor() {
        this.o2 = new Float32Array(N * N * N);
        this.o1 = new Float32Array(N * N);
        this.a = 6;   // the choice before last
        this.b = 6;   // the last choice
        this.count = 0;
        this.out = { sym: -1, conf: 0 };   // reused by predict()
    }

    /** Feed the human's next choice (a symbol 0..6). */
    push(sym) {
        const r2 = (this.a * N + this.b) * N, r1 = this.b * N;
        for (let i = 0; i < N; i++) { this.o2[r2 + i] *= DECAY; this.o1[r1 + i] *= DECAY; }
        this.o2[r2 + sym] += 1;
        this.o1[r1 + sym] += 1;
        this.a = this.b;
        this.b = sym;
        this.count++;
    }

    /**
     * The likeliest next symbol: { sym, conf } (the object is reused), or null while nothing is known.
     * conf is that symbol's share of its row's count, shrunk by +1 so a row seen once is not certain.
     */
    predict() {
        let table = this.o2, base = (this.a * N + this.b) * N, total = 0;
        for (let i = 0; i < N; i++) total += table[base + i];
        if (total < MIN_EVIDENCE) {
            table = this.o1; base = this.b * N; total = 0;
            for (let i = 0; i < N; i++) total += table[base + i];
            if (total < MIN_EVIDENCE) return null;
        }
        let best = 0;
        for (let i = 1; i < N; i++) if (table[base + i] > table[base + best]) best = i;
        this.out.sym = best;
        this.out.conf = table[base + best] / (total + 1);
        return this.out;
    }
}
