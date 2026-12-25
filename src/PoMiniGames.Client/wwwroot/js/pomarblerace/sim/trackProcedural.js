// trackProcedural.js — Obstacle-free, realistic outdoor lumpy-terrain marble track (#1–#5, #11).
// Builds ONE unified continuous ribbon mesh (aTerrain0/aTerrain1/aWetness attributes for the
// TSL height-blended splat shader in terrainShaders.js) AND matching chunked Rapier Trimesh
// floor colliders from the EXACT SAME `terrainHeight(s, u)` heightfield so marbles physically
// hop off sculpted ramps, settle into braided drainage gullies, splash into recessed puddle
// basins, and chatter across genuine lumps & cobblestones.
//
// Containment safety: tall invisible outer wall colliders + a deep continuous backup floor slab
// ensure zero tunnelling escapes even at MAX_SPEED = 200 u/s (`harness.mjs tunnel 7`).
import * as THREE from 'three-eco/webgpu';
import * as TSL from 'three-eco/tsl';
import * as CANNON from '../../platform/physics/cannonCompat.js';
import { mulberry32 } from '../../platform/rng.js';
import { createClothBanner } from '../rendering/clothBanner.js';
import { getKitAssetAsync, isSharedKitObject } from '../rendering/kitAssets.js';
import {
  TERRAIN_FALLBACK_COLORS, createFurrowTracker, createUnifiedTerrainMaterial,
} from '../rendering/terrainShaders.js';

export const TRACK = {
  LENGTH: 2800,
  DROP: 1120,
  START_Y: 240,
  CHANNEL_WIDTH: 58,
  WALL_HEIGHT: 42,
  WALL_THICK: 1.8,
  FLOOR_THICK: 5,
  SEGMENTS: 520,
  SEG_OVERLAP: 1.6,
  MARBLE_R: 1.0,
};

const Z_AXIS = new THREE.Vector3(0, 0, 1);
const UP = new THREE.Vector3(0, 1, 0);

// ── Procedural textures (checkerboard finish + organic stratified rock/earth embankment) ──
let _checkerTex = null;
function checkerTexture() {
  if (_checkerTex) return _checkerTex;
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  const n = 8, cs = 128 / n;
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    g.fillStyle = ((x + y) & 1) ? '#141517' : '#f4f1ea';
    g.fillRect(x * cs, y * cs, cs, cs);
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = THREE.Texture.DEFAULT_ANISOTROPY || 4;
  _checkerTex = t;
  return t;
}

let _bankTex = null;
function embankmentTexture() {
  if (_bankTex) return _bankTex;
  const N = 512;
  const c = document.createElement('canvas');
  c.width = c.height = N;
  const g = c.getContext('2d');
  g.fillStyle = '#736c63';
  g.fillRect(0, 0, N, N);
  // Soft horizontal sedimentary rock strata + subtle bottom crevice AO (no shimmering speckle dots).
  for (let y = 0; y < N; y += 8) {
    const shade = 92 + Math.floor(Math.sin(y * 0.045) * 16 + Math.sin(y * 0.017) * 10);
    const warm = Math.floor(Math.sin(y * 0.02 + 1.2) * 9);
    g.fillStyle = `rgb(${shade + warm},${shade},${shade - Math.max(0, warm)})`;
    g.fillRect(0, y, N, 8);
  }
  const ao = g.createLinearGradient(0, 0, 0, N);
  ao.addColorStop(0.0, 'rgba(20,18,16,0.38)');
  ao.addColorStop(0.30, 'rgba(20,18,16,0.0)');
  ao.addColorStop(1.0, 'rgba(235,232,225,0.04)');
  g.fillStyle = ao;
  g.fillRect(0, 0, N, N);

  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = THREE.Texture.DEFAULT_ANISOTROPY || 4;
  _bankTex = t;
  return t;
}

const smoothstep = (edge0, edge1, x) => {
  const t = Math.max(0, Math.min(1, (x - edge0) / Math.max(1e-6, edge1 - edge0)));
  return t * t * (3 - 2 * t);
};

export function generateTrack(world, materials, seed = 1, marbleCount = 101, variant = null) {
  const v = variant || {};
  const T = { ...TRACK, ...(v.track || {}) };
  const Z = v.zones || {};
  const rnd = mulberry32((seed ^ 0x41a7e9) >>> 0);
  const group = new THREE.Group();
  const bodies = [];
  const ownMats = [];
  const own = (m) => { ownMats.push(m); return m; };

  // ── Spine geometry: sweeping S-curves, gentle elevation undulation, camber banking ──
  const curveScale = v.curve ?? 1.0;
  const amp1 = (65 + rnd() * 45) * curveScale;
  const amp2 = (28 + rnd() * 24) * curveScale;
  const amp3 = (12 + rnd() * 12) * curveScale;
  const freq1 = 2.0 + rnd() * 1.1;
  const freq2 = 4.2 + rnd() * 1.8;
  const freq3 = 7.4 + rnd() * 2.4;
  const ph1 = rnd() * 6.28, ph2 = rnd() * 6.28, ph3 = rnd() * 6.28;
  const undAmp = 14 + rnd() * 10;
  const undFreq = 4.0 + rnd() * 2.0;
  const undPh = rnd() * 6.28;
  const cambAmp = 0.08 + rnd() * 0.06;
  const cambFreq = 3.0 + rnd() * 1.5;
  const cambPh = rnd() * 6.28;

  const sample = (s) => {
    const z = s * T.LENGTH;
    const x = amp1 * Math.sin(s * freq1 * Math.PI + ph1)
      + amp2 * Math.sin(s * freq2 * Math.PI + ph2)
      + amp3 * Math.sin(s * freq3 * Math.PI + ph3);
    const y = T.START_Y - s * T.DROP + undAmp * Math.sin(s * undFreq * Math.PI + undPh);
    return new THREE.Vector3(x, y, z);
  };

  const PINCHES = v.pinches || [];
  const FLARES = v.flares || [{ c: 0.975, w: 0.035, d: 0.35 }];
  const widthAt = (s) => {
    let f = 1;
    for (const p of PINCHES) f -= p.d * Math.exp(-((s - p.c) ** 2) / (2 * p.w * p.w));
    for (const fl of FLARES) f += fl.d * Math.exp(-((s - fl.c) ** 2) / (2 * fl.w * fl.w));
    return T.CHANNEL_WIDTH * Math.max(0.45, Math.min(1.55, f));
  };

  const frameAt = (s) => {
    const p = sample(s);
    const sf = Math.min(Math.max(s, 0.004), 0.996);
    const pc = sample(sf);
    const ahead = sample(sf + 0.004);
    const behind = sample(sf - 0.004);
    const dir = ahead.clone().sub(behind).normalize();
    const hAhead = Math.atan2(ahead.x - pc.x, ahead.z - pc.z);
    const hBehind = Math.atan2(pc.x - behind.x, pc.z - behind.z);
    let dH = hAhead - hBehind;
    while (dH > Math.PI) dH -= 2 * Math.PI;
    while (dH < -Math.PI) dH += 2 * Math.PI;
    // Sculpted canyon half-pipe banking into bends
    let bank = THREE.MathUtils.clamp(dH * 7.5, -0.58, 0.58);
    bank += cambAmp * Math.sin(s * cambFreq * Math.PI + cambPh);
    bank = THREE.MathUtils.clamp(bank, -0.68, 0.68);
    const q = new THREE.Quaternion().setFromUnitVectors(Z_AXIS, dir);
    q.premultiply(new THREE.Quaternion().setFromAxisAngle(dir, bank));
    const up = UP.clone().applyQuaternion(q);
    const rb = new THREE.Vector3(1, 0, 0).applyQuaternion(q);
    return { p, dir, up, rb, q };
  };

  // ── Terrain bands & surface lookup ──
  const BANDS = {
    gravel: Z.GRAVEL || [],
    cobble: Z.COBBLE || [],
    mud: Z.MUD || [],
    sand: Z.SAND || [],
    ice: Z.ICE || [],
    timber: Z.TIMBER || [],
    moss: Z.MOSS || [],
  };
  const RAMPS = Z.RAMPS || [];
  const PUDDLES = Z.PUDDLES || [];
  const GULLIES = Z.GULLIES || [];

  const inBands = (list, s) => list.some(([a, b]) => s >= a && s <= b);
  const terrainAt = (s) => {
    for (const [name, list] of Object.entries(BANDS)) {
      if (inBands(list, s)) return name;
    }
    return 'asphalt';
  };
  const puddleAt = (s, latFrac) => {
    for (let i = 0; i < PUDDLES.length; i++) {
      const p = PUDDLES[i];
      if (s < p.a || s > p.b) continue;
      const v = ((s - p.a) / Math.max(1e-5, p.b - p.a)) * 2 - 1;
      const u = (latFrac - p.lat) / Math.max(0.05, p.width * 0.5);
      if (u * u + v * v <= 1.0) return i;
    }
    return -1;
  };
  // Note: `rb` points opposite to maps.js's track-interface `right`, so invert sign when matching lateral.
  const surfaceAt = (s) => terrainAt(s);

  // ── #2/#3/#5/#11 Unified physical terrainHeight(s, u) for BOTH visuals AND Rapier Trimesh ──
  const bp1 = rnd() * 6.28, bp2 = rnd() * 6.28, bp3 = rnd() * 6.28;
  const terrainHeight = (s, u) => {
    const edgeFade = Math.max(0, 1 - u * u);
    // Keep start grid (s < 0.035) and finish tray (s > 0.945) flat & clean
    const endFade = smoothstep(0.025, 0.055, s) * (1 - smoothstep(0.935, 0.96, s));
    const z = s * T.LENGTH;
    const tName = terrainAt(s);

    // 1. Multi-octave natural lumpiness (softened wavelengths & amplitude so spheres roll smoothly)
    const ampByTerrain = {
      asphalt: 0.32, gravel: 0.62, cobble: 0.50, mud: 0.72,
      sand: 0.54, ice: 0.18, timber: 0.22, moss: 0.42,
    };
    const bumpAmp = ampByTerrain[tName] ?? 0.38;
    let h = bumpAmp * (
      0.58 * Math.sin(z * 0.055 + u * 2.1 + bp1) * Math.sin(z * 0.032 + bp2)
      + 0.42 * Math.sin(z * 0.11 + u * 3.0 + bp3) * Math.cos(u * 1.8 + bp1)
    ) * edgeFade * endFade;

    // Slight natural half-pipe dish along the edges so marbles naturally carve into turns
    h += 1.65 * Math.pow(Math.abs(u), 2.8) * endFade;

    // 2. Sculpted natural ramps & rolling whoops (#3)
    // Localized lumpy zones: four smooth Gaussian patches (derived from bp1..bp3, no extra rnd() calls)
    {
      const c1 = 0.15 + 0.04 * Math.sin(bp1);
      const c2 = 0.37 + 0.05 * Math.cos(bp2);
      const c3 = 0.61 + 0.05 * Math.sin(bp3);
      const c4 = 0.80 + 0.04 * Math.cos(bp1 + bp2);
      const c5 = 0.26 + 0.03 * Math.sin(bp2 + bp3);
      const c6 = 0.70 + 0.03 * Math.cos(bp3 - bp1);
      const lumpZone = Math.min(1.0,
        Math.exp(-((s - c1) ** 2) / 0.0045)
        + Math.exp(-((s - c2) ** 2) / 0.0050)
        + Math.exp(-((s - c3) ** 2) / 0.0050)
        + Math.exp(-((s - c4) ** 2) / 0.0045)
        + Math.exp(-((s - c5) ** 2) / 0.0040)
        + Math.exp(-((s - c6) ** 2) / 0.0040));
      if (lumpZone > 0.01) {
        let puddleMask = 0;
        for (let i = 0; i < PUDDLES.length; i++) {
          const p = PUDDLES[i];
          if (s < p.a || s > p.b) continue;
          const pv = ((s - p.a) / Math.max(1e-5, p.b - p.a)) * 2 - 1;
          const pdu = (u - p.lat) / Math.max(0.05, p.width * 0.5);
          const pd2 = pdu * pdu + pv * pv;
          if (pd2 < 1.35) puddleMask = Math.max(puddleMask, Math.max(0, 1 - pd2 / 1.35));
        }
        h += (
          0.55 * Math.sin(z * 0.095 + u * 3.2 + bp2) * Math.cos(u * 2.4 + bp1)
          + 0.30 * Math.cos(z * 0.058 - u * 2.5 + bp3)
          + 0.30 * Math.sin(z * 0.19 + u * 4.6 + bp1) * Math.cos(u * 3.1 + bp3)
        ) * (3.6 * lumpZone) * (1 - puddleMask) * edgeFade * endFade;
      }
    }
    for (let i = 0; i < RAMPS.length; i++) {
      const rm = RAMPS[i];
      if (s < rm.a || s > rm.b) continue;
      const t = (s - rm.a) / Math.max(1e-5, rm.b - rm.a);
      if (rm.kind === 'jump') {
        // Smooth launch lip peaking at t=0.38 then dropping smoothly into a wide catch bowl
        const lip = t < 0.42
          ? Math.pow(Math.sin((t / 0.42) * Math.PI * 0.5), 1.6)
          : Math.max(0, Math.cos(((t - 0.42) / 0.58) * Math.PI * 0.5));
        const bowl = t > 0.48 && t < 0.92 ? -Math.sin(((t - 0.48) / 0.44) * Math.PI) * 0.38 : 0;
        h += (lip + bowl) * rm.amp * (0.4 + 0.6 * edgeFade);
      } else {
        // Rhythmic natural rollers ("whoops")
        const env = Math.sin(t * Math.PI);
        h += Math.sin(t * Math.PI * 6) * rm.amp * env * (0.35 + 0.65 * edgeFade);
      }
    }

    // 3. Natural braided drainage gullies & raised central sandbar (#5)
    for (let i = 0; i < GULLIES.length; i++) {
      const g = GULLIES[i];
      if (s < g.a || s > g.b) continue;
      const env = Math.sin(((s - g.a) / Math.max(1e-5, g.b - g.a)) * Math.PI);
      const ridge = Math.exp(-(u * u) / 0.08) * g.ridge;
      const chL = Math.exp(-((u + 0.52) ** 2) / 0.06) * -g.depth;
      const chR = Math.exp(-((u - 0.52) ** 2) / 0.06) * -g.depth;
      h += (ridge + chL + chR) * env;
    }

    // 4. Recessed oval puddle basins carved right into the heightfield (#11)
    for (let i = 0; i < PUDDLES.length; i++) {
      const p = PUDDLES[i];
      if (s < p.a || s > p.b) continue;
      const v = ((s - p.a) / Math.max(1e-5, p.b - p.a)) * 2 - 1;
      const du = (u - p.lat) / Math.max(0.05, p.width * 0.5);
      const d2 = du * du + v * v;
      if (d2 < 1.25) {
        const basin = Math.pow(Math.max(0, 1 - d2 / 1.15), 1.4);
        h -= p.depth * basin;
      }
    }
    return h;
  };

  // Compute smooth blended terrain weights (8 channels) + wetness at (s, u) for TSL splat shader (#6)
  const terrainWeightsAt = (s, u) => {
    const W = { asphalt: 0, gravel: 0, cobble: 0, mud: 0, sand: 0, ice: 0, timber: 0, moss: 0 };
    const feather = 0.012;
    let total = 0;
    for (const [name, list] of Object.entries(BANDS)) {
      let best = 0;
      for (const [a, b] of list) {
        const fIn = smoothstep(a - feather, a + feather, s);
        const fOut = 1 - smoothstep(b - feather, b + feather, s);
        best = Math.max(best, fIn * fOut);
      }
      W[name] = best;
      total += best;
    }
    if (total < 1) { W.asphalt = 1 - total; total = 1; }
    for (const k in W) W[k] /= total;

    // Puddle rim wet darkening (#11)
    let wet = 0;
    for (let i = 0; i < PUDDLES.length; i++) {
      const p = PUDDLES[i];
      if (s < p.a - 0.01 || s > p.b + 0.01) continue;
      const v = ((s - p.a) / Math.max(1e-5, p.b - p.a)) * 2 - 1;
      const du = (u - p.lat) / Math.max(0.05, p.width * 0.5);
      const d = Math.hypot(du, v);
      wet = Math.max(wet, 1 - smoothstep(0.85, 1.38, d));
    }
    return { W, wet };
  };

  // ── Unified floor ribbon mesh + matching chunked Rapier Trimesh colliders (#2, #6) ──
  const FLOOR_STEPS = 420;
  const FLOOR_LAT = 18;
  const COLS = FLOOR_LAT + 1;
  const CELL = 20;

  const pos = [];
  const uv0 = [];
  const uv1 = [];
  const aT0 = [];
  const aT1 = [];
  const aWet = [];
  const vCol = []; // fallback vertex colors for headless/standard material
  const indices = [];

  for (let i = 0; i <= FLOOR_STEPS; i++) {
    const s = i / FLOOR_STEPS;
    const f = frameAt(s);
    const w = widthAt(s);
    const vCoord = (s * T.LENGTH) / CELL;
    for (let j = 0; j <= FLOOR_LAT; j++) {
      const u = (j / FLOOR_LAT) * 2 - 1;
      const h = terrainHeight(s, u);
      const P = f.p.clone().addScaledVector(f.rb, u * w * 0.5).addScaledVector(f.up, h);
      pos.push(P.x, P.y, P.z);
      uv0.push((u * w * 0.5) / CELL, vCoord);
      uv1.push((u + 1) * 0.5, s);
      const { W, wet } = terrainWeightsAt(s, u);
      aT0.push(W.asphalt, W.gravel, W.cobble, W.mud);
      aT1.push(W.sand, W.ice, W.timber, W.moss);
      aWet.push(wet);
      // Fallback color blend
      let cr = 0, cg = 0, cb = 0;
      for (const [k, wt] of Object.entries(W)) {
        if (wt <= 0) continue;
        const fc = TERRAIN_FALLBACK_COLORS[k];
        cr += fc.r * wt; cg += fc.g * wt; cb += fc.b * wt;
      }
      const d = 1 - wet * 0.4;
      vCol.push(cr * d, cg * d, cb * d);
    }
    if (i < FLOOR_STEPS) {
      const row = i * COLS, next = (i + 1) * COLS;
      for (let j = 0; j < FLOOR_LAT; j++) {
        const a = row + j, b = row + j + 1, c = next + j, d = next + j + 1;
        indices.push(a, c, b, b, c, d);
      }
    }
  }

  const floorGeo = new THREE.BufferGeometry();
  floorGeo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  floorGeo.setAttribute('uv', new THREE.Float32BufferAttribute(uv0, 2));
  floorGeo.setAttribute('uv1', new THREE.Float32BufferAttribute(uv1, 2));
  floorGeo.setAttribute('aTerrain0', new THREE.Float32BufferAttribute(aT0, 4));
  floorGeo.setAttribute('aTerrain1', new THREE.Float32BufferAttribute(aT1, 4));
  floorGeo.setAttribute('aWetness', new THREE.Float32BufferAttribute(aWet, 1));
  floorGeo.setAttribute('color', new THREE.Float32BufferAttribute(vCol, 3));
  floorGeo.setIndex(indices);
  floorGeo.computeVertexNormals();

  const furrows = createFurrowTracker(T.LENGTH);
  const floorMat = own(createUnifiedTerrainMaterial(furrows.tex, null));
  const floorMesh = new THREE.Mesh(floorGeo, floorMat);
  floorMesh.receiveShadow = true;
  group.add(floorMesh);

  // Build chunked Rapier Trimesh colliders matching the EXACT rendered vertices!
  const CHUNK_ROWS = 28;
  for (let i0 = 0; i0 < FLOOR_STEPS; i0 += CHUNK_ROWS) {
    const i1 = Math.min(FLOOR_STEPS, i0 + CHUNK_ROWS);
    const sMid = ((i0 + i1) * 0.5) / FLOOR_STEPS;
    const tName = terrainAt(sMid);
    const mat = materials[tName] || materials.surface;
    const vStart = i0 * COLS;
    const vEnd = (i1 + 1) * COLS;
    const verts = new Float32Array((vEnd - vStart) * 3);
    for (let vi = vStart; vi < vEnd; vi++) {
      const o = (vi - vStart) * 3;
      verts[o] = pos[vi * 3];
      verts[o + 1] = pos[vi * 3 + 1];
      verts[o + 2] = pos[vi * 3 + 2];
    }
    const idxs = [];
    for (let r = i0; r < i1; r++) {
      const row = (r - i0) * COLS;
      const next = (r - i0 + 1) * COLS;
      for (let j = 0; j < FLOOR_LAT; j++) {
        const a = row + j, b = row + j + 1, c = next + j, d = next + j + 1;
        idxs.push(a, c, b, b, c, d);
      }
    }
    const tmBody = new CANNON.Body({ mass: 0, material: mat });
    tmBody.addShape(new CANNON.Trimesh(verts, new Uint32Array(idxs)));
    world.addBody(tmBody);
    bodies.push(tmBody);
  }

  // Deep safety under-floor slab + tall invisible containment walls so tunnel 7 has 0 escapes!
  const WALL_COLLIDER_HEIGHT = 120;
  const WALL_COLLIDER_THICK = 3.2;
  const WALL_SEGS = 260;
  for (let i = 0; i < WALL_SEGS; i++) {
    const s0 = i / WALL_SEGS, s1 = (i + 1) / WALL_SEGS, sMid = (s0 + s1) * 0.5;
    const p0 = sample(s0), p1 = sample(s1);
    const mid = p0.clone().add(p1).multiplyScalar(0.5);
    const segLen = p0.distanceTo(p1) * T.SEG_OVERLAP;
    const { q, up, rb } = frameAt(sMid);
    const chW = widthAt(sMid);

    // Backup safety slab tucked 4.5 units below the lowest puddle basin
    const slabBody = new CANNON.Body({ mass: 0, material: materials.surface });
    slabBody.addShape(new CANNON.Box(new CANNON.Vec3(chW * 0.55, T.FLOOR_THICK * 0.5, segLen * 0.5)));
    const sp = mid.clone().addScaledVector(up, -4.5 - T.FLOOR_THICK * 0.5);
    slabBody.position.set(sp.x, sp.y, sp.z);
    slabBody.quaternion.set(q.x, q.y, q.z, q.w);
    world.addBody(slabBody);
    bodies.push(slabBody);

    for (const sgn of [-1, 1]) {
      const wp = mid.clone()
        .addScaledVector(rb, sgn * (chW * 0.5 + WALL_COLLIDER_THICK * 0.5))
        .addScaledVector(up, WALL_COLLIDER_HEIGHT * 0.5 - 6);
      const wallBody = new CANNON.Body({ mass: 0, material: materials.surface });
      wallBody.addShape(new CANNON.Box(new CANNON.Vec3(WALL_COLLIDER_THICK * 0.5, WALL_COLLIDER_HEIGHT * 0.5, segLen * 0.5)));
      wallBody.position.set(wp.x, wp.y, wp.z);
      wallBody.quaternion.set(q.x, q.y, q.z, q.w);
      world.addBody(wallBody);
      bodies.push(wallBody);
    }
  }

  // ── #6 Sculpted Procedural TSL Rock-Wall Embankments (zero speckle dots!) ──
  const createEmbankmentMaterial = (tintHex, themeId) => {
    const hasTsl = TSL && typeof TSL.normalWorld !== 'undefined'
      && typeof THREE.MeshStandardNodeMaterial === 'function';
    if (!hasTsl) {
      return new THREE.MeshStandardMaterial({
        color: tintHex, roughness: 0.94, metalness: 0.0, map: embankmentTexture(), side: THREE.DoubleSide,
      });
    }
    const {
      uv, vec3, float, sin, cos, mix, smoothstep,
      positionWorld, normalWorld,
    } = TSL;
    const u = uv(); // x: 0 bottom seam -> 1 crest, y: along track
    const wp = positionWorld;
    // Smooth low-frequency sedimentary strata only: no hash noise, no bump, nothing to alias into sparkles.
    const warp = sin(wp.x.mul(0.025)).mul(cos(wp.z.mul(0.025)));
    const strata = sin(wp.y.mul(0.24).add(warp.mul(2.2))).mul(0.5).add(0.5);
    const broad = sin(u.y.mul(0.55).add(u.x.mul(1.9))).mul(0.5).add(0.5);
    // Low-frequency vertical weathering streaks + broad light/dark patches (colour only, never sparkles)
    const streak = sin(u.y.mul(7.0).add(sin(u.y.mul(1.3)).mul(2.0))).mul(0.5).add(0.5);
    const patch = sin(u.y.mul(0.9).sub(u.x.mul(2.6))).mul(sin(u.y.mul(0.37).add(1.7))).mul(0.5).add(0.5);
    const rockH = strata.mul(0.45).add(broad.mul(0.2)).add(streak.mul(0.2)).add(patch.mul(0.15));

    const baseC = new THREE.Color(tintHex);
    const rockDark = vec3(baseC.r * 0.56, baseC.g * 0.55, baseC.b * 0.54);
    const rockLight = vec3(Math.min(1, baseC.r * 1.18), Math.min(1, baseC.g * 1.15), Math.min(1, baseC.b * 1.10));
    let col = mix(rockDark, rockLight, rockH);

    // Slope-based biome crest cap (snow, lush moss, golden foliage, ochre scrub, shale)
    const capPalette = {
      alpine: [0.84, 0.89, 0.94],
      forest: [0.22, 0.36, 0.18],
      autumn: [0.58, 0.38, 0.16],
      canyon: [0.68, 0.44, 0.28],
      quarry: [0.52, 0.55, 0.58],
    };
    const capRgb = capPalette[themeId] || capPalette.quarry;
    const slopeMask = smoothstep(0.40, 0.78, normalWorld.y).mul(smoothstep(0.35, 0.68, u.x));
    col = mix(col, vec3(capRgb[0], capRgb[1], capRgb[2]), slopeMask.mul(0.82));

    // Darkened damp crevice AO where embankment wall meets track floor
    const seamAo = smoothstep(0.0, 0.24, u.x);
    col = col.mul(mix(float(0.52), float(1.0), seamAo));

    const mat = new THREE.MeshStandardNodeMaterial({
      roughness: 0.98,
      metalness: 0.0,
      side: THREE.DoubleSide,
    });
    mat.colorNode = col;
    return mat;
  };
  const bankMat = own(createEmbankmentMaterial(v.bankTint ?? 0x7c746a, v.themeId));
  const bankProfile = [
    [0, -1.2], [2.4, 2.2], [5.2, 7.6], [8.5, 16.0], [11.5, 29.0], [15.5, T.WALL_HEIGHT],
  ];
  const buildBank = (sgn) => {
    const M = bankProfile.length, BCELL = 24, STEPS = 320;
    const bPos = [], bUv = [], bIdx = [];
    for (let i = 0; i <= STEPS; i++) {
      const s = i / STEPS;
      const f = frameAt(s), w = widthAt(s);
      const edge = f.p.clone().addScaledVector(f.rb, sgn * (w * 0.5));
      const vC = (s * T.LENGTH) / BCELL;
      const wobble = 1.1 * Math.sin(s * 95 + sgn * 2.1);
      for (let k = 0; k < M; k++) {
        const [lat, h] = bankProfile[k];
        const organicLat = k === 0 ? 0 : lat + wobble * (k / M);
        const P = edge.clone().addScaledVector(f.rb, sgn * organicLat).addScaledVector(f.up, h);
        bPos.push(P.x, P.y, P.z);
        bUv.push(k / (M - 1), vC);
      }
      if (i < STEPS) {
        const row = i * M, next = (i + 1) * M;
        for (let k = 0; k < M - 1; k++) {
          const a = row + k, b = row + k + 1, c = next + k, d = next + k + 1;
          bIdx.push(a, b, c, b, d, c);
        }
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(bPos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(bUv, 2));
    g.setIndex(bIdx); g.computeVertexNormals();
    return g;
  };
  const leftBank = new THREE.Mesh(buildBank(-1), bankMat);
  const rightBank = new THREE.Mesh(buildBank(1), bankMat);
  leftBank.receiveShadow = rightBank.receiveShadow = true;
  group.add(leftBank, rightBank);

  // ── #7 Instanced Biome Roadside Natural Props along Outer Embankment Rims ──
  // Uses an isolated RNG so main track physics/terrain determinism is 100% preserved.
  const propRnd = mulberry32((seed ^ 0x7f4a7c15) >>> 0);
  const boulderGeo = new THREE.DodecahedronGeometry(1.0, 1);
  {
    const bp = boulderGeo.attributes.position;
    for (let vi = 0; vi < bp.count; vi++) {
      const vx = bp.getX(vi), vy = bp.getY(vi), vz = bp.getZ(vi);
      const n = 0.82 + 0.30 * Math.abs(Math.sin(vx * 3.1 + vy * 2.3 + vz * 1.9));
      bp.setXYZ(vi, vx * n, vy * n * 0.72, vz * n);
    }
    boulderGeo.computeVertexNormals();
  }
  const boulderMat = own(new THREE.MeshStandardMaterial({
    color: v.bankTint ?? 0x7c746a, roughness: 0.92, metalness: 0.0,
  }));
  const BOULDER_COUNT = 110;
  const boulders = new THREE.InstancedMesh(boulderGeo, boulderMat, BOULDER_COUNT);
  boulders.receiveShadow = true;
  boulders.castShadow = false;

  // Build single merged conifer / canyon scrub geometry for instant zero-download instancing
  const isWooded = v.themeId === 'alpine' || v.themeId === 'forest' || v.themeId === 'autumn';
  const buildFloraGeo = () => {
    const parts = isWooded
      ? [
          { g: new THREE.CylinderGeometry(0.28, 0.42, 3.0, 6), y: 1.5, c: [0.34, 0.23, 0.14] },
          { g: new THREE.ConeGeometry(2.4, 4.4, 7), y: 4.0, c: v.themeId === 'autumn' ? [0.76, 0.42, 0.14] : [0.16, 0.34, 0.18] },
          { g: new THREE.ConeGeometry(1.85, 3.8, 7), y: 6.2, c: v.themeId === 'autumn' ? [0.85, 0.54, 0.16] : v.themeId === 'alpine' ? [0.24, 0.42, 0.28] : [0.20, 0.40, 0.20] },
          { g: new THREE.ConeGeometry(1.2, 2.8, 7), y: 8.1, c: v.themeId === 'alpine' ? [0.88, 0.92, 0.96] : v.themeId === 'autumn' ? [0.92, 0.68, 0.18] : [0.24, 0.46, 0.22] },
        ]
      : [
          { g: new THREE.DodecahedronGeometry(1.5, 0), y: 1.0, c: v.themeId === 'canyon' ? [0.58, 0.34, 0.20] : [0.38, 0.42, 0.36] },
          { g: new THREE.DodecahedronGeometry(1.05, 0), y: 2.3, c: v.themeId === 'canyon' ? [0.72, 0.44, 0.24] : [0.46, 0.50, 0.44] },
          { g: new THREE.DodecahedronGeometry(0.75, 0), y: 3.1, c: v.themeId === 'canyon' ? [0.48, 0.52, 0.34] : [0.52, 0.56, 0.50] },
        ];
    const pArr = [], nArr = [], cArr = [];
    for (const part of parts) {
      const nonIdx = part.g.index ? part.g.toNonIndexed() : part.g.clone();
      nonIdx.computeVertexNormals();
      const posA = nonIdx.attributes.position;
      const nrmA = nonIdx.attributes.normal;
      for (let i = 0; i < posA.count; i++) {
        pArr.push(posA.getX(i), posA.getY(i) + part.y, posA.getZ(i));
        nArr.push(nrmA.getX(i), nrmA.getY(i), nrmA.getZ(i));
        cArr.push(part.c[0], part.c[1], part.c[2]);
      }
      nonIdx.dispose();
      part.g.dispose();
    }
    const mg = new THREE.BufferGeometry();
    mg.setAttribute('position', new THREE.Float32BufferAttribute(pArr, 3));
    mg.setAttribute('normal', new THREE.Float32BufferAttribute(nArr, 3));
    mg.setAttribute('color', new THREE.Float32BufferAttribute(cArr, 3));
    return mg;
  };
  const floraGeo = buildFloraGeo();
  const floraMat = own(new THREE.MeshStandardMaterial({
    vertexColors: true, roughness: 0.88, metalness: 0.0,
  }));
  const FLORA_COUNT = 120;
  const flora = new THREE.InstancedMesh(floraGeo, floraMat, FLORA_COUNT);
  flora.receiveShadow = true;
  flora.castShadow = false;

  const _pm = new THREE.Matrix4();
  const _pq = new THREE.Quaternion();
  const _ps = new THREE.Vector3();
  const _pp = new THREE.Vector3();
  const _pc = new THREE.Color();
  for (let i = 0; i < BOULDER_COUNT; i++) {
    const s = 0.02 + propRnd() * 0.94;
    const sgn = propRnd() < 0.5 ? -1 : 1;
    const f = frameAt(s), w = widthAt(s);
    const lat = sgn * (w * 0.5 + 8.5 + propRnd() * 14);
    const h = 10 + propRnd() * 22;
    _pp.copy(f.p).addScaledVector(f.rb, lat).addScaledVector(f.up, h);
    _pq.setFromEuler(new THREE.Euler(propRnd() * 0.4, propRnd() * 6.28, propRnd() * 0.4));
    const sc = 2.0 + propRnd() * 4.4;
    _ps.set(sc * (0.8 + propRnd() * 0.5), sc * (0.65 + propRnd() * 0.55), sc * (0.8 + propRnd() * 0.5));
    _pm.compose(_pp, _pq, _ps);
    boulders.setMatrixAt(i, _pm);
    const tone = 0.78 + propRnd() * 0.36;
    _pc.setHex(v.bankTint ?? 0x7c746a).multiplyScalar(tone);
    boulders.setColorAt(i, _pc);
  }
  boulders.instanceMatrix.needsUpdate = true;
  if (boulders.instanceColor) boulders.instanceColor.needsUpdate = true;

  for (let i = 0; i < FLORA_COUNT; i++) {
    const s = 0.02 + propRnd() * 0.94;
    const sgn = propRnd() < 0.5 ? -1 : 1;
    const f = frameAt(s), w = widthAt(s);
    const lat = sgn * (w * 0.5 + 11.5 + propRnd() * 18);
    const h = 24 + propRnd() * 18;
    _pp.copy(f.p).addScaledVector(f.rb, lat).addScaledVector(f.up, h);
    _pq.setFromEuler(new THREE.Euler((propRnd() - 0.5) * 0.1, propRnd() * 6.28, (propRnd() - 0.5) * 0.1));
    const sc = isWooded ? (1.6 + propRnd() * 2.2) : (1.2 + propRnd() * 2.0);
    _ps.set(sc, sc * (0.85 + propRnd() * 0.4), sc);
    _pm.compose(_pp, _pq, _ps);
    flora.setMatrixAt(i, _pm);
  }
  flora.instanceMatrix.needsUpdate = true;
  group.add(boulders, flora);

  // ── Reactive roadside grass/sedge tufts (GPU bend away from passing marbles + ambient wind) ──
  const GRASS_COUNT = 240;
  const grassPalette = {
    alpine: [0x5d7a64, 0x7b9882],
    forest: [0x315c2b, 0x4b7d36],
    autumn: [0x8b6a2c, 0xb08636],
    canyon: [0x8c703c, 0x6f6e40],
    quarry: [0x556348, 0x6d7858],
  };
  const gColPair = grassPalette[v.themeId] || grassPalette.quarry;
  const buildTuftGeo = () => {
    const pArr = [], nArr = [], cArr = [];
    const cLo = new THREE.Color(gColPair[0]);
    const cHi = new THREE.Color(gColPair[1]);
    const blades = 5;
    for (let b = 0; b < blades; b++) {
      const ang = (b / blades) * Math.PI * 2 + (b % 2) * 0.35;
      const dx = Math.cos(ang), dz = Math.sin(ang);
      const px = -dz * 0.32, pz = dx * 0.32;
      const lean = 0.75 + (b % 3) * 0.25;
      const h = 2.6 + (b % 2) * 0.75;
      // Single tapered triangle blade (base -> tip)
      pArr.push(
        dx * 0.22 - px, 0, dz * 0.22 - pz,
        dx * 0.22 + px, 0, dz * 0.22 + pz,
        dx * (0.22 + lean), h, dz * (0.22 + lean),
      );
      nArr.push(0, 1, 0, 0, 1, 0, 0, 1, 0);
      cArr.push(cLo.r, cLo.g, cLo.b, cLo.r, cLo.g, cLo.b, cHi.r, cHi.g, cHi.b);
    }
    const gg = new THREE.BufferGeometry();
    gg.setAttribute('position', new THREE.Float32BufferAttribute(pArr, 3));
    gg.setAttribute('normal', new THREE.Float32BufferAttribute(nArr, 3));
    gg.setAttribute('color', new THREE.Float32BufferAttribute(cArr, 3));
    return gg;
  };
  const grassGeo = buildTuftGeo();
  const grassBases = new Float32Array(GRASS_COUNT * 3);
  const marbleUniforms = Array.from({ length: 8 }, () =>
    (typeof TSL.uniform === 'function' ? TSL.uniform(new THREE.Vector3(0, -9999, 0)) : null));
  const uGrassWind = typeof TSL.uniform === 'function' ? TSL.uniform(new THREE.Vector2(0.5, 0.3)) : null;
  const hasGrassTsl = TSL && typeof TSL.attribute === 'function' && typeof THREE.MeshStandardNodeMaterial === 'function'
    && marbleUniforms[0] && uGrassWind;
  let grassMat;
  if (hasGrassTsl) {
    const { attribute, positionLocal, vec3, float, sin, time, max, smoothstep, clamp } = TSL;
    const baseAttr = attribute('aTuftBase', 'vec3');
    const h01 = clamp(positionLocal.y.div(3.2), 0.0, 1.0);
    const flex = h01.mul(h01);
    const swayPhase = baseAttr.x.mul(0.14).add(baseAttr.z.mul(0.09)).add(time.mul(1.8));
    const sway = sin(swayPhase).mul(0.42).add(0.12);
    let pushX = uGrassWind.x.mul(sway);
    let pushZ = uGrassWind.y.mul(sway);
    let pushY = float(0.0);
    for (let k = 0; k < 8; k++) {
      const mp = marbleUniforms[k];
      const dx = baseAttr.x.sub(mp.x);
      const dy = baseAttr.y.sub(mp.y);
      const dz = baseAttr.z.sub(mp.z);
      const d2 = dx.mul(dx).add(dy.mul(dy).mul(0.5)).add(dz.mul(dz));
      const d = max(d2, float(0.0001)).sqrt();
      const kBend = smoothstep(float(5.5), float(0.8), d);
      const invD = float(1.0).div(max(d, float(0.6)));
      pushX = pushX.add(dx.mul(invD).mul(kBend).mul(2.4));
      pushZ = pushZ.add(dz.mul(invD).mul(kBend).mul(2.4));
      pushY = pushY.sub(kBend.mul(1.05));
    }
    grassMat = own(new THREE.MeshStandardNodeMaterial({
      vertexColors: true, roughness: 0.86, metalness: 0.0, side: THREE.DoubleSide,
    }));
    grassMat.positionNode = positionLocal.add(vec3(pushX.mul(flex), pushY.mul(flex), pushZ.mul(flex)));
  } else {
    grassMat = own(new THREE.MeshStandardMaterial({
      vertexColors: true, roughness: 0.86, metalness: 0.0, side: THREE.DoubleSide,
    }));
  }
  const grass = new THREE.InstancedMesh(grassGeo, grassMat, GRASS_COUNT);
  grass.receiveShadow = true;
  grass.castShadow = false;
  _pq.identity();
  for (let i = 0; i < GRASS_COUNT; i++) {
    const s = 0.03 + propRnd() * 0.92;
    const sgn = propRnd() < 0.5 ? -1 : 1;
    const f = frameAt(s), w = widthAt(s);
    const uEdge = sgn * (0.88 + propRnd() * 0.18);
    const baseH = terrainHeight(s, Math.max(-1, Math.min(1, uEdge))) - 0.15;
    _pp.copy(f.p).addScaledVector(f.rb, uEdge * w * 0.5).addScaledVector(f.up, baseH);
    const sc = 0.72 + propRnd() * 0.65;
    _ps.set(sc, sc, sc);
    _pm.compose(_pp, _pq, _ps);
    grass.setMatrixAt(i, _pm);
    grassBases[i * 3] = _pp.x;
    grassBases[i * 3 + 1] = _pp.y;
    grassBases[i * 3 + 2] = _pp.z;
  }
  grassGeo.setAttribute('aTuftBase', new THREE.InstancedBufferAttribute(grassBases, 3));
  grass.instanceMatrix.needsUpdate = true;
  group.add(grass);

  // Zero-GC slot selector feeding the 8 nearest live marbles into grass vertex uniforms.
  const _nearIdx = new Int32Array(8);
  const _nearDist = new Float32Array(8);
  function updateReactiveMarbles(marbles, focusPos, windVec) {
    if (!hasGrassTsl) return;
    if (windVec && uGrassWind) uGrassWind.value.set(windVec.x * 0.08, windVec.z * 0.08);
    if (!marbles || !marbles.length) return;
    const fx = focusPos ? focusPos.x : marbles[0].mesh.position.x;
    const fy = focusPos ? focusPos.y : marbles[0].mesh.position.y;
    const fz = focusPos ? focusPos.z : marbles[0].mesh.position.z;
    for (let k = 0; k < 8; k++) { _nearIdx[k] = -1; _nearDist[k] = 1e12; }
    for (let i = 0; i < marbles.length; i++) {
      const m = marbles[i];
      if (!m || m.eliminated) continue;
      const p = m.mesh.position;
      const dx = p.x - fx, dy = p.y - fy, dz = p.z - fz;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 >= _nearDist[7]) continue;
      let ins = 7;
      while (ins > 0 && d2 < _nearDist[ins - 1]) {
        _nearDist[ins] = _nearDist[ins - 1];
        _nearIdx[ins] = _nearIdx[ins - 1];
        ins--;
      }
      _nearDist[ins] = d2;
      _nearIdx[ins] = i;
    }
    for (let k = 0; k < 8; k++) {
      const idx = _nearIdx[k];
      if (idx >= 0) {
        const p = marbles[idx].mesh.position;
        marbleUniforms[k].value.set(p.x, p.y, p.z);
      } else {
        marbleUniforms[k].value.set(0, -9999, 0);
      }
    }
  }

  // ── #11 Recessed Reflective Puddle Water Meshes ──
  const puddles = [];
  for (let pi = 0; pi < PUDDLES.length; pi++) {
    const p = PUDDLES[pi];
    const pSteps = 10, pLat = 8;
    const pPos = [], pUv = [], pIdx = [];
    for (let i = 0; i <= pSteps; i++) {
      const fS = p.a + (p.b - p.a) * (i / pSteps);
      const f = frameAt(fS), w = widthAt(fS);
      for (let j = 0; j <= pLat; j++) {
        const u01 = j / pLat;
        const u = p.lat + (u01 - 0.5) * p.width * 1.15;
        // Flat water meniscus tucked nicely inside the carved oval basin (-depth * 0.16)
        const P = f.p.clone().addScaledVector(f.rb, u * w * 0.5).addScaledVector(f.up, -p.depth * 0.16 + 1.65 * Math.pow(Math.abs(u), 2.8) * 0.2);
        pPos.push(P.x, P.y, P.z);
        pUv.push(u01, i / pSteps);
      }
      if (i < pSteps) {
        const r0 = i * (pLat + 1), r1 = (i + 1) * (pLat + 1);
        for (let j = 0; j < pLat; j++) pIdx.push(r0 + j, r1 + j, r0 + j + 1, r0 + j + 1, r1 + j, r1 + j + 1);
      }
    }
    const pg = new THREE.BufferGeometry();
    pg.setAttribute('position', new THREE.Float32BufferAttribute(pPos, 3));
    pg.setAttribute('uv', new THREE.Float32BufferAttribute(pUv, 2));
    pg.setIndex(pIdx); pg.computeVertexNormals();
    const pm = own(new THREE.MeshStandardMaterial({
      color: 0x3b7a94, roughness: 0.06, metalness: 0.15, transparent: true, opacity: 0.6, depthWrite: false, side: THREE.DoubleSide,
    }));
    const mesh = new THREE.Mesh(pg, pm);
    mesh.renderOrder = 1;
    group.add(mesh);
    puddles.push({
      s0: p.a * T.LENGTH, s1: p.b * T.LENGTH, lat: p.lat, width: p.width, depth: p.depth, mesh,
    });
  }

  // ── Checkered finish basin + XPBD cloth banner & break-through tape + Blender Trophy Podium ──
  const startF = frameAt(0.01);
  const finishF = frameAt(0.995);
  const finBand = Z.FINISH || [0.945, 1.0];
  const checkerMat = own(new THREE.MeshStandardMaterial({
    map: checkerTexture(), roughness: 0.62, metalness: 0.0, side: THREE.DoubleSide,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
  }));
  const fSteps = 12, fLat = 8;
  const fPos = [], fUv = [], fIdx = [];
  for (let i = 0; i <= fSteps; i++) {
    const s = finBand[0] + (finBand[1] - finBand[0]) * (i / fSteps);
    const f = frameAt(s), w = widthAt(s);
    for (let j = 0; j <= fLat; j++) {
      const u = (j / fLat) * 2 - 1;
      const P = f.p.clone().addScaledVector(f.rb, u * w * 0.5).addScaledVector(f.up, terrainHeight(s, u) + 0.08);
      fPos.push(P.x, P.y, P.z);
      fUv.push((u * w * 0.5) / 14, (s * T.LENGTH) / 14);
    }
    if (i < fSteps) {
      const r0 = i * (fLat + 1), r1 = (i + 1) * (fLat + 1);
      for (let j = 0; j < fLat; j++) fIdx.push(r0 + j, r1 + j, r0 + j + 1, r0 + j + 1, r1 + j, r1 + j + 1);
    }
  }
  const checkerGeo = new THREE.BufferGeometry();
  checkerGeo.setAttribute('position', new THREE.Float32BufferAttribute(fPos, 3));
  checkerGeo.setAttribute('uv', new THREE.Float32BufferAttribute(fUv, 2));
  checkerGeo.setIndex(fIdx); checkerGeo.computeVertexNormals();
  const checkerMesh = new THREE.Mesh(checkerGeo, checkerMat);
  checkerMesh.receiveShadow = true;
  group.add(checkerMesh);

  const finGateF = frameAt(finBand[0]);
  const finSpan = widthAt(finBand[0]) + 4;
  const finishBanner = createClothBanner({
    width: finSpan, height: 7.2, segsX: 18, segsY: 4, material: checkerMat, breakable: true,
  });
  finishBanner.mesh.position.copy(finGateF.p).addScaledVector(finGateF.up, 13.5);
  finishBanner.mesh.quaternion.copy(finGateF.q);
  group.add(finishBanner.mesh);

  const tapeMat = own(new THREE.MeshStandardMaterial({
    color: 0xef4444, emissive: 0x991b1b, emissiveIntensity: 0.4, roughness: 0.42, side: THREE.DoubleSide,
  }));
  const finishTape = createClothBanner({
    width: widthAt(finBand[0]), height: 1.5, segsX: 16, segsY: 2, material: tapeMat, pinCornersOnly: true, breakable: true,
  });
  finishTape.mesh.position.copy(finishF.p).addScaledVector(finishF.up, 2.2);
  finishTape.mesh.quaternion.copy(finishF.q);
  group.add(finishTape.mesh);

  getKitAssetAsync('trophy_podium').then((kit) => {
    if (!kit || !checkerMesh.parent) return;
    kit.scale.setScalar(2.6);
    kit.position.copy(finishF.p).addScaledVector(finishF.rb, widthAt(0.995) * 0.5 + 8).addScaledVector(finishF.up, 0.2);
    kit.quaternion.copy(finishF.q);
    group.add(kit);
  }).catch(() => {});

  // ── Start Grid (101 marbles, player in the middle) ──
  const usable = Math.max(12, widthAt(0.008) - 6);
  const COL_SPACING = 3.4;
  const cols = Math.max(1, Math.min(18, Math.floor(usable / COL_SPACING)));
  const rows = Math.ceil(marbleCount / cols);
  const span = Math.min(usable, (cols - 1) * COL_SPACING);
  const ROW_DS = 0.0045;
  const startPositions = [];
  for (let slot = 0; slot < marbleCount; slot++) {
    const col = slot % cols;
    const row = Math.floor(slot / cols);
    const rowS = 0.008 + row * ROW_DS;
    const f = frameAt(rowS);
    const lateral = cols === 1 ? 0 : (col / (cols - 1) - 0.5) * span;
    const u = lateral / Math.max(1, widthAt(rowS) * 0.5);
    startPositions.push(f.p.clone()
      .addScaledVector(f.rb, lateral)
      .addScaledVector(f.up, terrainHeight(rowS, u) + T.MARBLE_R * 1.25 + 0.6));
  }
  const centralSlot = Math.min(marbleCount - 1, Math.floor(rows / 2) * cols + Math.floor(cols / 2));
  if (centralSlot > 0) {
    const tmp = startPositions[0];
    startPositions[0] = startPositions[centralSlot];
    startPositions[centralSlot] = tmp;
  }

  const sAt = (z) => Math.max(0, Math.min(1, z / T.LENGTH));

  return {
    group,
    bodies,
    puddles,
    furrows,
    terrainMat: floorMat,
    startPositions,
    gridSlots: Array.from({ length: marbleCount }, (_, i) => i),
    length: T.LENGTH,
    finishZ: finishF.p.z,
    overviewTarget: startF.p.clone(),
    checkpoints: v.checkpoints ? v.checkpoints.map((f) => f * T.LENGTH) : [0.25, 0.5, 0.75].map((f) => f * T.LENGTH),
    surfaceAt: (z) => surfaceAt(sAt(z)),
    terrainAt: (z) => terrainAt(sAt(z)),
    terrainHeightAt: (z, latFrac) => terrainHeight(sAt(z), -latFrac),
    puddleAt: (z, latFrac) => puddleAt(sAt(z), -latFrac),
    centerAt: (z) => frameAt(sAt(z)).p.clone(),
    dirAt: (z) => frameAt(sAt(z)).dir,
    rightAt: (z) => frameAt(sAt(z)).rb,
    halfWidthAt: (z) => widthAt(sAt(z)) * 0.5,
    floorY: (z) => sample(sAt(z)).y,
    driveMotors() {
      finishBanner.step(1 / 60, null, { x: 0.2, z: 0.9 });
    },
    stepCloth(dt, marbles, windBias = 1) {
      finishTape.step(dt, marbles, { x: 0.15 * windBias, z: 0.7 * windBias });
    },
    updateReactiveMarbles,
    resetCloth() {
      finishBanner.reset();
      finishTape.reset();
      furrows.clear();
    },
    dispose() {
      for (const b of bodies) world.removeBody(b);
      furrows.dispose();
      group.traverse((o) => {
        if (isSharedKitObject(o)) return;
        if (o.geometry) o.geometry.dispose();
        if (o.isInstancedMesh) o.dispose();
      });
      for (const m of ownMats) m.dispose();
    },
  };
}
