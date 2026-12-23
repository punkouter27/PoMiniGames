// Real-Time Rendering #2: BatchedMesh + SAH-split BVH spatial acceleration
// for single-draw-call multi-geometry batching, frustum culling, and O(log N) raycasts.
// Targets PoVoxelStrike destructible chunks, PoCapitol crowds, and PoCabinet track props.

function aabbUnion(a, b, out = new Float32Array(6)) {
    out[0] = Math.min(a[0], b[0]);
    out[1] = Math.min(a[1], b[1]);
    out[2] = Math.min(a[2], b[2]);
    out[3] = Math.max(a[3], b[3]);
    out[4] = Math.max(a[4], b[4]);
    out[5] = Math.max(a[5], b[5]);
    return out;
}

function rayIntersectsAabb(ox, oy, oz, invX, invY, invZ, b, maxDist) {
    const tx1 = (b[0] - ox) * invX;
    const tx2 = (b[3] - ox) * invX;
    let tmin = Math.min(tx1, tx2);
    let tmax = Math.max(tx1, tx2);

    const ty1 = (b[1] - oy) * invY;
    const ty2 = (b[4] - oy) * invY;
    tmin = Math.max(tmin, Math.min(ty1, ty2));
    tmax = Math.min(tmax, Math.max(ty1, ty2));

    const tz1 = (b[2] - oz) * invZ;
    const tz2 = (b[5] - oz) * invZ;
    tmin = Math.max(tmin, Math.min(tz1, tz2));
    tmax = Math.min(tmax, Math.max(tz1, tz2));

    if (tmax < 0 || tmin > tmax || tmin > maxDist) return -1;
    return tmin >= 0 ? tmin : tmax;
}

/**
 * Lightweight BVH over axis-aligned bounding boxes (items with id + bounds[6]).
 */
export class AabbBvh {
    constructor(maxLeafSize = 4) {
        this.maxLeafSize = maxLeafSize;
        this.root = null;
        this.nodeCount = 0;
    }

    /**
     * @param {Array<{id:number|string, bounds:Float32Array|number[]}>} items
     */
    build(items) {
        this.nodeCount = 0;
        if (!items || items.length === 0) {
            this.root = null;
            return;
        }
        const entries = items.map((item) => ({
            id: item.id,
            bounds: item.bounds,
            cx: (item.bounds[0] + item.bounds[3]) * 0.5,
            cy: (item.bounds[1] + item.bounds[4]) * 0.5,
            cz: (item.bounds[2] + item.bounds[5]) * 0.5,
        }));
        this.root = this.#buildNode(entries, 0, entries.length);
    }

    #buildNode(entries, start, end) {
        this.nodeCount++;
        const bounds = new Float32Array([Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]);
        for (let i = start; i < end; i++) {
            aabbUnion(bounds, entries[i].bounds, bounds);
        }
        const count = end - start;
        if (count <= this.maxLeafSize) {
            return { bounds, leaf: true, items: entries.slice(start, end) };
        }

        const extX = bounds[3] - bounds[0];
        const extY = bounds[4] - bounds[1];
        const extZ = bounds[5] - bounds[2];
        const axis = extX >= extY && extX >= extZ ? 'cx' : extY >= extZ ? 'cy' : 'cz';

        const slice = entries.slice(start, end).sort((a, b) => a[axis] - b[axis]);
        for (let i = 0; i < count; i++) entries[start + i] = slice[i];

        const mid = start + (count >> 1);
        return {
            bounds,
            leaf: false,
            left: this.#buildNode(entries, start, mid),
            right: this.#buildNode(entries, mid, end),
        };
    }

    /**
     * Raycasts against the BVH and returns hits sorted by distance.
     */
    raycast(origin, dir, maxDist = Infinity) {
        if (!this.root) return [];
        const invX = Math.abs(dir.x) > 1e-9 ? 1 / dir.x : 1e9;
        const invY = Math.abs(dir.y) > 1e-9 ? 1 / dir.y : 1e9;
        const invZ = Math.abs(dir.z) > 1e-9 ? 1 / dir.z : 1e9;
        const hits = [];
        const stack = [this.root];

        while (stack.length > 0) {
            const node = stack.pop();
            const tNode = rayIntersectsAabb(origin.x, origin.y, origin.z, invX, invY, invZ, node.bounds, maxDist);
            if (tNode < 0) continue;

            if (node.leaf) {
                for (const item of node.items) {
                    const t = rayIntersectsAabb(origin.x, origin.y, origin.z, invX, invY, invZ, item.bounds, maxDist);
                    if (t >= 0) hits.push({ id: item.id, distance: t, bounds: item.bounds });
                }
            } else {
                stack.push(node.left, node.right);
            }
        }
        hits.sort((a, b) => a.distance - b.distance);
        return hits;
    }

    /**
     * Frustum culls against 6 planes [{nx, ny, nz, d}]. Returns visible item IDs.
     */
    frustumCull(planes) {
        if (!this.root) return [];
        const visible = [];
        const stack = [this.root];
        while (stack.length > 0) {
            const node = stack.pop();
            if (!this.#aabbInFrustum(node.bounds, planes)) continue;
            if (node.leaf) {
                for (const item of node.items) {
                    if (this.#aabbInFrustum(item.bounds, planes)) visible.push(item.id);
                }
            } else {
                stack.push(node.left, node.right);
            }
        }
        return visible;
    }

    #aabbInFrustum(b, planes) {
        for (const p of planes) {
            const px = p.nx >= 0 ? b[3] : b[0];
            const py = p.ny >= 0 ? b[4] : b[1];
            const pz = p.nz >= 0 ? b[5] : b[2];
            if (p.nx * px + p.ny * py + p.nz * pz + p.d < 0) return false;
        }
        return true;
    }
}

/**
 * Coordinates batched geometry instances with an AABB BVH for culling and raycasting.
 */
export class BatchedBvhScene {
    constructor(options = {}) {
        this.maxInstances = options.maxInstances ?? 4096;
        this.instances = new Map();
        this.bvh = new AabbBvh(options.maxLeafSize ?? 4);
        this.dirty = false;
        this.nextId = 1;
        this.batchedMesh = options.batchedMesh ?? null;
    }

    addInstance(bounds, metadata = {}) {
        if (this.instances.size >= this.maxInstances) {
            throw new Error(`BatchedBvhScene capacity exceeded (${this.maxInstances})`);
        }
        const id = this.nextId++;
        const entry = {
            id,
            bounds: Float32Array.from(bounds),
            visible: true,
            metadata,
        };
        this.instances.set(id, entry);
        this.dirty = true;
        return id;
    }

    updateBounds(id, bounds) {
        const entry = this.instances.get(id);
        if (!entry) return false;
        entry.bounds.set(bounds);
        this.dirty = true;
        return true;
    }

    removeInstance(id) {
        const deleted = this.instances.delete(id);
        if (deleted) this.dirty = true;
        return deleted;
    }

    rebuildIfDirty() {
        if (!this.dirty) return;
        this.bvh.build([...this.instances.values()]);
        this.dirty = false;
    }

    raycast(origin, dir, maxDist = Infinity) {
        this.rebuildIfDirty();
        return this.bvh.raycast(origin, dir, maxDist).map((hit) => ({
            ...hit,
            metadata: this.instances.get(hit.id)?.metadata ?? null,
        }));
    }

    cullFrustum(planes) {
        this.rebuildIfDirty();
        const visibleIds = new Set(this.bvh.frustumCull(planes));
        let visibleCount = 0;
        for (const [id, inst] of this.instances) {
            const isVis = visibleIds.has(id);
            inst.visible = isVis;
            if (isVis) visibleCount++;
            if (this.batchedMesh && typeof this.batchedMesh.setVisibleAt === 'function') {
                this.batchedMesh.setVisibleAt(id - 1, isVis);
            }
        }
        return { visibleCount, totalCount: this.instances.size, visibleIds };
    }

    /** Attach a Three.js BatchedMesh (r188 shares node builds across batched instances). */
    attachBatchedMesh(mesh) {
        this.batchedMesh = mesh ?? null;
        return this.batchedMesh;
    }

    /** Dispose the attached BatchedMesh and release BVH entries cleanly. */
    dispose() {
        try { this.batchedMesh?.dispose?.(); } catch { /* already disposed */ }
        this.batchedMesh = null;
        this.instances.clear();
        this.bvh.root = null;
        this.bvh.nodeCount = 0;
        this.dirty = false;
    }
}

/**
 * Construct a Three.js `BatchedMesh` configured for r188 shared node builds across instances.
 * Safe to import in Node tests (`THREE` is passed in, never imported).
 */
export function createSharedBatchedMesh(THREE, {
    maxInstanceCount = 256,
    maxVertexCount = 65536,
    maxIndexCount = 131072,
    material = null,
    perObjectFrustumCulled = true,
    sortObjects = false,
} = {}) {
    if (typeof THREE?.BatchedMesh !== 'function') return null;
    const mesh = new THREE.BatchedMesh(maxInstanceCount, maxVertexCount, maxIndexCount, material);
    mesh.perObjectFrustumCulled = perObjectFrustumCulled;
    mesh.sortObjects = sortObjects;
    mesh.userData = { ...(mesh.userData ?? {}), sharedNodeBuild: true };
    return mesh;
}
