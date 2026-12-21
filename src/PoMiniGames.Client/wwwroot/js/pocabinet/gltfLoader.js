// gltfLoader.js — shared GLTF/GLB loader with MeshoptDecoder + KTX2Loader.
// Supports CC0 asset packs (Kenney, Quaternius, Poly Haven) hosted locally or in Blob Storage
// behind ModelsBaseUrl, with per-URL caching and automatic clone on reuse.
import { GLTFLoader } from 'three-eco/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three-eco/addons/libs/meshopt_decoder.module.js';
import { KTX2Loader } from 'three-eco/addons/loaders/KTX2Loader.js';
import { createOptimizedGltfLoader, estimateKtx2Savings } from '../platform/storage/ktx2MeshoptLoader.js';

const _loaderByRenderer = new WeakMap();

export async function getGltfLoader(renderer) {
  let promise = _loaderByRenderer.get(renderer);
  if (!promise) {
    promise = (async () => {
      const bundle = await createOptimizedGltfLoader(renderer, {
        GLTFLoader,
        KTX2Loader,
        MeshoptDecoder,
      });
      return bundle.loader;
    })();
    _loaderByRenderer.set(renderer, promise);
  }
  return promise;
}

export { estimateKtx2Savings };
