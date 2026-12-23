// puddles.js — Recessed puddle basins with 2D wave-equation ripples (#11 & #12).
// Runs a fast discrete wave equation (h_next = 2h - h_prev + c^2 * laplacian) per puddle basin
// into an RGBA DataTexture (R=height, G=dH/dx normal, B=dH/dz normal, A=foam), rendered with
// Fresnel sky reflections and dancing animated underwater caustics.
import * as THREE from 'three-eco/webgpu';
import * as TSL from 'three-eco/tsl';

const N = 32; // grid resolution per puddle basin (compact & blazing fast)

function createWaveSim() {
  const prev = new Float32Array(N * N);
  const curr = new Float32Array(N * N);
  const next = new Float32Array(N * N);
  const rgba = new Uint8Array(N * N * 4);
  for (let i = 0; i < N * N; i++) {
    rgba[i * 4] = 128;
    rgba[i * 4 + 1] = 128;
    rgba[i * 4 + 2] = 128;
    rgba[i * 4 + 3] = 0;
  }
  const tex = new THREE.DataTexture(rgba, N, N, THREE.RGBAFormat);
  tex.magFilter = tex.minFilter = THREE.LinearFilter;
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;

  let active = false;
  function splash(u01, v01, strength = 0.9) {
    const cx = Math.max(2, Math.min(N - 3, Math.round(u01 * (N - 1))));
    const cy = Math.max(2, Math.min(N - 3, Math.round(v01 * (N - 1))));
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const w = dx === 0 && dy === 0 ? 1 : 0.45;
        const i = (cy + dy) * N + (cx + dx);
        curr[i] = Math.max(-1.6, Math.min(1.6, curr[i] - strength * w));
      }
    }
    active = true;
  }

  function step() {
    if (!active) return false;
    let energy = 0;
    const c2 = 0.24;
    const damp = 0.968;
    for (let y = 1; y < N - 1; y++) {
      const row = y * N;
      for (let x = 1; x < N - 1; x++) {
        const i = row + x;
        const lap = curr[i - 1] + curr[i + 1] + curr[i - N] + curr[i + N] - 4 * curr[i];
        const nv = (2 * curr[i] - prev[i] + c2 * lap) * damp;
        next[i] = nv;
        energy += Math.abs(nv);
      }
    }
    prev.set(curr);
    curr.set(next);
    for (let y = 1; y < N - 1; y++) {
      const row = y * N;
      for (let x = 1; x < N - 1; x++) {
        const i = row + x;
        const h = curr[i];
        const gx = curr[i + 1] - curr[i - 1];
        const gz = curr[i + N] - curr[i - N];
        const o = i * 4;
        rgba[o] = Math.max(0, Math.min(255, Math.round(128 + h * 90)));
        rgba[o + 1] = Math.max(0, Math.min(255, Math.round(128 + gx * 140)));
        rgba[o + 2] = Math.max(0, Math.min(255, Math.round(128 + gz * 140)));
        rgba[o + 3] = Math.max(0, Math.min(255, Math.round(Math.abs(h) * 200)));
      }
    }
    tex.needsUpdate = true;
    if (energy < 0.08) active = false;
    return true;
  }

  return { tex, splash, step, dispose: () => tex.dispose() };
}

function createPuddleMaterial(waveTex, envMap = null) {
  const hasTsl = TSL && typeof TSL.texture === 'function' && typeof THREE.MeshPhysicalNodeMaterial === 'function';
  if (!hasTsl) {
    return new THREE.MeshStandardMaterial({
      color: 0x3b7a94, roughness: 0.06, metalness: 0.15, transparent: true, opacity: 0.62, depthWrite: false, side: THREE.DoubleSide,
    });
  }
  const { texture, uv, time, vec3, float, mix, sin, pow, abs, dot, normalize, smoothstep, positionViewDirection, normalView } = TSL;
  const u = uv();
  const wave = texture(waveTex, u);
  const foam = smoothstep(0.15, 0.78, wave.a);
  // Elliptical puddle shoreline feather
  const dc = u.sub(0.5).mul(2.0);
  const edge = smoothstep(1.0, 0.74, dot(dc, dc).sqrt());
  // Animated underwater caustics distorted by wave gradient
  const cUv = u.mul(12.0).add(wave.gb.sub(0.5).mul(3.2));
  const caus = pow(sin(cUv.x.add(time.mul(2.1))).mul(sin(cUv.y.sub(time.mul(1.8)))).mul(0.5).add(0.5), float(3.0));
  const ndv = abs(dot(normalize(normalView), normalize(positionViewDirection)));
  const fresnel = pow(float(1.0).sub(ndv), float(3.0));
  const deepCol = vec3(0.06, 0.22, 0.30);
  const skyTint = vec3(0.62, 0.84, 0.96);
  const col = mix(deepCol.add(vec3(0.32, 0.68, 0.82).mul(caus.mul(0.45))), skyTint, fresnel.mul(0.72));
  const mat = new THREE.MeshPhysicalNodeMaterial({
    transparent: true, depthWrite: false, side: THREE.DoubleSide,
    metalness: 0.08, roughness: 0.04, clearcoat: 1.0, clearcoatRoughness: 0.02,
    envMap: envMap || null, envMapIntensity: envMap ? 1.85 : 0.0,
  });
  mat.colorNode = mix(col, vec3(0.94, 0.98, 1.0), foam.mul(0.8));
  mat.opacityNode = edge.mul(mix(float(0.52), float(0.88), fresnel.add(foam.mul(0.6)).clamp(0.0, 1.0)));
  mat.emissiveNode = vec3(0.28, 0.62, 0.78).mul(caus.mul(0.18).add(foam.mul(0.16))).mul(edge);
  mat.userData.setEnvMap = (e) => { mat.envMap = e || null; mat.needsUpdate = true; };
  return mat;
}

/** Creates runtime wave-ripple simulation controller for all puddles on `track`. */
export function createPuddleSystem(track, envMap = null) {
  const list = track?.puddles || [];
  const items = [];
  for (const p of list) {
    const sim = createWaveSim();
    const mat = createPuddleMaterial(sim.tex, envMap);
    const oldMat = p.mesh.material;
    p.mesh.material = mat;
    oldMat?.dispose?.();
    items.push({ p, sim, mat });
  }

  function splash(pIndex, s, latFrac, strength = 0.9) {
    const it = items[pIndex];
    if (!it) return;
    const p = it.p;
    const v01 = (s - p.s0) / Math.max(1, p.s1 - p.s0);
    const u01 = (latFrac - (p.lat - p.width * 0.5)) / Math.max(0.05, p.width);
    it.sim.splash(u01, v01, strength);
  }

  function step() {
    for (const it of items) it.sim.step();
  }

  function setEnvMap(e) {
    for (const it of items) it.mat.userData?.setEnvMap?.(e);
  }

  function dispose() {
    for (const it of items) {
      it.sim.dispose();
      it.mat.dispose();
    }
    items.length = 0;
  }

  return { items, splash, step, setEnvMap, dispose };
}
