import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { encodeSpz, decodeSpz } from '../../../src/PoMiniGames.Client/wwwroot/js/platform/storage/spzSplatDecoder.js';
import { createWorldPresets } from '../../../src/PoMiniGames.Client/wwwroot/js/sand-playground/worldPresets.js';

const REPO_ROOT = path.resolve('.');

test('SPZ codec canonicalizes negative-qw quaternions and preserves degree-1 SH band', () => {
    const sh = new Float32Array([0.5, -0.5, 0.25, 0.1, -0.2, 0.3, -0.4, 0.6, -0.8]);
    // Quaternion with qw < 0 representing the exact same rotation as its negated twin.
    const raw = {
        positions: new Float32Array([1.25, -2.5, 3.75]),
        colors: new Uint8Array([200, 100, 50]),
        scales: new Float32Array([0.05, 0.1, 0.2]),
        opacities: new Float32Array([0.8]),
        rotations: new Float32Array([-0.5, 0.5, -0.5, -0.5]),
        sh,
    };
    const encoded = encodeSpz(raw);
    const decoded = decodeSpz(encoded);
    assert.equal(decoded.count, 1);
    assert.equal(decoded.shDegree, 1);
    assert.ok(decoded.sh instanceof Float32Array && decoded.sh.length === 9);
    // Canonicalized twin of (-0.5, 0.5, -0.5, -0.5) is (+0.5, -0.5, +0.5, +0.5).
    assert.ok(Math.abs(decoded.rotations[0] - 0.5) < 0.02);
    assert.ok(Math.abs(decoded.rotations[1] - (-0.5)) < 0.02);
    assert.ok(Math.abs(decoded.rotations[2] - 0.5) < 0.02);
    assert.ok(Math.abs(decoded.rotations[3] - 0.5) < 0.02);
    for (let i = 0; i < 9; i++) {
        assert.ok(Math.abs(decoded.sh[i] - sh[i]) < 0.03, `SH[${i}] mismatch`);
    }
});

test('SandPlayground worldPresets generates all 10 presets cleanly', () => {
    let seed = 42;
    const rng = () => {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        return seed / 4294967296;
    };
    const bars = [];
    const presets = createWorldPresets(() => rng, (x, y, w, h) => bars.push([x, y, w, h]));
    const names = Object.keys(presets);
    assert.equal(names.length, 10);
    for (const name of names) {
        bars.length = 0;
        const grid = presets[name]();
        assert.ok(grid instanceof Uint8Array && grid.byteLength > 0, `preset ${name} must return grid bytes`);
    }
});

test('Service worker defers per-game JS and caches Blob Storage + spz/wav/onnx assets', () => {
    const sw = fs.readFileSync(path.join(REPO_ROOT, 'src/PoMiniGames.Client/wwwroot/service-worker.published.js'), 'utf8');
    assert.ok(sw.includes('/^js\\/(?!platform\\/)/'), 'per-game JS must be excluded from install-time precache');
    assert.ok(sw.includes('spz') && sw.includes('wav') && sw.includes('onnx'), 'runtime cache must include spz, wav, onnx');
    assert.ok(sw.includes('.blob.core.windows.net'), 'service worker must runtime-cache Blob Storage assets');
});

test('PoBrawl netplay supports KeyT grab and punch+kick chord grab for gamepads', () => {
    const netplay = fs.readFileSync(path.join(REPO_ROOT, 'src/PoMiniGames.Client/wwwroot/js/pobrawl/netplay.js'), 'utf8');
    assert.ok(netplay.includes("code === 'KeyT'"), 'online NetInput must bind KeyT to PRESS_GRAB');
    assert.ok(netplay.includes('GRAB.chord') && netplay.includes('PRESS_GRAB'), 'online NetInput must support punch+kick chord grab');
});
