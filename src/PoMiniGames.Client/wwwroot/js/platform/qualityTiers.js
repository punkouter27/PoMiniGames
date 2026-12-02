// qualityTiers.js — the app's single quality authority.
//
// Every game and scene runs at HIGH quality, always. There is no setting for it,
// no device guess, no battery cap and no frame-rate watchdog: tier changes made the
// games rebuild mid-play, which was the main cause of stutter, and the owner wants
// the full look everywhere, at whatever frame rate the machine manages.
//
// The module still exists because every GFX module asks it "how heavy may I be?":
// postFx reads the `data-gfx` attribute written on <html>, gpuFx/weather/glass read
// window.PoQuality. The answer is always 'high'.
//
// The one thing it still owns that is not a tier is the flashing guard:
// `prefers-reduced-motion` (or the stored choice) damps flashes and vibration. It
// does not lower the tier.
//
// Exposed as window.PoQuality.
(function () {
    'use strict';

    const TIER = 'high';
    const STORE_FLASH = 'pominigames:fx-reduce-flashing';

    let _reduceFlashing = false;
    const _listeners = [];

    function apply() {
        document.documentElement.setAttribute('data-gfx', TIER);
        document.documentElement.toggleAttribute('data-reduce-flashing', _reduceFlashing);
        for (const cb of _listeners) { try { cb(TIER); } catch { /* listener bug must not break the rest */ } }
        try { window.PoVisualRuntime?.syncWithQuality?.(); } catch { /* not loaded yet: it publishes itself on load */ }
    }

    // A tier stored by an older build would mean nothing now; drop it.
    try { localStorage.removeItem('pominigames:fx-tier'); } catch { /* private mode */ }

    const motionQuery = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
    _reduceFlashing = motionQuery?.matches === true
        || (function () { try { return localStorage.getItem(STORE_FLASH) === '1'; } catch { return false; } })();

    window.PoQuality = {
        tier: function () { return TIER; },
        allowHeavy: function () { return true; },
        reduceFlashing: function () { return _reduceFlashing; },
        source: function () { return 'fixed'; },
        // Kept so older callers do not throw: the tier cannot be changed.
        setSessionTier: function () { return false; },
        setOverride: function () { },
        setReduceFlashing: function (on) {
            _reduceFlashing = !!on;
            try { localStorage.setItem(STORE_FLASH, on ? '1' : '0'); } catch { }
            apply();
        },
        onChange: function (cb) { _listeners.push(cb); }
    };

    // ES-module consumers (three.js games import via importmap-relative paths).
    window.PoQuality.__esModule = true;

    apply();
})();
