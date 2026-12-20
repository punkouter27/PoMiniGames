// game-debug.js — the one Tab-to-see-diagnostics gesture every game shares.
//
// <GameDebugOverlay /> (rendered by GameShell) calls start(ref). From then on:
//   • Tab toggles the panel — but only while the player is IN the game. While a
//     dialog, the intro card or a form control has focus, Tab stays the browser's
//     focus mover, so keyboard navigation is never swallowed. On every other page this
//     module is not even loaded, so Tab is always the browser's focus mover there.
//   • Escape closes it.
//   • While open (or while a pop-out watches), a rAF loop measures frame rate and reports it
//     back once per ~500 ms; long-task and navigation counters start with it. Nothing is
//     measured for a visitor who never opens the panel. The only always-on piece is the small
//     error ring in errorReporter.js (window.__poErrorLog).
//
// Single instance: the game shell unmounts before the next one mounts, and
// start() simply adopts the newest owner.
//
// Pop-out: popout() opens po-dev.html, a separate developer window. Each sample is also
// posted on the 'po-debug' BroadcastChannel; while a pop-out says hello (every second) the
// sampler keeps running even with the in-page panel closed. It needs no game: /diag opens it
// too, and then it shows the page's own frame rate and environment.

(function () {
  const INTERACTIVE = 'input, textarea, select, button, a[href], [contenteditable="true"]';

  let dotnetRef = null;
  let open = false;
  let unsubFps = null;
  let info = { gameKey: null, items: [] };   // pushed by GameDebugOverlay (setInfo)
  let watcherSeenAt = 0;                      // last hello from a pop-out window
  const WATCHER_TTL_MS = 3000;
  const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('po-debug') : null;

  function watched() { return watcherSeenAt > 0 && Date.now() - watcherSeenAt < WATCHER_TTL_MS; }
  function sampling() { return open || watched(); }
  function onSample(fps, frameMs) {
    if (!sampling()) {
      if (unsubFps) { unsubFps(); unsubFps = null; }
      return;
    }
    if (location.pathname !== stats.route) { stats.route = location.pathname; stats.navigations++; }
    if (open && dotnetRef) { try { dotnetRef.invokeMethodAsync('OnSample', fps, frameMs); } catch { /* gone */ } }
    broadcast(fps, frameMs);
  }
  function ensureLoop() {
    if (!sampling()) return;
    startCollectors();
    if (!unsubFps && window.PoNavFps) {
      unsubFps = window.PoNavFps.subscribe(onSample);
      const latest = window.PoNavFps.latest();
      if (latest) onSample(latest.fps, latest.frameMs);
    }
  }

  // Counters that only exist once somebody looks (the first open or pop-out).
  const stats = { longTasks: 0, navigations: 0, route: location.pathname, collecting: false };
  function startCollectors() {
    if (stats.collecting) return;
    stats.collecting = true;
    try {
      new PerformanceObserver((list) => { stats.longTasks += list.getEntries().length; })
        .observe({ type: 'longtask', buffered: true });
    } catch { /* longtask is Chromium-only */ }
  }

  if (channel) {
    channel.onmessage = (e) => {
      const type = e.data && e.data.type;
      if (type === 'hello') { watcherSeenAt = Date.now(); ensureLoop(); }
      else if (type === 'bye') watcherSeenAt = 0;
    };
  }

  function env() {
    const mem = performance.memory;
    const aiUs = Number(window.__poAiLastUs || window.PoUiPolish?.getLastAiUs?.() || 0);
    return {
      heapMb: mem ? mem.usedJSHeapSize / 1048576 : -1,
      cores: navigator.hardwareConcurrency || 0,
      dpr: window.devicePixelRatio || 1,
      width: window.innerWidth,
      height: window.innerHeight,
      graphics: (window.PoGpuBackend && window.PoGpuBackend.current && window.PoGpuBackend.current()) || '2D',
      aiUs,
      details: window.poGameStatsDetails || []
    };
  }

  function broadcast(fps, frameMs) {
    if (window.PoUiPolish?.recordTelemetry) {
      window.PoUiPolish.recordTelemetry(frameMs, Number(window.__poAiLastUs || 0));
    }
    if (!channel || !watched()) return;
    try {
      channel.postMessage({
        type: 'sample', fps, frameMs, env: env(),
        route: location.pathname + location.search,
        title: document.title, online: navigator.onLine,
        gameKey: info.gameKey, items: info.items,
        longTasks: stats.longTasks, navigations: stats.navigations,
        uptimeMs: Math.round(performance.now()),
        build: (document.querySelector('.po-version') || {}).textContent || '',
        errors: window.__poErrorLog || []
      });
    } catch { /* a detail that cannot be cloned: skip this sample */ }
  }

  function isPlaying() {
    // A modal dialog, the start card or the end card is up: Tab must move focus there.
    if (document.querySelector('dialog[open], .gps-intro-overlay, [aria-modal="true"]')) return false;

    const el = document.activeElement;
    if (!el || el === document.body || el === document.documentElement) return true;
    // Chrome around the game (top bar, header slot) keeps its own keyboard behaviour.
    if (el.closest && el.closest('.main-nav, header.topbar, .gps-header-slot')) return false;
    // The diagnostics pill and the panel itself are ours: Tab opened it, so Tab has to
    // close it again even though a click left focus on a <button>.
    if (el.closest && el.closest('.gps-stats-toggle, .gps-debug')) return true;
    if (el.matches && el.matches(INTERACTIVE)) return false;
    return !!(el.closest && el.closest('.gps-game-area, .gps-shell'));
  }

  function setOpen(next) {
    if (open === next) return;
    open = next;
    window.poGameStatsOpen = open;
    // Pages can keep their own HUD behind Tab with `:root.po-game-stats-open` (Brawl FFA does).
    document.documentElement.classList.toggle('po-game-stats-open', open);
    window.dispatchEvent(new CustomEvent('po-game-stats', { detail: { open } }));
    if (sampling()) ensureLoop();
    else if (unsubFps) { unsubFps(); unsubFps = null; }
    if (dotnetRef) { try { dotnetRef.invokeMethodAsync('OnToggle', open); } catch { /* gone */ } }
  }

  function onKeyDown(e) {
    if (e.key !== 'Tab' || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey || e.repeat) return;
    if (e.defaultPrevented) return;
    if (!isPlaying()) return;
    e.preventDefault();
    setOpen(!open);
  }

  function onKeyUp(e) {
    if (e.key === 'Escape' && open) setOpen(false);
  }

  window.poGameDebug = {
    start(ref) {
      dotnetRef = ref;
      window.addEventListener('keydown', onKeyDown, true);
      window.addEventListener('keyup', onKeyUp, true);
    },
    stop() {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp, true);
      open = false;
      window.poGameStatsOpen = false;
      document.documentElement.classList.remove('po-game-stats-open');
      window.dispatchEvent(new CustomEvent('po-game-stats', { detail: { open: false } }));
      if (unsubFps && !watched()) { unsubFps(); unsubFps = null; }
      dotnetRef = null;
      info = { gameKey: null, items: [] };
    },
    toggle() {
      if (dotnetRef) setOpen(!open);
    },
    // One-shot environment read for the panel's static rows.
    env,
    // The overlay's own rows (game key, the page's Diagnostics items), for the pop-out.
    setInfo(gameKey, items) {
      info = { gameKey: gameKey || null, items: Array.isArray(items) ? items : [] };
    },
    // The separate developer window (po-dev.html), also opened by /diag. Returns false when blocked.
    popout() {
      const w = window.open('po-dev.html', 'po-dev-window', 'popup,width=460,height=680');
      if (!w) return false;
      watcherSeenAt = Date.now();
      ensureLoop();
      return true;
    }
  };
})();
