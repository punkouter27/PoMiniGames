// GPU/Compute Simulation #7: Bitmask greedy-meshing & structural-integrity
// connected-component collapse engine for destructible voxel structures.
// Targets PoVoxelStrike destructible chunks and PoCapitol cover destruction.

/**
 * Greedy-meshes a 3D voxel chunk (Uint8Array of size sx * sy * sz, 0 = air)
 * into merged quads with dramatically reduced vertex/triangle count, and computes
 * floating disconnected components for structural collapse.
 */
export class VoxelGreedyMesher {
    constructor(sx = 16, sy = 16, sz = 16) {
        this.sx = sx;
        this.sy = sy;
        this.sz = sz;
        this.voxels = new Uint8Array(sx * sy * sz);
    }

    index(x, y, z) {
        return x + this.sx * (z + this.sz * y);
    }

    get(x, y, z) {
        if (x < 0 || y < 0 || z < 0 || x >= this.sx || y >= this.sy || z >= this.sz) return 0;
        return this.voxels[this.index(x, y, z)];
    }

    set(x, y, z, materialId) {
        if (x < 0 || y < 0 || z < 0 || x >= this.sx || y >= this.sy || z >= this.sz) return;
        this.voxels[this.index(x, y, z)] = materialId;
    }

    /**
     * Carves a spherical explosion crater and returns the number of destroyed voxels.
     */
    carveSphere(cx, cy, cz, radius) {
        const r2 = radius * radius;
        const minX = Math.max(0, Math.floor(cx - radius));
        const maxX = Math.min(this.sx - 1, Math.ceil(cx + radius));
        const minY = Math.max(0, Math.floor(cy - radius));
        const maxY = Math.min(this.sy - 1, Math.ceil(cy + radius));
        const minZ = Math.max(0, Math.floor(cz - radius));
        const maxZ = Math.min(this.sz - 1, Math.ceil(cz + radius));
        let destroyed = 0;
        for (let y = minY; y <= maxY; y++) {
            for (let z = minZ; z <= maxZ; z++) {
                for (let x = minX; x <= maxX; x++) {
                    const dx = x - cx; const dy = y - cy; const dz = z - cz;
                    if (dx * dx + dy * dy + dz * dz <= r2) {
                        const idx = this.index(x, y, z);
                        if (this.voxels[idx] !== 0) {
                            this.voxels[idx] = 0;
                            destroyed++;
                        }
                    }
                }
            }
        }
        return destroyed;
    }

    /**
     * Greedy-meshes all 6 face directions, merging adjacent coplanar faces of identical material.
     */
    buildMesh() {
        const dims = [this.sx, this.sy, this.sz];
        const positions = [];
        const normals = [];
        const materials = [];
        const indices = [];
        let quadCount = 0;

        for (let d = 0; d < 3; d++) {
            const u = (d + 1) % 3;
            const v = (d + 2) % 3;
            const x = [0, 0, 0];
            const q = [0, 0, 0];
            q[d] = 1;
            const mask = new Int16Array(dims[u] * dims[v]);

            for (x[d] = -1; x[d] < dims[d];) {
                let n = 0;
                for (x[v] = 0; x[v] < dims[v]; x[v]++) {
                    for (x[u] = 0; x[u] < dims[u]; x[u]++) {
                        const a = x[d] >= 0 ? this.get(x[0], x[1], x[2]) : 0;
                        const b = x[d] < dims[d] - 1 ? this.get(x[0] + q[0], x[1] + q[1], x[2] + q[2]) : 0;
                        if ((a !== 0) === (b !== 0)) {
                            mask[n++] = 0;
                        } else if (a !== 0) {
                            mask[n++] = a;
                        } else {
                            mask[n++] = -b;
                        }
                    }
                }
                x[d]++;

                n = 0;
                for (let j = 0; j < dims[v]; j++) {
                    for (let i = 0; i < dims[u];) {
                        const c = mask[n];
                        if (c !== 0) {
                            let w = 1;
                            while (i + w < dims[u] && mask[n + w] === c) w++;
                            let h = 1;
                            let done = false;
                            while (j + h < dims[v]) {
                                for (let k = 0; k < w; k++) {
                                    if (mask[n + k + h * dims[u]] !== c) {
                                        done = true;
                                        break;
                                    }
                                }
                                if (done) break;
                                h++;
                            }

                            x[u] = i;
                            x[v] = j;
                            const du = [0, 0, 0]; du[u] = w;
                            const dv = [0, 0, 0]; dv[v] = h;
                            const sign = c > 0 ? 1 : -1;
                            const matId = Math.abs(c);
                            const vBase = quadCount * 4;

                            const p0 = [x[0], x[1], x[2]];
                            const p1 = [x[0] + du[0], x[1] + du[1], x[2] + du[2]];
                            const p2 = [x[0] + du[0] + dv[0], x[1] + du[1] + dv[1], x[2] + du[2] + dv[2]];
                            const p3 = [x[0] + dv[0], x[1] + dv[1], x[2] + dv[2]];

                            positions.push(...p0, ...p1, ...p2, ...p3);
                            for (let k = 0; k < 4; k++) {
                                normals.push(q[0] * sign, q[1] * sign, q[2] * sign);
                                materials.push(matId);
                            }
                            if (sign > 0) {
                                indices.push(vBase, vBase + 1, vBase + 2, vBase, vBase + 2, vBase + 3);
                            } else {
                                indices.push(vBase, vBase + 2, vBase + 1, vBase, vBase + 3, vBase + 2);
                            }
                            quadCount++;

                            for (let l = 0; l < h; l++) {
                                for (let k = 0; k < w; k++) {
                                    mask[n + k + l * dims[u]] = 0;
                                }
                            }
                            i += w;
                            n += w;
                        } else {
                            i++;
                            n++;
                        }
                    }
                }
            }
        }

        return {
            positions: new Float32Array(positions),
            normals: new Float32Array(normals),
            materials: new Uint8Array(materials),
            indices: new Uint32Array(indices),
            quadCount,
        };
    }

    /**
     * Flood-fills from grounded voxels (y === 0) and returns any unsupported
     * disconnected islands that should detach and collapse as rigid debris.
     */
    findUnsupportedIslands() {
        const total = this.voxels.length;
        const grounded = new Uint8Array(total);
        const queue = [];

        // Seed all solid voxels on y = 0
        for (let z = 0; z < this.sz; z++) {
            for (let x = 0; x < this.sx; x++) {
                const idx = this.index(x, 0, z);
                if (this.voxels[idx] !== 0) {
                    grounded[idx] = 1;
                    queue.push(x, 0, z);
                }
            }
        }

        const dirs = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
        let head = 0;
        while (head < queue.length) {
            const x = queue[head++];
            const y = queue[head++];
            const z = queue[head++];
            for (const [dx, dy, dz] of dirs) {
                const nx = x + dx; const ny = y + dy; const nz = z + dz;
                if (nx < 0 || ny < 0 || nz < 0 || nx >= this.sx || ny >= this.sy || nz >= this.sz) continue;
                const nIdx = this.index(nx, ny, nz);
                if (this.voxels[nIdx] !== 0 && grounded[nIdx] === 0) {
                    grounded[nIdx] = 1;
                    queue.push(nx, ny, nz);
                }
            }
        }

        // Collect disconnected components among non-grounded solid voxels
        const visited = new Uint8Array(total);
        const islands = [];
        for (let y = 1; y < this.sy; y++) {
            for (let z = 0; z < this.sz; z++) {
                for (let x = 0; x < this.sx; x++) {
                    const idx = this.index(x, y, z);
                    if (this.voxels[idx] === 0 || grounded[idx] === 1 || visited[idx] === 1) continue;
                    const island = [];
                    const bfs = [x, y, z];
                    visited[idx] = 1;
                    let bHead = 0;
                    while (bHead < bfs.length) {
                        const cx = bfs[bHead++]; const cy = bfs[bHead++]; const cz = bfs[bHead++];
                        const cIdx = this.index(cx, cy, cz);
                        island.push({ x: cx, y: cy, z: cz, material: this.voxels[cIdx] });
                        for (const [dx, dy, dz] of dirs) {
                            const nx = cx + dx; const ny = cy + dy; const nz = cz + dz;
                            if (nx < 0 || ny < 0 || nz < 0 || nx >= this.sx || ny >= this.sy || nz >= this.sz) continue;
                            const nIdx = this.index(nx, ny, nz);
                            if (this.voxels[nIdx] !== 0 && grounded[nIdx] === 0 && visited[nIdx] === 0) {
                                visited[nIdx] = 1;
                                bfs.push(nx, ny, nz);
                            }
                        }
                    }
                    islands.push(island);
                }
            }
        }
        return islands;
    }
}
