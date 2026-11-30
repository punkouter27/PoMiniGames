// prefs.js — the one place a module asks "may I animate?" and "how heavy may I be?".
// Both read the page state qualityTiers.js / the shell already publish, so every caller agrees.

const TIERS = ['high', 'medium', 'low'];

/** True when the shell's `data-motion="reduce"` flag or the OS prefers-reduced-motion is set. */
export function motionReduced() {
  try {
    if (typeof document === 'undefined') return false;
    if (document.documentElement.getAttribute('data-motion') === 'reduce') return true;
    return !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

/** The live quality tier ('high' | 'medium' | 'low'): window.PoQuality, else the `data-gfx` attribute, else 'high'. */
export function liveTier() {
  try {
    const t = typeof window !== 'undefined' ? window.PoQuality?.tier?.() : null;
    if (TIERS.includes(t)) return t;
    const a = typeof document !== 'undefined' ? document.documentElement.getAttribute('data-gfx') : null;
    return TIERS.includes(a) ? a : 'high';
  } catch {
    return 'high';
  }
}
