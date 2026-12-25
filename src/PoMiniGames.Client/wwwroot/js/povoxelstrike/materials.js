// materials.js — the one place PoVoxelStrike decides what a surface is made of.
//
// The game shipped on MeshLambertMaterial: fast, but it has no roughness, no specular and
// no environment response, so stone, slate and terracotta all read as the same matte
// paint at different hues. The PBR path swaps in MeshStandardMaterial and lights it with
// an environment probe built from the live sky, which is what makes wet slate look
// different from dry plaster without authoring a single texture.
//
// Every module asks for its material HERE rather than constructing one inline, so the
// Lambert⇄Standard switch is a tier flag instead of a grep across six files. The Lambert
// path is kept (not deleted) because it is the low-tier fallback and the honest answer
// for a machine that cannot afford Standard across 2.2 M triangles.
//
// The probe is a 64×32 equirectangular gradient — sky above, ground bounce below, sun
// disc where the sun is — assigned to scene.environment (the WebGPU renderer prefilters an
// equirect environment itself, and re-prefilters when the texture's version moves).
//
// r186 / TSL. The two ShaderMaterial-era hooks that used to live here as onBeforeCompile
// string surgery (hot carve rims + crack fissures, both evaluated in WORLD space) are node
// graphs now: `colorNode` darkens by the crack term, `emissiveNode` adds the glow. Every
// voxel material builds the SAME graph from the same module-level uniform nodes, so they
// share one program per lighting variant; per-material state (wetness) is plain material
// colour / roughness, not a graph input.
// MeshStandardMaterial picks scene.environment up on its own, so nothing has to be
// re-assigned when the sky changes; only the probe texture is rebuilt.

import * as THREE from 'three-eco/webgpu';
import * as TSL from 'three-eco/tsl';
import {
  abs, clamp, dot, float, materialColor, max, mix, positionWorld, select, sin, smoothstep, uniform, vec2, vec3, vec4,
} from 'three-eco/tsl';
import { createProceduralStoneNode } from '../platform/3d/tslEffects.js';
import { applyEonRoughDiffuse } from '../platform/3d/r188Features.js';

export const voxelStoneMicroDetail = (worldPos, normalWorld) => createProceduralStoneNode(TSL, worldPos, normalWorld, { scale: 0.75, courseHeight: 0.5, grimeHeight: 2.0 });

// Module-scoped tier. Terrain and Structure are constructed deep inside world.js, which
// has no reason to know about GFX settings, so the tier is published here once by
// game.start() instead of being threaded through four constructors that would only pass
// it along. Defaults to the Lambert path so an unset tier can never crash a material.
let activeQuality = { pbr: false, envMap: false };

/** Publish the resolved tier. Call once, before any world geometry is built. */
export function setQuality(quality) { activeQuality = quality; }

const PROBE_W = 64;
const PROBE_H = 32;
// Rebuilding a PMREM costs a handful of small blits. At a 360 s day cycle the sky moves
// far too slowly to justify doing it per frame, and far too fast to do it once.
const PROBE_INTERVAL_S = 2.5;

/**
 * Surface material for voxel geometry (terrain, structures, debris) — vertex-coloured,
 * since every voxel's colour comes from the palette baked into the mesh.
 */
export function createVoxelMaterial(extra = {}, quality = activeQuality) {
  const material = quality.pbr
    ? applyEonRoughDiffuse(new THREE.MeshPhysicalNodeMaterial({
      vertexColors: true,
      roughness: 0.88,   // stone and dirt; EON rough diffuse + env probe supply realistic matte response
      metalness: 0.02,   // not zero — a hair of grazing reflection keeps edges readable
      ...extra,
    }), 0.85)
    : new THREE.MeshLambertNodeMaterial({ vertexColors: true, ...extra });
  if (quality.hotCarve) hookHotCarve(material);
  voxelMaterials.add(material);
  applyWetness(material);
  return material;
}

// ── Hot carve edges + wet stone ────────────────────────────────────────────
// Both are properties of "every voxel surface", so both live with the one factory those
// surfaces come from.
//
// Hot edges: the last few carves are kept as spheres in a uniform ring buffer, and the
// fragment shader adds an orange emissive to whatever lies on the shell of one while it is
// under ~2 s old. The glow is on the stone the cut EXPOSED, and it follows a re-mesh for
// free because it is evaluated in world space rather than baked into the geometry — which
// is the same reason decals.js gives for not projecting onto meshes that are about to be
// rebuilt. One shared program (customProgramCacheKey), so it costs no extra compiles.
const HOT_CARVES = 8;
const HOT_LIFE_S = 2.2;
// Each slot is a pair of uniform NODES (sphere xyz + radius, birth time) written by
// markHotCarve; the graph below reads them unrolled, so there is no array-uniform plumbing.
const hot = {
  spheres: Array.from({ length: HOT_CARVES }, () => uniform(new THREE.Vector4(0, -9999, 0, 0))),
  births: Array.from({ length: HOT_CARVES }, () => uniform(-1000)),
  time: uniform(0),
};
let hotNext = 0;
// Crack telegraph: voxels the support solver just pushed into the top stress band get a
// world-space crack pattern (dark fissures + a faint red pulse) for CRACK_LIFE_S. Purely
// presentation — the solver's verdict is never delayed, so co-op determinism is untouched.
// Shares the hot-carve graph, so it costs no extra compile.
const CRACKS = 8;
const CRACK_LIFE_S = 1.6;
const crack = {
  spheres: Array.from({ length: CRACKS }, () => uniform(new THREE.Vector4(0, -9999, 0, 0))),
  births: Array.from({ length: CRACKS }, () => uniform(-1000)),
};
let crackNext = 0;
const voxelMaterials = new Set();
let wetness = 0;

/** World-space crack mask 0..1 at `p` (a node), over the live crack spheres. */
function crackAt(p) {
  let c = float(0);
  for (let i = 0; i < CRACKS; i++) {
    const age = hot.time.sub(crack.births[i]);
    const sph = crack.spheres[i];
    const d = p.sub(sph.xyz).length();
    const reach = sph.w.mul(smoothstep(0, 0.35, age));       // fissures spread out
    const q = p.mul(3.1);
    const n = abs(sin(dot(q, vec3(1.7, 9.2, 3.1)).add(sin(dot(q, vec3(4.1, -2.7, 6.3))).mul(2.3))));
    const line = smoothstep(0, 0.09, n).oneMinus();
    const fade = smoothstep(CRACK_LIFE_S * 0.7, CRACK_LIFE_S, age).oneMinus();
    const live = age.greaterThanEqual(0).and(age.lessThanEqual(CRACK_LIFE_S)).and(d.lessThanEqual(reach));
    const v = line.mul(fade).mul(d.div(max(reach, 0.001)).oneMinus());
    c = max(c, select(live, v, 0));
  }
  return c;
}

/** Hot rims: emissive on the shell of each recent carve sphere, cooling over HOT_LIFE_S. */
function hotGlowAt(p) {
  let glow = vec3(0);
  for (let i = 0; i < HOT_CARVES; i++) {
    const age = hot.time.sub(hot.births[i]);
    const sph = hot.spheres[i];
    const shell = smoothstep(0, 0.6, p.sub(sph.xyz).length().sub(sph.w).abs()).oneMinus();
    const cool = age.div(HOT_LIFE_S).oneMinus();
    const live = age.greaterThanEqual(0).and(age.lessThanEqual(HOT_LIFE_S));
    glow = glow.add(vec3(1.0, 0.34, 0.05).mul(select(live, shell.mul(cool).mul(cool).mul(2.2), 0)));
  }
  return glow;
}

function hookHotCarve(material) {
  const crackMask = crackAt(positionWorld);
  const n = TSL.normalWorldGeometry;
  const p = positionWorld;
  const topMask = smoothstep(0.6, 0.85, abs(n.y));
  const wallStone = voxelStoneMicroDetail(p, n);
  const turfWave = sin(dot(p.xz.mul(0.28), vec2(1.13, 0.77)))
    .mul(sin(dot(p.xz.mul(0.19), vec2(-0.83, 1.21))))
    .mul(0.5).add(0.5);
  const fineGrain = sin(dot(p.mul(5.3), vec3(1.7, 2.3, 1.1))).mul(0.045);
  const topTone = mix(float(0.87), float(1.07), turfWave).add(fineGrain);
  const surfaceTone = mix(wallStone, topTone, topMask);
  // Ground-hugging moss & damp masonry weathering along the lower 2.6 m of vertical walls.
  const wallBase = smoothstep(0.0, 2.6, p.y).oneMinus().mul(topMask.oneMinus());
  const mossNoise = sin(dot(p.xz.mul(0.9), vec2(1.4, 0.8)))
    .mul(sin(dot(p.xy.mul(1.3), vec2(-0.7, 1.1))))
    .mul(0.5).add(0.5);
  const mossMask = wallBase.mul(smoothstep(0.45, 0.85, mossNoise)).mul(0.42);
  // Subtle ground-contact ambient occlusion near y < 1.2 m and gentle warm sun-bleach lift on upper ledges.
  const contactAo = mix(float(0.84), float(1.0), smoothstep(0.0, 1.2, p.y));
  const ledgeBleach = topMask.mul(smoothstep(2.0, 8.0, p.y)).mul(0.06);
  const litSurface = materialColor.rgb.mul(surfaceTone).mul(contactAo).add(vec3(0.08, 0.075, 0.06).mul(ledgeBleach));
  const baseRgb = mix(litSurface, vec3(0.24, 0.34, 0.19).mul(contactAo), mossMask);
  // The crack darkens the diffuse colour; procedural masonry, moss & turf breakup give voxel surfaces tactile depth.
  material.colorNode = vec4(baseRgb.mul(crackMask.mul(0.75).oneMinus()), 1);
  if (material.isMeshStandardNodeMaterial || material.isMeshPhysicalNodeMaterial) {
    // Richer roughness contrast: smoother weathered stone highlights vs rougher moss/mortar & turf breakup.
    const stoneRough = mix(float(0.72), float(0.96), wallStone.oneMinus().mul(0.75).add(mossMask.mul(0.45)));
    const topRough = mix(float(0.82), float(0.96), turfWave);
    material.roughnessNode = clamp(mix(TSL.materialRoughness.mul(stoneRough.div(0.88)), TSL.materialRoughness.mul(topRough.div(0.88)), topMask), 0.15, 0.98);
    if (typeof TSL.bumpMap === 'function') {
      const reliefHeight = mix(wallStone, topTone, topMask).sub(crackMask.mul(0.35));
      material.normalNode = TSL.bumpMap(reliefHeight, float(0.42));
    }
  }
  material.emissiveNode = vec3(0.9, 0.12, 0.03).mul(crackMask).mul(sin(hot.time.mul(18)).mul(0.5).add(0.5))
    .add(hotGlowAt(positionWorld));
}

/** A carve just happened here: its rim glows and cools. */
export function markHotCarve(point, radius) {
  hot.spheres[hotNext].value.set(point.x, point.y, point.z, radius);
  hot.births[hotNext].value = hot.time.value;
  hotNext = (hotNext + 1) % HOT_CARVES;
}

/** Stone about to give way here: dark fissures spread over `radius` and pulse, then fade. */
export function markCrack(point, radius) {
  crack.spheres[crackNext].value.set(point.x, point.y, point.z, radius);
  crack.births[crackNext].value = hot.time.value;
  crackNext = (crackNext + 1) % CRACKS;
}

/** Advance the glow clock. Call once per frame with the engine's running time. */
export function tickMaterials(time) { hot.time.value = time; }

/** The live hot-carve uniform NODES (spheres[], births[], time) for the screen-space heat haze. */
export function getHotCarves() {
  return { spheres: hot.spheres, births: hot.births, time: hot.time, life: HOT_LIFE_S };
}

/** Current surface wetness (0 = dry, 1 = soaked) for screen-space puddle reflections. */
export function getWetness() { return wetness; }

function applyWetness(material) {
  // Wet stone is darker and shinier. Lambert has no roughness, so it only darkens.
  material.color.setScalar(1 - 0.2 * wetness);
  if (material.isMeshStandardNodeMaterial || material.isMeshStandardMaterial) {
    material.roughness = 0.88 - 0.42 * wetness;
    material.metalness = 0.02 + 0.06 * wetness;
  }
}

/** 0 = dry, 1 = rain-soaked. Applies to every voxel material, present and future. */
export function setWetness(amount) {
  wetness = Math.min(1, Math.max(0, amount));
  for (const m of voxelMaterials) applyWetness(m);
}

/** Forget the finished run's materials and glows. Call from the engine's dispose. */
export function resetMaterials() {
  voxelMaterials.clear();
  wetness = 0;
  for (const b of hot.births) b.value = -1000;
  for (const b of crack.births) b.value = -1000;
}

/** Solid-colour material for actors (player soldier, squadmates, enemies). */
export function createActorMaterial(params = {}, quality = activeQuality) {
  const { skin, ...rest } = params;
  if (!quality.pbr) return new THREE.MeshLambertNodeMaterial(rest);
  if (skin) {
    return new THREE.MeshPhysicalNodeMaterial({
      roughness: 0.54,
      metalness: 0.0,
      sheen: 0.36,
      sheenRoughness: 0.46,
      sheenColor: new THREE.Color(0xff7048),
      clearcoat: 0.06,
      clearcoatRoughness: 0.34,
      ...rest,
    });
  }
  return new THREE.MeshStandardNodeMaterial({ roughness: 0.55, metalness: 0.1, ...rest });
}

/**
 * Image-based lighting from the current sky. Owns ONE equirect DataTexture that stays on
 * scene.environment and is repainted in place every PROBE_INTERVAL_S.
 */
export class SkyEnvironment {
  constructor(renderer, scene, quality) {
    this.scene = scene;
    this.enabled = !!quality.envMap && !!quality.pbr;
    this._clock = 0;
    this._texture = null;
    if (!this.enabled) return;

    this.data = new Float32Array(PROBE_W * PROBE_H * 4);
    this.source = new THREE.DataTexture(this.data, PROBE_W, PROBE_H, THREE.RGBAFormat, THREE.FloatType);
    this.source.mapping = THREE.EquirectangularReflectionMapping;
    this.source.colorSpace = THREE.LinearSRGBColorSpace;
    this.source.magFilter = THREE.LinearFilter;
    this.source.minFilter = THREE.LinearFilter;
    this.source.generateMipmaps = false;
    scene.environment = this.source; // the renderer prefilters it (and again when it changes)
    this._sky = new THREE.Color();
    this._ground = new THREE.Color();
  }

  /**
   * @param key the sky key from Vfx (`{ top, horizon, sun, sunI }`)
   * @param sunDir THREE.Vector3 unit direction to the sun
   * @param force rebuild now, ignoring the interval (use on the first frame)
   */
  update(dt, key, sunDir, force = false) {
    if (!this.enabled || !key) return;
    this._clock -= dt;
    if (!force && this._clock > 0) return;
    this._clock = PROBE_INTERVAL_S;
    this._paint(key, sunDir);
    // source.needsUpdate (in _paint) bumps the version; the renderer re-prefilters it. The
    // old WebGL path leaked a cube target per rebuild unless disposed; this owns one texture.
  }

  _paint(key, sunDir) {
    const d = this.data;
    for (let j = 0; j < PROBE_H; j++) {
      // v = 0 is the top of an equirect map, so elevation runs +1 (zenith) → −1 (nadir).
      const elev = 1 - (j + 0.5) / PROBE_H * 2;
      const up = Math.max(0, elev);
      if (elev >= 0) {
        this._sky.copy(key.horizon).lerp(key.top, Math.pow(up, 0.55));
      } else {
        // Below the horizon: dim bounce off the grass/dirt, not black. A black lower
        // hemisphere is what makes naive IBL look like objects float in a void.
        this._sky.copy(key.horizon).multiplyScalar(0.28);
      }
      for (let i = 0; i < PROBE_W; i++) {
        const az = ((i + 0.5) / PROBE_W) * Math.PI * 2 - Math.PI;
        const dir = [Math.cos(az) * Math.cos(Math.asin(elev)), elev, Math.sin(az) * Math.cos(Math.asin(elev))];
        const dot = sunDir ? Math.max(0, dir[0] * sunDir.x + dir[1] * sunDir.y + dir[2] * sunDir.z) : 0;
        const glow = Math.pow(dot, 40) * key.sunI * 2.2 + Math.pow(dot, 6) * key.sunI * 0.18;
        const o = (i + j * PROBE_W) * 4;
        d[o] = this._sky.r + key.sun.r * glow;
        d[o + 1] = this._sky.g + key.sun.g * glow;
        d[o + 2] = this._sky.b + key.sun.b * glow;
        d[o + 3] = 1;
      }
    }
    this.source.needsUpdate = true;
  }

  dispose() {
    if (!this.enabled) return;
    if (this.scene.environment === this.source) this.scene.environment = null;
    this.source.dispose();
  }
}
