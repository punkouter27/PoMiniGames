// boardai/priorWorker.js: owns the ONNX Runtime Web session for the board-game nets. Messages in:
// { id, game, model, x? } (x is the feature vector; no x just loads the model). Messages out:
// { id, out } where out is [...policy logits, value] or null, or { id, ready } once a load-only message is done. WebGPU first, WASM if it will not start.
const ORT_URL = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.22.0/dist/ort.webgpu.min.mjs';

let ort = null;
const sessions = new Map();

async function session(game, model) {
    let pending = sessions.get(game);
    if (!pending) {
        pending = (async () => {
            ort ??= await import(ORT_URL);
            ort.env.wasm.numThreads = 1;
            ort.env.wasm.proxy = false;
            const bytes = new Uint8Array(await (await fetch(model)).arrayBuffer());
            return ort.InferenceSession.create(bytes, { executionProviders: ['webgpu', 'wasm'], graphOptimizationLevel: 'all' });
        })();
        pending.catch(() => sessions.delete(game));
        sessions.set(game, pending);
    }
    return pending;
}

self.onmessage = async (event) => {
    const { id, game, model, x } = event.data;
    try {
        const s = await session(game, model);
        if (!x) { self.postMessage({ id, game, ready: true }); return; }
        const result = await s.run({ board: new ort.Tensor('float32', x, [1, x.length]) });
        self.postMessage({ id, out: [...result.policy_logits.data, result.value.data[0]] });
    } catch (e) {
        self.postMessage({ id, game, out: null, ready: false, error: String(e?.message ?? e).slice(0, 300) });
    }
};
