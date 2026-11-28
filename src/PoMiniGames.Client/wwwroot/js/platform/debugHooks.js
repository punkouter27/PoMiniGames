// Headless test handles (window.__game, __pomule, __poeco, __pvs, __pbLiquid) are exposed only when
// asked for: `?debug` in the address, or localStorage 'pominigames:debug' (a redirect can drop the
// query; the E2E UI tier sets the storage flag on every context). Nothing in the games reads them.
export function debugHooksOn() {
  if (typeof window === 'undefined') return false;
  if (/[?&]debug/.test(window.location.search)) return true;
  try { return !!window.localStorage.getItem('pominigames:debug'); } catch { return false; }
}
