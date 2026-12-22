// simWorker.js — dedicated module worker hosting PoEcosystem simulation.
// Loads Rapier WASM and IndexedDB in parallel with strict deadlines; falls back cleanly
// to nullPhysics() if Rapier cannot arrive in time.
import { createSimRuntime } from './simRuntime.js';
import { memoryIdb, openWorldStore } from '../sim/persistence/idb.js';
import { RAPIER_CDN_URL } from '../sim/core/config.js';
import { BOOT_DEADLINE_MS, RAPIER_DEADLINE_MS, loadRapier, withDeadline } from './deadline.js';

const queue = [];
self.onmessage = (e) => queue.push(e.data);

const fail = (where, message) => self.postMessage({ type: 'error', where, message });

const [RAPIER, idb] = await Promise.all([
  withDeadline(loadRapier(() => import(/* @vite-ignore */ RAPIER_CDN_URL)), RAPIER_DEADLINE_MS, () => null),
  withDeadline(
    openWorldStore(),
    BOOT_DEADLINE_MS,
    () => { fail('storage', `the world store did not open within ${BOOT_DEADLINE_MS} ms — this island will not be saved`); return memoryIdb(); },
  ),
]);
const runtime = createSimRuntime((msg, transfer) => self.postMessage(msg, transfer ?? []), { physicsLib: RAPIER, idb });

self.onmessage = (e) => runtime.handle(e.data);
for (const msg of queue) runtime.handle(msg);
queue.length = 0;
