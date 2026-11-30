// platform/inferQueue.js — a non-blocking front for slow, async inference (ONNX, workers, fetches).
//
// A 60 Hz loop cannot await a model. poll(key, input) always returns at once: the last result
// for that key while it is still fresh, otherwise the heuristic fallback. Behind it:
//   - one request in flight per key (conflating: input offered while busy is dropped, the next
//     idle poll carries the then-current input, so the model never sees a stale frame backlog);
//   - a TTL cache: no new request until the cached value is `ttlMs` old;
//   - a value older than `staleMs` is not served any more (fallback instead);
//   - reset(key) invalidates in-flight work, whose late result is discarded;
//   - a rejected or null result keeps the previous cache and the fallback covers the gap.
//
//   const q = createInferQueue({ ttlMs: 150, run: (ctx) => model(ctx), fallback: null });
//   const probs = q.poll('intent', ctx);   // object | fallback, never a promise
export function createInferQueue({ run, ttlMs = 150, staleMs = ttlMs * 2, fallback = null,
  now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now()) } = {}) {
  if (typeof run !== 'function') throw new TypeError('createInferQueue needs a run(input) function.');
  const slots = new Map();
  const slot = (key) => {
    let s = slots.get(key);
    if (!s) { s = { busy: false, value: null, at: -Infinity, epoch: 0 }; slots.set(key, s); }
    return s;
  };
  const fallbackFor = (input) => (typeof fallback === 'function' ? fallback(input) : fallback);

  function poll(key, input) {
    const s = slot(key);
    const t = now();
    if (!s.busy && t - s.at >= ttlMs) {
      s.busy = true;
      const epoch = s.epoch;
      let p;
      try { p = Promise.resolve(run(input)); } catch { p = Promise.resolve(null); }
      p.then((value) => {
        if (epoch !== s.epoch) return;   // reset while in flight: stale, drop it
        if (value != null) { s.value = value; s.at = now(); }
      }).catch(() => {}).finally(() => {
        if (epoch === s.epoch) s.busy = false;
      });
    }
    return s.value != null && t - s.at <= staleMs ? s.value : fallbackFor(input);
  }

  /** Forget one key (or all) and discard any request still in flight for it. */
  function reset(key) {
    const clear = (s) => { s.epoch++; s.busy = false; s.value = null; s.at = -Infinity; };
    if (key === undefined) slots.forEach(clear);
    else if (slots.has(key)) clear(slots.get(key));
  }

  return { poll, reset, peek: (key) => slots.get(key)?.value ?? null };
}
