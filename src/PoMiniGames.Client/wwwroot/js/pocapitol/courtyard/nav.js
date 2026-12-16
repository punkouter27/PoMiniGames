// pocapitol/courtyard/nav.js — the Courtyard map's walkable grid, read from models/pocapitol/courtyard/courtyard-nav.json.
//
// Game space (the scan's own frame): metres, y up, the floor at y = 0 by the entrance, the player
// spawns at the origin and +z runs out across the courtyard toward the far lawn. The grid is
// `cell` metres square; row = z index, col = x index. `blocked` is bit-packed row-major, least
// significant bit first (1 = blocked), `ground` the walking surface in centimetres (int16 LE).
// Pure arithmetic, no DOM: the Node tests build grids with syntheticNav() and run the sim on them.

const decode = text => {
    const bin = atob(text), out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
};
const encode = bytes => {
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin);
};

/** The grid and what the sim asks of it. Throws on a file this build cannot read. */
export function createNav(json) {
    if (!json || (json.version !== undefined && json.version !== 1)) throw new Error('courtyard nav: unsupported version');
    const { cell, cols, rows } = json;
    const [ox, oz] = json.origin ?? [];
    if (!(cell > 0) || !(cols > 0) || !(rows > 0) || !Number.isFinite(ox) || !Number.isFinite(oz)) throw new Error('courtyard nav: bad grid');
    const bits = decode(json.blocked), total = cols * rows;
    if (bits.length < Math.ceil(total / 8)) throw new Error('courtyard nav: blocked mask is short');
    const open = new Uint8Array(total);
    for (let i = 0; i < total; i++) open[i] = (bits[i >> 3] >> (i & 7)) & 1 ? 0 : 1;
    const raw = decode(json.ground ?? ''), ground = new Float32Array(total);
    if (raw.length >= total * 2) {
        const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
        for (let i = 0; i < total; i++) ground[i] = view.getInt16(i * 2, true) / 100;
    }
    const bounds = json.bounds ?? [ox, oz, ox + cols * cell, oz + rows * cell];

    const index = (x, z) => {
        const c = Math.floor((x - ox) / cell), r = Math.floor((z - oz) / cell);
        return c < 0 || r < 0 || c >= cols || r >= rows ? -1 : r * cols + c;
    };
    const walkable = (x, z) => {
        const i = index(x, z);
        return i >= 0 && open[i] === 1;
    };
    /** Walking surface height at (x, z): bilinear over the open cells round it, so a kerb is a ramp, not a cliff. */
    const height = (x, z) => {
        const fx = (x - ox) / cell - 0.5, fz = (z - oz) / cell - 0.5;
        const c0 = Math.floor(fx), r0 = Math.floor(fz), tx = fx - c0, tz = fz - r0;
        let sum = 0, weight = 0;
        for (let dr = 0; dr <= 1; dr++) for (let dc = 0; dc <= 1; dc++) {
            const c = c0 + dc, r = r0 + dr;
            if (c < 0 || r < 0 || c >= cols || r >= rows || !open[r * cols + c]) continue;
            const w = (dc ? tx : 1 - tx) * (dr ? tz : 1 - tz);
            sum += ground[r * cols + c] * w; weight += w;
        }
        if (weight > 1e-6) return sum / weight;
        const i = index(x, z);
        return i >= 0 ? ground[i] : 0;
    };
    const slope = (x, z) => {
        const here = height(x, z), probe = 0.25;
        let worst = 0;
        for (const [dx, dz] of [[probe, 0], [-probe, 0], [0, probe], [0, -probe]]) {
            const rise = Math.abs(height(x + dx, z + dz) - here) / probe;
            if (rise > worst) worst = rise;
        }
        return worst;
    };
    const clear = (x, z, tx, tz) => {
        const steps = Math.ceil(Math.hypot(tx - x, tz - z) / 0.25);
        for (let i = 1; i < steps; i++) if (!walkable(x + (tx - x) * i / steps, z + (tz - z) * i / steps)) return false;
        return true;
    };
    /** Steps to the nearest source over open cells (4-neighbour), -1 where none can be reached. */
    const field = (sources, out = new Int16Array(total)) => {
        out.fill(-1);
        const queue = new Int32Array(total);
        let head = 0, tail = 0;
        for (const s of sources) {
            let i = index(s.x, s.z);
            if (i < 0 || !open[i]) i = nearestOpen(s.x, s.z);
            if (i >= 0 && out[i] < 0) { out[i] = 0; queue[tail++] = i; }
        }
        while (head < tail) {
            const i = queue[head++], c = i % cols, d = out[i] + 1;
            if (c > 0 && open[i - 1] && out[i - 1] < 0) { out[i - 1] = d; queue[tail++] = i - 1; }
            if (c < cols - 1 && open[i + 1] && out[i + 1] < 0) { out[i + 1] = d; queue[tail++] = i + 1; }
            if (i >= cols && open[i - cols] && out[i - cols] < 0) { out[i - cols] = d; queue[tail++] = i - cols; }
            if (i < total - cols && open[i + cols] && out[i + cols] < 0) { out[i + cols] = d; queue[tail++] = i + cols; }
        }
        return out;
    };
    /** The index of the open cell closest to a point (ring search), -1 if the grid has none within reach. */
    function nearestOpen(x, z) {
        const c0 = Math.floor((x - ox) / cell), r0 = Math.floor((z - oz) / cell);
        for (let ring = 0; ring < 40; ring++) {
            let best = -1, bestD = Infinity;
            for (let r = r0 - ring; r <= r0 + ring; r++) for (let c = c0 - ring; c <= c0 + ring; c++) {
                if (Math.max(Math.abs(r - r0), Math.abs(c - c0)) !== ring || c < 0 || r < 0 || c >= cols || r >= rows) continue;
                const i = r * cols + c;
                if (!open[i]) continue;
                const d = (c - c0) ** 2 + (r - r0) ** 2;
                if (d < bestD) { bestD = d; best = i; }
            }
            if (best >= 0) return best;
        }
        return -1;
    }
    /**
     * The next point to walk to toward a field's source: the goal itself when it is in sight, else a few
     * cells down the field (a one-cell hop would have everyone zig-zagging between cell centres).
     * Returns null where the field does not reach `actor`.
     */
    const route = (actor, distances, goal) => {
        if (goal && clear(actor.x, actor.z, goal.x, goal.z)) return goal;
        let best = index(actor.x, actor.z);
        if (best < 0) return null;
        let distance = distances[best] < 0 ? Infinity : distances[best];
        for (let hop = 0; hop < 4; hop++) {
            const c = best % cols;
            let chosen = -1, bestCost = distance;
            for (const next of [c > 0 ? best - 1 : -1, c < cols - 1 ? best + 1 : -1, best - cols, best + cols]) {
                if (next < 0 || next >= total || distances[next] < 0) continue;
                const nx = ox + (next % cols + 0.5) * cell, nz = oz + (Math.floor(next / cols) + 0.5) * cell;
                if (!clear(actor.x, actor.z, nx, nz)) continue;
                if (distances[next] < bestCost) { chosen = next; bestCost = distances[next]; }
            }
            if (chosen < 0) break;
            best = chosen; distance = distances[best];
        }
        if (!Number.isFinite(distance)) return null;
        return { x: ox + (best % cols + 0.5) * cell, z: oz + (Math.floor(best / cols) + 0.5) * cell };
    };

    return {
        cell, cols, rows, ox, oz, open, ground, bounds,
        spawn: json.spawn ?? {}, entrance: json.entrance ?? { x: 0, z: 0, r: 3 }, features: json.features ?? [],
        walkable, height, slope, clear, field, route, nearestOpen, index,
        /** Centre of cell `i`. */
        centre: i => ({ x: ox + (i % cols + 0.5) * cell, z: oz + (Math.floor(i / cols) + 0.5) * cell }),
    };
}

/**
 * A made-up courtyard in the same file format, for tests: a rectangular yard with the building
 * across the z < 0 end (one doorway), a lawn at the far end, three planters in the middle, a
 * pergola's worth of pillars, and the far end open for the police to come in from.
 */
export function syntheticNav({ cell = 0.5, width = 60, depth = 80, doorway = 6 } = {}) {
    const cols = Math.round(width / cell), rows = Math.round((depth + 10) / cell);
    const ox = -width / 2, oz = -10;
    const blocked = new Uint8Array(Math.ceil(cols * rows / 8)), ground = new Int16Array(cols * rows);
    const block = (x0, z0, x1, z1) => {
        for (let r = Math.floor((z0 - oz) / cell); r < Math.ceil((z1 - oz) / cell); r++) {
            for (let c = Math.floor((x0 - ox) / cell); c < Math.ceil((x1 - ox) / cell); c++) {
                if (c < 0 || r < 0 || c >= cols || r >= rows) continue;
                const i = r * cols + c;
                blocked[i >> 3] |= 1 << (i & 7);
            }
        }
    };
    block(ox, oz, ox + width, -0.5);                        // the building face, the doorway cut back out below
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
        const x = ox + (c + 0.5) * cell, z = oz + (r + 0.5) * cell;
        if (z < -0.5 && z > -4 && Math.abs(x) < doorway / 2) { const i = r * cols + c; blocked[i >> 3] &= ~(1 << (i & 7)); }
        ground[r * cols + c] = z < 1.5 ? 0 : z > 55 ? -8 : 0;   // a flat floor, the lawn a shade lower
    }
    block(-14, 14, -8, 17); block(8, 22, 14, 25); block(-4, 34, 4, 36);   // planters
    for (const x of [-20, 20]) for (const z of [30, 45, 60]) block(x - 0.3, z - 0.3, x + 0.3, z + 0.3);
    block(ox, oz, ox + 1, oz + depth + 10); block(ox + width - 1, oz, ox + width, oz + depth + 10);   // side walls
    return {
        version: 1, cell, origin: [ox, oz], cols, rows,
        blocked: encode(blocked), ground: encode(new Uint8Array(ground.buffer)),
        bounds: [ox, oz, ox + width, oz + depth + 10],
        spawn: { player: [0, 1.5, Math.PI], enemy: [{ x: 0, z: depth - 4, w: 36, d: 6 }] },
        entrance: { x: 0, z: 0, r: 3 },
        features: [],
    };
}
