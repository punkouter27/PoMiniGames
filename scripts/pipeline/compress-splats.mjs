#!/usr/bin/env node
// Offline CLI tool: compresses JSON or .ksplat Gaussian splat clouds into gzipped .spz v2 files
// (preserving degree-1 SH when present) using the same SPZ v2 codec as spzSplatDecoder.js.
// Usage: node scripts/pipeline/compress-splats.mjs <input.json|input.ksplat> <output.spz>

import fs from 'node:fs/promises';
import zlib from 'node:zlib';
import { promisify } from 'node:util';
import { encodeSpz } from '../../src/PoMiniGames.Client/wwwroot/js/platform/storage/spzSplatDecoder.js';
import { parseKSplat } from '../../src/PoMiniGames.Client/wwwroot/js/platform/3d/splats.js';

const gzipAsync = promisify(zlib.gzip);

export async function compressSplatFile(inPath, outPath) {
    let payload;
    if (inPath.toLowerCase().endsWith('.ksplat')) {
        const buf = await fs.readFile(inPath);
        const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
        const parsed = parseKSplat(ab);
        const colors = new Uint8Array(parsed.count * 3);
        const opacities = new Float32Array(parsed.count);
        for (let i = 0; i < parsed.count; i++) {
            colors[i * 3 + 0] = parsed.rgba[i * 4 + 0];
            colors[i * 3 + 1] = parsed.rgba[i * 4 + 1];
            colors[i * 3 + 2] = parsed.rgba[i * 4 + 2];
            opacities[i] = parsed.rgba[i * 4 + 3] / 255;
        }
        payload = {
            positions: parsed.pos,
            colors,
            scales: parsed.scale,
            opacities,
            rotations: parsed.quat,
            sh: parsed.sh,
        };
    } else {
        const raw = JSON.parse(await fs.readFile(inPath, 'utf8'));
        payload = {
            positions: Float32Array.from(raw.positions ?? []),
            colors: Uint8Array.from(raw.colors ?? []),
            scales: Float32Array.from(raw.scales ?? []),
            opacities: Float32Array.from(raw.opacities ?? []),
            rotations: Float32Array.from(raw.rotations ?? []),
            sh: raw.sh ? Float32Array.from(raw.sh) : null,
        };
    }

    const spzBytes = encodeSpz(payload);
    const gz = await gzipAsync(spzBytes, { level: 9 });
    await fs.writeFile(outPath, gz);
    return { rawSpzBytes: spzBytes.byteLength, gzipBytes: gz.byteLength };
}

async function main() {
    const [, , inPath, outPath] = process.argv;
    if (!inPath || !outPath) {
        console.error('Usage: node scripts/pipeline/compress-splats.mjs <input.json|input.ksplat> <output.spz>');
        process.exit(1);
    }
    const { rawSpzBytes, gzipBytes } = await compressSplatFile(inPath, outPath);
    const ratio = (rawSpzBytes / Math.max(1, gzipBytes)).toFixed(2);
    console.log(`Wrote ${outPath} (${gzipBytes} bytes, ${ratio}x gzip over SPZ)`);
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('compress-splats.mjs')) {
    main().catch((err) => {
        console.error(err);
        process.exit(1);
    });
}
