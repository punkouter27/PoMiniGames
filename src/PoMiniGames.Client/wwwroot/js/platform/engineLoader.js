// engineLoader.js — route-gated loading for the per-game engines.
//
// ── Why ────────────────────────────────────────────────────────────────────
// index.html used to load every game engine eagerly on first paint: pomarblerace,
// pobrawl and poracer, plus their three.js / cannon-es
// imports. That is ~24,600 lines of JavaScript parsed and executed to render a
// menu — and the overwhelming majority of sessions never open more than one
// game, if any. On a mid-range phone it is the single largest cost between
// "navigation started" and "home page interactive".
//
// ── Contract preserved exactly ─────────────────────────────────────────────
// Each engine's index.js assigns a global (window.PoBrawl, window.PoMarbleRace,
// …) and every Blazor page calls through that global. Nothing about that
// changes. This module only defers WHEN the module is evaluated; the call sites
// stay `JS.InvokeVoidAsync("PoBrawl.init", …)`.
//
// A page awaits `loadEngine('pobrawl')` once, before its first interop call.
// After that the global is present and behaves identically to the eager build.
//
// Concurrency: the promise is cached per engine, so two components racing to
// load the same engine share one network fetch and one module evaluation.
// A failed load is NOT cached — the entry is dropped so a later retry (e.g.
// after the player reconnects) can genuinely re-attempt instead of replaying a
// rejected promise forever.

// Paths are relative to the DOCUMENT base (index.html's <base href>), never to
// this module. See resolve() for why that distinction is load-bearing.
const REGISTRY = {
    // key            module entry                  global it registers
    pomarblerace: ['js/pomarblerace/index.js', 'PoMarbleRace'],
    pobrawl: ['js/pobrawl/index.js', 'PoBrawl'],
    poracer: ['js/poracer/index.js', 'PoRacer'],
    povoxelstrike: ['js/povoxelstrike/index.js', 'PoVoxelStrike'],
    pomule: ['js/pomule/index.js', 'PoMule'],
    pocapitol: ['js/pocapitol/index.js', 'PoCapitol'],
    // PoFighter — Canvas 2D practice room; sprites cut from video (scripts/pofighter/).
    pofighter: ['js/pofighter/index.js', 'PoFighter'],
    poecosystem: ['js/poecosystem/index.js', 'PoEcosystem'],
    // ConnectFive physics. matter.js drives the disc drop + chain-reaction
    // collision with existing discs in the same column; the CSS keyframe drop
    // remains the fallback when matter.js fails to load or reduced-motion /
    // low-quality tier opts the page out.
    connectfive: ['js/connectfive/index.js', 'PoConnectFive'],
    // ConnectFive feel + 3D board: landing sound/bump/dust/haptic, win celebration and the optional
    // three.js board. A DOM observer with no matter.js dependency, so it loads even when the CDN is blocked.
    connectfivefx: ['js/connectfive/fx.js', 'PoConnectFiveFx'],
    // PoCabinet — three.js racing engine (third-person scene, race driver, audio).
    // The engine module registers window.PoCabinet and proxies the named
    // exports of js/pocabinet/scene.js | race.js | audio.js | minimap.js |
    // environment.js | records.js | dialogue.js so Blazor's InvokeAsync stays a single global.
    pocabinet: ['js/pocabinet/index.js', 'PoCabinet'],
};

/**
 * Resolve an engine asset path against the document base.
 *
 * A bare or './'-prefixed specifier passed to `import()` resolves against the
 * URL of the MODULE DOING THE IMPORTING — not against the document — while the
 * same string on a <script src> resolves against the document base. This module
 * is served from /js/platform/, so the two conventions silently disagree by two
 * path segments: 'js/pobrawl/index.js' imported from /js/platform/engineLoader.js
 * requests /js/platform/js/pobrawl/index.js and 404s, taking every engine down
 * with it while the classic-script deps beside it loaded fine.
 *
 * Resolving explicitly against document.baseURI makes both tables mean the same
 * thing, and keeps working if the app is ever served from a sub-path.
 */
function resolve(path) {
    return new URL(path, document.baseURI).href;
}

// Classic (non-module) scripts an engine also needs. These assign their globals
// as a side effect of executing, so they are injected as <script> and awaited on
// load rather than imported.
const CLASSIC_DEPS = {
    // matter.js (UMD, ~85 KB gz) is injected as a classic script so its
    // `window.Matter` global is what the connectfive module reads. Loading via
    // the importmap would require an ESM build; matter-js only ships UMD, and
    // a wrapper shim would just bloat the bundle for no benefit.
    connectfive: ['https://cdn.jsdelivr.net/npm/matter-js@0.20.0/build/matter.min.js'],
};

// Integrity hashes for the cross-origin files above: bump with the version.
const INTEGRITY = {
    'https://cdn.jsdelivr.net/npm/matter-js@0.20.0/build/matter.min.js':
        'sha384-ZRKYEXtLBVeqs9z1WxyeKutCqnkqolS/r1EUWuoUpG4ZKbnRAIXnHhHdnNuiB6CL',
    // PoCapitol's loudhailer (Howler, with its spatial plugin): a UMD build, loaded on first use
    // through loadLibrary() below. (Tone is ESM, from the importmap.)
    'https://cdn.jsdelivr.net/npm/howler@2.2.4/dist/howler.min.js':
        'sha384-SSf4pKRrGaeWL8bdA89QvGkhZo5WvIVCGwKVzfX7z+9sSaIHtE/AkOLehofI4JVY',
    // PoCapitol's opt-in street map of an attempt (streetmap.js): MapLibre GL, BSD-3.
    'https://cdn.jsdelivr.net/npm/maplibre-gl@4.7.1/dist/maplibre-gl.js':
        'sha384-SYKAG6cglRMN0RVvhNeBY0r3FYKNOJtznwA0v7B5Vp9tr31xAHsZC0DqkQ/pZDmj',
};

const _pending = new Map();
const _recoveryWatchers = new Map();
const RECOVERY_FIRST_MS = 2000;
const RECOVERY_MAX_MS = 10000;

/** True when the URL's host answers (even a 404 means retrying won't help). */
async function hostReachable(url) {
    try {
        const res = await fetch(url, { method: 'HEAD', cache: 'no-store' });
        return res.status > 0;
    } catch {
        return false;
    }
}

function externalDependencyUrls() {
    const urls = new Set();
    try {
        const map = JSON.parse(document.querySelector('script[type="importmap"]')?.textContent || '{}');
        for (const value of Object.values(map.imports ?? {})) {
            if (typeof value === 'string' && /^https:\/\//i.test(value)) urls.add(value);
        }
    } catch { /* no importmap */ }
    for (const url of Object.keys(INTEGRITY)) {
        if (/^https:\/\//i.test(url)) urls.add(url);
    }
    return [...urls];
}

/**
 * The local API can restart while a tab is open. A failed ES-module import is held by the
 * browser for the life of the document, so calling loadEngine again cannot recover it.
 * Watch the module URL (and any failed CDN dependency) and reload the page once it is back.
 */
export function watchForHostRecovery(name, urls, { firstMs = RECOVERY_FIRST_MS, maxMs = RECOVERY_MAX_MS } = {}) {
    if (_recoveryWatchers.has(name) || typeof location === 'undefined') return;
    const list = Array.isArray(urls) ? urls : [urls];
    if (list.length === 0) return;
    const failedHref = location.href;
    let delay = firstMs;
    const watcher = { timer: 0 };
    const stop = () => {
        clearTimeout(watcher.timer);
        _recoveryWatchers.delete(name);
    };
    const tick = async () => {
        if (location.href !== failedHref || _recoveryWatchers.get(name) !== watcher) { stop(); return; }
        const reachable = await Promise.all(list.map(hostReachable));
        if (reachable.every(Boolean)) {
            stop();
            location.reload();
            return;
        }
        delay = Math.min(maxMs, Math.round(delay * 1.5));
        watcher.timer = setTimeout(tick, delay);
    };
    watcher.timer = setTimeout(tick, delay);
    _recoveryWatchers.set(name, watcher);
}

export function stopHostRecovery(name) {
    const watcher = _recoveryWatchers.get(name);
    if (!watcher) return;
    clearTimeout(watcher.timer);
    _recoveryWatchers.delete(name);
}

// The settle callback is named `ok` rather than `resolve` so it cannot shadow
// the module-level resolve() used for the src below.
function loadClassicOnce(src) {
    return new Promise((ok, reject) => {
        // Idempotent: a second request for the same file resolves immediately
        // rather than re-executing it and clobbering live engine state.
        const existing = document.querySelector(`script[data-engine-dep="${src}"]`);
        if (existing) {
            if (existing.dataset.loaded === '1') ok();
            else if (existing.dataset.failed === '1') existing.remove();
            else {
                existing.addEventListener('load', () => ok(), { once: true });
                existing.addEventListener('error', () => reject(new Error(`failed to load ${src}`)), { once: true });
                return;
            }
        }
        const el = document.createElement('script');
        if (INTEGRITY[src]) {
            el.integrity = INTEGRITY[src];
            el.crossOrigin = 'anonymous';
        }
        el.src = resolve(src);
        el.dataset.engineDep = src;
        el.addEventListener('load', () => { el.dataset.loaded = '1'; ok(); }, { once: true });
        el.addEventListener('error', () => {
            el.dataset.failed = '1';
            el.remove();
            reject(new Error(`failed to load ${src}`));
        }, { once: true });
        document.head.appendChild(el);
    });
}

async function loadClassic(src) {
    try {
        await loadClassicOnce(src);
    } catch (firstErr) {
        // One short retry absorbs transient CDN hiccups before surfacing an error card.
        await new Promise((r) => setTimeout(r, 600));
        try {
            await loadClassicOnce(src);
        } catch {
            throw firstErr;
        }
    }
}

/**
 * Load one classic (UMD) library script once, with its integrity hash when it has one. For an
 * engine module that needs a library only some of the time (PoCapitol's Howler and Tone).
 * @param {string} src  an absolute CDN URL listed in INTEGRITY, or a path under wwwroot
 */
export function loadLibrary(src) {
    return loadClassic(src);
}

/**
 * Ensure a game engine is loaded and its global registered.
 *
 * @param {string} name key from REGISTRY
 * @returns {Promise<boolean>} true once the global is available; false if the
 *   engine could not be loaded. Callers should treat false as "show the error
 *   state", not as a reason to throw — a failed engine load is a broken network
 *   or a missing asset, and the page above it is still navigable.
 */
const _errors = new Map();

/** Why `name` last failed to load ('' if it never did), for an error card. */
export function loadEngineError(name) {
    return _errors.get(name) || '';
}

export async function loadEngine(name) {
    const entry = REGISTRY[name];
    if (!entry) {
        console.error('[engineLoader] unknown engine:', name);
        return false;
    }

    const [modulePath, globalName] = entry;

    // Already up — either a previous load, or a page that was re-entered.
    if (window[globalName]) { stopHostRecovery(name); return true; }

    if (!_pending.has(name)) {
        const p = (async () => {
            // Pull in the game-only audio/FX stack alongside the first engine load.
            const fxPromise = window.ensureGameFx ? window.ensureGameFx() : Promise.resolve();
            for (const dep of CLASSIC_DEPS[name] ?? []) {
                await loadClassic(dep);
            }
            // The app runs two three.js builds on purpose (see the importmap note in
            // index.html: PoEcosystem needs the WebGPU/TSL build). Whichever engine
            // boots second makes three log "Multiple instances of Three.js being
            // imported" — a true statement about a documented design, not a fault, and
            // it lands in the middle of the demo reel's console. Drop exactly that
            // line while the engine module evaluates; everything else passes through.
            const warn = console.warn;
            console.warn = (...args) => {
                if (typeof args[0] === 'string' && args[0].includes('Multiple instances of Three.js')) return;
                warn.apply(console, args);
            };
            try {
                await Promise.all([fxPromise, import(resolve(modulePath))]);
            } finally {
                console.warn = warn;
            }
            if (!window[globalName]) {
                throw new Error(`${modulePath} did not register window.${globalName}`);
            }
            return true;
        })().catch((err) => {
            console.error(`[engineLoader] ${name} failed to load:`, err);
            // Why, for the page's error card (loadEngineError). An import that failed is held
            // failed by the browser for the life of the page (every module it pulls in, the CDN
            // ones included), so only a reload retries it; the card's Retry does that.
            const rawMsg = String(err?.message || err || 'unknown error');
            const isCdnFailure = /jsdelivr|dynamically imported module|failed to fetch|failed to load https:/i.test(rawMsg);
            const friendly = isCdnFailure
                ? (!navigator.onLine
                    ? 'You appear to be offline and this game engine is not cached yet. Reconnect and tap Retry.'
                    : 'Could not reach the game library CDN (cdn.jsdelivr.net). Check your connection or network filter, then tap Retry.')
                : rawMsg;
            _errors.set(name, friendly.slice(0, 240));
            // Drop the rejected promise so a retry is a real retry.
            _pending.delete(name);
            // If the module's own host (or a CDN it imports) is unreachable — a local API restart
            // or transient CDN outage — poll until it is back and reload this tab; other failures
            // (404/syntax) keep the error card.
            const moduleUrl = resolve(modulePath);
            hostReachable(moduleUrl).then(async (localReachable) => {
                if (!localReachable) {
                    watchForHostRecovery(name, moduleUrl);
                    return;
                }
                if (!isCdnFailure) return;
                const deps = externalDependencyUrls();
                if (deps.length === 0) return;
                const reachable = await Promise.all(deps.map(hostReachable));
                const down = deps.filter((_, i) => !reachable[i]);
                if (down.length > 0) watchForHostRecovery(name, down);
            });
            return false;
        });
        _pending.set(name, p);
    }

    return _pending.get(name);
}

/**
 * Is a WebGL context obtainable at all?
 *
 * Three of the engines (PoBrawl, PoMarbleRace, PoRacer) are three.js and cannot
 * render without one. When the context cannot be created — a blocklisted GPU
 * driver, hardware acceleration switched off, some enterprise policies, a very
 * old device — they throw from inside their constructor and the player would get
 * Blazor's raw "An unhandled error has occurred. Reload" bar with no
 * explanation. GameShell probes this first and shows a real message instead.
 *
 * Only a POSITIVE result is cached. Creating and discarding contexts is not
 * free, so a "yes" is remembered for the page lifetime — but a "no" is NOT
 * durable the way this once assumed. `getContext` returns null on transient
 * conditions too: the browser is at its live-context ceiling at that instant
 * (Chrome allows ~16 per renderer process, and every 3D game in this SPA holds
 * one while it is mounted), or the GPU process is mid-restart. Caching that
 * answer pinned "This game needs 3D graphics" onto every three.js game for the
 * rest of the tab's life, with a hard reload as the only way out — the failure
 * looked permanent and machine-wide when it was neither.
 *
 * Re-probing on a negative costs one throwaway canvas per navigation into a 3D
 * game, which is nothing next to the engine boot that follows it.
 *
 * The throwaway canvas is never attached to the DOM, and we explicitly lose the
 * context so the probe does not itself consume one of the pool slots it is
 * competing for.
 */
let _webglSupported = null;
export function isWebGlAvailable() {
    if (_webglSupported === true) return true;
    try {
        const c = document.createElement('canvas');
        const gl = c.getContext('webgl2') || c.getContext('webgl');
        _webglSupported = !!gl;
        // `failIfMajorPerformanceCaveat` is deliberately NOT set: a software
        // renderer is slow but playable, and refusing it would send people to
        // the fallback notice who could actually have played.
        gl?.getExtension('WEBGL_lose_context')?.loseContext();
    } catch {
        _webglSupported = false;
    }
    return _webglSupported;
}

// Blazor's IJSRuntime resolves dotted paths off `window`, and this module is
// loaded with type="module" (so it has its own scope). Publish the entry points
// the pages call.
if (typeof window !== 'undefined') {
    window.loadEngine = loadEngine;
    window.loadEngineError = loadEngineError;
    window.isWebGlAvailable = isWebGlAvailable;
    // Calls Blazor made before this module ran were parked by engineLoaderStub.js: run them now.
    window.__poEngineLoaderReady?.();
}
