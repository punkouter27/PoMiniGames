#!/usr/bin/env node
// Offline CLI tool: compresses JSON/PLY splat point clouds into gzipped .spz files
// using the same SPZ v2 encoder as spzSplatDecoder.js.
// Usage: node scripts/assets/compress-splats.mjs <input.json> <output.spz>

import fs from 'node:fs/promises';
import zlib from 'node:zlib';
import { promisify } from 'node:util';
import { encodeSpz } from '../../src/PoMiniGames.Client/wwwroot/js/platform/storage/spzSplatDecoder.js';

const gzipAsync = promisify(zlib.gzip);

async function main() {
    const [, , inPath, outPath] = process.argv;
    if (!inPath || !outPath) {
        console.error('Usage: node scripts/assets/compress-splats.mjs <input.json> <output.spz>');
        process.exit(1);
    }
    const raw = JSON.parse(await fs.readFile(inPath, 'utf8'));
    const spzBytes = encodeSpz({
        positions: Float32Array.from(raw.positions ?? []),
        colors: Uint8Array.from(raw.colors ?? []),
        scales: Float32Array.from(raw.scales ?? []),
        opacities: Float32Array.from(raw.opacities ?? []),
        rotations: Float32Array.from(raw.rotations ?? []),
    });
    const gz = await gzipAsync(spzBytes, { level: 9 });
    await fs.writeFile(outPath, gz);
    const ratio = (spzBytes.byteLength / Math.max(1, gz.byteLength)).toFixed(2);
    console.log(`Wrote ${outPath} (${gz.byteLength} bytes, ${ratio}x gzip over SPZ)`);
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('compress-splats.mjs')) {
    main().catch((err) => {
        console.error(err);
        process.exit(1);
    });
}
