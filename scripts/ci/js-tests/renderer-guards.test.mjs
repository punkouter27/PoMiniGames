import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = path.resolve(import.meta.dirname, '..', '..', '..');
const { guardWebGlCompile } = await import(
  pathToFileURL(path.join(root, 'src/PoMiniGames.Client/wwwroot/js/platform/3d/renderer.js')).href
);

test('guardWebGlCompile prevents _completeCompile TypeError when context is lost or programGPU is missing', () => {
  const calls = [];
  class FakeWebGLProgram {}
  const prevProgram = globalThis.WebGLProgram;
  globalThis.WebGLProgram = FakeWebGLProgram;
  try {
    class FakeBackend {
      constructor() {
        this.isWebGPUBackend = false;
        this.gl = { isContextLost: () => false };
        this._map = new WeakMap();
      }
      get(p) { return this._map.get(p); }
      _completeCompile(p) {
        calls.push(p);
        const gpu = this.get(p)?.programGPU;
        if (!(gpu instanceof FakeWebGLProgram)) {
          throw new TypeError("Failed to execute 'getProgramParameter' on 'WebGL2RenderingContext': parameter 1 is not of type 'WebGLProgram'.");
        }
        return 'compiled';
      }
    }

    const backend = new FakeBackend();
    const renderer = { backend };
    guardWebGlCompile(renderer);

    const validProg = { id: 1 };
    backend._map.set(validProg, { programGPU: new FakeWebGLProgram() });
    assert.equal(backend._completeCompile(validProg), 'compiled');
    assert.equal(calls.length, 1);

    // Null programGPU must no-op cleanly without invoking original
    const nullProg = { id: 2 };
    backend._map.set(nullProg, { programGPU: null });
    assert.equal(backend._completeCompile(nullProg), undefined);
    assert.equal(calls.length, 1);

    // Non-WebGLProgram value must no-op cleanly
    const badProg = { id: 3 };
    backend._map.set(badProg, { programGPU: {} });
    assert.equal(backend._completeCompile(badProg), undefined);
    assert.equal(calls.length, 1);

    // Lost WebGL context must no-op cleanly even with valid programGPU
    backend.gl = { isContextLost: () => true };
    assert.equal(backend._completeCompile(validProg), undefined);
    assert.equal(calls.length, 1);

    // Patch is idempotent
    guardWebGlCompile(renderer);
    assert.equal(Object.getPrototypeOf(backend).__poSafeCompleteCompile, true);
  } finally {
    if (prevProgram === undefined) delete globalThis.WebGLProgram;
    else globalThis.WebGLProgram = prevProgram;
  }
});

test('PoRacer pushBytes and pushSnapshotMessage safely guard stopped/empty-roster state', async () => {
  const prevWin = globalThis.window;
  const prevDoc = globalThis.document;
  const prevPerf = globalThis.performance;
  globalThis.window = {
    PoWeather: { stop() {}, apply() {} },
    PoAcoustics: { setSpace() {} },
    PoViewTransition: null,
    addEventListener() {},
    removeEventListener() {},
  };
  globalThis.document = { getElementById: () => null };
  globalThis.performance = { now: () => 0 };

  try {
    // Minimal inline import check against the exact source contract of poracer/index.js
    const fs = await import('node:fs/promises');
    const src = await fs.readFile(path.join(root, 'src/PoMiniGames.Client/wwwroot/js/poracer/index.js'), 'utf8');
    assert.match(src, /pushBytes\([^)]*\)\s*\{\s*if\s*\(!mainId\s*\|\|\s*!roster\.length\)\s*return;/);
    assert.match(src, /pushSnapshotMessage\([^)]*\)\s*\{\s*if\s*\(!mainId\s*\|\|\s*!roster\.length\)\s*return null;/);
  } finally {
    globalThis.window = prevWin;
    globalThis.document = prevDoc;
    globalThis.performance = prevPerf;
  }
});
