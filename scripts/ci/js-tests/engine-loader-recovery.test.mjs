import test from 'node:test';
import assert from 'node:assert/strict';

import { watchForHostRecovery, stopHostRecovery } from '../../../src/PoMiniGames.Client/wwwroot/js/platform/engineLoader.js';

async function waitFor(predicate, timeoutMs = 1500) {
    const start = Date.now();
    while (!predicate()) {
        if (Date.now() - start > timeoutMs) throw new Error('timed out waiting for condition');
        await new Promise((resolve) => setTimeout(resolve, 10));
    }
}

async function withFakeLocation(fn) {
    const previousLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');
    const previousFetch = globalThis.fetch;
    let href = 'http://localhost:5080/pobrawl/demo';
    let reloaded = 0;
    let reachable = () => false;
    let heads = 0;
    Object.defineProperty(globalThis, 'location', {
        value: { get href() { return href; }, set href(v) { href = v; }, reload() { reloaded++; } },
        configurable: true,
    });
    globalThis.fetch = async (url, init) => {
        heads++;
        assert.equal(init.method, 'HEAD');
        if (reachable(url)) return { status: 200 };
        throw new TypeError('Failed to fetch');
    };
    const controls = {
        setHref(v) { href = v; },
        setReachable(v) { reachable = typeof v === 'function' ? v : () => v; },
        state() { return { reloaded, heads }; },
    };
    try {
        return await fn(controls);
    } finally {
        stopHostRecovery('unit-test');
        globalThis.fetch = previousFetch;
        if (previousLocation) Object.defineProperty(globalThis, 'location', previousLocation);
        else delete globalThis.location;
    }
}

test('engine recovery watcher reloads once an unreachable engine host answers', async () => {
    await withFakeLocation(async (c) => {
        watchForHostRecovery('unit-test', 'http://localhost:5080/js/pobrawl/index.js', { firstMs: 20, maxMs: 40 });
        await waitFor(() => c.state().heads >= 1);
        assert.equal(c.state().reloaded, 0);
        c.setReachable(true);
        await waitFor(() => c.state().reloaded === 1);
        assert.equal(c.state().reloaded, 1);
    });
});

test('engine recovery watcher waits for every failed CDN dependency before reloading', async () => {
    await withFakeLocation(async (c) => {
        const up = new Set();
        c.setReachable((url) => up.has(url));
        watchForHostRecovery('unit-test', ['https://cdn.example/a.js', 'https://cdn.example/b.js'], { firstMs: 20, maxMs: 40 });
        await waitFor(() => c.state().heads >= 2);
        up.add('https://cdn.example/a.js');
        await new Promise((resolve) => setTimeout(resolve, 90));
        assert.equal(c.state().reloaded, 0);
        up.add('https://cdn.example/b.js');
        await waitFor(() => c.state().reloaded === 1);
        assert.equal(c.state().reloaded, 1);
    });
});

test('engine recovery watcher stops if the user navigates away before the host returns', async () => {
    await withFakeLocation(async (c) => {
        watchForHostRecovery('unit-test', 'http://localhost:5080/js/pobrawl/index.js', { firstMs: 20, maxMs: 40 });
        await waitFor(() => c.state().heads >= 1);
        c.setHref('http://localhost:5080/');
        c.setReachable(true);
        await new Promise((resolve) => setTimeout(resolve, 100));
        assert.equal(c.state().reloaded, 0);
    });
});
