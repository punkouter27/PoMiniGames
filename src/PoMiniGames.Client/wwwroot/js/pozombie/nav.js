// Pure navigation grid & flow-field module for PoZombie (zero DOM / PlayCanvas deps).
// Decodes yard-nav.json (version 1) and computes a 4-neighbor BFS flow field toward the player
// so forest-spawned zombies navigate cleanly around trees/house and up the wooden stairs.

const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const MAX_STEP_M = 0.48;

function decodeBase64(b64) {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
}

export function createNavGrid(data) {
    const cell = data.cell;
    const originX = data.origin[0];
    const originZ = data.origin[1];
    const cols = data.cols;
    const rows = data.rows;
    const total = cols * rows;

    const blockedBytes = decodeBase64(data.blocked);
    const groundBytes = decodeBase64(data.ground);
    // Copy into aligned buffer in case byteOffset is odd.
    const groundAligned = new Uint8Array(groundBytes.byteLength);
    groundAligned.set(groundBytes);
    const groundCm = new Int16Array(groundAligned.buffer);

    const dist = new Int32Array(total).fill(-1);
    const density = new Float32Array(total);
    const queue = new Int32Array(total);
    let lastTargetIdx = -1;

    const idxOf = (c, r) => r * cols + c;
    const colOf = (x) => Math.floor((x - originX) / cell);
    const rowOf = (z) => Math.floor((z - originZ) / cell);
    const inBounds = (c, r) => c >= 0 && c < cols && r >= 0 && r < rows;

    const isBlockedIdx = (i) => ((blockedBytes[i >> 3] >> (i & 7)) & 1) === 1;

    const isWalkable = (x, z) => {
        const c = colOf(x);
        const r = rowOf(z);
        if (!inBounds(c, r)) return false;
        return !isBlockedIdx(idxOf(c, r));
    };

    const getGround = (x, z) => {
        const c = Math.max(0, Math.min(cols - 1, colOf(x)));
        const r = Math.max(0, Math.min(rows - 1, rowOf(z)));
        return groundCm[idxOf(c, r)] / 100;
    };

    /** Returns bilinear-blended walkable height for smooth zombie feet on stairs and slopes. */
    const sampleGroundSmooth = (x, z) => {
        const gx = (x - originX) / cell - 0.5;
        const gz = (z - originZ) / cell - 0.5;
        const c0 = Math.max(0, Math.min(cols - 1, Math.floor(gx)));
        const r0 = Math.max(0, Math.min(rows - 1, Math.floor(gz)));
        const c1 = Math.min(cols - 1, c0 + 1);
        const r1 = Math.min(rows - 1, r0 + 1);
        const fx = Math.max(0, Math.min(1, gx - c0));
        const fz = Math.max(0, Math.min(1, gz - r0));
        const h00 = groundCm[idxOf(c0, r0)] / 100;
        const h10 = groundCm[idxOf(c1, r0)] / 100;
        const h01 = groundCm[idxOf(c0, r1)] / 100;
        const h11 = groundCm[idxOf(c1, r1)] / 100;
        const top = h00 + (h10 - h00) * fx;
        const bot = h01 + (h11 - h01) * fx;
        return top + (bot - top) * fz;
    };

    const nearestWalkable = (x, z, maxRadius = 6) => {
        const c0 = Math.max(0, Math.min(cols - 1, colOf(x)));
        const r0 = Math.max(0, Math.min(rows - 1, rowOf(z)));
        if (!isBlockedIdx(idxOf(c0, r0))) return [c0, r0];
        for (let rad = 1; rad <= maxRadius; rad++) {
            for (let dr = -rad; dr <= rad; dr++) {
                for (let dc = -rad; dc <= rad; dc++) {
                    if (Math.abs(dr) !== rad && Math.abs(dc) !== rad) continue;
                    const nc = c0 + dc;
                    const nr = r0 + dr;
                    if (inBounds(nc, nr) && !isBlockedIdx(idxOf(nc, nr))) return [nc, nr];
                }
            }
        }
        return [c0, r0];
    };

    const computeFlowField = (targetX, targetZ, force = false) => {
        const [tc, tr] = nearestWalkable(targetX, targetZ, 8);
        const targetIdx = idxOf(tc, tr);
        if (!force && targetIdx === lastTargetIdx) return false;
        lastTargetIdx = targetIdx;

        dist.fill(-1);
        dist[targetIdx] = 0;
        let head = 0;
        let tail = 0;
        queue[tail++] = targetIdx;

        while (head < tail) {
            const cur = queue[head++];
            const cr = (cur / cols) | 0;
            const cc = cur - cr * cols;
            const cg = groundCm[cur] / 100;
            const nextD = dist[cur] + 1;

            for (let k = 0; k < 4; k++) {
                const nc = cc + DIRS[k][0];
                const nr = cr + DIRS[k][1];
                if (!inBounds(nc, nr)) continue;
                const ni = idxOf(nc, nr);
                if (dist[ni] >= 0 || isBlockedIdx(ni)) continue;
                const ng = groundCm[ni] / 100;
                if (Math.abs(ng - cg) > MAX_STEP_M) continue;
                dist[ni] = nextD;
                queue[tail++] = ni;
            }
        }
        return true;
    };

    /** Normalized XZ direction toward the shortest BFS path to the current flow target. */
    const getFlowDir = (x, z, fallbackX = 0, fallbackZ = 0) => {
        const [c, r] = nearestWalkable(x, z, 5);
        const idx = idxOf(c, r);
        const curD = dist[idx];
        if (curD <= 0) {
            const dx = fallbackX - x;
            const dz = fallbackZ - z;
            const len = Math.hypot(dx, dz) || 1;
            return { x: dx / len, z: dz / len, distM: curD === 0 ? 0 : len };
        }
        let bestD = curD;
        let vx = 0;
        let vz = 0;
        for (let dr = -1; dr <= 1; dr++) {
            for (let dc = -1; dc <= 1; dc++) {
                if (dr === 0 && dc === 0) continue;
                const nc = c + dc;
                const nr = r + dr;
                if (!inBounds(nc, nr)) continue;
                const ni = idxOf(nc, nr);
                const d = dist[ni];
                if (d >= 0 && d < bestD) {
                    bestD = d;
                    const inv = (dr !== 0 && dc !== 0) ? 0.70710678 : 1;
                    vx = dc * inv;
                    vz = dr * inv;
                }
            }
        }
        const len = Math.hypot(vx, vz);
        if (len < 1e-4) {
            const dx = fallbackX - x;
            const dz = fallbackZ - z;
            const fl = Math.hypot(dx, dz) || 1;
            return { x: dx / fl, z: dz / fl, distM: curD * cell };
        }
        return { x: vx / len, z: vz / len, distM: curD * cell };
    };

    /** Stamps living zombie positions into a lightweight crowd pressure field so hordes flank. */
    const updateCrowdDensity = (positions) => {
        density.fill(0);
        if (!positions) return;
        for (let i = 0; i < positions.length; i++) {
            const p = positions[i];
            if (!p || p.dead) continue;
            const c = colOf(p.x);
            const r = rowOf(p.z);
            if (!inBounds(c, r)) continue;
            density[idxOf(c, r)] += 1.0;
            for (let k = 0; k < 4; k++) {
                const nc = c + DIRS[k][0];
                const nr = r + DIRS[k][1];
                if (inBounds(nc, nr)) density[idxOf(nc, nr)] += 0.35;
            }
        }
    };

    /** Density-aware flanking direction minimizing BFS distance + crowd congestion. */
    const getFlankFlowDir = (x, z, fallbackX = 0, fallbackZ = 0, flankSign = 0) => {
        const [c, r] = nearestWalkable(x, z, 5);
        const idx = idxOf(c, r);
        const curD = dist[idx];
        if (curD <= 0) {
            const dx = fallbackX - x;
            const dz = fallbackZ - z;
            const len = Math.hypot(dx, dz) || 1;
            return { x: dx / len, z: dz / len, distM: curD === 0 ? 0 : len };
        }
        let bestCost = curD + density[idx] * 1.65;
        let vx = 0;
        let vz = 0;
        for (let dr = -1; dr <= 1; dr++) {
            for (let dc = -1; dc <= 1; dc++) {
                if (dr === 0 && dc === 0) continue;
                const nc = c + dc;
                const nr = r + dr;
                if (!inBounds(nc, nr)) continue;
                const ni = idxOf(nc, nr);
                const d = dist[ni];
                if (d < 0) continue;
                const stepCost = d + density[ni] * 1.65;
                if (stepCost < bestCost) {
                    bestCost = stepCost;
                    const inv = (dr !== 0 && dc !== 0) ? 0.70710678 : 1;
                    vx = dc * inv;
                    vz = dr * inv;
                }
            }
        }
        if (Math.hypot(vx, vz) < 1e-4) {
            return getFlowDir(x, z, fallbackX, fallbackZ);
        }
        // Subtle lateral flank bias when approaching from the woods so hordes fan out around trees.
        if (flankSign !== 0 && curD > 4) {
            const px = -vz * flankSign * 0.28;
            const pz = vx * flankSign * 0.28;
            vx += px;
            vz += pz;
        }
        const len = Math.hypot(vx, vz) || 1;
        return { x: vx / len, z: vz / len, distM: curD * cell };
    };

    const getDistanceMeters = (x, z) => {
        const [c, r] = nearestWalkable(x, z, 4);
        const d = dist[idxOf(c, r)];
        return d >= 0 ? d * cell : -1;
    };

    const clampToWalkable = (x, z, prevX, prevZ) => {
        if (isWalkable(x, z)) return { x, z, clamped: false };
        if (isWalkable(x, prevZ)) return { x, z: prevZ, clamped: true };
        if (isWalkable(prevX, z)) return { x: prevX, z, clamped: true };
        return { x: prevX, z: prevZ, clamped: true };
    };

    // Seed initial flow field at player spawn.
    computeFlowField(data.spawn.player.x, data.spawn.player.z, true);

    return {
        cell,
        cols,
        rows,
        bounds: data.bounds,
        spawn: data.spawn,
        isWalkable,
        getGround,
        sampleGroundSmooth,
        computeFlowField,
        getFlowDir,
        updateCrowdDensity,
        getFlankFlowDir,
        getDistanceMeters,
        clampToWalkable,
    };
}
