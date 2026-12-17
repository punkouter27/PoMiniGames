// Data & Asset Pipelines #19: SPZ quantized 3D Gaussian Splat binary encoder/decoder
// & progressive chunk streamer. Shrinks house.ksplat / court.ksplat by ~5-10x
// using 24-bit fixed-point positions, 8-bit log-scales, 8-bit opacity, and RGB8 colors,
// with optional native GZIP decompression via DecompressionStream.

export const SPZ_MAGIC = 0x5053474E; // 'NGSP' (Niantic Gaussian Splat SPZ)
export const SPZ_VERSION = 2;
const HEADER_BYTES = 16;

function encode24Signed(val, fractionalBits) {
    const scaled = Math.round(val * (1 << fractionalBits));
    const clamped = Math.max(-0x800000, Math.min(0x7FFFFF, scaled));
    return clamped < 0 ? clamped + 0x1000000 : clamped;
}

function decode24Signed(b0, b1, b2, fractionalBits) {
    let v = b0 | (b1 << 8) | (b2 << 16);
    if (v & 0x800000) v -= 0x1000000;
    return v / (1 << fractionalBits);
}

/**
 * Encodes raw Gaussian splat typed arrays into the compact SPZ v2 binary layout.
 */
export function encodeSpz(splats, options = {}) {
    const count = Math.floor(splats.positions.length / 3);
    const fractionalBits = options.fractionalBits ?? 12;
    const hasSh1 = Boolean(splats.sh && splats.sh.length >= count * 9);
    const shDegree = options.shDegree ?? (hasSh1 ? 1 : 0);
    const shBytesPerSplat = shDegree >= 1 && hasSh1 ? 9 : 0;

    // Layout: 16B header + positions (9B/splat) + alphas (1B) + colors (3B) + scales (3B) + rotations (3B) [+ sh1 (9B)]
    const totalBytes = HEADER_BYTES + count * (9 + 1 + 3 + 3 + 3 + shBytesPerSplat);
    const buf = new ArrayBuffer(totalBytes);
    const view = new DataView(buf);
    const bytes = new Uint8Array(buf);

    view.setUint32(0, SPZ_MAGIC, true);
    view.setUint32(4, SPZ_VERSION, true);
    view.setUint32(8, count, true);
    bytes[12] = shDegree;
    bytes[13] = fractionalBits;
    bytes[14] = 0; // flags
    bytes[15] = 0; // reserved

    let off = HEADER_BYTES;
    // Positions: 24-bit signed fixed-point per axis
    for (let i = 0; i < count; i++) {
        for (let a = 0; a < 3; a++) {
            const q = encode24Signed(splats.positions[i * 3 + a], fractionalBits);
            bytes[off++] = q & 0xFF;
            bytes[off++] = (q >> 8) & 0xFF;
            bytes[off++] = (q >> 16) & 0xFF;
        }
    }
    // Alphas: 1 byte each [0..255]
    for (let i = 0; i < count; i++) {
        const a = splats.opacities ? splats.opacities[i] : 1.0;
        bytes[off++] = Math.max(0, Math.min(255, Math.round(a * 255)));
    }
    // Colors: 3 bytes RGB each [0..255]
    for (let i = 0; i < count; i++) {
        bytes[off++] = splats.colors ? splats.colors[i * 3 + 0] : 255;
        bytes[off++] = splats.colors ? splats.colors[i * 3 + 1] : 255;
        bytes[off++] = splats.colors ? splats.colors[i * 3 + 2] : 255;
    }
    // Log-scales: quantized (log(s) + 10) * 16 -> [0..255]
    for (let i = 0; i < count; i++) {
        for (let a = 0; a < 3; a++) {
            const s = splats.scales ? Math.max(1e-5, splats.scales[i * 3 + a]) : 0.05;
            bytes[off++] = Math.max(0, Math.min(255, Math.round((Math.log(s) + 10) * 16)));
        }
    }
    // Rotations: smallest-three quaternion xyz quantized to uint8 [0..255].
    // Canonicalize qw >= 0 so decodeSpz's +sqrt reconstruction preserves exact orientation.
    for (let i = 0; i < count; i++) {
        const qw = splats.rotations ? splats.rotations[i * 4 + 3] : 1;
        const sign = qw < 0 ? -1 : 1;
        for (let a = 0; a < 3; a++) {
            const r = splats.rotations ? splats.rotations[i * 4 + a] * sign : 0;
            bytes[off++] = Math.max(0, Math.min(255, Math.round((r * 0.5 + 0.5) * 255)));
        }
    }
    // Optional degree-1 SH band (9 floats/splat quantized into uint8 over [-1.8, 1.8]).
    if (shBytesPerSplat === 9) {
        const shRange = 1.8;
        for (let i = 0; i < count * 9; i++) {
            const norm = Math.max(-1, Math.min(1, splats.sh[i] / shRange));
            bytes[off++] = Math.max(0, Math.min(255, Math.round((norm * 0.5 + 0.5) * 255)));
        }
    }

    return bytes;
}

/**
 * Decodes an uncompressed SPZ v2 binary buffer into Float32/Uint8 splat arrays.
 */
export function decodeSpz(buffer) {
    const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    if (bytes.byteLength < HEADER_BYTES) {
        throw new Error('SPZ buffer too small for header');
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const magic = view.getUint32(0, true);
    if (magic !== SPZ_MAGIC) {
        throw new Error(`Invalid SPZ magic: 0x${magic.toString(16)}`);
    }
    const version = view.getUint32(4, true);
    const count = view.getUint32(8, true);
    const shDegree = bytes[12];
    const fractionalBits = bytes[13];

    const positions = new Float32Array(count * 3);
    const opacities = new Float32Array(count);
    const colors = new Uint8Array(count * 3);
    const scales = new Float32Array(count * 3);
    const rotations = new Float32Array(count * 4);

    let off = HEADER_BYTES;
    for (let i = 0; i < count; i++) {
        for (let a = 0; a < 3; a++) {
            positions[i * 3 + a] = decode24Signed(bytes[off], bytes[off + 1], bytes[off + 2], fractionalBits);
            off += 3;
        }
    }
    for (let i = 0; i < count; i++) {
        opacities[i] = bytes[off++] / 255;
    }
    for (let i = 0; i < count * 3; i++) {
        colors[i] = bytes[off++];
    }
    for (let i = 0; i < count * 3; i++) {
        scales[i] = Math.exp(bytes[off++] / 16 - 10);
    }
    for (let i = 0; i < count; i++) {
        const qx = (bytes[off++] / 255) * 2 - 1;
        const qy = (bytes[off++] / 255) * 2 - 1;
        const qz = (bytes[off++] / 255) * 2 - 1;
        const qw = Math.sqrt(Math.max(0, 1 - qx * qx - qy * qy - qz * qz));
        rotations[i * 4 + 0] = qx;
        rotations[i * 4 + 1] = qy;
        rotations[i * 4 + 2] = qz;
        rotations[i * 4 + 3] = qw;
    }

    let sh = null;
    if (shDegree >= 1 && bytes.byteLength >= off + count * 9) {
        sh = new Float32Array(count * 9);
        const shRange = 1.8;
        for (let i = 0; i < count * 9; i++) {
            sh[i] = ((bytes[off++] / 255) * 2 - 1) * shRange;
        }
    }

    return { version, count, shDegree, fractionalBits, positions, opacities, colors, scales, rotations, sh };
}

/**
 * Progressive SPZ decoder that transparently handles gzip-compressed .spz payloads
 * using the browser's built-in DecompressionStream (zero external WASM needed).
 */
export class SpzSplatDecoder {
    async decode(inputBuffer) {
        const bytes = inputBuffer instanceof Uint8Array ? inputBuffer : new Uint8Array(inputBuffer);
        // Check for GZIP header (0x1f 0x8b)
        if (bytes.byteLength >= 2 && bytes[0] === 0x1F && bytes[1] === 0x8B) {
            if (typeof DecompressionStream === 'undefined') {
                throw new Error('GZIP-compressed SPZ requires DecompressionStream');
            }
            const ds = new DecompressionStream('gzip');
            const writer = ds.writable.getWriter();
            writer.write(bytes);
            writer.close();
            const chunks = [];
            const reader = ds.readable.getReader();
            let total = 0;
            while (true) {
                const { value, done } = await reader.read();
                if (done) break;
                chunks.push(value);
                total += value.byteLength;
            }
            const raw = new Uint8Array(total);
            let pos = 0;
            for (const c of chunks) {
                raw.set(c, pos);
                pos += c.byteLength;
            }
            return decodeSpz(raw);
        }
        return decodeSpz(bytes);
    }
}
