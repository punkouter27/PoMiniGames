// viewTransition.js — one wrapper around document.startViewTransition.
//
// Guards feature detection, prefers-reduced-motion, optional visibilityState, htmlClass /
// dataset cleanup, and always catches `vt.ready` and `vt.updateCallbackDone` so a skipped
// or aborted transition never surfaces as an unhandled promise rejection.

export function canTransition({ requireVisible = false } = {}) {
  if (typeof document === 'undefined' || typeof document.startViewTransition !== 'function') return false;
  if (document.documentElement?.dataset?.motion === 'reduce') return false;
  if (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches) return false;
  if (requireVisible && document.visibilityState !== 'visible') return false;
  return true;
}

/**
 * Run `update` inside `document.startViewTransition` when supported and allowed, or call
 * `update()` directly otherwise. Returns a promise that resolves when the transition finishes
 * (or immediately after `update()` when no view transition ran).
 *
 * @param {() => void | Promise<void>} update
 * @param {{
 *   requireVisible?: boolean,
 *   htmlClass?: string,
 *   onBefore?: () => void,
 *   onFinally?: () => void,
 * }} [opts]
 */
export function run(update, opts = {}) {
  const {
    requireVisible = false,
    htmlClass = '',
    onBefore = null,
    onReady = null,
    onAbort = null,
    onFinally = null,
  } = opts;
  const finish = () => {
    if (htmlClass) document.documentElement?.classList.remove(htmlClass);
    try { onFinally?.(); } catch { /* best effort */ }
  };

  if (!canTransition({ requireVisible })) {
    try { onBefore?.(); } catch { /* best effort */ }
    return Promise.resolve().then(() => update()).finally(finish);
  }

  try {
    if (htmlClass) document.documentElement?.classList.add(htmlClass);
    onBefore?.();
    const vt = document.startViewTransition(update);
    vt.ready?.then(
      () => { try { onReady?.(); } catch { /* best effort */ } },
      () => { try { onAbort?.(); } catch { /* best effort */ } }
    );
    vt.updateCallbackDone?.catch(() => {});
    return vt.finished.catch(() => {}).finally(finish);
  } catch {
    try { onAbort?.(); } catch { /* best effort */ }
    return Promise.resolve().then(() => update()).finally(finish);
  }
}

window.PoViewTransition = { canTransition, run };
