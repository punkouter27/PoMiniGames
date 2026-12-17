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


import * as AudioBus from '../../../src/PoMiniGames.Client/wwwroot/js/platform/audioBus.js';
import { createMusicLayers } from '../../../src/PoMiniGames.Client/wwwroot/js/platform/musicLayers.js';
import { createToneMusic } from '../../../src/PoMiniGames.Client/wwwroot/js/platform/toneMusic.js';
import { Music as CabinetMusic } from '../../../src/PoMiniGames.Client/wwwroot/js/pocabinet/music.js';
import { createMusic as createEcoMusic } from '../../../src/PoMiniGames.Client/wwwroot/js/poecosystem/render/music.js';
import { CHALLENGES, starsForChallenge } from '../../../src/PoMiniGames.Client/wwwroot/js/sand-playground/sand-playground-challenges.js';
import { createDirector } from '../../../src/PoMiniGames.Client/wwwroot/js/poecosystem/render/director.js';
import { isChronicleEvent } from '../../../src/PoMiniGames.Client/wwwroot/js/poecosystem/render/chronicle.js';

test('All background music modules are permanently disabled across PoMiniGames', () => {
    AudioBus.setBusVolume('music', 1);
    assert.equal(AudioBus.getBusVolume('music'), 0);
    assert.equal(AudioBus.isAudible('music'), false);

    const layers = createMusicLayers();
    layers.start();
    assert.equal(layers.isRunning(), false);

    const tone = createToneMusic('arcade');
    tone.start();
    tone.setStem('bass', 1);
    tone.dispose();

    const cab = new CabinetMusic();
    assert.equal(cab.enabled, false);
    assert.equal(cab.running, false);

    const eco = createEcoMusic();
    eco.start();
    assert.equal(eco.running, false);
});

test('SandPlayground defines 10 world challenges with 1-3 star par scoring', () => {
    const ids = Object.keys(CHALLENGES);
    assert.equal(ids.length, 10);
    assert.equal(starsForChallenge('drain', 1), 3);
    assert.equal(starsForChallenge('drain', 2), 2);
    assert.equal(starsForChallenge('drain', 5), 1);
    assert.equal(starsForChallenge('toppleTower', 1), 3);
});

test('PoEcosystem director supports instant drama retake and chronicle tracks village/milestone events', () => {
    const dir = createDirector();
    assert.equal(dir.enabled, false);
    dir.retakeNow();
    assert.equal(dir.enabled, true);

    assert.equal(isChronicleEvent({ kind: 'village' }), true);
    assert.equal(isChronicleEvent({ kind: 'milestone' }), true);
});
