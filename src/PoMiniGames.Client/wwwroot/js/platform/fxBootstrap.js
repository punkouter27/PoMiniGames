// fxBootstrap.js — the always-on GFX/Sound bootstrap.
//
// Imported by boot.js (the start-up module) before any game page mounts, so
// the quality tier is decided before the first game asks for it and the palette
// follows the route from the first paint.
//
// The heavier systems (glass captures, weather, WebGPU particles, prop
// registry, material audio) are lazy-imported from the games that use them —
// the catalog must never pay for Voxel Strike's prop library.

(function () {
    'use strict';

    function load(src, module) {
        return new Promise(function (res) {
            const s = document.createElement('script');
            if (module) s.type = 'module';
            s.src = src;
            s.onload = res; s.onerror = res;   // a failed module must not stall the rest
            document.head.appendChild(s);
        });
    }

    // Order matters: quality first (everyone reads it), palette second (writes
    // the vars readers consume), then route wipe. Heavy game-only modules
    // (spatialAudio, glassFx, gpuFxWebGPU) load lazily via gameFxLoader.js on the first game route.
    load('js/platform/qualityTiers.js')
        .then(function () { return load('js/platform/paletteBus.js'); })
        .then(function () { return load('js/platform/routeFx.js'); });
})();
