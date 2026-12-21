// pocabinet/meshes.js
//
// The track's own geometry, built from track.js samples: the road and run-off ribbons (on the
// road's plane, banked), the barrier walls exactly where physics.js stops a car, the flat ground,
// the chequered start line, and their small helpers. Split out of scene.js; render-only.

import * as THREE from './three.js';
import { WORLD_SCALE, roadPlane, canvasTexture } from './util.js';

export function hex(value, fallback) {
    try { return new THREE.Color(value || fallback); } catch { return new THREE.Color(fallback); }
}

/** Free every geometry and material under `root` (textures are the caller's). */
export function disposeObject(root) {
    root.traverse(o => {
        if (o.geometry) o.geometry.dispose();
        for (const m of [o.material].flat()) m?.dispose();
    });
}

export function scaleUv(geom, su, sv) {
    const uv = geom.attributes.uv;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * su, uv.getY(i) * sv);
    uv.needsUpdate = true;
}

/**
 * The road surface's normal at sample `k` (world space): tilted back by the grade and
 * across by the bank. Straight up on a flat track.
 */
export function roadNormal(track, k, out) {
    const n = track.count;
    const p = (k - 1 + n) % n, q = (k + 1) % n;
    const span = track.segLen[p] + track.segLen[k];
    const g = track.z && span > 1e-9 ? (track.z[q] - track.z[p]) / span : 0;
    const b = track.bank ? track.bank[k] : 0;
    const tx = track.tx[k], ty = track.ty[k];
    // (lateral, bank) x (forward, grade), lateral = (-ty, tx).
    return out.set(b * ty - tx * g, 1, -ty * g - b * tx).normalize();
}

/**
 * A strip between two lateral offsets (sim units; numbers, or functions of the sample for a
 * road whose width changes), following the road's height and bank; uv = (lateral, distance)
 * / tile (sim units), or world xz / opts.worldTile (world units) for a surface that has to
 * meet the terrain's mapping. `pick(i)` chooses the segments to lay (default: everything
 * but the return link). Normals follow the road's slope, or point straight up (opts.flat).
 */
export function ribbon(track, fromLat, toLat, height, tile, pick = (i) => track.drawn(i), opts = {}) {
    const from = typeof fromLat === 'function' ? fromLat : () => fromLat;
    const to = typeof toLat === 'function' ? toLat : () => toLat;
    const positions = [], uvs = [], normals = [];
    const n = track.count;
    const nrm = new THREE.Vector3();
    for (let i = 0; i <= n; i++) {
        const k = i % n;
        const nx = -track.ty[k], ny = track.tx[k];
        const x = track.x[k], y = track.y[k];
        const a = from(k), b = to(k);
        const ax = (x + nx * a) / WORLD_SCALE, az = (y + ny * a) / WORLD_SCALE;
        const bx = (x + nx * b) / WORLD_SCALE, bz = (y + ny * b) / WORLD_SCALE;
        positions.push(ax, height + roadPlane(track, k, a) / WORLD_SCALE, az, bx, height + roadPlane(track, k, b) / WORLD_SCALE, bz);
        if (opts.worldTile) {
            uvs.push(ax / opts.worldTile, az / opts.worldTile, bx / opts.worldTile, bz / opts.worldTile);
        } else {
            const v = (i === n ? track.length : track.cum[k]) / tile;
            uvs.push(a / tile, v, b / tile, v);
        }
        if (opts.flat) nrm.set(0, 1, 0);
        else roadNormal(track, k, nrm);
        normals.push(nrm.x, nrm.y, nrm.z, nrm.x, nrm.y, nrm.z);
    }
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geom.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geom.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    const indices = [];
    for (let i = 0; i < n; i++) {
        if (!pick(i)) continue;
        const a0 = i * 2, a1 = i * 2 + 1, b0 = (i + 1) * 2, b1 = (i + 1) * 2 + 1;
        indices.push(a0, a1, b0, a1, b1, b0);
    }
    geom.setIndex(indices);
    return geom;
}

/** The ground if the terrain cannot be built: one flat plane past the fog. */
export function flatGround(world, material, reach, tile) {
    const minX = Number(world.minX) || 0, maxX = Number(world.maxX) || 0;
    const minY = Number(world.minY) || 0, maxY = Number(world.maxY) || 0;
    const w = (maxX - minX) / WORLD_SCALE + reach * 2, d = (maxY - minY) / WORLD_SCALE + reach * 2;
    const geom = new THREE.PlaneGeometry(w, d);
    geom.rotateX(-Math.PI / 2);
    scaleUv(geom, w / tile, d / tile);
    const ground = new THREE.Mesh(geom, material);
    ground.position.set((minX + maxX) / 2 / WORLD_SCALE, 0, (minY + maxY) / 2 / WORLD_SCALE);
    ground.receiveShadow = true;
    return ground;
}

/**
 * Barrier wall: inner face at `lateral` (a number, or a function of the sample), a top, and
 * an outer face `thick` sim units further out (on side `s`), standing on the road's plane
 * (height and bank) with its foot sunk below it so no slope of the ground opens a gap.
 * uv.x runs along the lap for the striped texture.
 *
 * Where the face would stand on another part of the road (the inside of a corner tighter than
 * the wall's offset, or a stretch whose run-off reaches a neighbouring one), that piece is not
 * drawn: the physics measures its wall from the nearest point of the road, so there is no wall
 * there, and cars used to drive straight through one standing across the track.
 */
export function barrier(track, lateral, s, height, thick) {
    const lat = typeof lateral === 'function' ? lateral : () => lateral;
    const positions = [], uvs = [];
    const n = track.count;
    const onRoad = new Uint8Array(n);
    for (let k = 0; k < n; k++) {
        const face = lat(k);
        const pr = track.project(track.x[k] - track.ty[k] * face, track.y[k] + track.tx[k] * face, -1);
        const zDiff = track.z ? Math.abs((track.z[pr.index] ?? 0) - (track.z[k] ?? 0)) : 0;
        if (zDiff < 25 && Math.abs(pr.lateral) < track.hwAt(pr.index) + 1) onRoad[k] = 1;
    }
    const rows = [[0, -0.3], [0, height], [s * thick, height], [s * thick, -1.2]];
    const vs = [0, 0.8, 0.9, 1];
    for (let i = 0; i <= n; i++) {
        const k = i % n;
        const nx = -track.ty[k], ny = track.tx[k];
        const u = (i === n ? track.length : track.cum[k]) / 80;
        const face = lat(k);
        // The top follows the plane at the face, so the wall stands level across its thickness.
        const base = roadPlane(track, k, face) / WORLD_SCALE;
        rows.forEach(([dl, h], r) => {
            const l = face + dl;
            positions.push((track.x[k] + nx * l) / WORLD_SCALE, base + h, (track.y[k] + ny * l) / WORLD_SCALE);
            uvs.push(u, vs[r]);
        });
    }
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geom.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    const idx = [];
    for (let i = 0; i < n; i++) {
        if (onRoad[i] || onRoad[(i + 1) % n]) continue;
        for (let r = 0; r < 3; r++) {
            const a0 = i * 4 + r, a1 = i * 4 + r + 1, b0 = (i + 1) * 4 + r, b1 = (i + 1) * 4 + r + 1;
            idx.push(a0, a1, b0, a1, b1, b0);
        }
    }
    geom.setIndex(idx);
    geom.computeVertexNormals();
    return geom;
}

export const barrierTextures = new Map();

export function barrierTexture(accentHex) {
    const key = accentHex || '#c6a35a';
    if (barrierTextures.has(key)) return barrierTextures.get(key);
    // R18: Corrugated Armco W-beam steel guardrail with galvanized flutes & accent chevron caps.
    const tex = canvasTexture(256, 64, (g) => {
        g.fillStyle = '#adb4be';
        g.fillRect(0, 0, 256, 64);
        // W-beam horizontal ribs (specular ridges + recessed shadow troughs)
        const ribs = [[6, '#dce2ea'], [12, '#626974'], [20, '#cfd6df'], [28, '#555b66'], [36, '#d9dfe8'], [44, '#6a727d']];
        for (const [y, col] of ribs) {
            g.fillStyle = col;
            g.fillRect(0, y, 256, 5);
        }
        // Top reflective marker blocks (accent / white alternating)
        for (let i = 0; i < 4; i++) {
            g.fillStyle = i % 2 ? '#f1f5f9' : key;
            g.fillRect(i * 64, 0, 64, 7);
        }
        // Concrete kerb base shadow
        g.fillStyle = '#333840';
        g.fillRect(0, 52, 256, 12);
        // Vertical post bolts
        g.fillStyle = 'rgba(0,0,0,0.35)';
        for (let x = 32; x < 256; x += 64) {
            g.fillRect(x - 2, 16, 4, 4);
            g.fillRect(x - 2, 32, 4, 4);
        }
    }, { repeat: 's', anisotropy: 8 });
    barrierTextures.set(key, tex);
    return tex;
}

/** Chequered strip across the road where a lap ends: distance 0 on a circuit, the finish of a point-to-point run. */
export function startLine(track) {
    const group = new THREE.Group();
    const p = track.pointAt(track.lapLength);
    const y0 = 0.035 + track.heightAt(track.lapLength) / WORLD_SCALE;
    const bank = track.bankAt(track.lapLength);
    const cols = 12, rows = 2, hw = track.hw[track.indexAt(track.lapLength)];
    const cell = (hw * 2) / cols;
    const geom = new THREE.PlaneGeometry(cell / WORLD_SCALE, cell / WORLD_SCALE);
    geom.rotateX(-Math.PI / 2);
    const white = new THREE.MeshStandardMaterial({ color: 0xf2f2f2, roughness: 0.55 });
    const black = new THREE.MeshStandardMaterial({ color: 0x111111, roughness: 0.6 });
    for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
            const lat = -hw + cell * (c + 0.5);
            const fwd = (r - 0.5) * cell;
            const m = new THREE.Mesh(geom, (r + c) % 2 === 0 ? white : black);
            m.position.set(
                (p.x + -p.ty * lat + p.tx * fwd) / WORLD_SCALE,
                y0 + bank * lat / WORLD_SCALE,
                (p.y + p.tx * lat + p.ty * fwd) / WORLD_SCALE);
            m.rotation.y = -Math.atan2(p.ty, p.tx);
            m.receiveShadow = true;
            group.add(m);
        }
    }
    return group;
}

/**
 * Concrete viaduct bridge structure for elevated spans (roadY - terrainY > 2.2 world units):
 * continuous box-girder underside & fascia beams, grounded twin support piers (strictly clear of
 * any lower road beneath), and warm-white soffit strip lights over self-crossings.
 */
export function buildViaduct(track, terrain) {
    if (!track?.z || !terrain) return null;
    const n = track.count;
    const elevated = new Uint8Array(n);
    let any = false;
    for (let i = 0; i < n; i++) {
        const gy = terrain.heightAt(track.x[i], track.y[i]) / WORLD_SCALE;
        const ry = track.z[i] / WORLD_SCALE;
        if (ry - gy > 2.2 && (!track.drawn || track.drawn(i))) {
            elevated[i] = 1;
            any = true;
        }
    }
    if (!any) return null;

    const group = new THREE.Group();
    group.name = 'pocabinet-viaduct';
    const concrete = new THREE.MeshStandardMaterial({ color: 0x7a828c, roughness: 0.88, metalness: 0.05 });
    const concreteDark = new THREE.MeshStandardMaterial({ color: 0x5c636c, roughness: 0.92, metalness: 0.05 });
    const deckThick = 1.3;

    // 1. Box-girder deck soffit + left/right fascia sides
    const pos = [], idx = [];
    const pushQuad = (a, b, c, d) => {
        const base = pos.length / 3;
        pos.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2], d[0], d[1], d[2]);
        idx.push(base, base + 1, base + 2, base + 1, base + 3, base + 2);
    };
    const edgePt = (k, lat, yOff) => {
        const nx = -track.ty[k], ny = track.tx[k];
        return [
            (track.x[k] + nx * lat) / WORLD_SCALE,
            roadPlane(track, k, lat) / WORLD_SCALE + yOff,
            (track.y[k] + ny * lat) / WORLD_SCALE,
        ];
    };
    for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        if (!elevated[i] && !elevated[j]) continue;
        const wi = track.hwAt(i) + 22, wj = track.hwAt(j) + 22;
        const lTopI = edgePt(i, -wi, 0.0), rTopI = edgePt(i, wi, 0.0);
        const lBotI = edgePt(i, -wi, -deckThick), rBotI = edgePt(i, wi, -deckThick);
        const lTopJ = edgePt(j, -wj, 0.0), rTopJ = edgePt(j, wi, 0.0);
        const lBotJ = edgePt(j, -wj, -deckThick), rBotJ = edgePt(j, wj, -deckThick);
        // Underside soffit (facing down)
        pushQuad(rBotI, lBotI, rBotJ, lBotJ);
        // Left & right fascia beams
        pushQuad(lTopI, lBotI, lTopJ, lBotJ);
        pushQuad(rBotI, rTopI, rBotJ, rTopJ);
    }
    if (idx.length > 0) {
        const geom = new THREE.BufferGeometry();
        geom.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
        geom.setIndex(idx);
        geom.computeVertexNormals();
        const deck = new THREE.Mesh(geom, concrete);
        deck.castShadow = true;
        deck.receiveShadow = true;
        group.add(deck);
    }

    // 2. Grounded twin support piers + R12 hammerhead cross-caps (skip any pier near a lower road crossing!)
    const pierGeo = new THREE.BoxGeometry(1.1, 1, 1.5);
    const capGeo = new THREE.BoxGeometry(1.9, 0.72, 1);
    const pierMatrices = [];
    const capMatrices = [];
    const dummy = new THREE.Object3D();
    for (let i = 0; i < n; i += 10) {
        if (!elevated[i]) continue;
        const hw = track.hwAt(i);
        const nx = -track.ty[i], ny = track.tx[i];
        const topY = track.z[i] / WORLD_SCALE - deckThick + 0.15;
        let placedBoth = 0;
        for (const side of [-1, 1]) {
            const lat = side * hw * 0.72;
            const px = track.x[i] + nx * lat;
            const py = track.y[i] + ny * lat;
            // Safety clearance check against lower road samples
            let blocked = false;
            for (let j = 0; j < n; j++) {
                if (track.z[j] >= track.z[i] - 25) continue;
                const d = Math.hypot(px - track.x[j], py - track.y[j]);
                if (d < track.hwAt(j) + 34) { blocked = true; break; }
            }
            if (blocked) continue;
            const gy = terrain.heightAt(px, py) / WORLD_SCALE - 1.5;
            const h = topY - gy;
            if (h < 1.2) continue;
            dummy.position.set(px / WORLD_SCALE, gy + h * 0.5, py / WORLD_SCALE);
            dummy.rotation.set(0, -Math.atan2(track.ty[i], track.tx[i]), 0);
            dummy.scale.set(1, h, 1);
            dummy.updateMatrix();
            pierMatrices.push(dummy.matrix.clone());
            placedBoth++;
        }
        if (placedBoth === 2) {
            dummy.position.set(track.x[i] / WORLD_SCALE, topY - 0.36, track.y[i] / WORLD_SCALE);
            dummy.rotation.set(0, -Math.atan2(track.ty[i], track.tx[i]), 0);
            dummy.scale.set(1, 1, (hw * 2 + 12) / WORLD_SCALE);
            dummy.updateMatrix();
            capMatrices.push(dummy.matrix.clone());
        }
    }
    if (pierMatrices.length > 0) {
        const piers = new THREE.InstancedMesh(pierGeo, concreteDark, pierMatrices.length);
        for (let k = 0; k < pierMatrices.length; k++) piers.setMatrixAt(k, pierMatrices[k]);
        piers.castShadow = true;
        piers.receiveShadow = true;
        piers.instanceMatrix.needsUpdate = true;
        group.add(piers);
    }
    if (capMatrices.length > 0) {
        const caps = new THREE.InstancedMesh(capGeo, concrete, capMatrices.length);
        for (let k = 0; k < capMatrices.length; k++) caps.setMatrixAt(k, capMatrices[k]);
        caps.castShadow = true;
        caps.receiveShadow = true;
        caps.instanceMatrix.needsUpdate = true;
        group.add(caps);
    }

    // 3. Subtle overhead warm-white soffit lights directly above crossing underpasses
    const lightMat = new THREE.MeshBasicMaterial({ color: 0xfff0cc });
    const lightGeo = new THREE.BoxGeometry(0.45, 0.14, 3.6);
    for (let i = 0; i < n; i += 4) {
        if (!elevated[i]) continue;
        let overLower = false;
        for (let j = 0; j < n; j++) {
            if (track.z[j] >= track.z[i] - 35) continue;
            const d = Math.hypot(track.x[i] - track.x[j], track.y[i] - track.y[j]);
            if (d < track.hwAt(j) + 20) { overLower = true; break; }
        }
        if (!overLower) continue;
        const lamp = new THREE.Mesh(lightGeo, lightMat);
        lamp.position.set(track.x[i] / WORLD_SCALE, track.z[i] / WORLD_SCALE - deckThick - 0.08, track.y[i] / WORLD_SCALE);
        lamp.rotation.y = -Math.atan2(track.ty[i], track.tx[i]);
        group.add(lamp);
    }
    return group;
}
