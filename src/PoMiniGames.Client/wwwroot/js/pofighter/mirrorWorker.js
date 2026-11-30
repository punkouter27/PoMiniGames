// pofighter/mirrorWorker.js — fits the Mirror CPU's weights off the main thread (mirror.js fitAndStore).
import { fit } from './mirror.js';

self.onmessage = e => {
    const w = fit(new Uint8Array(e.data.data), e.data.n);
    self.postMessage(w, [w.buffer]);
};
