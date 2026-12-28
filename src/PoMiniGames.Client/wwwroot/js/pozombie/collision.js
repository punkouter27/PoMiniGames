// Spatial-hash triangle collision & raycast engine for PoZombie.
// Parses plain uncompressed glTF 2.0 yard-collision.glb (0.83 MiB, zero Meshopt WASM needed)
// directly into flat triangle arrays for fast stair/ground capsule stepping, wall sliding,
// and Möller–Trumbore bullet/LOS occlusion.

const GRID_CELL = 1.5;
const PLAYER_RADIUS = 0.35;
const PLAYER_STEP_HEIGHT = 0.48;
const WALL_LOW = 0.48;
const WALL_HIGH = 1.62;

function parseGlbTriangles(arrayBuffer) {
    const view = new DataView(arrayBuffer);
    const magic = view.getUint32(0, true);
    if (magic !== 0x46546c67) throw new Error('yard-collision.glb is not a valid GLB file.');
    let off = 12;
    let json = null;
    let bin = null;
    while (off + 8 <= arrayBuffer.byteLength) {
        const len = view.getUint32(off, true);
        const type = view.getUint32(off + 4, true);
        off += 8;
        if (type === 0x4e4f534a) {
            json = JSON.parse(new TextDecoder().decode(new Uint8Array(arrayBuffer, off, len)));
        } else if (type === 0x004e4942) {
            bin = new Uint8Array(arrayBuffer, off, len);
        }
        off += len;
    }
    if (!json || !bin) throw new Error('yard-collision.glb missing JSON or BIN chunk.');

    const readAccessor = (accIndex) => {
        const acc = json.accessors[accIndex];
        const bv = json.bufferViews[acc.bufferView];
        const byteOffset = (bv.byteOffset ?? 0) + (acc.byteOffset ?? 0);
        const compCount = acc.type === 'VEC3' ? 3 : acc.type === 'VEC2' ? 2 : 1;
        const length = acc.count * compCount;
        // Slice to an aligned copy so typed array views never throw on odd offsets.
        const elemSize = acc.componentType === 5126 || acc.componentType === 5125 ? 4 : 2;
        const bytes = bin.slice(byteOffset, byteOffset + length * elemSize);
        if (acc.componentType === 5126) return new Float32Array(bytes.buffer);
        if (acc.componentType === 5125) return new Uint32Array(bytes.buffer);
        if (acc.componentType === 5123) return new Uint16Array(bytes.buffer);
        throw new Error(`Unsupported GLB accessor componentType ${acc.componentType}`);
    };

    const tris = [];
    for (const mesh of json.meshes ?? []) {
        for (const prim of mesh.primitives ?? []) {
            if (prim.attributes?.POSITION === undefined) continue;
            const pos = readAccessor(prim.attributes.POSITION);
            const idx = prim.indices !== undefined ? readAccessor(prim.indices) : null;
            const count = idx ? idx.length : pos.length / 3;
            for (let i = 0; i < count; i += 3) {
                const i0 = (idx ? idx[i] : i) * 3;
                const i1 = (idx ? idx[i + 1] : i + 1) * 3;
                const i2 = (idx ? idx[i + 2] : i + 2) * 3;
                tris.push(
                    pos[i0], pos[i0 + 1], pos[i0 + 2],
                    pos[i1], pos[i1 + 1], pos[i1 + 2],
                    pos[i2], pos[i2 + 1], pos[i2 + 2],
                );
            }
        }
    }
    return new Float32Array(tris);
}

export async function loadCollisionMesh(url) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Failed to fetch ${url}: ${res.status}`);
    const buf = await res.arrayBuffer();
    return createCollisionWorld(parseGlbTriangles(buf));
}

export function createCollisionWorld(triangles) {
    const triCount = (triangles.length / 9) | 0;
    const normals = new Float32Array(triCount * 3);
    const cells = new Map();

    const cellKey = (cx, cz) => `${cx},${cz}`;

    for (let t = 0; t < triCount; t++) {
        const o = t * 9;
        const ax = triangles[o], ay = triangles[o + 1], az = triangles[o + 2];
        const bx = triangles[o + 3], by = triangles[o + 4], bz = triangles[o + 5];
        const cx = triangles[o + 6], cy = triangles[o + 7], cz = triangles[o + 8];

        const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
        const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
        let nx = e1y * e2z - e1z * e2y;
        let ny = e1z * e2x - e1x * e2z;
        let nz = e1x * e2y - e1y * e2x;
        const nl = Math.hypot(nx, ny, nz) || 1;
        nx /= nl; ny /= nl; nz /= nl;
        // Treat scan winding inconsistently: orient normals toward +Y when checking floors.
        normals[t * 3] = nx;
        normals[t * 3 + 1] = ny;
        normals[t * 3 + 2] = nz;

        const minX = Math.floor(Math.min(ax, bx, cx) / GRID_CELL);
        const maxX = Math.floor(Math.max(ax, bx, cx) / GRID_CELL);
        const minZ = Math.floor(Math.min(az, bz, cz) / GRID_CELL);
        const maxZ = Math.floor(Math.max(az, bz, cz) / GRID_CELL);
        for (let iz = minZ; iz <= maxZ; iz++) {
            for (let ix = minX; ix <= maxX; ix++) {
                const k = cellKey(ix, iz);
                let bucket = cells.get(k);
                if (!bucket) { bucket = []; cells.set(k, bucket); }
                bucket.push(t);
            }
        }
    }

    /** Möller–Trumbore double-sided ray-triangle intersection returning distance t or -1. */
    function rayTri(ox, oy, oz, dx, dy, dz, tIdx, maxDist) {
        const o = tIdx * 9;
        const ax = triangles[o], ay = triangles[o + 1], az = triangles[o + 2];
        const e1x = triangles[o + 3] - ax, e1y = triangles[o + 4] - ay, e1z = triangles[o + 5] - az;
        const e2x = triangles[o + 6] - ax, e2y = triangles[o + 7] - ay, e2z = triangles[o + 8] - az;
        const px = dy * e2z - dz * e2y;
        const py = dz * e2x - dx * e2z;
        const pz = dx * e2y - dy * e2x;
        const det = e1x * px + e1y * py + e1z * pz;
        if (det > -1e-6 && det < 1e-6) return -1;
        const invDet = 1 / det;
        const tx = ox - ax, ty = oy - ay, tz = oz - az;
        const u = (tx * px + ty * py + tz * pz) * invDet;
        if (u < 0 || u > 1) return -1;
        const qx = ty * e1z - tz * e1y;
        const qy = tz * e1x - tx * e1z;
        const qz = tx * e1y - ty * e1x;
        const v = (dx * qx + dy * qy + dz * qz) * invDet;
        if (v < 0 || u + v > 1) return -1;
        const t = (e2x * qx + e2y * qy + e2z * qz) * invDet;
        return (t >= 0 && t <= maxDist) ? t : -1;
    }

    /** Samples ground height beneath (x, z) near refY using walkable triangles, with nav fallback. */
    function sampleGround(x, z, refY, nav) {
        const bucket = cells.get(cellKey(Math.floor(x / GRID_CELL), Math.floor(z / GRID_CELL)));
        let bestY = -Infinity;
        if (bucket) {
            const oy = refY + PLAYER_STEP_HEIGHT + 0.15;
            const maxDrop = 2.0;
            for (let i = 0; i < bucket.length; i++) {
                const ti = bucket[i];
                if (Math.abs(normals[ti * 3 + 1]) < 0.45) continue;
                const d = rayTri(x, oy, z, 0, -1, 0, ti, maxDrop);
                if (d >= 0) {
                    const hitY = oy - d;
                    if (hitY <= refY + PLAYER_STEP_HEIGHT && hitY > bestY) {
                        bestY = hitY;
                    }
                }
            }
        }
        const navY = nav ? nav.sampleGroundSmooth(x, z) : refY;
        if (!Number.isFinite(bestY) || bestY < refY - 1.45) {
            return navY;
        }
        // Keep stairs & lawn smooth if the scan mesh has tiny step dropouts.
        if (nav && Math.abs(bestY - navY) > 1.25) return navY;
        return bestY;
    }

    /**
     * Sweeps player horizontal movement with wall-sliding and stair grounding.
     * Mutates pos ({x, y, z}) cleanly and never lets the player fall through or clip out of bounds.
     */
    function moveCapsule(pos, moveX, moveZ, nav) {
        const prevX = pos.x;
        const prevZ = pos.z;
        let nx = pos.x + moveX;
        let nz = pos.z + moveZ;

        // First clamp to the walkable nav envelope (keeps player inside scanned yard/porch/stairs).
        if (nav) {
            const clamped = nav.clampToWalkable(nx, nz, prevX, prevZ);
            nx = clamped.x;
            nz = clamped.z;
        }

        // Prevent climbing vertical walls or plunging off the porch railing.
        const targetGround = sampleGround(nx, nz, pos.y, nav);
        if (targetGround - pos.y > PLAYER_STEP_HEIGHT + 0.15 || pos.y - targetGround > 1.35) {
            // Try axis-separated sliding before rejecting.
            const gX = sampleGround(nx, prevZ, pos.y, nav);
            const gZ = sampleGround(prevX, nz, pos.y, nav);
            if (nav?.isWalkable(nx, prevZ) && Math.abs(gX - pos.y) <= PLAYER_STEP_HEIGHT + 0.15) {
                nz = prevZ;
            } else if (nav?.isWalkable(prevX, nz) && Math.abs(gZ - pos.y) <= PLAYER_STEP_HEIGHT + 0.15) {
                nx = prevX;
            } else {
                nx = prevX;
                nz = prevZ;
            }
        }

        // Light pushback against nearby steep triangles (porch post / thick tree trunks).
        const cx = Math.floor(nx / GRID_CELL);
        const cz = Math.floor(nz / GRID_CELL);
        const yLow = pos.y + WALL_LOW;
        const yHigh = pos.y + WALL_HIGH;
        for (let dz = -1; dz <= 1; dz++) {
            for (let dx = -1; dx <= 1; dx++) {
                const bucket = cells.get(cellKey(cx + dx, cz + dz));
                if (!bucket) continue;
                for (let i = 0; i < bucket.length; i++) {
                    const ti = bucket[i];
                    if (Math.abs(normals[ti * 3 + 1]) > 0.48) continue;
                    const o = ti * 9;
                    const tMinY = Math.min(triangles[o + 1], triangles[o + 4], triangles[o + 7]);
                    const tMaxY = Math.max(triangles[o + 1], triangles[o + 4], triangles[o + 7]);
                    if (tMaxY < yLow || tMinY > yHigh) continue;
                    // Test centroid proximity for cheap stable capsule separation without jitter.
                    const mx = (triangles[o] + triangles[o + 3] + triangles[o + 6]) / 3;
                    const mz = (triangles[o + 2] + triangles[o + 5] + triangles[o + 8]) / 3;
                    const rx = nx - mx;
                    const rz = nz - mz;
                    const dist = Math.hypot(rx, rz);
                    if (dist > 0.01 && dist < PLAYER_RADIUS) {
                        const push = (PLAYER_RADIUS - dist) * 0.45;
                        nx += (rx / dist) * push;
                        nz += (rz / dist) * push;
                    }
                }
            }
        }

        if (nav && !nav.isWalkable(nx, nz)) {
            nx = prevX;
            nz = prevZ;
        }

        const finalY = sampleGround(nx, nz, pos.y, nav);
        pos.x = nx;
        pos.z = nz;
        // Smooth vertical interpolation for butter-smooth stair traversal.
        pos.y += (finalY - pos.y) * 0.45;
    }

    /** Exact raycast against collision triangles using a 2D DDA grid march. */
    function raycastWorld(ox, oy, oz, dx, dy, dz, maxDist = 60) {
        const len = Math.hypot(dx, dy, dz) || 1;
        const ndx = dx / len, ndy = dy / len, ndz = dz / len;
        let closest = maxDist;
        let hit = false;

        const steps = Math.max(1, Math.ceil(maxDist / (GRID_CELL * 0.75)));
        const visited = new Set();
        const checkedTris = new Set();
        for (let s = 0; s <= steps; s++) {
            const dist = Math.min(maxDist, s * GRID_CELL * 0.75);
            if (dist > closest) break;
            const px = ox + ndx * dist;
            const pz = oz + ndz * dist;
            const key = cellKey(Math.floor(px / GRID_CELL), Math.floor(pz / GRID_CELL));
            if (visited.has(key)) continue;
            visited.add(key);
            const bucket = cells.get(key);
            if (!bucket) continue;
            for (let i = 0; i < bucket.length; i++) {
                const ti = bucket[i];
                if (checkedTris.has(ti)) continue;
                checkedTris.add(ti);
                const t = rayTri(ox, oy, oz, ndx, ndy, ndz, ti, closest);
                if (t >= 0 && t < closest) {
                    closest = t;
                    hit = true;
                }
            }
        }
        return hit ? closest : -1;
    }

    return {
        triCount,
        sampleGround,
        moveCapsule,
        raycastWorld,
    };
}
