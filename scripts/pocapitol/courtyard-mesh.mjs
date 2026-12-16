// Courtyard scan mesh -> game frame, cropped, decimated, atlases halved: the input of court-pack.mjs.
//
//   npm ci --prefix scripts                               (once: the pinned versions in scripts/package.json)
//   node scripts/pocapitol/courtyard-mesh.mjs <mesh.glb> <out.glb> [--faces 120000] [--atlas 1024x2048] [--region region.json]
//   node scripts/pocabinet/court-pack.mjs <out.glb> src/PoMiniGames.Client/wwwroot/models/pocapitol/courtyard/courtyard.glb
//
// mesh.glb is FreeGaussian's export (Meshopt geometry, normalized int16 positions under one node with a big
// scale, 8 WebP atlases of 2048 x 4096, KHR_materials_unlit). It is in the same frame as the splat, so
// courtyard-frame.json (the one courtyard-build.py reads) maps it into the game's: metres, Y up, origin on the
// floor under the entrance canopy, +Z along the facade. This script
//
// 1. decodes the quantized positions to floats, bakes the node's transform and the frame into them;
// 2. drops the triangles whose centroid is outside the crop (the scanned region plus a ring, as
//    `courtyard-build.py region` writes it to --region, and the height range; the export has junk floating
//    hundreds of metres away) and the specks of a few triangles left over;
// 3. welds and simplifies with meshoptimizer to --faces triangles, borders locked (with them free the simplifier shrinks the floor off its own atlas seams and opens holes);
// 4. halves each atlas (2048 x 4096 -> 1024 x 2048: ETC1S of all eight at full size is ~10 MB, this is a
//    fallback for the low tier) and writes the GLB double-sided (the scan's winding is not consistent).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dequantize, weld, simplify, prune, dedup } from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptSimplifier } from 'meshoptimizer';
import sharp from 'sharp';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const option = (name, fallback) => { const i = args.indexOf(name); return i < 0 ? fallback : args.splice(i, 2)[1]; };
const targetFaces = Number(option('--faces', 120000));
const [atlasW, atlasH] = String(option('--atlas', '1024x2048')).split('x').map(Number);
const regionFile = option('--region', null);
const [input, output] = args;
if (!input || !output) {
    console.error('usage: node courtyard-mesh.mjs <mesh.glb> <out.glb> [--faces N] [--atlas WxH] [--region region.json]');
    process.exit(1);
}

// The crop in game metres (x out from the facade, y up, z along it); a little tighter than the splat's.
const CROP = { x: [-3.0, 60.0], y: [-3.0, 46.0], z: [-80.0, 80.0] };
// --region: the grown scanned region as a plan mask {x0, z0, res, nx, nz, mask: base64 of nz rows of nx bytes}.
let region = null;
if (regionFile) {
    const r = JSON.parse(fs.readFileSync(regionFile, 'utf8'));
    region = { ...r, bytes: Buffer.from(r.mask, 'base64') };
}
const inRegion = (x, z) => {
    if (!region) return true;
    const ix = Math.floor((x - region.x0) / region.res), iz = Math.floor((z - region.z0) / region.res);
    return ix >= 0 && ix < region.nx && iz >= 0 && iz < region.nz && region.bytes[iz * region.nx + ix] === 1;
};
const MIN_COMPONENT = 60;   // triangles: a smaller island is debris

const frame = JSON.parse(fs.readFileSync(path.join(here, 'courtyard-frame.json'), 'utf8'));
const th = frame.yaw_deg * Math.PI / 180, f = [Math.cos(th), Math.sin(th)];
// scan native (x, y down, z) -> (east, north, up) -> (x out, up, z along): the same matrix as courtyard-build.py.
const A = [[1, 0, 0], [0, 0, 1], [0, -1, 0]];
const B = [[-f[1], f[0], 0], [0, 0, 1], [f[0], f[1], 0]];
const M = B.map(row => [0, 1, 2].map(j => row[0] * A[0][j] + row[1] * A[1][j] + row[2] * A[2][j]));
const o = frame.origin_scan, s = frame.scale;
const toGame = (x, y, z) => [0, 1, 2].map(i => s * (M[i][0] * (x - o[0]) + M[i][1] * (y - o[1]) + M[i][2] * (z - o[2])));

await MeshoptDecoder.ready;
await MeshoptSimplifier.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
const doc = await io.read(input);
await doc.transform(dequantize());

const root = doc.getRoot();
// 1. Bake each node's world transform, then the frame, into the positions.
for (const node of root.listNodes()) {
    const mesh = node.getMesh();
    if (!mesh) continue;
    const w = node.getWorldMatrix();
    for (const prim of mesh.listPrimitives()) {
        const pos = prim.getAttribute('POSITION');
        const v = [0, 0, 0];
        for (let i = 0; i < pos.getCount(); i++) {
            pos.getElement(i, v);
            const x = w[0] * v[0] + w[4] * v[1] + w[8] * v[2] + w[12];
            const y = w[1] * v[0] + w[5] * v[1] + w[9] * v[2] + w[13];
            const z = w[2] * v[0] + w[6] * v[1] + w[10] * v[2] + w[14];
            pos.setElement(i, toGame(x, y, z));
        }
    }
    node.setTranslation([0, 0, 0]).setRotation([0, 0, 0, 1]).setScale([1, 1, 1]);
}

// 2. Crop by triangle centroid, then drop the small islands.
let before = 0, after = 0;
for (const mesh of root.listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
        const pos = prim.getAttribute('POSITION'), idx = prim.getIndices();
        const ind = idx.getArray(), n = ind.length / 3;
        before += n;
        const p = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
        const keep = [];
        for (let t = 0; t < n; t++) {
            for (let k = 0; k < 3; k++) pos.getElement(ind[t * 3 + k], p[k]);
            const c = [0, 1, 2].map(i => (p[0][i] + p[1][i] + p[2][i]) / 3);
            if (c[0] > CROP.x[0] && c[0] < CROP.x[1] && c[1] > CROP.y[0] && c[1] < CROP.y[1] && c[2] > CROP.z[0] && c[2] < CROP.z[1] && inRegion(c[0], c[2])) keep.push(t);
        }
        // islands: union-find over positions (the atlas seams duplicate vertices, so indices alone would split a surface)
        const key = new Map(), parent = [];
        const id = (i) => {
            pos.getElement(i, p[0]);
            const k = `${Math.round(p[0][0] * 2000)},${Math.round(p[0][1] * 2000)},${Math.round(p[0][2] * 2000)}`;
            let v = key.get(k);
            if (v === undefined) { v = parent.length; parent.push(v); key.set(k, v); }
            return v;
        };
        const find = a => { while (parent[a] !== a) { parent[a] = parent[parent[a]]; a = parent[a]; } return a; };
        const tri = keep.map(t => [id(ind[t * 3]), id(ind[t * 3 + 1]), id(ind[t * 3 + 2])]);
        for (const [a0, b0, c0] of tri) { const r = find(a0); for (const q of [b0, c0]) { const rq = find(q); if (rq !== r) parent[rq] = r; } }
        const size = new Map();
        for (const [a0] of tri) { const r = find(a0); size.set(r, (size.get(r) || 0) + 1); }
        const out = new Uint32Array(keep.length * 3);
        let m = 0;
        keep.forEach((t, k) => { if (size.get(find(tri[k][0])) >= MIN_COMPONENT) { out.set([ind[t * 3], ind[t * 3 + 1], ind[t * 3 + 2]], m); m += 3; } });
        idx.setArray(out.slice(0, m));
        after += m / 3;
    }
}
console.log(`CROP ${before} -> ${after} triangles`);
await doc.transform(prune(), weld({ tolerance: 1e-5 }));

// 3. Simplify to the face budget.
const countFaces = () => { let n = 0; for (const mesh of root.listMeshes()) for (const prim of mesh.listPrimitives()) n += prim.getIndices().getCount() / 3; return n; };
let faces = countFaces();
// The atlas seams are mesh borders and stay put, so a pass stops early; a second one gets a little further.
for (let pass = 1; pass <= 2 && faces > targetFaces * 1.05; pass++) {
    const ratio = Math.max(0.1, targetFaces / faces);
    await doc.transform(simplify({ simplifier: MeshoptSimplifier, ratio, error: 0.02, lockBorder: true }), prune(), dedup());
    const now = countFaces();
    console.log(`SIMPLIFY pass ${pass}: ratio ${ratio.toFixed(3)} ${faces} -> ${now} triangles`);
    if (now > faces * 0.97) break;
    faces = now;
}

// 4. Halve the atlases, double-sided materials.
for (const tex of root.listTextures()) {
    const img = await sharp(Buffer.from(tex.getImage())).resize(atlasW, atlasH, { kernel: 'lanczos3' }).png({ compressionLevel: 6 }).toBuffer();
    tex.setImage(new Uint8Array(img)).setMimeType('image/png');
}
for (const m of root.listMaterials()) m.setDoubleSided(true);
for (const ext of root.listExtensionsUsed()) {
    if (['EXT_meshopt_compression', 'EXT_texture_webp', 'KHR_mesh_quantization'].includes(ext.extensionName)) ext.dispose();
}
await io.write(output, doc);
console.log(`WROTE ${output}: ${(fs.statSync(output).size / 1e6).toFixed(1)} MB, ${faces} triangles, ${root.listTextures().length} atlases of ${atlasW}x${atlasH}`);
