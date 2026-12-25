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

export const FURROW_COLS = 128;
export const FURROW_ROWS = 512;

/**
 * 4-channel deformable terrain disturbance tracker (RGBA DataTexture):
 *   R = groove / crater depth
 *   G = displaced raised rim / berm
 *   B = wet glossy trail (or frosted ice skate scratch on ice)
 *   A = mud / subsoil splash stain
 */
export function createFurrowTracker(trackLength = 2800) {
  const bytes = new Uint8Array(FURROW_COLS * FURROW_ROWS * 4);
  let dirty = false;
  let tex = null;
  if (typeof THREE.DataTexture === 'function') {
    tex = new THREE.DataTexture(bytes, FURROW_COLS, FURROW_ROWS, THREE.RGBAFormat);
    tex.magFilter = tex.minFilter = THREE.LinearFilter;
    tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.needsUpdate = true;
  }

  const rowOf = (s) => Math.max(0, Math.min(FURROW_ROWS - 1, Math.floor((s / Math.max(1, trackLength)) * FURROW_ROWS)));
  const colOf = (latFrac) => Math.max(0, Math.min(FURROW_COLS - 1, Math.floor(((latFrac + 1) * 0.5) * FURROW_COLS)));
  const addByte = (idx, ch, delta) => {
    const o = idx * 4 + ch;
    const prev = bytes[o];
    const next = Math.max(0, Math.min(255, prev + delta));
    if (next !== prev) { bytes[o] = next; dirty = true; }
  };

  function stamp(s, latFrac, strength = 0.55, opts = null) {
    const r = rowOf(s);
    const c = colOf(latFrac);
    const kind = opts?.kind || 'sand';
    const str = Math.max(0, Math.min(1, strength));
    const massScale = opts?.mass ? Math.max(0.7, Math.min(1.45, 0.7 + opts.mass * 0.3)) : 1.0;

    if (kind === 'ice') {
      const add = Math.round(str * 115);
      const i = r * FURROW_COLS + c;
      addByte(i, 2, add);
      return;
    }
    if (kind === 'wet') {
      const add = Math.round(str * 85);
      const i = r * FURROW_COLS + c;
      addByte(i, 2, add);
      if (c > 0) addByte(i - 1, 2, add >> 1);
      if (c + 1 < FURROW_COLS) addByte(i + 1, 2, add >> 1);
      return;
    }
    if (kind === 'mudTransfer') {
      const add = Math.round(str * 75);
      const i = r * FURROW_COLS + c;
      addByte(i, 3, add);
      if (c > 0) addByte(i - 1, 3, add >> 2);
      if (c + 1 < FURROW_COLS) addByte(i + 1, 3, add >> 2);
      return;
    }

    // Deformable rut (R = groove depth, G = raised displaced side berms, A = subsoil/mud stain)
    const depthScale = kind === 'mud' ? 1.15 : kind === 'sand' ? 1.0 : kind === 'gravel' ? 0.65 : 0.45;
    const add = Math.round(str * 82 * massScale * depthScale);
    const rimAdd = Math.round(add * 0.52);
    const i = r * FURROW_COLS + c;
    addByte(i, 0, add);
    addByte(i, 1, -(add >> 1));
    if (c > 0) {
      addByte(i - 1, 0, add >> 2);
      addByte(i - 1, 1, rimAdd);
    }
    if (c + 1 < FURROW_COLS) {
      addByte(i + 1, 0, add >> 2);
      addByte(i + 1, 1, rimAdd);
    }
    if (c > 1) addByte(i - 2, 1, rimAdd >> 1);
    if (c + 2 < FURROW_COLS) addByte(i + 2, 1, rimAdd >> 1);
    if (kind === 'mud' || kind === 'sand') {
      addByte(i, 3, Math.round(add * (kind === 'mud' ? 0.55 : 0.30)));
    }
  }

  function stampCrater(s, latFrac, radiusCells = 2.4, depth = 0.8, kind = 'sand') {
    const cr = rowOf(s);
    const cc = colOf(latFrac);
    const rad = Math.max(1.2, Math.min(6.0, radiusCells));
    const outer = rad + 1.5;
    const span = Math.ceil(outer);
    const kScale = kind === 'mud' ? 1.15 : kind === 'sand' ? 1.0 : 0.68;
    const dMax = Math.max(0, Math.min(1, depth)) * 185 * kScale;
    for (let dr = -span; dr <= span; dr++) {
      const r = cr + dr;
      if (r < 0 || r >= FURROW_ROWS) continue;
      for (let dc = -span; dc <= span; dc++) {
        const c = cc + dc;
        if (c < 0 || c >= FURROW_COLS) continue;
        const dist = Math.hypot(dc, dr);
        if (dist >= outer) continue;
        const i = r * FURROW_COLS + c;
        if (dist < rad) {
          const f = 1 - (dist / rad) * (dist / rad);
          addByte(i, 0, Math.round(dMax * f));
          addByte(i, 3, Math.round(dMax * f * (kind === 'mud' ? 0.72 : 0.42)));
        } else {
          const t = (dist - rad) / 1.5;
          const lip = Math.sin(t * Math.PI);
          addByte(i, 1, Math.round(dMax * 0.65 * lip));
          addByte(i, 3, Math.round(dMax * 0.30 * lip));
        }
      }
    }
  }

  function sample(s, latFrac) {
    const r = rowOf(s);
    const c = colOf(latFrac);
    return bytes[(r * FURROW_COLS + c) * 4] / 255;
  }

  function sampleGradX(s, latFrac) {
    const r = rowOf(s);
    const c = colOf(latFrac);
    const cL = Math.max(0, c - 1);
    const cR = Math.min(FURROW_COLS - 1, c + 1);
    return (bytes[(r * FURROW_COLS + cR) * 4] - bytes[(r * FURROW_COLS + cL) * 4]) / 255;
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

  return { tex, stamp, stampCrater, sample, sampleGradX, flush, clear, dispose };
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
    attribute, uv, vec2, vec3, vec4, float, sin, dot, floor, fract, abs,
    max, min, clamp, mix, smoothstep, texture, positionWorld, positionLocal,
    normalLocal, positionViewDirection, bumpMap,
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

  // 4-channel live terrain deformation sample: R=depth, G=rim, B=wet/ice-scratch, A=mud stain
  const def = furrowTex ? texture(furrowTex, ruv) : vec4(0.0, 0.0, 0.0, 0.0);
  const fDepth = def.r;
  const fRim = def.g;
  const fWetOrScratch = def.b;
  const fMudStain = def.a;

  // 1. Wet Asphalt
  const aspGrain = hash21(floor(puv.mul(64.0)));
  const aspBase = mix(vec3(0.24, 0.25, 0.27), vec3(0.36, 0.37, 0.40), nFine.mul(0.6).add(aspGrain.mul(0.4)));
  const aspWear = smoothstep(0.3, 0.05, abs(ruv.x.sub(0.5))).mul(0.08);
  const cAsphalt = aspBase.sub(aspWear);
  const rAsphalt = mix(float(0.84), float(0.42), nMed.mul(0.55));
  const hAsphalt = nFine.mul(0.45);

  // 2. Loose Crushed Gravel (#7 pebble relief & freshly-turned groove reveal)
  const grvCell = fract(pomUv.mul(14.0)).sub(0.5);
  const grvDot = smoothstep(0.46, 0.14, max(dot(grvCell, grvCell), 0.0001).sqrt());
  const grvTone = hash21(floor(pomUv.mul(14.0)));
  const grvBase = mix(vec3(0.28, 0.26, 0.24), mix(vec3(0.48, 0.46, 0.43), vec3(0.68, 0.65, 0.60), grvTone), grvDot);
  const cGravel = mix(grvBase, vec3(0.62, 0.59, 0.54), fDepth.mul(0.48));
  const rGravel = mix(float(0.95), float(0.62), grvDot);
  const hGravel = grvDot.mul(0.95).add(nFine.mul(0.25)).add(fRim.mul(0.42)).sub(fDepth.mul(0.62));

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

  // 4. Dual-Lobe Wet Mud / Clay (glossy water-filled ruts, matte displaced clay ridges)
  const mudPuddle = smoothstep(0.45, 0.78, nMed);
  const cMud = mix(vec3(0.28, 0.19, 0.12), vec3(0.13, 0.08, 0.05), clamp(mudPuddle.mul(0.7).add(fDepth.mul(0.65)).add(nFine.mul(0.2)), 0.0, 1.0))
    .add(vec3(0.06, 0.04, 0.02).mul(fRim));
  const rMud = mix(mix(float(0.88), float(0.09), mudPuddle), float(0.06), fDepth);
  const hMud = nMed.mul(0.6).add(nFine.mul(0.4)).add(fRim.mul(0.8)).sub(fDepth.mul(1.2));

  // 5. Wind-Rippled Sand + Live Carved Ruts & Sunlit Displaced Rims (no glitter sparkles)
  const rippleFlat = clamp(fDepth.mul(1.2).add(fRim.mul(0.5)), 0.0, 1.0);
  const ripple = mix(sin(puv.y.mul(22.0).add(nMed.mul(4.2))).mul(0.5).add(0.5), float(0.38), rippleFlat);
  const sandBase = mix(vec3(0.76, 0.60, 0.37), vec3(0.91, 0.78, 0.54), ripple.mul(0.7).add(nFine.mul(0.3)));
  const cSand = sandBase.mul(float(1.0).sub(fDepth.mul(0.36))).add(vec3(0.08, 0.06, 0.03).mul(fRim));
  const rSand = mix(float(0.90), float(0.72), ripple).clamp(0.15, 0.95);
  const hSand = ripple.mul(0.85).add(fRim.mul(0.75)).sub(fDepth.mul(1.25));

  // 6. Multi-Layer Subsurface Glacial Ice (internal fracture cracks + frosted skate scratches)
  const crackUv = puv.mul(4.5).add(viewXY.mul(0.11));
  const crackLine = smoothstep(0.08, 0.0, abs(fract(crackUv.x.add(noise2(crackUv.mul(2.5)))).sub(0.5)));
  const subGlow = mix(vec3(0.12, 0.45, 0.68), vec3(0.58, 0.86, 0.97), nMed.mul(0.7).add(0.3));
  const iceScratch = smoothstep(0.08, 0.65, fWetOrScratch);
  const cIce = mix(subGlow.add(vec3(0.78, 0.94, 1.0).mul(crackLine.mul(0.52))), vec3(0.88, 0.94, 0.98), iceScratch.mul(0.72));
  const rIce = mix(mix(float(0.06), float(0.32), crackLine), float(0.48), iceScratch);
  const hIce = nMed.mul(0.18).sub(crackLine.mul(0.35)).sub(iceScratch.mul(0.22));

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

  // 8. Damp Mossy Slate (bruised dark earth revealed inside grooves)
  const mossPatch = smoothstep(0.38, 0.68, nMed.mul(0.7).add(nCoarse.mul(0.3)));
  const mossBase = mix(vec3(0.26, 0.29, 0.32), vec3(0.22, 0.38, 0.18), mossPatch);
  const cMoss = mix(mossBase, vec3(0.21, 0.15, 0.10), fDepth.mul(0.65));
  const rMoss = mix(float(0.48), float(0.92), mossPatch);
  const hMoss = mossPatch.mul(0.7).add(nFine.mul(0.3)).add(fRim.mul(0.35)).sub(fDepth.mul(0.55));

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

  // Capillary wet darkening, glossy wet marble trails & mud transfer streaks on dry surfaces
  const drySurf = float(1.0).sub(w1.y);
  const wetTrail = fWetOrScratch.mul(drySurf);
  const mudStreak = fMudStain.mul(float(1.0).sub(w0.w)).mul(drySurf);
  const dampRim = clamp(smoothstep(0.0, 0.85, wet).add(wetTrail.mul(0.85)), 0.0, 1.0);
  const wetFactor = clamp(dampRim.add(w1.y.mul(0.85)).add(mudPuddle.mul(w0.w).mul(0.65)).add(fDepth.mul(w0.w).mul(0.55)), 0.0, 1.0);
  const wetDarkCol = mix(baseCol, baseCol.mul(0.46), clamp(dampRim.mul(0.92), 0.0, 0.82));
  const finalCol = mix(wetDarkCol, vec3(0.26, 0.18, 0.11), clamp(mudStreak.mul(0.55), 0.0, 0.55));
  const finalRough = mix(baseRough, float(0.08), wetFactor);
  const finalHeight = mix(baseHeight, baseHeight.mul(0.25), wetFactor.mul(0.55));

  // Edge crevice darkening where track meets natural rock embankment
  const edgeAo = smoothstep(0.0, 0.16, min(ruv.x, float(1.0).sub(ruv.x)));
  const finalColAo = finalCol.mul(mix(float(0.62), float(1.0), edgeAo));

  // Live vertex displacement for carved marble ruts, impact craters & displaced side rims
  const deformMask = clamp(w1.x.add(w0.w).add(w0.y.mul(0.55)).add(w1.w.mul(0.35)), 0.0, 1.0);
  const dispOffset = fRim.mul(0.24).sub(fDepth.mul(0.58)).mul(deformMask);

  const mat = new THREE.MeshPhysicalNodeMaterial({
    metalness: 0.03,
    side: THREE.DoubleSide,
    envMap: envMap || null,
    envMapIntensity: envMap ? 1.15 : 0.0,
  });
  mat.positionNode = positionLocal.add(normalLocal.mul(dispOffset));
  mat.colorNode = finalColAo;
  mat.roughnessNode = finalRough;
  mat.clearcoatNode = wetFactor;
  mat.clearcoatRoughnessNode = mix(float(0.28), float(0.05), wetFactor);
  if (typeof bumpMap === 'function') {
    mat.normalNode = bumpMap(finalHeight, float(0.75));
  }
  // Very subtle subsurface cyan depth on glacial ice sheets (never neon)
  mat.emissiveNode = vec3(0.08, 0.28, 0.42).mul(w1.y).mul(0.08);
  mat.userData.setEnvMap = (e) => { mat.envMap = e || null; mat.needsUpdate = true; };
  return mat;
}
