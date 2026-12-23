// terrainShaders.js — Unified WebGPU / TSL height-blended multi-terrain splat shader (#1, #6–#10).
// Renders ALL 8 realistic outdoor terrains in ONE draw call with ZERO floating overlay strips:
//   aTerrain0: (asphalt, gravel, cobble, mud)
//   aTerrain1: (sand,    ice,    timber, moss)
//   aWetness:  wet darkening & mirror-smooth roughness around puddle rims and damp gullies
// Includes procedural TSL bumpMap 3D surface normals (#1), cobble/gravel relief (#7),
// wind-rippled sand + live marble furrows (#8), subsurface glacial ice fracture parallax (#9),
// dual-lobe wet mud & weathered timber planks (#10). Zero sparkles/glitter.
// Falls back cleanly to vertex-colored MeshStandardMaterial in headless Node environments.
import * as THREE from 'three-eco/webgpu';
import * as TSL from 'three-eco/tsl';

export const TERRAIN_NAMES = ['asphalt', 'gravel', 'cobble', 'mud', 'sand', 'ice', 'timber', 'moss'];

export const TERRAIN_FALLBACK_COLORS = {
  asphalt: new THREE.Color(0x52565c),
  gravel: new THREE.Color(0x7d7a72),
  cobble: new THREE.Color(0x88847c),
  mud: new THREE.Color(0x4a3423),
  sand: new THREE.Color(0xd2ad75),
  ice: new THREE.Color(0x9bd2ea),
  timber: new THREE.Color(0x855c3c),
  moss: new THREE.Color(0x46633d),
};

export const FURROW_COLS = 64;
export const FURROW_ROWS = 256;

/** Creates a live rolling-marble furrow texture stamped in sand & mud (#8). */
export function createFurrowTracker(trackLength = 2800) {
  const bytes = new Uint8Array(FURROW_COLS * FURROW_ROWS);
  let dirty = false;
  let tex = null;
  if (typeof THREE.DataTexture === 'function') {
    tex = new THREE.DataTexture(bytes, FURROW_COLS, FURROW_ROWS, THREE.RedFormat);
    tex.magFilter = tex.minFilter = THREE.LinearFilter;
    tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.needsUpdate = true;
  }

  function stamp(s, latFrac, strength = 0.55) {
    const r = Math.max(0, Math.min(FURROW_ROWS - 1, Math.floor((s / Math.max(1, trackLength)) * FURROW_ROWS)));
    const c = Math.max(0, Math.min(FURROW_COLS - 1, Math.floor(((latFrac + 1) * 0.5) * FURROW_COLS)));
    const add = Math.round(Math.max(0, Math.min(1, strength)) * 90);
    const i = r * FURROW_COLS + c;
    const prev = bytes[i];
    bytes[i] = Math.min(255, prev + add);
    if (c > 0) bytes[i - 1] = Math.min(255, bytes[i - 1] + (add >> 2));
    if (c + 1 < FURROW_COLS) bytes[i + 1] = Math.min(255, bytes[i + 1] + (add >> 2));
    if (bytes[i] !== prev) dirty = true;
  }

  function flush() {
    if (dirty && tex) { tex.needsUpdate = true; dirty = false; }
  }

  function clear() {
    bytes.fill(0);
    dirty = true;
    flush();
  }

  function dispose() { tex?.dispose(); }

  return { tex, stamp, flush, clear, dispose };
}

/** Builds the unified TSL height-blended terrain material (or safe standard fallback). */
export function createUnifiedTerrainMaterial(furrowTex = null, envMap = null) {
  const hasTsl = TSL && typeof TSL.attribute === 'function' && typeof TSL.Fn === 'function' && typeof THREE.MeshPhysicalNodeMaterial === 'function';
  if (!hasTsl) {
    return new THREE.MeshStandardMaterial({
      vertexColors: true, roughness: 0.78, metalness: 0.0, side: THREE.DoubleSide,
    });
  }

  const {
    attribute, uv, vec2, vec3, float, sin, cos, dot, floor, fract, abs,
    max, min, clamp, mix, smoothstep, texture, positionWorld, positionViewDirection,
    bumpMap,
  } = TSL;

  const w0 = attribute('aTerrain0', 'vec4'); // asphalt, gravel, cobble, mud
  const w1 = attribute('aTerrain1', 'vec4'); // sand,    ice,    timber, moss
  const wet = attribute('aWetness', 'float');
  const puv = uv();           // tiled world UV
  const ruv = attribute('uv1', 'vec2'); // track-normalized UV (u across 0..1, v along 0..1)

  // Fast deterministic 2D procedural hash & value noise (WGSL + GLSL safe)
  const hash21 = (p) => fract(sin(dot(p, vec2(127.1, 311.7))).mul(43758.5453123));
  const noise2 = (p) => {
    const i = floor(p);
    const f = fract(p);
    const u = f.mul(f).mul(float(3).sub(f.mul(2)));
    const a = hash21(i);
    const b = hash21(i.add(vec2(1, 0)));
    const c = hash21(i.add(vec2(0, 1)));
    const d = hash21(i.add(vec2(1, 1)));
    return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
  };

  // Subtle view-space parallax offset for relief terrains (#7 cobble, #9 ice)
  const viewXY = positionViewDirection.xy;
  const pomUv = puv.add(viewXY.mul(0.032));

  // Shared multi-scale noise fields
  const nFine = noise2(puv.mul(18.0));
  const nMed = noise2(puv.mul(5.5));
  const nCoarse = noise2(positionWorld.xz.mul(0.04));

  // 1. Wet Asphalt
  const aspGrain = hash21(floor(puv.mul(64.0)));
  const aspBase = mix(vec3(0.24, 0.25, 0.27), vec3(0.36, 0.37, 0.40), nFine.mul(0.6).add(aspGrain.mul(0.4)));
  const aspWear = smoothstep(0.3, 0.05, abs(ruv.x.sub(0.5))).mul(0.08);
  const cAsphalt = aspBase.sub(aspWear);
  const rAsphalt = mix(float(0.84), float(0.42), nMed.mul(0.55));
  const hAsphalt = nFine.mul(0.55).add(aspGrain.mul(0.25));

  // 2. Loose Crushed Gravel (#7 pebble relief & micro-AO)
  const grvCell = fract(pomUv.mul(14.0)).sub(0.5);
  const grvDot = smoothstep(0.46, 0.14, dot(grvCell, grvCell).sqrt());
  const grvTone = hash21(floor(pomUv.mul(14.0)));
  const cGravel = mix(vec3(0.28, 0.26, 0.24), mix(vec3(0.48, 0.46, 0.43), vec3(0.68, 0.65, 0.60), grvTone), grvDot);
  const rGravel = mix(float(0.95), float(0.62), grvDot);
  const hGravel = grvDot.mul(0.95).add(nFine.mul(0.25));

  // 3. POM Cobblestone (#7 staggered rounded stones + deep mortar crevices)
  const rowId = floor(pomUv.y.mul(5.0));
  const cobUv = vec2(pomUv.x.mul(4.0).add(fract(rowId.mul(0.5))), pomUv.y.mul(5.0));
  const cobLocal = fract(cobUv).sub(0.5);
  const cobEdge = max(abs(cobLocal.x), abs(cobLocal.y));
  const cobMask = smoothstep(0.46, 0.29, cobEdge);
  const cobTone = hash21(floor(cobUv));
  const cCobble = mix(vec3(0.18, 0.17, 0.16), mix(vec3(0.46, 0.44, 0.41), vec3(0.66, 0.62, 0.57), cobTone), cobMask);
  const rCobble = mix(float(0.96), float(0.46), cobMask);
  const hCobble = cobMask.mul(1.0).sub(cobEdge.mul(0.35));

  // 4. Dual-Lobe Wet Mud / Clay (#10 rough matte earth + glossy thin-film wet ruts)
  const mudPuddle = smoothstep(0.45, 0.78, nMed);
  const fur = furrowTex ? texture(furrowTex, ruv).r : float(0.0);
  const cMud = mix(vec3(0.28, 0.19, 0.12), vec3(0.15, 0.10, 0.06), mudPuddle.mul(0.75).add(nFine.mul(0.25)))
    .mul(float(1.0).sub(fur.mul(0.28)));
  const rMud = mix(float(0.88), float(0.09), mudPuddle);
  const hMud = nMed.mul(0.6).add(nFine.mul(0.4)).sub(fur.mul(0.75));

  // 5. Wind-Rippled Sand + Live Marble Furrows (no glitter sparkles)
  const ripple = sin(puv.y.mul(22.0).add(nMed.mul(4.2))).mul(0.5).add(0.5);
  const cSand = mix(vec3(0.76, 0.60, 0.37), vec3(0.91, 0.78, 0.54), ripple.mul(0.7).add(nFine.mul(0.3)))
    .mul(float(1.0).sub(fur.mul(0.38)));
  const rSand = mix(float(0.90), float(0.72), ripple).clamp(0.15, 0.95);
  const hSand = ripple.mul(0.85).sub(fur.mul(0.85));

  // 6. Multi-Layer Subsurface Glacial Ice (#9 parallax internal fracture cracks)
  const crackUv = puv.mul(4.5).add(viewXY.mul(0.11));
  const crackLine = smoothstep(0.08, 0.0, abs(fract(crackUv.x.add(noise2(crackUv.mul(2.5)))).sub(0.5)));
  const subGlow = mix(vec3(0.12, 0.45, 0.68), vec3(0.58, 0.86, 0.97), nMed.mul(0.7).add(0.3));
  const cIce = subGlow.add(vec3(0.78, 0.94, 1.0).mul(crackLine.mul(0.52)));
  const rIce = mix(float(0.06), float(0.32), crackLine);
  const hIce = nMed.mul(0.18).sub(crackLine.mul(0.35));

  // 7. Weathered Timber Boardwalk Ramps (wood grain, plank gaps, moss edges — no nail glints)
  const plankV = fract(puv.y.mul(3.6));
  const plankGap = smoothstep(0.04, 0.09, plankV).mul(smoothstep(0.96, 0.91, plankV));
  const grain = sin(puv.x.mul(18.0).add(noise2(vec2(puv.x.mul(2.0), floor(puv.y.mul(3.6)))).mul(9.0))).mul(0.5).add(0.5);
  const plankTone = hash21(vec2(floor(puv.y.mul(3.6)), floor(puv.x.mul(0.6))));
  const edgeMoss = smoothstep(0.16, 0.0, min(ruv.x, float(1.0).sub(ruv.x)));
  const woodCol = mix(vec3(0.38, 0.25, 0.14), vec3(0.62, 0.44, 0.26), grain.mul(0.55).add(plankTone.mul(0.45)));
  const cTimber = mix(mix(vec3(0.10, 0.08, 0.06), woodCol, plankGap), vec3(0.24, 0.39, 0.19), edgeMoss.mul(0.65));
  const rTimber = mix(float(0.94), float(0.68), plankGap);
  const hTimber = plankGap.mul(0.85).add(grain.mul(0.22));

  // 8. Damp Mossy Slate
  const mossPatch = smoothstep(0.38, 0.68, nMed.mul(0.7).add(nCoarse.mul(0.3)));
  const cMoss = mix(vec3(0.26, 0.29, 0.32), vec3(0.22, 0.38, 0.18), mossPatch);
  const rMoss = mix(float(0.48), float(0.92), mossPatch);
  const hMoss = mossPatch.mul(0.7).add(nFine.mul(0.3));

  // Height-modulated smooth blend across all 8 channels (zero floating seams!)
  const hBias = nFine.mul(0.18).add(nMed.mul(0.12));
  const wa = max(w0.x, 0.0001).add(hBias.mul(w0.x));
  const wg = max(w0.y, 0.0001).add(grvDot.mul(0.22).mul(w0.y));
  const wc = max(w0.z, 0.0001).add(cobMask.mul(0.24).mul(w0.z));
  const wm = max(w0.w, 0.0001).add(mudPuddle.mul(0.18).mul(w0.w));
  const ws = max(w1.x, 0.0001).add(ripple.mul(0.18).mul(w1.x));
  const wi = max(w1.y, 0.0001).add(float(0.15).mul(w1.y));
  const wt = max(w1.z, 0.0001).add(plankGap.mul(0.2).mul(w1.z));
  const wmo = max(w1.w, 0.0001).add(mossPatch.mul(0.2).mul(w1.w));
  const wSum = wa.add(wg).add(wc).add(wm).add(ws).add(wi).add(wt).add(wmo);

  const baseCol = cAsphalt.mul(wa)
    .add(cGravel.mul(wg))
    .add(cCobble.mul(wc))
    .add(cMud.mul(wm))
    .add(cSand.mul(ws))
    .add(cIce.mul(wi))
    .add(cTimber.mul(wt))
    .add(cMoss.mul(wmo))
    .div(wSum);

  const baseRough = rAsphalt.mul(wa)
    .add(rGravel.mul(wg))
    .add(rCobble.mul(wc))
    .add(rMud.mul(wm))
    .add(rSand.mul(ws))
    .add(rIce.mul(wi))
    .add(rTimber.mul(wt))
    .add(rMoss.mul(wmo))
    .div(wSum);

  const baseHeight = hAsphalt.mul(wa)
    .add(hGravel.mul(wg))
    .add(hCobble.mul(wc))
    .add(hMud.mul(wm))
    .add(hSand.mul(ws))
    .add(hIce.mul(wi))
    .add(hTimber.mul(wt))
    .add(hMoss.mul(wmo))
    .div(wSum);

  // Capillary wet darkening & mirror-gloss clearcoat around puddle margins (#11)
  const dampRim = smoothstep(0.0, 0.85, wet);
  const wetFactor = clamp(dampRim.add(w1.y.mul(0.85)).add(mudPuddle.mul(w0.w).mul(0.65)), 0.0, 1.0);
  const finalCol = mix(baseCol, baseCol.mul(0.46), clamp(dampRim.mul(0.92), 0.0, 0.82));
  const finalRough = mix(baseRough, float(0.07), wetFactor);
  const finalHeight = mix(baseHeight, baseHeight.mul(0.25), wetFactor.mul(0.7));

  // Edge crevice darkening where track meets natural rock embankment
  const edgeAo = smoothstep(0.0, 0.16, min(ruv.x, float(1.0).sub(ruv.x)));
  const finalColAo = finalCol.mul(mix(float(0.62), float(1.0), edgeAo));

  const mat = new THREE.MeshPhysicalNodeMaterial({
    metalness: 0.03,
    side: THREE.DoubleSide,
    envMap: envMap || null,
    envMapIntensity: envMap ? 1.15 : 0.0,
  });
  mat.colorNode = finalColAo;
  mat.roughnessNode = finalRough;
  mat.clearcoatNode = wetFactor;
  mat.clearcoatRoughnessNode = mix(float(0.28), float(0.05), wetFactor);
  if (typeof bumpMap === 'function') {
    mat.normalNode = bumpMap(finalHeight, float(1.45));
  }
  // Very subtle subsurface cyan depth on glacial ice sheets (never neon)
  mat.emissiveNode = vec3(0.08, 0.28, 0.42).mul(w1.y).mul(0.08);
  mat.userData.setEnvMap = (e) => { mat.envMap = e || null; mat.needsUpdate = true; };
  return mat;
}
