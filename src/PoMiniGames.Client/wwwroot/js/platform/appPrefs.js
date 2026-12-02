// appPrefs.js — applies the user's display/feedback preferences to the document.
//
// The single interop surface behind SettingsService. Everything here is a
// write-through: SettingsService owns the persisted value, this module owns
// the DOM/audio-graph consequence of it.
//
// There is no theme here: colours follow the device's light/dark setting through
// prefers-color-scheme in po-tokens.css (Po standard, 2026-11-18).

import * as AudioBus from './audioBus.js';

let _motionQuery = null;
let _motionListener = null;

/**
 * Toggle the manual reduced-motion opt-in.
 *
 * `data-motion` is the single source of truth the stylesheet reads — app.css no
 * longer carries a parallel `@media (prefers-reduced-motion)` universal rule, so
 * the OS preference has to be folded in HERE or an OS-reduced-motion user would
 * lose their guard the moment this runs. Effective value is therefore
 * `userChoice || osPreference`: turning the app toggle off does NOT re-enable
 * motion for someone whose system asked for less, which is the behaviour the two
 * separate rules used to produce.
 *
 * The OS listener stays attached only while the user has not overridden, so a
 * live system change re-resolves but never beats an explicit opt-in.
 *
 * @param {boolean} reduce
 */
export function applyReducedMotion(reduce) {
    try {
        stampMotion(reduce);

        if (_motionQuery && _motionListener) {
            _motionQuery.removeEventListener('change', _motionListener);
            _motionQuery = null;
            _motionListener = null;
        }

        // Only worth listening when the user has NOT opted in: once they have,
        // the attribute is already set and no OS change can alter the outcome.
        if (!reduce) {
            _motionQuery = matchMedia('(prefers-reduced-motion: reduce)');
            _motionListener = () => stampMotion(false);
            _motionQuery.addEventListener('change', _motionListener);
        }
    } catch { /* best-effort */ }
}

/** Apply `userChoice || osPreference` to <html data-motion>. */
function stampMotion(reduce) {
    if (reduce || prefersReducedMotion()) {
        document.documentElement.setAttribute('data-motion', 'reduce');
    } else {
        document.documentElement.removeAttribute('data-motion');
    }
}

/**
 * Master mute. Goes through the bus so the change lands on the live gain node,
 * not just on the storage key: every already-running game engine is connected
 * to that node, so writing storage alone would leave the current session
 * audible until the next reload.
 * @param {boolean} muted
 */
export function applyMuted(muted) {
    try {
        AudioBus.setMuted(muted);
    } catch { /* Web Audio unavailable — nothing to set */ }
}

/**
 * Read the OS reduced-motion preference, so the settings UI can tell the user
 * their system is already asking for less motion regardless of this toggle.
 * @returns {boolean}
 */
export function prefersReducedMotion() {
    try {
        return matchMedia('(prefers-reduced-motion: reduce)').matches;
    } catch {
        return false;
    }
}
