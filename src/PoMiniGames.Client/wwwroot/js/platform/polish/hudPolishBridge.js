// hudPolishBridge.js — mounts the Section 2A UI/UX polish runtime (uiPolish.js) on window.PoUiPolish.
// Strictly GPU-composited transitions (transform / opacity / CSS custom properties only).
// Zero layout-thrashing DOM reads (getBoundingClientRect / offset*) inside animation or interval loops.

import {
    HudAutoRecedeController,
    updateTelemetryCounter,
    StandingsTowerAnimator,
    GridFocusGlider,
    setGpuProgressBar,
    TelemetrySparklineRenderer,
} from './uiPolish.js';

const REDUCED_MOTION = () => {
    try {
        return document.documentElement.getAttribute('data-motion') === 'reduce' ||
            (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches);
    } catch {
        return false;
    }
};

const _rails = new Set();
let _railTimer = 0;
let _vignetteEl = null;
let _vignetteTimer = 0;
const _sparkline = new TelemetrySparklineRenderer(60, 100);
let _lastAiUs = 0;

function ensureRailLoop() {
    if (_railTimer || typeof setInterval !== 'function' || _rails.size === 0) return;
    _railTimer = setInterval(() => {
        if (_rails.size === 0) {
            clearInterval(_railTimer);
            _railTimer = 0;
            return;
        }
        const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
        for (const entry of _rails) {
            if (entry.el && !entry.el.isConnected) {
                entry.cleanup();
                continue;
            }
            entry.ctrl.tick(now);
        }
    }, 250);
}

/**
 * Item 1: Auto-receding gameplay HUD rail (opacity + translate3d only).
 */
export function attachHudRail(el, idleMs = 2500) {
    if (!el || typeof document === 'undefined') return () => {};
    el.classList?.add('po-hud-rail');
    const ctrl = new HudAutoRecedeController(el, idleMs);
    ctrl.noteActivity(typeof performance !== 'undefined' ? performance.now() : Date.now());
    const ac = new AbortController();
    const wake = () => ctrl.noteActivity(typeof performance !== 'undefined' ? performance.now() : Date.now());
    const opts = { passive: true, signal: ac.signal };
    el.addEventListener('pointerenter', wake, opts);
    el.addEventListener('pointerdown', wake, opts);
    el.addEventListener('focusin', wake, opts);
    window.addEventListener('keydown', wake, opts);

    const entry = {
        el,
        ctrl,
        cleanup() {
            ac.abort();
            _rails.delete(entry);
            el.removeAttribute?.('data-hud-receded');
            if (_rails.size === 0 && _railTimer) {
                clearInterval(_railTimer);
                _railTimer = 0;
            }
        },
    };
    _rails.add(entry);
    ensureRailLoop();
    return () => entry.cleanup();
}

/**
 * Item 6: Focus glider positioned from ResizeObserver-cached grid stride (zero reads during focus/animation).
 */
export function attachGridGlider(gridEl, options = {}) {
    if (!gridEl || typeof document === 'undefined') return () => {};
    let gliderEl = gridEl.querySelector(':scope > .po-focus-glider');
    if (!gliderEl) {
        gliderEl = document.createElement('div');
        gliderEl.className = 'po-focus-glider';
        gliderEl.setAttribute('aria-hidden', 'true');
        gridEl.appendChild(gliderEl);
    }

    const itemSelector = options.itemSelector || 'a, button, [tabindex="0"]';
    const glider = new GridFocusGlider({
        cols: options.cols ?? 2,
        cellWidth: options.cellWidth ?? 320,
        cellHeight: options.cellHeight ?? 68,
        gap: options.gap ?? 8,
        element: gliderEl,
    });

    const recomputeStride = (width) => {
        if (options.cols) {
            glider.cols = options.cols;
        } else {
            glider.cols = width >= 1100 ? 2 : 1;
        }
        const gap = options.gap ?? 8;
        glider.gap = gap;
        glider.cellWidth = Math.max(44, (width - gap * (glider.cols - 1)) / glider.cols);
        gliderEl.style.width = `${Math.round(glider.cellWidth)}px`;
        gliderEl.style.height = `${Math.round(glider.cellHeight)}px`;
    };

    let ro = null;
    if (typeof ResizeObserver === 'function') {
        ro = new ResizeObserver((entries) => {
            const w = entries[0]?.contentRect?.width;
            if (w && w > 0) recomputeStride(w);
        });
        ro.observe(gridEl);
    }

    const ac = new AbortController();
    const onFocus = (e) => {
        const target = e.target?.closest?.(itemSelector);
        if (!target || !gridEl.contains(target)) return;
        const card = target.closest('.home-card') || target;
        const cards = [...gridEl.children].filter((c) => !c.classList.contains('po-focus-glider'));
        const idx = cards.indexOf(card);
        if (idx >= 0) glider.moveToIndex(idx);
    };
    const onBlur = (e) => {
        if (!gridEl.contains(e.relatedTarget)) {
            gliderEl.setAttribute('data-active', 'false');
        }
    };
    gridEl.addEventListener('focusin', onFocus, { passive: true, signal: ac.signal });
    gridEl.addEventListener('focusout', onBlur, { passive: true, signal: ac.signal });

    return () => {
        ac.abort();
        ro?.disconnect();
        gliderEl.remove();
    };
}

/**
 * Item 8: Compositor-only damage/hit/warning edge vignette (zero layout shake).
 */
export function flashVignette(kind = 'hit', intensity = 0.75, durationMs = 240) {
    if (typeof document === 'undefined' || !document.body || REDUCED_MOTION()) return false;
    if (!_vignetteEl) {
        _vignetteEl = document.createElement('div');
        _vignetteEl.className = 'po-edge-vignette';
        _vignetteEl.setAttribute('aria-hidden', 'true');
        document.body.appendChild(_vignetteEl);
    }
    const clamped = Math.max(0, Math.min(1, Number(intensity) || 0));
    _vignetteEl.setAttribute('data-kind', kind);
    _vignetteEl.setAttribute('data-intensity', clamped >= 0.55 ? 'high' : 'low');
    _vignetteEl.style.setProperty('--po-vignette-alpha', clamped.toFixed(3));
    if (_vignetteTimer) clearTimeout(_vignetteTimer);
    _vignetteTimer = setTimeout(() => {
        if (_vignetteEl) {
            _vignetteEl.removeAttribute('data-intensity');
            _vignetteEl.style.setProperty('--po-vignette-alpha', '0');
        }
        _vignetteTimer = 0;
    }, Math.max(60, durationMs));
    return true;
}

/**
 * #18 Compositor-only stylized KO / heavy-hit ink flash (zero layout shake, reduced-motion gated).
 */
export function flashImpactInk(durationMs = 110) {
    return flashVignette('ink', 0.9, durationMs);
}

/**
 * Item 10: Records latest frame & AI budget sample for the throttled 10 Hz sparkline.
 */
export function recordTelemetry(frameMs, aiUs = 0) {
    if (Number.isFinite(aiUs) && aiUs >= 0) _lastAiUs = aiUs;
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    return _sparkline.push(frameMs, now);
}

export function createStandingsTower(rowHeightPx = 32) {
    return new StandingsTowerAnimator(rowHeightPx);
}

const api = {
    attachHudRail,
    attachGridGlider,
    updateCounter: updateTelemetryCounter,
    createStandingsTower,
    setProgress: setGpuProgressBar,
    flashVignette,
    flashImpactInk,
    recordTelemetry,
    sparkline: _sparkline,
    getLastAiUs: () => _lastAiUs,
};

if (typeof window !== 'undefined') {
    window.PoUiPolish = api;

    let _detachHomeGlider = null;
    const wireHomeGrid = () => {
        const grid = document.getElementById('home-grid');
        if (!grid) {
            if (_detachHomeGlider) { _detachHomeGlider(); _detachHomeGlider = null; }
            return;
        }
        if (!_detachHomeGlider && !grid.dataset.poGliderBound) {
            grid.dataset.poGliderBound = '1';
            _detachHomeGlider = attachGridGlider(grid, { cellHeight: 68, gap: 10 });
        }
    };
    if (typeof document !== 'undefined') {
        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', wireHomeGrid, { once: true });
        } else {
            wireHomeGrid();
        }
        window.addEventListener('popstate', wireHomeGrid);
    }
}

export default api;
