// Production service worker: cache-first over the build's asset manifest, so the
// app shell, the .NET WASM runtime and every game's engine JS are available with no
// network. Only active in `dotnet publish` output — `dotnet run` gets the no-op
// service-worker.js instead.

self.importScripts('./service-worker-assets.js');
self.addEventListener('install', event => event.waitUntil(onInstall(event)));
self.addEventListener('activate', event => event.waitUntil(onActivate(event)));
self.addEventListener('fetch', event => event.respondWith(onFetch(event)));
// Lets the page tell a waiting worker to take over immediately (the "reload to
// update" toast) instead of waiting for every tab to close.
self.addEventListener('message', event => {
    if (event.data === 'skipWaiting') self.skipWaiting();
});

const cacheNamePrefix = 'pominigames-offline-';
const cacheName = `${cacheNamePrefix}${self.assetsManifest.version}`;

// Static assets worth precaching. Game engine JS under js/<game>/ (three.js,
// cannon-es) are static web assets and land in the manifest automatically, so they
// are covered by the .js rule with no hand-maintained list to drift.
const offlineAssetsInclude = [
    /\.dll$/, /\.pdb$/, /\.wasm/, /\.html/, /\.js$/, /\.json$/, /\.css$/,
    /\.woff2?$/, /\.png$/, /\.jpe?g$/, /\.gif$/, /\.svg$/, /\.ico$/,
    /\.webmanifest$/, /\.blat$/, /\.dat$/,
];
const offlineAssetsExclude = [
    /^service-worker\.js$/,
    // Dev-only config; the published app reads appsettings.json.
    /^appsettings\.Development\.json$/,
    // Radzen ships thirty theme stylesheets (1.3 MB compressed). Radzen pages load one light and one dark theme and
    // Radzen's script; nothing else from the package is ever requested, so nothing else is
    // worth a first-visit download.
    /^_content\/Radzen\.Blazor\/(?!(?:css\/material(?:-dark)?-base\.css|Radzen\.Blazor\.js|fonts\/(?:InterVariable|MaterialSymbolsOutlined)\.woff2)(?:\?.*)?$)/,
    // The Basis texture transcoder (0.7 MB): only PoCabinet's court mesh needs it, on the low
    // tier and the "Lite" setting. Cached on first use instead (runtimeCachePattern).
    /^lib\/basis\//,
    // Per-game JS engines (500+ files, ~7 MB): cache on first play instead of downloading all
    // 14 games on every fresh visit or deploy (protects F1 daily egress budget).
    /^js\/(?!platform\/)/,
];

// ── Never-cache list ──────────────────────────────────────────────────────────
// The correctness-critical part of this file. A cached /api response does not fail
// loudly — it yields another player's data or silently stale game data, which is
// far harder to diagnose than an outright error. SignalR likewise must always
// reach the server: a cached negotiate response points at a connection that no
// longer exists.
//
// Anything matching these paths is passed straight to the network, cached never,
// and served from cache never.
const networkOnlyPaths = [
    /^\/api\//,                  // every REST endpoint
    /^\/health/,                 // liveness — a cached "healthy" is a lie
    /^\/hubs\//,                 // every SignalR hub (HubPaths: /hubs/{game}/{role})
    /\/negotiate(\/|$|\?)/,      // SignalR negotiate on any hub
];

// The one cross-origin host worth caching: the 3D engines (three.js, cannon-es,
// matter.js) load from here at pinned versions, so a URL never changes content.
const cdnOrigin = 'https://cdn.jsdelivr.net';
// Kept across builds, unlike the precache: nothing in it depends on our version.
const cdnCacheName = 'pominigames-cdn-v1';
// Public Azure Blob Storage container hosting offloaded models, audio, and PoFighter media.
const blobAssetsCacheName = 'pominigames-assets-v1';

// Same-origin assets too heavy to precache for every visitor (per-game JS modules, track models,
// Gaussian splats, sprite sheets, audio clips, ONNX nets, Basis transcoder). Cached on first use
// so any game played once online keeps working offline without burning F1 egress on unused games.
const runtimeCachePattern = /\.(glb|ksplat|spz|webp|mp3|wav|ogg|onnx|mjs|js|mp4|webm)$|^\/lib\/basis\/|^\/js\/|^\/audio\//;

function isBlobAssetOrigin(url) {
    return url.protocol === 'https:' && url.hostname.endsWith('.blob.core.windows.net');
}

function isNetworkOnly(url, request) {
    // Cross-origin requests are never ours to cache, bar the pinned engine CDN and our Blob assets.
    if (url.origin !== self.location.origin) {
        return url.origin !== cdnOrigin && !isBlobAssetOrigin(url);
    }
    // /health is both the server's liveness endpoint and a page of the app. Opening
    // the page is a navigation, and that must reach the cached shell like any other.
    if (request.mode === 'navigate' && /^\/health\/?$/.test(url.pathname)) return false;
    return networkOnlyPaths.some(pattern => pattern.test(url.pathname));
}

// Cache-first, filled on first use. A failed or partial response is never stored.
async function cacheOnFirstUse(cacheKey, request) {
    const cache = await caches.open(cacheKey);
    const cached = await cache.match(request);
    if (cached) return cached;
    const response = await fetch(request);
    if (response.ok && response.status === 200) {
        cache.put(request, response.clone()).catch(() => { /* quota: stay network-only */ });
    }
    return response;
}

// Precache batch size.
//
// The stock Blazor template hands every asset to a single cache.addAll(), which
// issues them all in parallel. That does not survive this app's manifest: at ~2250
// assets the whole call rejects with "TypeError: Failed to fetch" (the browser runs
// out of connection resources), the install fails, and the cache is left EMPTY — so
// offline support silently does not exist while every individual asset is fine.
// Measured: single addAll -> fails; batches of 40 -> all 2257 cached in ~19s.
// Batching is therefore load-bearing, not a micro-optimisation. Keep it.
const precacheBatchSize = 40;

async function onInstall() {
    const assetsRequests = self.assetsManifest.assets
        .filter(asset => offlineAssetsInclude.some(p => p.test(asset.url)))
        .filter(asset => !offlineAssetsExclude.some(p => p.test(asset.url)))
        .map(asset => new Request(asset.url, { integrity: asset.hash, cache: 'no-cache' }));

    const cache = await caches.open(cacheName);
    // Sequential batches. A throw aborts the install deliberately: a half-filled
    // cache is worse than none — the app would boot offline and then fail on the
    // first asset that was never stored.
    for (let i = 0; i < assetsRequests.length; i += precacheBatchSize) {
        await cache.addAll(assetsRequests.slice(i, i + precacheBatchSize));
    }
}

async function onActivate() {
    // Drop caches from previous builds; keep only this version's.
    const keys = await caches.keys();
    await Promise.all(keys
        .filter(key => key.startsWith(cacheNamePrefix) && key !== cacheName)
        .map(key => caches.delete(key)));
    await self.clients.claim();
}

async function onFetch(event) {
    const request = event.request;

    if (request.method !== 'GET') return fetch(request);

    let url;
    try {
        url = new URL(request.url);
    } catch {
        return fetch(request);
    }
    if (isNetworkOnly(url, request)) return fetch(request);
    if (url.origin === cdnOrigin) return cacheOnFirstUse(cdnCacheName, request);
    if (isBlobAssetOrigin(url)) return cacheOnFirstUse(blobAssetsCacheName, request);

    // SPA navigations resolve to the cached shell so deep links work offline. The
    // auth routes above are excluded before reaching here, so this never short-
    // circuits a redirect the server needs to handle.
    const cache = await caches.open(cacheName);
    // /po-dev.html (the pop-out developer window) is a page of its own, not a route
    // of the app: it is served as itself, from the precache like any other asset.
    const shouldServeIndexHtml = request.mode === 'navigate' && url.pathname !== '/po-dev.html';
    const cached = await cache.match(shouldServeIndexHtml ? 'index.html' : request);
    if (cached) return cached;

    if (runtimeCachePattern.test(url.pathname)) return cacheOnFirstUse(cacheName, request);

    // Not precached (a first-run miss). Go to network and fail the way the browser
    // normally would when offline.
    return fetch(request);
}
