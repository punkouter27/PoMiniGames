// kitAssets.js — Lazy browser-only loader for headless-Blender PoMarbleRace PBR kit (.glb).
// Guards against Node/headless execution so scripts/pomarblerace/harness.mjs never fetches.
import * as THREE from 'three-eco/webgpu';

const BASE = '/models/pomarblerace/';
const FILES = {
  start_gantry: 'start_gantry.glb',
  checkpoint_arch: 'checkpoint_arch.glb',
  trophy_podium: 'trophy_podium.glb',
};

const _cache = new Map();
let _loadPromise = null;

function canLoadInBrowser() {
  return typeof window !== 'undefined' && typeof fetch === 'function' && typeof document !== 'undefined';
}

/** Preloads all modular Blender kit .glb assets once (returns a Map of name -> Group). */
export function loadKitAssets() {
  if (!canLoadInBrowser()) return Promise.resolve(_cache);
  if (_loadPromise) return _loadPromise;
  _loadPromise = (async () => {
    let GLTFLoader;
    try {
      ({ GLTFLoader } = await import('three-eco/addons/loaders/GLTFLoader.js'));
    } catch {
      return _cache;
    }
    const loader = new GLTFLoader();
    await Promise.all(
      Object.entries(FILES).map(([name, file]) =>
        new Promise((resolve) => {
          loader.load(
            BASE + file,
            (gltf) => {
              const root = gltf?.scene;
              if (root) {
                root.traverse((o) => {
                  if (o.isMesh) {
                    o.castShadow = true;
                    o.receiveShadow = true;
                    if (o.material && 'envMapIntensity' in o.material) o.material.envMapIntensity = 1.0;
                  }
                });
                _cache.set(name, root);
              }
              resolve();
            },
            undefined,
            () => resolve(),
          );
        }),
      ),
    );
    return _cache;
  })();
  return _loadPromise;
}

/** Synchronously clones a previously loaded kit asset, or returns null if unavailable yet. */
export function cloneKitAsset(name) {
  const src = _cache.get(name);
  if (!src) return null;
  const clone = src.clone(true);
  // Keep shared geometries/materials owned by the cache so track.dispose() doesn't free cached buffers.
  clone.userData.sharedKit = true;
  return clone;
}

/** Convenience async getter that resolves to a clone once assets are loaded. */
export async function getKitAssetAsync(name) {
  await loadKitAssets();
  return cloneKitAsset(name);
}

/** Marks a Mesh or Group's geometries/materials safe when reusing cached kit assets. */
export function isSharedKitObject(obj) {
  let cur = obj;
  while (cur) {
    if (cur.userData?.sharedKit) return true;
    cur = cur.parent;
  }
  return false;
}

/** Returns count of loaded Blender kit meshes (used by diagnostics/tests). */
export function loadedKitCount() {
  return _cache.size;
}
