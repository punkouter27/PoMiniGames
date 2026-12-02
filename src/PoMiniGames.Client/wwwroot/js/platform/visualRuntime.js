// visualRuntime.js — one rAF loop that owns two jobs:
//
//   REACTIVE VISUALS (the --audio-* bands)
//      Publishes four normalised bands as CSS custom properties on <html>:
//          --audio-bass  --audio-mid  --audio-treble  --audio-peak   (0..1)
//      Any stylesheet can then react without touching JS, e.g.
//          box-shadow: 0 0 calc(var(--audio-bass) * 40px) var(--accent);
//      They used to be the analyser's read of the soundtrack. With background music
//      off app-wide that read was flat except for a twitch on each click, so the
//      bands are now driven by what the player DOES: every cue (gameCues.js calls
//      kick() with the cue's weight) is a hit on the low band, and pointer speed
//      feeds the high band. The names stay, so no stylesheet had to change.
//
//   THE GRAPHICS TIER (fixed)
//      Every game and scene runs at high quality, always: there is no setting for it
//      and nothing lowers it. <html data-gfx="high"> and the --gfx-* variables are
//      still published, because stylesheets and engines read them.
//      Adaptive quality used to live here. Its tier changes made games rebuild
//      mid-play, which was the main cause of stutter, so it was removed.
//
// The loop parks itself entirely when the tab is hidden and when nothing reads the
// bands — an idle page should cost nothing.

const HIGH = { blur: 14, particles: 1.00, shadows: 1 };

let _running = false;
let _rafId = 0;
let _audioReactive = false;

const _tier = 'high';

// Reused so the loop allocates nothing per frame.
const _root = typeof document !== 'undefined' ? document.documentElement : null;

// ── Reactive bands ─────────────────────────────────────────────────────
// Two envelopes, both 0..1 and both decaying every frame:
//   _hit    — cue events. kick() adds; it falls back with a ~140 ms half-life,
//             so a tap reads as a blink and a flurry of hits as a held glow.
//   _motion — pointer speed, smoothed. Capped low in the bass band so sweeping the
//             mouse across the catalog breathes the chrome, never pumps it.
const HIT_HALF_LIFE_MS = 140;
const MOTION_HALF_LIFE_MS = 260;
const POINTER_FULL_PX_PER_MS = 2.6;   // a brisk flick across a laptop screen
let _hit = 0;
let _motion = 0;
let _lastStep = 0;
let _px = 0, _py = 0, _pt = 0;
let _pointerBound = false;
// Last value written per band, in hundredths: write only on change, so an idle page
// costs no style recalculation at all.
const _written = [-1, -1, -1, -1];
const BAND_VARS = ['--audio-bass', '--audio-mid', '--audio-treble', '--audio-peak'];
// Reused by getLevels() — the particle field polls it.
const _levels = { bass: 0, mid: 0, treble: 0, peak: 0 };

function onPointerMove(e) {
    const t = e.timeStamp || performance.now();
    const dt = t - _pt;
    if (_pt && dt > 0 && dt < 120) {
        const speed = Math.hypot(e.clientX - _px, e.clientY - _py) / dt;
        const v = Math.min(1, speed / POINTER_FULL_PX_PER_MS);
        if (v > _motion) _motion += (v - _motion) * 0.35;
    }
    _px = e.clientX; _py = e.clientY; _pt = t;
}

function bindPointer(on) {
    if (typeof window === 'undefined' || on === _pointerBound) return;
    _pointerBound = on;
    if (on) window.addEventListener('pointermove', onPointerMove, { passive: true });
    else window.removeEventListener('pointermove', onPointerMove);
}

function writeBand(i, v) {
    const q = Math.round(v * 100);
    if (q === _written[i]) return;
    _written[i] = q;
    _root.style.setProperty(BAND_VARS[i], String(q / 100));
}

function stepBands(now) {
    const dt = _lastStep ? Math.min(100, now - _lastStep) : 16;
    _lastStep = now;
    _hit *= Math.pow(0.5, dt / HIT_HALF_LIFE_MS);
    _motion *= Math.pow(0.5, dt / MOTION_HALF_LIFE_MS);
    if (_hit < 0.004) _hit = 0;
    if (_motion < 0.004) _motion = 0;
    _levels.bass = Math.min(1, _hit + _motion * 0.3);
    _levels.mid = Math.min(1, _hit * 0.6 + _motion * 0.6);
    _levels.treble = _motion;
    _levels.peak = Math.max(_hit, _motion);
    writeBand(0, _levels.bass);
    writeBand(1, _levels.mid);
    writeBand(2, _levels.treble);
    writeBand(3, _levels.peak);
}

/**
 * A cue fired: light the bands. `weight` 0..1 (gameCues.js maps a cue's impact kind
 * onto it). Cheap and safe to call at any rate — it only raises a number.
 * @param {number} [weight=0.5]
 */
export function kick(weight) {
    const w = weight == null ? 0.5 : Math.max(0, Math.min(1, weight));
    _hit = Math.min(1, _hit + w * (1 - _hit * 0.5));
}

/** The current bands (one reused object — read it, do not keep it). */
export function getLevels() { return _levels; }

/** Publishes the fixed tier on <html>. qualityTiers.js calls it too, after writing data-gfx itself. */
export function syncWithQuality() {
    if (!_root) return;
    const t = HIGH;
    _root.setAttribute('data-gfx', _tier);
    _root.style.setProperty('--gfx-blur', t.blur + 'px');
    _root.style.setProperty('--gfx-particles', String(t.particles));
    _root.style.setProperty('--gfx-shadows', String(t.shadows));
}

function step(now) {
    if (!_running) return;

    // ── cue + pointer envelopes → CSS variables ─────────────────────
    if (_audioReactive && _root) stepBands(now);

    _rafId = requestAnimationFrame(step);
}

function ensureRunning() {
    if (_running || typeof requestAnimationFrame !== 'function') return;
    if (!_audioReactive) return;
    if (typeof document !== 'undefined' && document.hidden) return;
    _running = true;
    _rafId = requestAnimationFrame(step);
}

function stopLoop() {
    _running = false;
    if (_rafId) cancelAnimationFrame(_rafId);
    _rafId = 0;
}

/** Turn on the cue/pointer → CSS-variable pump. Pages that read the bands ask for it. */
export function enableAudioReactive(on) {
    _audioReactive = on !== false;
    bindPointer(_audioReactive);
    if (!_audioReactive && _root) {
        _hit = 0; _motion = 0; _lastStep = 0;
        for (let i = 0; i < BAND_VARS.length; i++) {
            _written[i] = 0;
            _root.style.setProperty(BAND_VARS[i], '0');
        }
        _levels.bass = _levels.mid = _levels.treble = _levels.peak = 0;
    }
    if (_audioReactive) ensureRunning(); else stopLoop();
}

// The adaptive-quality entry points are kept as no-ops so engines that still call them need
// no change: the tier is fixed at high, there is nothing to hold, report to or set.
export function enableAdaptiveQuality() { }
export function reportGpuMs() { }
export function holdQuality() { }
export function setQualityTier() { }

export function getTier() { return _tier; }
/** Kept for old callers; nothing measures the frame rate here any more. */
export function getFps() { return 60; }

if (typeof document !== 'undefined') {
    // Park the loop with the tab: nothing here matters while hidden.
    document.addEventListener('visibilitychange', () => {
        if (document.hidden) stopLoop();
        else ensureRunning();
    });

    // Publish the tier before first paint, so CSS has its real values from the start.
    syncWithQuality();
}

if (typeof window !== 'undefined') {
    window.PoVisualRuntime = {
        enableAudioReactive, enableAdaptiveQuality, setQualityTier, holdQuality, reportGpuMs, getTier, getFps, syncWithQuality,
        kick, getLevels,
    };
}
