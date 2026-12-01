// Data & Asset Pipelines #18: Unified KTX2 / Basis Universal (/lib/basis/)
// + Meshopt GLTF loader with VRAM budget tracking and F1 bandwidth savings.
// Targets PoCabinet (court.glb, cars), PoEcosystem creatures, and PoBrawl fighters.

export const BASIS_TRANSCODER_PATH = '/lib/basis/';

export const KTX2_MAGIC = new Uint8Array([0xAB, 0x4B, 0x54, 0x58, 0x20, 0x32, 0x30, 0xBB, 0x0D, 0x0A, 0x1A, 0x0A]);

/**
 * Validates whether a binary buffer begins with the KTX2 12-byte identifier.
 */
export function isKtx2Buffer(buffer) {
    const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    if (bytes.byteLength < 12) return false;
    for (let i = 0; i < 12; i++) {
        if (bytes[i] !== KTX2_MAGIC[i]) return false;
    }
    return true;
}

/**
 * Estimates GPU VRAM footprint (bytes) of a transcoded texture vs raw RGBA8.
 */
export function estimateKtx2Savings(width, height, format = 'etc1s') {
    const rawRgbaBytes = width * height * 4;
    const bpp = format === 'uastc' ? 8 : 4; // BC7/ASTC4x4 ~8 bpp, ETC1S/BC1 ~4 bpp
    const compressedBytes = Math.ceil((width * height * bpp) / 8);
    return {
        rawRgbaBytes,
        compressedBytes,
        ratio: rawRgbaBytes / Math.max(1, compressedBytes),
        savedBytes: Math.max(0, rawRgbaBytes - compressedBytes),
    };
}

/**
 * Configures a Three.js GLTFLoader with KTX2Loader (using the local /lib/basis/
 * transcoder) and MeshoptDecoder when available.
 */
export async function createOptimizedGltfLoader(renderer, options = {}) {
    const transcoderPath = options.transcoderPath ?? BASIS_TRANSCODER_PATH;
    const [gltfMod, ktx2Mod, meshoptMod] = await Promise.all([
        options.GLTFLoader ? Promise.resolve({ GLTFLoader: options.GLTFLoader }) : import('three-eco/addons/loaders/GLTFLoader.js'),
        options.KTX2Loader ? Promise.resolve({ KTX2Loader: options.KTX2Loader }) : import('three-eco/addons/loaders/KTX2Loader.js'),
        options.MeshoptDecoder
            ? Promise.resolve({ MeshoptDecoder: options.MeshoptDecoder })
            : import('three-eco/addons/libs/meshopt_decoder.module.js').catch(() => ({ MeshoptDecoder: null })),
    ]);

    const loader = new gltfMod.GLTFLoader();
    const ktx2 = new ktx2Mod.KTX2Loader();
    ktx2.setTranscoderPath(transcoderPath);
    if (renderer && typeof ktx2.detectSupport === 'function') {
        ktx2.detectSupport(renderer);
    }
    loader.setKTX2Loader(ktx2);

    if (meshoptMod?.MeshoptDecoder && typeof loader.setMeshoptDecoder === 'function') {
        loader.setMeshoptDecoder(meshoptMod.MeshoptDecoder);
    }

    return {
        loader,
        ktx2,
        transcoderPath,
        hasMeshopt: Boolean(meshoptMod?.MeshoptDecoder),
        dispose() {
            if (typeof ktx2.dispose === 'function') ktx2.dispose();
        },
    };
}
