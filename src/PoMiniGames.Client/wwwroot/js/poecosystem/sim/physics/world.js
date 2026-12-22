// physics/world.js — PoEcosystem physics surface (Rapier WASM + nullPhysics fallback).
// Write-only from the sim's point of view: world.js pushes events and reads prop poses
// for rendering; no rule reads a body, keeping the simulation strictly deterministic.
import { createRapierPhysics } from './rapierWorld.js';

export const G_TERRAIN = 1;
export const G_RAGDOLL = 2;
export const G_PROP = 4;

/** No-physics implementation sharing the exact surface of createRapierPhysics(). */
export function nullPhysics() {
  return {
    kind: 'null', propCount: 0, activeRagdolls: 0,
    onDeath() {}, fellTree() {}, spawnRocks() {}, explode() {}, walkers() {},
    step() {}, readProps() { return 0; }, settledCount() { return 0; },
    snapshot() { return []; }, restore() {}, dispose() {},
  };
}

/** Guarded wrapper: swaps to nullPhysics() on any engine throw so the sim never stalls. */
export function guardPhysics(inner, onFail = null) {
  let cur = inner;
  return new Proxy({}, {
    get(_, key) {
      const v = cur[key];
      if (typeof v !== 'function') return v;
      return (...args) => {
        try { return v.apply(cur, args); }
        catch (err) {
          if (cur.kind === 'null') throw err;
          const failed = cur;
          cur = nullPhysics();
          try { failed.dispose(); } catch { /* already broken */ }
          onFail?.(err, failed.kind);
          return cur[key](...args);
        }
      };
    },
  });
}

/** Create Rapier physics when available; otherwise return nullPhysics(). */
export function createPhysics(lib, terrain, opts = {}) {
  if (lib?.RigidBodyDesc) return createRapierPhysics(lib, terrain, opts);
  return nullPhysics();
}
