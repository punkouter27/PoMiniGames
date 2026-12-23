// clothBanner.js — Lightweight XPBD cloth banner & break-through finish tape (#8).
// Simulates a pinned-top cloth grid with distance constraints, gusting wind forces, and
// sphere collision parting so the winning marble physically bursts through the finish ribbon.
import * as THREE from 'three-eco/webgpu';

/**
 * Creates a GPU-uploadable XPBD cloth banner mesh.
 * @param {object} opts
 * @param {number} opts.width
 * @param {number} opts.height
 * @param {number} [opts.segsX=18]
 * @param {number} [opts.segsY=4]
 * @param {THREE.Material} opts.material
 * @param {boolean} [opts.pinCornersOnly=false]
 * @param {boolean} [opts.breakable=false]  if true, strong central sphere hit parts the cloth
 */
export function createClothBanner({
  width,
  height,
  segsX = 18,
  segsY = 4,
  material,
  pinCornersOnly = false,
  breakable = false,
}) {
  const cols = segsX + 1;
  const rows = segsY + 1;
  const count = cols * rows;
  const geo = new THREE.PlaneGeometry(width, height, segsX, segsY);
  const posAttr = geo.attributes.position;

  const rest = Float32Array.from(posAttr.array);
  const pos = Float32Array.from(posAttr.array);
  const prev = Float32Array.from(posAttr.array);
  const invMass = new Float32Array(count);

  const idx = (c, r) => r * cols + c;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const i = idx(c, r);
      const pinned = pinCornersOnly
        ? r === 0 && (c === 0 || c === cols - 1)
        : r === 0;
      invMass[i] = pinned ? 0 : 1;
    }
  }

  // Structural + shear constraints (stored compactly as flat typed arrays).
  const cA = [];
  const cB = [];
  const cRest = [];
  const cBroken = [];
  const addLink = (a, b) => {
    const dx = rest[a * 3] - rest[b * 3];
    const dy = rest[a * 3 + 1] - rest[b * 3 + 1];
    const dz = rest[a * 3 + 2] - rest[b * 3 + 2];
    cA.push(a);
    cB.push(b);
    cRest.push(Math.hypot(dx, dy, dz));
    cBroken.push(0);
  };
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (c + 1 < cols) addLink(idx(c, r), idx(c + 1, r));
      if (r + 1 < rows) addLink(idx(c, r), idx(c, r + 1));
      if (c + 1 < cols && r + 1 < rows) {
        addLink(idx(c, r), idx(c + 1, r + 1));
        addLink(idx(c + 1, r), idx(c, r + 1));
      }
    }
  }

  const mesh = new THREE.Mesh(geo, material);
  mesh.castShadow = false;
  mesh.receiveShadow = true;

  let clock = 0;
  let torn = false;
  const _invMat = new THREE.Matrix4();
  const _localP = new THREE.Vector3();
  const _wind = { x: 0, z: 1.0 };

  function reset() {
    pos.set(rest);
    prev.set(rest);
    cBroken.fill(0);
    torn = false;
    posAttr.array.set(pos);
    posAttr.needsUpdate = true;
    geo.computeVertexNormals();
  }

  /**
   * Step cloth physics.
   * @param {number} dt
   * @param {Array<{mesh:THREE.Object3D, radius:number}>} [colliders]
   * @param {{x?:number, z?:number, gust?:number}} [wind]
   */
  function step(dt, colliders = null, wind = null) {
    const h = Math.min(Math.max(dt, 0.001), 0.033);
    clock += h;
    const h2 = h * h;
    const wx = wind?.x ?? _wind.x;
    const wz = wind?.z ?? _wind.z;
    const gust = wind?.gust ?? (1 + 0.55 * Math.sin(clock * 2.1));
    const damping = 0.96;

    // 1. Predict positions with gravity + gusting aerodynamic drag
    for (let i = 0; i < count; i++) {
      if (invMass[i] === 0) continue;
      const o = i * 3;
      const vx = (pos[o] - prev[o]) * damping;
      const vy = (pos[o + 1] - prev[o + 1]) * damping;
      const vz = (pos[o + 2] - prev[o + 2]) * damping;
      prev[o] = pos[o];
      prev[o + 1] = pos[o + 1];
      prev[o + 2] = pos[o + 2];
      const flutter = Math.sin(pos[o] * 0.45 + clock * 5.2) * 1.4 + Math.cos(pos[o + 1] * 0.6 + clock * 3.7) * 0.8;
      const ax = wx * 4.0 * gust;
      const ay = -11.5;
      const az = (wz * 7.5 + flutter) * gust;
      pos[o] += vx + ax * h2;
      pos[o + 1] += vy + ay * h2;
      pos[o + 2] += vz + az * h2;
    }

    // 2. Sphere collisions (in banner local space) — breaks central ribbon if breakable
    if (colliders && colliders.length && mesh.parent) {
      mesh.updateWorldMatrix(true, false);
      _invMat.copy(mesh.matrixWorld).invert();
      const halfW = width * 0.5 + 2.5;
      const halfH = height * 0.5 + 2.5;
      for (let mIdx = 0; mIdx < colliders.length; mIdx++) {
        const m = colliders[mIdx];
        if (!m || !m.mesh) continue;
        _localP.copy(m.mesh.position).applyMatrix4(_invMat);
        if (Math.abs(_localP.x) > halfW || Math.abs(_localP.y) > halfH || Math.abs(_localP.z) > 4.5) continue;
        const rr = (m.radius || 1.0) + 0.65;
        const rr2 = rr * rr;
        for (let i = 0; i < count; i++) {
          if (invMass[i] === 0) continue;
          const o = i * 3;
          const dx = pos[o] - _localP.x;
          const dy = pos[o + 1] - _localP.y;
          const dz = pos[o + 2] - _localP.z;
          const d2 = dx * dx + dy * dy + dz * dz;
          if (d2 < rr2 && d2 > 1e-6) {
            const d = Math.sqrt(d2);
            const push = (rr - d) / d;
            pos[o] += dx * push;
            pos[o + 1] += dy * push;
            pos[o + 2] += dz * push;
            if (breakable && !torn && Math.abs(_localP.x) < width * 0.45) torn = true;
          }
        }
      }
      if (breakable && torn) {
        const midC = Math.floor(cols * 0.5);
        for (let k = 0; k < cA.length; k++) {
          const ca = cA[k] % cols;
          const cb = cB[k] % cols;
          if ((ca < midC && cb >= midC) || (cb < midC && ca >= midC)) cBroken[k] = 1;
        }
      }
    }

    // 3. XPBD distance constraint relaxation (3 Jacobi-style Gauss-Seidel passes)
    const compliance = 0.002 / h2;
    for (let it = 0; it < 3; it++) {
      for (let k = 0; k < cA.length; k++) {
        if (cBroken[k]) continue;
        const a = cA[k];
        const b = cB[k];
        const wa = invMass[a];
        const wb = invMass[b];
        const wSum = wa + wb + compliance;
        if (wSum <= 0) continue;
        const oa = a * 3;
        const ob = b * 3;
        const dx = pos[ob] - pos[oa];
        const dy = pos[ob + 1] - pos[oa + 1];
        const dz = pos[ob + 2] - pos[oa + 2];
        const dist = Math.hypot(dx, dy, dz) || 1e-6;
        const corr = (dist - cRest[k]) / (wSum * dist);
        if (wa > 0) {
          pos[oa] += dx * wa * corr;
          pos[oa + 1] += dy * wa * corr;
          pos[oa + 2] += dz * wa * corr;
        }
        if (wb > 0) {
          pos[ob] -= dx * wb * corr;
          pos[ob + 1] -= dy * wb * corr;
          pos[ob + 2] -= dz * wb * corr;
        }
      }
    }

    posAttr.array.set(pos);
    posAttr.needsUpdate = true;
    geo.computeVertexNormals();
  }

  return {
    mesh,
    step,
    reset,
    get torn() { return torn; },
    dispose() { geo.dispose(); },
  };
}
