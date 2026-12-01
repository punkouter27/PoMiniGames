// engineLoaderStub.js — stand-ins for engineLoader.js's globals until that module has run.
//
// WHY: engineLoader.js is imported by boot.js, a module script, so it runs deferred, while
// blazor.webassembly.js is a classic script that starts at once. With a warm cache Blazor can
// render a game page before the module graph has finished, and the page's first
// `JS.InvokeAsync("loadEngine", …)` then failed with "The value 'loadEngine' is not a
// function": Racer showed "The track could not load", Voxel Strike's OK stayed disabled,
// Marble Race online lost its menu.
//
// This classic script runs before Blazor. Each stand-in returns a promise (Blazor's interop
// awaits it) that calls the real function once engineLoader.js has published it and called
// window.__poEngineLoaderReady(). After that the real functions replace these on window.
(function () {
    if (typeof window.loadEngine === 'function') return;
    var waiting = [];
    ['loadEngine', 'loadEngineError', 'isWebGlAvailable'].forEach(function (name) {
        var stub = function () {
            var args = arguments;
            return new Promise(function (resolve, reject) {
                waiting.push(function () {
                    try { resolve(window[name].apply(window, args)); } catch (e) { reject(e); }
                });
            });
        };
        stub.isStub = true;
        window[name] = stub;
    });
    window.__poEngineLoaderReady = function () {
        var run = waiting;
        waiting = [];
        run.forEach(function (fn) { fn(); });
    };
})();
