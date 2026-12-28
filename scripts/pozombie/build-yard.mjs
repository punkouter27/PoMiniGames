// PoZombie end-to-end offline asset bake:
//   1. Adaptive-decimate gaussian_pointcloud.ply -> temp yard.ply & yard-low.ply (with origin_yup -> 0,0,0)
//   2. GPU-pack lighter SOG v3 assets: yard.sog (SH1, <= 18 MB) & yard-low.sog (SH0, <= 6 MB)
//   3. Bake aligned collision + depth-occluder mesh: yard-collision.glb (exact same frame!)
//   4. Build 2.5D navigation grid + BFS reachability check: yard-nav.json
//
// Usage:
//   node scripts/pozombie/build-yard.mjs [all|splat|mesh|nav]
//   Requires: npm.cmd install --prefix scripts (playcanvas, @playcanvas/splat-transform, meshoptimizer, @gltf-transform/*)

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dequantize } from '@gltf-transform/functions';
import { MeshoptDecoder } from 'meshoptimizer';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..', '..');
const frame = JSON.parse(fs.readFileSync(path.join(here, 'yard-frame.json'), 'utf8'));
const outDir = path.join(repoRoot, 'src/PoMiniGames.Client/wwwroot/models/pozombie');
const tmpDir = path.join(os.tmpdir(), 'pozombie-bake');
const cliPath = path.join(repoRoot, 'scripts/node_modules/@playcanvas/splat-transform/bin/cli.mjs');

const step = process.argv[2] ?? 'all';
fs.mkdirSync(outDir, { recursive: true });
fs.mkdirSync(tmpDir, { recursive: true });

function runSplatTransform(args) {
    console.log(`[build-yard] splat-transform ${args.join(' ')}`);
    const res = spawnSync(process.execPath, [cliPath, ...args], { stdio: 'inherit' });
    if (res.status !== 0) throw new Error(`splat-transform failed with exit ${res.status}`);
}

async function buildSplats() {
    const srcPly = path.join(frame.source_dir, 'gaussian_pointcloud.ply');
    if (!fs.existsSync(srcPly)) throw new Error(`Missing source PLY: ${srcPly}`);

    const [ox, oy, oz] = frame.origin_yup;
    // Translate origin_yup -> (0,0,0) in Y-up game frame.
    const tx = -ox, ty = -oy, tz = -oz;
    const g = String(frame.splat.gpu_index ?? 1);
    const effort = String(frame.splat.webp_effort ?? 4);

    // High tier (lighter target: SH1, ~700k splats, <= 18 MB)
    const highPly = path.join(tmpDir, 'yard-high.ply');
    const highSog = path.join(outDir, 'yard.sog');
    runSplatTransform([
        '-w', '-g', g, '--scratch-dir', tmpDir,
        srcPly,
        '-N',
        '-H', String(frame.splat.high_sh_bands ?? 1),
        '-t', `${tx},${ty},${tz}`,
        highPly,
        '--decimate-adaptive', String(frame.splat.high_count ?? 700000),
    ]);
    runSplatTransform([
        '-w', '-g', g,
        '--sh-color-error', String(frame.splat.high_sh_color_error ?? 7),
        '--webp-effort', effort,
        highPly,
        '-m',
        highSog,
    ]);

    // Low tier (fast-start / mobile: SH0, ~240k splats, <= 6 MB)
    const lowPly = path.join(tmpDir, 'yard-low.ply');
    const lowSog = path.join(outDir, 'yard-low.sog');
    runSplatTransform([
        '-w', '-g', g, '--scratch-dir', tmpDir,
        highPly,
        '-H', String(frame.splat.low_sh_bands ?? 0),
        lowPly,
        '--decimate-adaptive', String(frame.splat.low_count ?? 240000),
    ]);
    runSplatTransform([
        '-w', '-g', g,
        '--webp-effort', effort,
        lowPly,
        '-m',
        lowSog,
    ]);

    console.log(`[build-yard] yard.sog = ${(fs.statSync(highSog).size / 1e6).toFixed(2)} MB`);
    console.log(`[build-yard] yard-low.sog = ${(fs.statSync(lowSog).size / 1e6).toFixed(2)} MB`);
}

function buildMesh() {
    const meshScript = path.join(here, 'yard-mesh.mjs');
    const res = spawnSync(process.execPath, [meshScript], { stdio: 'inherit' });
    if (res.status !== 0) throw new Error(`yard-mesh.mjs failed with exit ${res.status}`);
}

async function buildNav() {
    const colPath = path.join(outDir, 'yard-collision.glb');
    const camsPath = path.join(frame.source_dir, 'cameras.json');
    if (!fs.existsSync(colPath)) throw new Error(`Missing collision GLB: ${colPath}`);
    if (!fs.existsSync(camsPath)) throw new Error(`Missing cameras.json: ${camsPath}`);

    const [ox, oy, oz] = frame.origin_yup;
    const cell = frame.nav.cell_size ?? 0.5;
    const [minX, minZ, maxX, maxZ] = frame.nav.bounds;
    const cols = Math.ceil((maxX - minX) / cell);
    const rows = Math.ceil((maxZ - minZ) / cell);
    const total = cols * rows;
    const maxStep = frame.nav.max_step_m ?? 0.45;
    const camMargin = frame.nav.camera_margin_m ?? 3.0;

    // 1. Collect unique camera walk positions in game coords to define the walkable scanned envelope.
    const rawCams = JSON.parse(fs.readFileSync(camsPath, 'utf8'));
    const walkPts = [];
    const seen = new Set();
    for (const c of rawCams) {
        const m = c.img_name.match(/^(\d+)_perspective_/);
        const key = m ? m[1] : String(c.id);
        if (seen.has(key)) continue;
        seen.add(key);
        const gx = -c.position[0] - ox;
        const gy = -c.position[1] - oy;
        const gz = c.position[2] - oz;
        walkPts.push([gx, gy, gz]);
    }

    // Mark cells within camera_margin_m of any camera pose as inside the scanned envelope.
    const inEnvelope = new Uint8Array(total);
    const rCells = Math.ceil(camMargin / cell);
    const r2 = camMargin * camMargin;
    // Also seed the stair landing/flight directly so the narrow stair corridor stays generously open.
    for (const [gx, , gz] of walkPts) {
        const cc = Math.floor((gx - minX) / cell);
        const cr = Math.floor((gz - minZ) / cell);
        for (let dr = -rCells; dr <= rCells; dr++) {
            const rr = cr + dr;
            if (rr < 0 || rr >= rows) continue;
            for (let dc = -rCells; dc <= rCells; dc++) {
                const rc = cc + dc;
                if (rc < 0 || rc >= cols) continue;
                const wx = minX + (rc + 0.5) * cell;
                const wz = minZ + (rr + 0.5) * cell;
                if ((wx - gx) * (wx - gx) + (wz - gz) * (wz - gz) <= r2) {
                    inEnvelope[rr * cols + rc] = 1;
                }
            }
        }
    }

    // Fill enclosed holes inside the camera walk loop (e.g., center lawn strip not directly walked on).
    const ext = new Uint8Array(total);
    const fQueue = [];
    for (let c = 0; c < cols; c++) {
        for (const r of [0, rows - 1]) {
            const idx = r * cols + c;
            if (!inEnvelope[idx] && !ext[idx]) { ext[idx] = 1; fQueue.push(idx); }
        }
    }
    for (let r = 0; r < rows; r++) {
        for (const c of [0, cols - 1]) {
            const idx = r * cols + c;
            if (!inEnvelope[idx] && !ext[idx]) { ext[idx] = 1; fQueue.push(idx); }
        }
    }
    const fDirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    let fh = 0;
    while (fh < fQueue.length) {
        const cur = fQueue[fh++];
        const cr = Math.floor(cur / cols), cc = cur % cols;
        for (const [dc, dr] of fDirs) {
            const nc = cc + dc, nr = cr + dr;
            if (nc < 0 || nc >= cols || nr < 0 || nr >= rows) continue;
            const ni = nr * cols + nc;
            if (inEnvelope[ni] || ext[ni]) continue;
            ext[ni] = 1;
            fQueue.push(ni);
        }
    }
    // Any cell not reached from the exterior is inside the yard loop (leave house walls to obstacleHits pass).
    for (let i = 0; i < total; i++) {
        if (!ext[i]) inEnvelope[i] = 1;
    }

    // 2-pass morphological closing (dilate 2 cells, erode 2 cells) to smooth narrow un-sampled center-lawn strips.
    const dilate = (src, radius) => {
        const dst = new Uint8Array(total);
        for (let r = 0; r < rows; r++) {
            for (let c = 0; c < cols; c++) {
                let hit = 0;
                for (let dr = -radius; dr <= radius && !hit; dr++) {
                    const rr = r + dr;
                    if (rr < 0 || rr >= rows) continue;
                    for (let dc = -radius; dc <= radius; dc++) {
                        const cc = c + dc;
                        if (cc < 0 || cc >= cols) continue;
                        if (src[rr * cols + cc]) { hit = 1; break; }
                    }
                }
                dst[r * cols + c] = hit;
            }
        }
        return dst;
    };
    const erode = (src, radius) => {
        const dst = new Uint8Array(total);
        for (let r = 0; r < rows; r++) {
            for (let c = 0; c < cols; c++) {
                let keep = 1;
                for (let dr = -radius; dr <= radius && keep; dr++) {
                    const rr = r + dr;
                    if (rr < 0 || rr >= rows) { keep = 0; break; }
                    for (let dc = -radius; dc <= radius; dc++) {
                        const cc = c + dc;
                        if (cc < 0 || cc >= cols || !src[rr * cols + cc]) { keep = 0; break; }
                    }
                }
                dst[r * cols + c] = keep;
            }
        }
        return dst;
    };
    const closed = erode(dilate(inEnvelope, 2), 2);
    for (let i = 0; i < total; i++) if (closed[i]) inEnvelope[i] = 1;

    // 2. Sample triangle vertices & centroids from yard-collision.glb to estimate floor height per cell
    //    (we use the median of the lower-band hits near the expected walk elevation from nearby cameras).
    await MeshoptDecoder.ready;
    const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
    const doc = await io.read(colPath);
    await doc.transform(dequantize());

    // Build expected height map from nearest cameras so house roofs don't fool floor estimation.
    const camMinH = new Float32Array(total).fill(Infinity);
    const camMaxH = new Float32Array(total).fill(-Infinity);
    for (const [gx, gy, gz] of walkPts) {
        const cc = Math.floor((gx - minX) / cell);
        const cr = Math.floor((gz - minZ) / cell);
        for (let dr = -4; dr <= 4; dr++) {
            const rr = cr + dr;
            if (rr < 0 || rr >= rows) continue;
            for (let dc = -4; dc <= 4; dc++) {
                const rc = cc + dc;
                if (rc < 0 || rc >= cols) continue;
                const idx = rr * cols + rc;
                if (gy < camMinH[idx]) camMinH[idx] = gy;
                if (gy > camMaxH[idx]) camMaxH[idx] = gy;
            }
        }
    }

    // Gather floor-candidate heights per cell (from triangle centroids & vertices).
    const buckets = Array.from({ length: total }, () => []);
    const obstacleHits = new Uint16Array(total);
    for (const node of doc.getRoot().listNodes()) {
        const mat = node.getWorldMatrix();
        const mesh = node.getMesh();
        if (!mesh) continue;
        for (const prim of mesh.listPrimitives()) {
            const arr = prim.getAttribute('POSITION').getArray();
            const count = prim.getAttribute('POSITION').getCount();
            for (let i = 0; i < count; i++) {
                const lx = arr[i * 3], ly = arr[i * 3 + 1], lz = arr[i * 3 + 2];
                const x = mat[0] * lx + mat[4] * ly + mat[8] * lz + mat[12];
                const y = mat[1] * lx + mat[5] * ly + mat[9] * lz + mat[13];
                const z = mat[2] * lx + mat[6] * ly + mat[10] * lz + mat[14];
                const cc = Math.floor((x - minX) / cell);
                const cr = Math.floor((z - minZ) / cell);
                if (cc < 0 || cc >= cols || cr < 0 || cr >= rows) continue;
                const idx = cr * cols + cc;
                if (!inEnvelope[idx]) continue;
                // Camera eye is ~1.2..1.7m above ground; accept vertices below eye+0.1m as floor candidates.
                const refEye = Number.isFinite(camMaxH[idx]) ? camMaxH[idx] : 1.0;
                const refLow = Number.isFinite(camMinH[idx]) ? camMinH[idx] : -3.5;
                if (y <= refEye - 0.1 && y >= refLow - 2.4) {
                    buckets[idx].push(y);
                }
            }
        }
    }

    const ground = new Float32Array(total).fill(NaN);
    for (let i = 0; i < total; i++) {
        if (!inEnvelope[i]) continue;
        const b = buckets[i];
        if (b.length >= 2) {
            b.sort((a, b) => a - b);
            ground[i] = b[Math.floor(b.length * 0.25)];
        } else if (Number.isFinite(camMinH[i])) {
            ground[i] = camMinH[i] - 1.5;
        }
    }

    // Light 3x3 median fill to smooth single-cell holes.
    const smoothGround = new Float32Array(ground);
    for (let r = 1; r < rows - 1; r++) {
        for (let c = 1; c < cols - 1; c++) {
            const idx = r * cols + c;
            if (!inEnvelope[idx]) continue;
            const vals = [];
            for (let dr = -1; dr <= 1; dr++) {
                for (let dc = -1; dc <= 1; dc++) {
                    const v = ground[(r + dr) * cols + (c + dc)];
                    if (Number.isFinite(v)) vals.push(v);
                }
            }
            if (vals.length >= 3) {
                vals.sort((a, b) => a - b);
                smoothGround[idx] = vals[Math.floor(vals.length / 2)];
            }
        }
    }

    // Iterative neighbor-average fill (6 passes) for un-sampled center-yard lawn cells (z in [-22, -4], x in [-22, 6]).
    for (let pass = 0; pass < 6; pass++) {
        const next = new Float32Array(smoothGround);
        for (let r = 1; r < rows - 1; r++) {
            const wz = minZ + (r + 0.5) * cell;
            if (wz < -22.0 || wz > -4.0) continue;
            for (let c = 1; c < cols - 1; c++) {
                const wx = minX + (c + 0.5) * cell;
                if (wx < -22.0 || wx > 6.0) continue;
                const idx = r * cols + c;
                if (!inEnvelope[idx] || Number.isFinite(smoothGround[idx])) continue;
                let sum = 0, cnt = 0;
                for (let dr = -1; dr <= 1; dr++) {
                    for (let dc = -1; dc <= 1; dc++) {
                        if (dr === 0 && dc === 0) continue;
                        const v = smoothGround[(r + dr) * cols + (c + dc)];
                        if (Number.isFinite(v)) { sum += v; cnt++; }
                    }
                }
                if (cnt >= 2) next[idx] = sum / cnt;
            }
        }
        smoothGround.set(next);
    }

    // Second pass: count torso-height obstacle vertices (0.55..1.75m above floor) inside each cell.
    for (const node of doc.getRoot().listNodes()) {
        const mat = node.getWorldMatrix();
        const mesh = node.getMesh();
        if (!mesh) continue;
        for (const prim of mesh.listPrimitives()) {
            const arr = prim.getAttribute('POSITION').getArray();
            const count = prim.getAttribute('POSITION').getCount();
            for (let i = 0; i < count; i++) {
                const lx = arr[i * 3], ly = arr[i * 3 + 1], lz = arr[i * 3 + 2];
                const x = mat[0] * lx + mat[4] * ly + mat[8] * lz + mat[12];
                const y = mat[1] * lx + mat[5] * ly + mat[9] * lz + mat[13];
                const z = mat[2] * lx + mat[6] * ly + mat[10] * lz + mat[14];
                const cc = Math.floor((x - minX) / cell);
                const cr = Math.floor((z - minZ) / cell);
                if (cc < 0 || cc >= cols || cr < 0 || cr >= rows) continue;
                const idx = cr * cols + cc;
                const g = smoothGround[idx];
                if (!Number.isFinite(g)) continue;
                const h = y - g;
                if (h >= 0.55 && h <= 1.75) obstacleHits[idx]++;
            }
        }
    }

    // Blocked bitset: outside envelope, missing floor, or dense tree/wall trunk hits.
    const blocked = new Uint8Array(total);
    for (let i = 0; i < total; i++) {
        if (!inEnvelope[i] || !Number.isFinite(smoothGround[i]) || obstacleHits[i] >= 12) {
            blocked[i] = 1;
        }
    }

    // Open the narrow center-lawn strip where the original mesh scan had sparse ground coverage (x in [-16, 4], z in [-16, -6]),
    // while keeping solid tree trunks (obstacleHits >= 12) and the house blocked.
    for (let r = 0; r < rows; r++) {
        const wz = minZ + (r + 0.5) * cell;
        if (wz < -17.0 || wz > -5.5) continue;
        for (let c = 0; c < cols; c++) {
            const wx = minX + (c + 0.5) * cell;
            if (wx < -18.0 || wx > 4.0) continue;
            const idx = r * cols + c;
            if (inEnvelope[idx] && Number.isFinite(smoothGround[idx]) && obstacleHits[idx] < 12) {
                blocked[idx] = 0;
            }
        }
    }

    // Explicitly keep the narrow stair corridor walkable (matching stair ramp in game frame x in [-1.2, 0.8], z in [-4.5, 0.8]).
    const stairCells = [];
    for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
            const wx = minX + (c + 0.5) * cell;
            const wz = minZ + (r + 0.5) * cell;
            if (wx >= -1.0 && wx <= 0.6 && wz >= -4.5 && wz <= 0.6) {
                const idx = r * cols + c;
                blocked[idx] = 0;
                // Smooth linear stair ramp height from (z=0.0, y=0.0) to (z=-3.8, y=-2.85).
                const t = Math.max(0, Math.min(1, (-wz) / 3.8));
                smoothGround[idx] = -2.85 * t;
                stairCells.push(idx);
            }
        }
    }

    // BFS reachability from player spawn (respecting max_step_m between adjacent cells).
    const sp = frame.spawn_player;
    const sc = Math.max(0, Math.min(cols - 1, Math.floor((sp.x - minX) / cell)));
    const sr = Math.max(0, Math.min(rows - 1, Math.floor((sp.z - minZ) / cell)));
    const startIdx = sr * cols + sc;
    blocked[startIdx] = 0;
    if (!Number.isFinite(smoothGround[startIdx])) smoothGround[startIdx] = sp.y;

    const dist = new Int32Array(total).fill(-1);
    const queue = [startIdx];
    dist[startIdx] = 0;
    const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    let qh = 0;
    while (qh < queue.length) {
        const cur = queue[qh++];
        const cr = Math.floor(cur / cols), cc = cur % cols;
        const cg = smoothGround[cur];
        for (const [dc, dr] of dirs) {
            const nc = cc + dc, nr = cr + dr;
            if (nc < 0 || nc >= cols || nr < 0 || nr >= rows) continue;
            const ni = nr * cols + nc;
            if (dist[ni] >= 0 || blocked[ni]) continue;
            const ng = smoothGround[ni];
            if (!Number.isFinite(ng)) continue;
            if (Math.abs(ng - cg) > maxStep) continue;
            dist[ni] = dist[cur] + 1;
            queue.push(ni);
        }
    }

    // Mark unreachable cells as blocked so zombies and clamping stay inside the true connected arena.
    let reachableCount = 0;
    for (let i = 0; i < total; i++) {
        if (dist[i] >= 0) reachableCount++;
        else blocked[i] = 1;
    }

    // Pick 6 well-spread forest spawn points along the far forest treeline (z < -8, reachable, farthest from stairs).
    const candidates = [];
    for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
            const idx = r * cols + c;
            if (dist[idx] < 16) continue; // at least 8m walking distance from stair top
            const wx = minX + (c + 0.5) * cell;
            const wz = minZ + (r + 0.5) * cell;
            if (wz > -10.0 || wx > 4.0) continue; // focus strictly on backyard / forest treeline (-Z side, behind house)
            candidates.push({ wx, wz, y: smoothGround[idx], d: dist[idx] });
        }
    }
    candidates.sort((a, b) => b.d - a.d);

    const forestSpawns = [];
    for (const cand of candidates) {
        if (forestSpawns.length >= 6) break;
        if (forestSpawns.every(p => Math.hypot(p.x - cand.wx, p.z - cand.wz) >= 6.0)) {
            forestSpawns.push({ x: +cand.wx.toFixed(2), y: +cand.y.toFixed(2), z: +cand.wz.toFixed(2), distM: +(cand.d * cell).toFixed(1) });
        }
    }

    // Pick 8 well-spread main-yard waypoints for Demo AI kiting & pickup drops (z in [-16, -4], reachable).
    const yardCands = [];
    for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
            const idx = r * cols + c;
            if (dist[idx] < 10) continue;
            const wx = minX + (c + 0.5) * cell;
            const wz = minZ + (r + 0.5) * cell;
            if (wz > -4.5 || wz < -18.5) continue;
            // Prefer open ground away from blocked edges.
            const clearNeighbors = dirs.filter(([dc, dr]) => {
                const ni = (r + dr) * cols + (c + dc);
                return r + dr >= 0 && r + dr < rows && c + dc >= 0 && c + dc < cols && !blocked[ni];
            }).length;
            if (clearNeighbors === 4) {
                yardCands.push({ wx, wz, y: smoothGround[idx], d: dist[idx] });
            }
        }
    }
    const yardWaypoints = [];
    for (let i = 0; i < yardCands.length && yardWaypoints.length < 8; i++) {
        const cand = yardCands[Math.floor((i * yardCands.length) / 8)];
        if (cand && yardWaypoints.every(p => Math.hypot(p.x - cand.wx, p.z - cand.wz) >= 4.0)) {
            yardWaypoints.push({ x: +cand.wx.toFixed(2), y: +cand.y.toFixed(2), z: +cand.wz.toFixed(2) });
        }
    }
    for (const cand of yardCands) {
        if (yardWaypoints.length >= 8) break;
        if (yardWaypoints.every(p => Math.hypot(p.x - cand.wx, p.z - cand.wz) >= 3.5)) {
            yardWaypoints.push({ x: +cand.wx.toFixed(2), y: +cand.y.toFixed(2), z: +cand.wz.toFixed(2) });
        }
    }

    // Encode blocked bitset (LSB first, row-major) and ground int16 cm.
    const blockedBytes = Buffer.alloc(Math.ceil(total / 8));
    const groundCm = new Int16Array(total);
    for (let i = 0; i < total; i++) {
        if (blocked[i]) blockedBytes[i >> 3] |= 1 << (i & 7);
        const y = Number.isFinite(smoothGround[i]) ? smoothGround[i] : -2.85;
        groundCm[i] = Math.max(-32768, Math.min(32767, Math.round(y * 100)));
    }

    const nav = {
        version: 1,
        cell,
        origin: [minX, minZ],
        cols,
        rows,
        bounds: frame.nav.bounds,
        blocked: blockedBytes.toString('base64'),
        ground: Buffer.from(groundCm.buffer).toString('base64'),
        spawn: {
            player: {
                x: sp.x,
                y: +(smoothGround[startIdx] ?? sp.y).toFixed(2),
                z: sp.z,
                eyeHeight: sp.eyeHeight ?? 1.65,
                yawDeg: sp.yawDeg ?? 8.0,
                pitchDeg: sp.pitchDeg ?? -10.0,
            },
            forestSpawns,
            yardWaypoints,
        },
        stats: {
            totalCells: total,
            reachableCells: reachableCount,
            walkableFraction: +(reachableCount / total).toFixed(3),
            stairCells: stairCells.length,
            forestSpawnCount: forestSpawns.length,
            yardWaypointCount: yardWaypoints.length,
        },
    };

    const navPath = path.join(outDir, 'yard-nav.json');
    fs.writeFileSync(navPath, JSON.stringify(nav));
    console.log(`[build-yard] Wrote ${navPath} (${(fs.statSync(navPath).size / 1024).toFixed(1)} KB)`);
    console.log(`[build-yard] Nav stats:`, nav.stats);
    console.log(`[build-yard] Forest spawns:`, forestSpawns);
    if (forestSpawns.length === 0) {
        console.warn('[build-yard] WARNING: 0 forest spawns reached stair top! Check stair corridor & max_step_m.');
    }
}

if (step === 'all' || step === 'splat') await buildSplats();
if (step === 'all' || step === 'mesh') buildMesh();
if (step === 'all' || step === 'nav') await buildNav();
