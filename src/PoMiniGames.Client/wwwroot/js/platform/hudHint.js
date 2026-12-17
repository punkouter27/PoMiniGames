// hudHint.js — contextual, first-moment non-blocking HUD micro-hints.
// Teaches advanced mechanics at the exact moment they matter (grab, alt-fire orb, smoke arc,
// market anchor) without adding pre-game walls of text. Shown at most once per session per id.

const _shown = new Set();
let _el = null;
let _hideTimer = 0;

function ensureHost() {
    if (_el && _el.isConnected) return _el;
    const el = document.createElement('div');
    el.className = 'po-hud-hint';
    el.setAttribute('role', 'status');
    el.setAttribute('aria-live', 'polite');
    el.hidden = true;
    document.body.appendChild(el);
    _el = el;
    return el;
}

/**
 * Show a brief non-blocking tip once per session for `id`.
 * @param {string} id          unique hint key (e.g. 'pobrawl:grab')
 * @param {string} text        short single-line action tip
 * @param {number} [ms=4600]   visible duration before fading
 */
export function showOnce(id, text, ms = 4600) {
    if (!id || !text || _shown.has(id) || typeof document === 'undefined') return false;
    _shown.add(id);
    return show(text, ms);
}

/**
 * Show a brief transient HUD callout (e.g., track-limits warning, collapse combo, close match).
 * @param {string} text
 * @param {number} [ms=2600]
 * @param {'info'|'warn'|'good'} [tone='info']
 */
export function show(text, ms = 2600, tone = 'info') {
    if (!text || typeof document === 'undefined') return false;
    const el = ensureHost();
    el.textContent = text;
    el.dataset.tone = tone;
    el.hidden = false;
    el.classList.add('is-visible');
    if (_hideTimer) clearTimeout(_hideTimer);
    _hideTimer = setTimeout(() => {
        el.classList.remove('is-visible');
        _hideTimer = setTimeout(() => { el.hidden = true; }, 220);
    }, Math.max(900, ms));
    return true;
}

export function resetHints() {
    _shown.clear();
}

if (typeof window !== 'undefined') {
    window.PoHudHint = { showOnce, show, resetHints };
}
