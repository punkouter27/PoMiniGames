// PoZombie collision & depth-occluder mesh baker.
// Reads FreeGaussian mesh.glb (Meshopt + quantized int16 positions, Y-down),
// applies the exact same Transform.PLY (180 deg around Z) + origin_yup translation
// as build-yard.mjs so yard-collision.glb aligns with yard.sog to the millimetre,
// strips all textures/UVs/colors, drops small debris islands, simplifies with
// simplifies with meshoptimizer, and writes a lightweight plain double-sided glTF 2.0 GLB
// (no runtime Meshopt decoder needed in PlayCanvas or for BVH triangle extraction).
//
// Usage:
//   node scripts/pozombie/yard-mesh.mjs [inMesh.glb] [outCollision.glb]

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dequantize, weld, simplify, prune, dedup } from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptSimplifier } from 'meshoptimizer';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..', '..');
const frame = JSON.parse(fs.readFileSync(path.join(here, 'yard-frame.json'), 'utf8'));

const inputPath = process.argv[2] ?? path.join(frame.source_dir, 'mesh.glb');
const outputPath = process.argv[3] ?? path.join(repoRoot, 'src/PoMiniGames.Client/wwwroot/models/pozombie/yard-collision.glb');

const [ox, oy, oz] = frame.origin_yup;
const s = frame.scale ?? 1.0;
const cropMin = frame.mesh_crop_game.min;
const cropMax = frame.mesh_crop_game.max;
const targetTris = frame.collision.target_triangles ?? 65000;
const minIslandTris = frame.collision.min_component_triangles ?? 40;

// Raw scan (rx, ry, rz) -> Transform.PLY (-rx, -ry, +rz) -> minus origin_yup, scaled.
function toGame(rx, ry, rz) {
    return [
        (-rx - ox) * s,
        (-ry - oy) * s,
        (rz - oz) * s,
    ];
}

function inCrop(x, y, z) {
    return x >= cropMin[0] && x <= cropMax[0]
        && y >= cropMin[1] && y <= cropMax[1]
        && z >= cropMin[2] && z <= cropMax[2];
}

/** Filters triangles by crop box and removes disconnected speck islands via union-find. */
function cropAndFilterIslands(positions, indices) {
    const keptTris = [];
    for (let i = 0; i < indices.length; i += 3) {
        const a = indices[i], b = indices[i + 1], c = indices[i + 2];
        const cx = (positions[a * 3] + positions[b * 3] + positions[c * 3]) / 3;
        const cy = (positions[a * 3 + 1] + positions[b * 3 + 1] + positions[c * 3 + 1]) / 3;
        const cz = (positions[a * 3 + 2] + positions[b * 3 + 2] + positions[c * 3 + 2]) / 3;
        if (inCrop(cx, cy, cz)) {
            keptTris.push(a, b, c);
        }
    }

    // Spatial quantization vertex hash to join triangles across atlas seams.
    const triCount = keptTris.length / 3;
    const parent = new Int32Array(triCount);
    const size = new Int32Array(triCount);
    for (let t = 0; t < triCount; t++) { parent[t] = t; size[t] = 1; }
    const find = (x) => {
        while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; }
        return x;
    };
    const union = (a, b) => {
        let ra = find(a), rb = find(b);
        if (ra === rb) return;
        if (size[ra] < size[rb]) { const tmp = ra; ra = rb; rb = tmp; }
        parent[rb] = ra;
        size[ra] += size[rb];
    };

    const q = 20; // 5 cm bucket
    const vertOwner = new Map();
    for (let t = 0; t < triCount; t++) {
        for (let k = 0; k < 3; k++) {
            const vi = keptTris[t * 3 + k];
            const key = `${Math.round(positions[vi * 3] * q)},${Math.round(positions[vi * 3 + 1] * q)},${Math.round(positions[vi * 3 + 2] * q)}`;
            const prev = vertOwner.get(key);
            if (prev === undefined) vertOwner.set(key, t);
            else union(t, prev);
        }
    }

    const finalTris = [];
    for (let t = 0; t < triCount; t++) {
        if (size[find(t)] >= minIslandTris) {
            finalTris.push(keptTris[t * 3], keptTris[t * 3 + 1], keptTris[t * 3 + 2]);
        }
    }
    return finalTris;
}

await MeshoptDecoder.ready;
await MeshoptSimplifier.ready;

console.log(`[yard-mesh] Reading ${inputPath} ...`);
const io = new NodeIO()
    .registerExtensions(ALL_EXTENSIONS)
    .registerDependencies({
        'meshopt.decoder': MeshoptDecoder,
    });

const srcDoc = await io.read(inputPath);
await srcDoc.transform(dequantize());

// Merge every primitive into one clean world-space position buffer + index buffer.
const allPos = [];
const allIdx = [];
let baseVertex = 0;
for (const node of srcDoc.getRoot().listNodes()) {
    const mat = node.getWorldMatrix();
    const mesh = node.getMesh();
    if (!mesh) continue;
    for (const prim of mesh.listPrimitives()) {
        const posAttr = prim.getAttribute('POSITION');
        if (!posAttr) continue;
        const arr = posAttr.getArray();
        const vertCount = posAttr.getCount();
        for (let i = 0; i < vertCount; i++) {
            const lx = arr[i * 3], ly = arr[i * 3 + 1], lz = arr[i * 3 + 2];
            const rx = mat[0] * lx + mat[4] * ly + mat[8] * lz + mat[12];
            const ry = mat[1] * lx + mat[5] * ly + mat[9] * lz + mat[13];
            const rz = mat[2] * lx + mat[6] * ly + mat[10] * lz + mat[14];
            const [gx, gy, gz] = toGame(rx, ry, rz);
            allPos.push(gx, gy, gz);
        }
        const idxAttr = prim.getIndices();
        if (idxAttr) {
            const idx = idxAttr.getArray();
            for (let i = 0; i < idx.length; i++) allIdx.push(baseVertex + idx[i]);
        } else {
            for (let i = 0; i < vertCount; i++) allIdx.push(baseVertex + i);
        }
        baseVertex += vertCount;
    }
}

console.log(`[yard-mesh] Source: ${baseVertex} verts, ${allIdx.length / 3} tris`);
const filteredIdx = cropAndFilterIslands(allPos, allIdx);
console.log(`[yard-mesh] After crop & island filter (>= ${minIslandTris} tris): ${filteredIdx.length / 3} tris`);

// Compact unused vertices into a fresh glTF document with a single double-sided neutral material.
const remap = new Int32Array(baseVertex).fill(-1);
const compactPos = [];
const compactIdx = [];
for (let i = 0; i < filteredIdx.length; i++) {
    const oldV = filteredIdx[i];
    let newV = remap[oldV];
    if (newV < 0) {
        newV = compactPos.length / 3;
        remap[oldV] = newV;
        compactPos.push(allPos[oldV * 3], allPos[oldV * 3 + 1], allPos[oldV * 3 + 2]);
    }
    compactIdx.push(newV);
}

const outDoc = await new NodeIO().readJSON({ json: { asset: { version: '2.0' } }, resources: {} });
const buffer = outDoc.createBuffer();
const posAccessor = outDoc.createAccessor()
    .setType('VEC3')
    .setArray(new Float32Array(compactPos))
    .setBuffer(buffer);
const idxAccessor = outDoc.createAccessor()
    .setType('SCALAR')
    .setArray(new Uint32Array(compactIdx))
    .setBuffer(buffer);
const material = outDoc.createMaterial('yard_collision')
    .setBaseColorFactor([0.5, 0.7, 0.5, 1.0])
    .setRoughnessFactor(1.0)
    .setMetallicFactor(0.0)
    .setDoubleSided(true);
const prim = outDoc.createPrimitive()
    .setAttribute('POSITION', posAccessor)
    .setIndices(idxAccessor)
    .setMaterial(material);
const mesh = outDoc.createMesh('yard_collision').addPrimitive(prim);
const node = outDoc.createNode('yard_collision').setMesh(mesh);
const scene = outDoc.createScene('Scene').addChild(node);
outDoc.getRoot().setDefaultScene(scene);

// Weld seams across original atlas charts, then simplify cleanly to target triangle budget.
const currentTris = compactIdx.length / 3;
const ratio = Math.min(1.0, Math.max(0.05, targetTris / currentTris));
await outDoc.transform(
    weld({ tolerance: 0.005 }),
    simplify({ simplifier: MeshoptSimplifier, ratio, error: 0.04, lockBorder: false }),
    prune(),
    dedup(),
);
// Keep plain uncompressed glTF 2.0 (doubleSided=true) so PlayCanvas loads it with zero extra WASM decoder.

let finalTris = 0;
let bMin = [Infinity, Infinity, Infinity], bMax = [-Infinity, -Infinity, -Infinity];
for (const m of outDoc.getRoot().listMeshes()) {
    for (const p of m.listPrimitives()) {
        const idx = p.getIndices();
        const pos = p.getAttribute('POSITION');
        finalTris += idx ? idx.getCount() / 3 : pos.getCount() / 3;
        const mn = pos.getMin([]), mx = pos.getMax([]);
        for (let k = 0; k < 3; k++) { bMin[k] = Math.min(bMin[k], mn[k]); bMax[k] = Math.max(bMax[k], mx[k]); }
    }
}

fs.mkdirSync(path.dirname(outputPath), { recursive: true });
await io.write(outputPath, outDoc);
const bytes = fs.statSync(outputPath).size;
console.log(`[yard-mesh] Wrote ${outputPath} (${(bytes / 1e6).toFixed(2)} MB, ${finalTris} tris)`);
console.log(`[yard-mesh] Bounds check (quantized local): min=${bMin.map(v => +v.toFixed(2))} max=${bMax.map(v => +v.toFixed(2))}`);
