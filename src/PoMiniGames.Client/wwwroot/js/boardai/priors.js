// boardai/priors.js: the page side of the board-game policy/value nets (Connect Five today).
//
// The net itself runs in priorWorker.js (a module worker holding an ONNX Runtime Web session,
// WebGPU first and WASM as the fallback), so nothing here blocks the page: evaluate() posts one
// position and resolves with the net's numbers, or null when the worker is missing, still
// loading, failing or later than TIMEOUT_MS (a null while the model loads is answered at once, without
// waiting). The C# side (GridPriorCache) keeps one request in
// flight, caches every answer by position hash and never waits, so a null just means "keep
// searching on playouts".
import { TimeSlicedMcts } from '../platform/ai/searchAndPrediction.js';

const TIMEOUT_MS = 1500;
const _mctsFallback = new TimeSlicedMcts({ maxIterationsPerSlice: 48 });

/** Runs a budgeted PUCT MCTS slice over legal columns using learned or uniform priors. */
export function runBoardMctsSlice(legalMoves, priorFn, valueFn, iterations = 48) {
    return _mctsFallback.search(legalMoves, priorFn, valueFn, iterations);
}
const GAMES = {
    connectfive: { rows: 7, cols: 9, model: '/models/boardai/connectfive.onnx' },
};

let worker = null;
let broken = false;
const ready = new Set();
const failed = new Set();
let nextId = 1;
const waiting = new Map();
const warming = new Set();

function start() {
    if (worker || broken) return worker;
    try {
        worker = new Worker(new URL('./priorWorker.js', import.meta.url), { type: 'module' });
        worker.onmessage = (event) => {
            const { id, game, out, ready: loaded } = event.data;
            if (loaded === true) ready.add(game);
            if (loaded === false) { ready.delete(game); failed.add(game); }
            warming.delete(game);
            const done = waiting.get(id);
            if (!done) return;
            waiting.delete(id);
            clearTimeout(done.timer);
            done.resolve(out ?? null);
        };
        worker.onerror = () => {
            broken = true;
            ready.clear();
            warming.clear();
            for (const done of waiting.values()) { clearTimeout(done.timer); done.resolve(null); }
            waiting.clear();
            worker = null;
        };
    } catch {
        broken = true;
        worker = null;
    }
    return worker;
}

/** The model features the worker feeds the net: the mover's stones, then the opponent's, row-major. */
export function encode(game, cells, toMove) {
    const spec = GAMES[game];
    const n = spec.rows * spec.cols;
    const x = new Float32Array(n * 2);
    for (let i = 0; i < n; i++) {
        const v = cells[i];
        if (v === toMove) x[i] = 1;
        else if (v !== 0) x[n + i] = 1;
    }
    return x;
}

/** Starts loading the model in the background (the first evaluate would otherwise pay for it). */
export function warm(game) {
    const spec = GAMES[game];
    const w = spec ? start() : null;
    if (w && !ready.has(game) && !failed.has(game) && !warming.has(game)) { warming.add(game); w.postMessage({ id: 0, game, model: spec.model }); }
    return Boolean(w);
}

/** Logits for every column followed by the mover's value (-1..1), or null. */
export function evaluate(game, cells, toMove) {
    const spec = GAMES[game];
    const w = spec ? start() : null;
    // While the model is still loading there is nothing to ask: answer null at once (the search plays on playouts).
    if (!w || !ready.has(game)) { if (w) warm(game); return Promise.resolve(null); }
    const id = nextId++;
    return new Promise((resolve) => {
        const timer = setTimeout(() => { waiting.delete(id); resolve(null); }, TIMEOUT_MS);
        waiting.set(id, { resolve, timer });
        const x = encode(game, cells, toMove);
        w.postMessage({ id, game, model: spec.model, x }, [x.buffer]);
    });
}

/** Ends the worker (the page is closing); a later evaluate starts a fresh one. */
export function stop() {
    worker?.terminate();
    worker = null;
    ready.clear();
    warming.clear();
    for (const done of waiting.values()) { clearTimeout(done.timer); done.resolve(null); }
    waiting.clear();
}
