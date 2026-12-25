// fighters.js — the president caricatures as hierarchical three.js primitive rigs.
//
// Likeness comes from four layers, all cheap primitives + canvas textures:
//   1. Facial geometry — brows/eyes/nose/mouth/chin/jowls, parameterized per
//      president (Nixon's ski-jump nose and heavy brows, Clinton's bulb nose…).
//   2. A canvas-painted face-detail plate — tan lines, blush, wrinkles,
//      stubble — laid over the front of the skull.
//   3. Bespoke hair geometry per president (the Trump sweep, Reagan's
//      pompadour, Obama's grey temples) instead of shared generic styles.
//   4. Body caricature — per-part belly/shoulder/head scales layered on the
//      base build, plus accessories (flag pins, Bush Sr.'s round glasses,
//      Carter's cardigan, Clinton's loosened tie).
//
// Engine contracts that must NOT change (foot IK, ragdolls and hit capsules
// depend on them): joint names, joint positions, and refs.skull.scale staying
// (1,1,1) at build time (the engine writes absolute swell scales into it).
//
// Each character exposes `mass`, `attackPower`, and `moveAccel` so the engine
// can drive weight/momentum/knockback without per-character special cases.
import * as THREE from 'three-eco/webgpu';
import {
  abs, clamp, dot, float, materialColor, max, mix, normalView, positionViewDirection, pow, vec3,
} from 'three-eco/tsl';
import { RoundedBoxGeometry } from 'three-eco/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three-eco/addons/utils/BufferGeometryUtils.js';
import { applyEonRoughDiffuse, calibratePbrMetal } from '../platform/3d/r188Features.js';

// Face parameter reference (all optional, defaults in buildFace):
//   brow:  { color, angle (rad; − = stern inner-down, + = raised), thick, w }
//   eyes:  { squint (0..1), color (iris) }
//   nose:  { type: 'straight'|'ski'|'bulb'|'wide'|'button', size }
//   mouth: { w, smile (0..1), frown (0..1), smirk (bool), teeth (bool) }
//   chin:  scale (1 = subtle, 1.5 = Ford jaw), jowls/cheeks: bool
//   Painted detail: tanLines (Trump goggles), blush (0..1), wrinkles (0..1),
//   stubble (bool), faceTint (face-only skin tone override).
export const CHARACTERS = {
  trump: {
    id: 'trump', name: 'Trump',
    skin: 0xefae7f, faceTint: 0xea9a5e, suit: 0x1b2a52, tie: 0xd62828, tieLength: 1.4,
    hair: 0xf7d98c, hairStyle: 'trumpSweep',
    heightScale: 1.02, buildScale: 1.15,
    headScale: 1.02, bellyScale: 1.22,
    face: {
      brow: { color: 0xd8b36a, angle: -0.22, thick: 1.1 },
      eyes: { squint: 0.35, color: 0x5d7fa3 },
      nose: { type: 'straight', size: 1.0 },
      mouth: { w: 0.72, frown: 0.25 },
      cheeks: true, tanLines: true, blush: 0.25, wrinkles: 0.25,
    },
    lapelPin: true,
    stance: { torso: { x: -0.05 }, head: { x: -0.14 } },
    mass: 1.18, attackPower: 1.10, moveAccel: 11,
    entrance: 'trumpPump',
  },
  biden: {
    id: 'biden', name: 'Biden',
    skin: 0xeec9ae, suit: 0x24365e, tie: 0x7fb2e5, tieLength: 1.0,
    hair: 0xf5f5f5, hairStyle: 'combover',
    heightScale: 1.0, buildScale: 0.95, aviators: true,
    face: {
      brow: { color: 0xcfcfcf, angle: -0.05, thick: 0.8 },
      eyes: { squint: 0.55, color: 0x6f93b5 },
      nose: { type: 'straight', size: 0.9 },
      mouth: { w: 1.15, smile: 0.5, teeth: true },
      wrinkles: 0.8,
    },
    lapelPin: true,
    stance: { head: { x: 0.03, z: 0.05 } },
    mass: 0.95, attackPower: 0.92, moveAccel: 13,
    entrance: 'aviator',
  },
  obama: {
    id: 'obama', name: 'Obama',
    skin: 0x8d5524, suit: 0x3a3f44, tie: 0x2456c9, tieLength: 1.0,
    hair: 0x2b2b2b, hairStyle: 'crop', greyTemples: true,
    heightScale: 1.04, buildScale: 0.95,
    headW: 0.245, headH: 0.305, earR: 0.052,
    face: {
      brow: { color: 0x1f1f1f, angle: -0.1, thick: 1.0 },
      eyes: { color: 0x33231a },
      nose: { type: 'wide', size: 1.0 },
      mouth: { w: 1.0, smile: 0.25 },
      chin: 1.05, wrinkles: 0.2,
    },
    lapelPin: true,
    stance: { shoulderL: { x: 0.22 }, shoulderR: { x: 0.22 }, elbowL: { x: 0.3 }, elbowR: { x: 0.3 } },
    mass: 1.0, attackPower: 1.05, moveAccel: 14,
    entrance: 'fistbump',
  },
  bush: {
    id: 'bush', name: 'Bush',
    skin: 0xe3b18e, suit: 0x17181c, tie: 0xb02323, tieLength: 0.85,
    hair: 0x8a8073, hairStyle: 'sidePart',
    heightScale: 0.97, buildScale: 1.08, earR: 0.05,
    face: {
      brow: { color: 0x6e6357, angle: 0.14, thick: 0.9 },
      eyes: { squint: 0.45, color: 0x51708d },
      nose: { type: 'straight', size: 0.9 },
      mouth: { w: 0.85, smirk: true, smile: 0.2 },
      chin: 1.1, wrinkles: 0.45,
    },
    lapelPin: true,
    stance: { head: { z: 0.07 } },
    mass: 1.12, attackPower: 1.0, moveAccel: 10,
    entrance: 'cowboy',
  },
  clinton: {
    id: 'clinton', name: 'Clinton',
    skin: 0xeec39a, suit: 0x2c3e6b, tie: 0xc0392b, tieLength: 1.05,
    hair: 0xe3e3e3, hairStyle: 'silverSweep',
    heightScale: 1.03, buildScale: 1.06,
    headW: 0.275, bellyScale: 1.12,
    face: {
      brow: { color: 0xb9b9b9, thick: 0.9 },
      eyes: { color: 0x74808d },
      nose: { type: 'bulb', size: 1.1 },
      mouth: { w: 1.05, smile: 0.35 },
      cheeks: true, blush: 0.5, wrinkles: 0.35,
    },
    lapelPin: true, tieLoose: true,
    stance: { head: { z: -0.05 }, torso: { x: 0.02 } },
    mass: 1.08, attackPower: 1.02, moveAccel: 12,
    entrance: 'thumbsup',
  },
  bushsr: {
    id: 'bushsr', name: 'Bush Sr.',
    skin: 0xe5c0a0, suit: 0x3b4a63, tie: 0x30549c, tieLength: 0.95,
    hair: 0xbfb8ae, hairStyle: 'comb',
    heightScale: 1.04, buildScale: 0.92, headH: 0.3,
    face: {
      brow: { color: 0x9d9689, thick: 0.85 },
      eyes: { color: 0x5f7a94 },
      nose: { type: 'straight', size: 1.0 },
      mouth: { w: 0.9 },
      wrinkles: 0.6,
    },
    glasses: 'round', lapelPin: true,
    stance: { torso: { x: -0.05 } },
    mass: 0.98, attackPower: 0.98, moveAccel: 13,
    entrance: 'golf',
  },
  reagan: {
    id: 'reagan', name: 'Reagan',
    skin: 0xe0a884, suit: 0x5a3a35, tie: 0x99282e, tieLength: 1.0,
    hair: 0x3d2a1c, hairStyle: 'pompadour', hairShine: true,
    heightScale: 1.02, buildScale: 1.0,
    face: {
      brow: { color: 0x53402e, thick: 1.0 },
      eyes: { color: 0x4c6078 },
      nose: { type: 'straight', size: 1.0 },
      mouth: { w: 1.0, smile: 0.4 },
      chin: 1.1, blush: 0.55, wrinkles: 0.6,
    },
    lapelPin: true,
    stance: { head: { x: -0.04, z: 0.04 }, torso: { x: -0.02 } },
    mass: 1.05, attackPower: 1.08, moveAccel: 12,
    entrance: 'point',
  },
  carter: {
    id: 'carter', name: 'Carter',
    skin: 0xe6bd9d, suit: 0xb59a72, tie: 0x3f7a4d, tieLength: 0.95,
    hair: 0x9c9587, hairStyle: 'sidePart',
    heightScale: 0.99, buildScale: 0.9, headW: 0.245,
    face: {
      brow: { color: 0x8a8378, thick: 0.85 },
      eyes: { color: 0x557089 },
      nose: { type: 'button', size: 1.0 },
      mouth: { w: 1.25, smile: 0.7, teeth: true },
      wrinkles: 0.5,
    },
    cardigan: true,
    stance: { head: { x: 0.04 } },
    mass: 0.92, attackPower: 0.95, moveAccel: 14,
    entrance: 'wave',
  },
  ford: {
    id: 'ford', name: 'Ford',
    skin: 0xe8c2a4, suit: 0x2f3a4a, tie: 0x8f6b2f, tieLength: 0.9,
    hair: 0xcdb98e, hairStyle: 'balding',
    heightScale: 1.05, buildScale: 1.1, shoulderScale: 1.15,
    face: {
      brow: { color: 0xb5a173, thick: 0.95 },
      eyes: { color: 0x5a7590 },
      nose: { type: 'straight', size: 1.05 },
      mouth: { w: 0.95 },
      chin: 1.5, wrinkles: 0.4,
    },
    lapelPin: true,
    stance: { torso: { x: 0.05 }, shoulderL: { z: 0.06 }, shoulderR: { z: -0.06 } },
    mass: 1.15, attackPower: 1.06, moveAccel: 11,
    entrance: 'stumble',
  },
  nixon: {
    id: 'nixon', name: 'Nixon',
    skin: 0xe2b492, suit: 0x23252b, tie: 0x5d6d7e, tieLength: 1.0,
    hair: 0x3a3129, hairStyle: 'widow',
    heightScale: 1.0, buildScale: 1.12, headD: 0.27,
    face: {
      brow: { color: 0x241d15, angle: -0.35, thick: 1.6 },
      eyes: { squint: 0.2, color: 0x3a2f26 },
      nose: { type: 'ski', size: 1.15 },
      mouth: { w: 0.9, frown: 0.35 },
      chin: 1.15, jowls: true, stubble: true, wrinkles: 0.55,
    },
    lapelPin: true,
    stance: { torso: { x: 0.16 }, head: { x: -0.1 }, shoulderL: { z: 0.12 }, shoulderR: { z: -0.12 } },
    mass: 1.2, attackPower: 1.12, moveAccel: 12,
    entrance: 'victory',
  },
  lbj: {
    id: 'lbj', name: 'LBJ',
    skin: 0xe5c19a, suit: 0x2b3e5e, tie: 0xc0392b, tieLength: 1.05,
    hair: 0x6a5a48, hairStyle: 'brushBack',
    heightScale: 1.05, buildScale: 1.18, headW: 0.28, headD: 0.28, earR: 0.058,
    bellyScale: 1.25,
    face: {
      brow: { color: 0x4a3a28, angle: -0.18, thick: 1.25 },
      eyes: { squint: 0.4, color: 0x5a7a96 },
      nose: { type: 'wide', size: 1.1 },
      mouth: { w: 1.05, smile: 0.15 },
      chin: 1.2, wrinkles: 0.5, blush: 0.3,
    },
    lapelPin: true,
    stance: { torso: { x: 0.05 }, head: { z: 0.05 },
              shoulderL: { z: 0.08 }, shoulderR: { z: -0.08 } },
    mass: 1.25, attackPower: 1.18, moveAccel: 9,
    entrance: 'lbjTreatment',
  },
  jfk: {
    id: 'jfk', name: 'JFK',
    skin: 0xefcfa6, suit: 0x1a2a4e, tie: 0x4a7ba8, tieLength: 1.0,
    hair: 0x8a7050, hairStyle: 'bouffant', hairShine: true,
    heightScale: 1.06, buildScale: 0.92,
    face: {
      brow: { color: 0x6a5238, thick: 0.95 },
      eyes: { squint: 0.18, color: 0x6b8aab },
      nose: { type: 'straight', size: 0.95 },
      mouth: { w: 1.05, smile: 0.55, teeth: true },
      chin: 1.05, blush: 0.45, wrinkles: 0.15,
    },
    lapelPin: true,
    stance: { head: { x: 0.05, y: 0.02 }, torso: { x: -0.03 } },
    mass: 0.9, attackPower: 0.98, moveAccel: 14,
    entrance: 'jfkNod',
  },
  eisenhower: {
    id: 'eisenhower', name: 'Eisenhower',
    skin: 0xeec9a8, suit: 0x4a5a6a, tie: 0x8a6028, tieLength: 0.95,
    hair: 0xb0a89a, hairStyle: 'crop', greyTemples: true,
    heightScale: 1.05, buildScale: 1.1, shoulderScale: 1.2,
    face: {
      brow: { color: 0x9a948a, angle: 0.05, thick: 1.05 },
      eyes: { squint: 0.35, color: 0x5e7a92 },
      nose: { type: 'straight', size: 1.0 },
      mouth: { w: 1.0, smile: 0.3 },
      chin: 1.2, wrinkles: 0.5, blush: 0.2,
    },
    lapelPin: true,
    stance: { torso: { x: 0.02 }, shoulderL: { z: 0.05 }, shoulderR: { z: -0.05 },
              head: { x: -0.04 } },
    mass: 1.18, attackPower: 1.15, moveAccel: 10,
    entrance: 'eisenhowerSalute',
  },
  truman: {
    id: 'truman', name: 'Truman',
    skin: 0xeec5a0, suit: 0x3a3f4a, tie: 0x8a7a5a, tieLength: 0.95,
    hair: 0xa8a099, hairStyle: 'balding',
    heightScale: 0.98, buildScale: 0.95, headW: 0.255,
    face: {
      brow: { color: 0x7a7468, thick: 0.95 },
      eyes: { squint: 0.4, color: 0x6080a0 },
      nose: { type: 'straight', size: 0.9 },
      mouth: { w: 1.1, smile: 0.5, teeth: true },
      cheeks: true, blush: 0.4, wrinkles: 0.4,
    },
    glasses: 'round', lapelPin: true,
    stance: { head: { x: 0.05 }, torso: { x: -0.02 } },
    mass: 0.94, attackPower: 1.05, moveAccel: 13,
    entrance: 'giveEmHell',
  },
  fdr: {
    id: 'fdr', name: 'FDR',
    skin: 0xe6bea0, suit: 0x1c2538, tie: 0x4a5a8a, tieLength: 1.1,
    hair: 0xe8e4dc, hairStyle: 'combBack', hairShine: true,
    heightScale: 1.1, buildScale: 0.95,
    face: {
      brow: { color: 0xb0aea6, thick: 0.9 },
      eyes: { squint: 0.3, color: 0x6c8aa8 },
      nose: { type: 'straight', size: 1.0 },
      mouth: { w: 0.95, smile: 0.45 },
      chin: 1.15, wrinkles: 0.55, blush: 0.2,
    },
    glasses: 'round', lapelPin: true,
    stance: { head: { x: 0.04, y: 0.03 }, torso: { x: -0.04 } },
    mass: 0.96, attackPower: 1.1, moveAccel: 12,
    entrance: 'fdrCane',
  },
  hoover: {
    id: 'hoover', name: 'Hoover',
    skin: 0xe7c2a3, suit: 0x343b46, tie: 0x7d2932, tieLength: 0.95,
    hair: 0xaaa49a, hairStyle: 'balding',
    heightScale: 1.0, buildScale: 1.04, headW: 0.27,
    face: {
      brow: { color: 0x8e887e, angle: -0.08, thick: 1.0 },
      eyes: { squint: 0.35, color: 0x5d7180 },
      nose: { type: 'straight', size: 1.05 },
      mouth: { w: 0.95, frown: 0.12 },
      chin: 1.15, wrinkles: 0.55,
    },
    glasses: 'round', lapelPin: true,
    stance: { torso: { x: 0.02 }, head: { x: -0.03 } },
    mass: 1.08, attackPower: 1.12, moveAccel: 10,
    entrance: 'hooverHandshake',
  },
  // BOB — the 1-player everyman hero, built with `outfit: 'casual'` (no suit).
  bob: {
    id: 'bob', name: 'BOB',
    skin: 0xdfae8f, hair: 0x5a3d24, hairStyle: 'spiky',
    outfit: 'casual', shirtColor: 0xe9e6de, jeans: 0x3566a8, sneaker: 0xf0f0ee,
    heightScale: 1.0, buildScale: 1.0,
    face: {
      brow: { color: 0x4a3320, thick: 1.0 },
      eyes: { color: 0x4a3a28 },
      nose: { type: 'button', size: 1.0 },
      mouth: { w: 1.0, smile: 0.3 },
    },
    mass: 1.0, attackPower: 1.0, moveAccel: 12,
    entrance: 'ready',
  },
};

export const CHARACTER_IDS = Object.keys(CHARACTERS);

// ── Color helpers (canvas painting) ────────────────────────────────────────
function cssHex(hex) {
  return `#${hex.toString(16).padStart(6, '0')}`;
}
// f > 0 lightens toward white, f < 0 darkens toward black.
function shade(hex, f) {
  const r = (hex >> 16) & 255, g = (hex >> 8) & 255, b = hex & 255;
  const t = f < 0 ? 0 : 255, a = Math.abs(f);
  const m = (ch) => Math.round(ch + (t - ch) * a);
  return `rgb(${m(r)},${m(g)},${m(b)})`;
}
function mixHex(h1, h2, t) {
  const r = Math.round(((h1 >> 16) & 255) + ((((h2 >> 16) & 255)) - ((h1 >> 16) & 255)) * t);
  const g = Math.round(((h1 >> 8) & 255) + ((((h2 >> 8) & 255)) - ((h1 >> 8) & 255)) * t);
  const b = Math.round((h1 & 255) + ((h2 & 255) - (h1 & 255)) * t);
  return (r << 16) | (g << 8) | b;
}

// Rounded boxes read as tailored cloth instead of voxels; the bevel also
// catches the rim light so limb silhouettes separate from the suit body.
function box(w, h, d, mat, bevelFrac = 0.24, segs = 2) {
  const r = Math.min(w, h, d) * bevelFrac;
  const m = new THREE.Mesh(new RoundedBoxGeometry(w, h, d, segs, r), mat);
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
}

// Tapered curved hair ribbon/strand along a 3D Catmull-Rom spline with softly pinched ends.
function hairLock(pts, rStart, rEnd, mat, radialSegs = 6, tubularSegs = 8) {
  const curve = new THREE.CatmullRomCurve3(pts.map((p) => new THREE.Vector3(p[0], p[1], p[2])));
  const geo = new THREE.TubeGeometry(curve, tubularSegs, 1, radialSegs, false);
  const pos = geo.attributes.position;
  const center = new THREE.Vector3();
  const v = new THREE.Vector3();
  const ring = radialSegs + 1;
  for (let i = 0; i <= tubularSegs; i++) {
    const t = i / tubularSegs;
    curve.getPointAt(t, center);
    // Smooth linear taper + rounded end pinch so locks terminate organically.
    const endCap = t < 0.08 ? 0.35 + (t / 0.08) * 0.65 : t > 0.92 ? 0.35 + ((1 - t) / 0.08) * 0.65 : 1;
    const rad = (rStart + (rEnd - rStart) * t) * endCap;
    for (let j = 0; j < ring; j++) {
      const idx = i * ring + j;
      v.fromBufferAttribute(pos, idx).sub(center).multiplyScalar(rad).add(center);
      pos.setXYZ(idx, v.x, v.y, v.z);
    }
  }
  geo.computeVertexNormals();
  const m = new THREE.Mesh(geo, mat);
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
}

// Organically arched hair crest/wave volume wrapping smoothly over the sculpted cranium.
function hairWave(w, h, d, arch, mat) {
  const geo = new THREE.SphereGeometry(0.5, 12, 8);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const lx = pos.getX(i) * w;
    let ly = pos.getY(i) * h;
    const lz = pos.getZ(i) * d;
    const nx = lx / Math.max(0.01, w * 0.5);
    const nz = lz / Math.max(0.01, d * 0.5);
    // Softly drape side & front edges down to hug the skull curvature.
    ly -= arch * (nx * nx * 0.72 + nz * nz * 0.28);
    pos.setXYZ(i, lx, ly, lz);
  }
  geo.computeVertexNormals();
  const m = new THREE.Mesh(geo, mat);
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
}

// Capsules for limbs — organic volumes instead of boxes.
function capsule(r, len, mat, capSegs = 3, radSegs = 10) {
  const m = new THREE.Mesh(new THREE.CapsuleGeometry(r, len, capSegs, radSegs), mat);
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
}

// Elliptical tapered cylinder for the torso masses.
function taper(rTop, rBottom, h, mat, zScale = 0.74) {
  const m = new THREE.Mesh(new THREE.CylinderGeometry(rTop, rBottom, h, 14), mat);
  m.scale.z = zScale;
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
}

function sphere(r, mat, wSeg = 10, hSeg = 8) {
  const m = new THREE.Mesh(new THREE.SphereGeometry(r, wSeg, hSeg), mat);
  m.castShadow = true;
  return m;
}

// ONE SHARED dermal subsurface scattering graph for ALL fighters (zero per-president shader
// recompiles, zero pow(0, p) NaN fireflies). Reads `materialColor.rgb` so every skin tone matches.
const SKIN_SSS_EMISSIVE = (() => {
  const ndv = clamp(abs(dot(normalView, positionViewDirection)), 0, 1);
  const rimEdge = max(ndv.oneMinus(), 0.0001);
  const rimScatter = pow(rimEdge, 3.2);
  const subWrap = pow(rimEdge, 1.6).mul(0.22);
  const tint = mix(materialColor.rgb, vec3(0.91, 0.35, 0.22), 0.42);
  return tint.mul(rimScatter.mul(0.9).add(subWrap)).mul(float(0.08));
})();

function applySkinSss(mat) {
  if (!mat) return mat;
  mat.emissiveNode = SKIN_SSS_EMISSIVE;
  return mat;
}

// Shared organic head sculpting displacement (centered at origin, half-extents ~w/2, h/2, d/2).
// Used by both the skull mesh and the curved facial detail patch so they align perfectly.
function sculptHeadPoint(ux, uy, uz, w, h, d, out) {
  const ax = Math.abs(ux), ay = Math.abs(uy), az = Math.abs(uz);
  let x = Math.sign(ux) * Math.pow(ax, 0.80);
  let y = Math.sign(uy) * Math.pow(ay, 0.78);
  let z = Math.sign(uz) * Math.pow(az, 0.82);

  // Cranium slightly fuller upper-back, occipital curve behind the ears.
  const cranium = Math.max(0, y - 0.12);
  if (z < 0) {
    z -= cranium * 0.06 * Math.max(0, -z);
    x *= 1 + cranium * 0.04;
  }
  // Subtle temple narrowing beside the forehead.
  const templeBand = Math.exp(-(((y - 0.28) / 0.22) ** 2)) * Math.exp(-(((z - 0.28) / 0.35) ** 2));
  x *= 1 - 0.04 * templeBand;

  // Cheekbone fullness just under the outer eye corners.
  const cheekBand = Math.exp(-(((y + 0.06) / 0.2) ** 2)) * Math.max(0, z);
  x *= 1 + 0.04 * cheekBand;
  z += 0.025 * cheekBand * Math.exp(-(((ax - 0.45) / 0.28) ** 2));

  // Gently tapered human jawline & subtle rounded chin shelf.
  if (y < -0.15) {
    const jawT = Math.min(1, (-0.15 - y) / 0.85);
    const frontFactor = 0.65 + 0.35 * Math.max(0, z);
    x *= 1 - 0.14 * (jawT ** 1.35) * frontFactor;
    if (z < 0) z *= 1 - 0.14 * jawT;
    else {
      const chin = Math.exp(-(((y + 0.72) / 0.2) ** 2)) * Math.exp(-((ax / 0.38) ** 2));
      z += 0.045 * chin * z;
    }
  }

  // Gentle supraorbital brow ridge + soft recessed eye sockets on the front face.
  if (z > 0.2) {
    const brow = Math.exp(-(((y - 0.32) / 0.1) ** 2)) * Math.exp(-((ax / 0.58) ** 2));
    z += 0.03 * brow;
    const eyeSocket = Math.exp(-(((y - 0.14) / 0.13) ** 2)) * Math.exp(-(((ax - 0.36) / 0.2) ** 2));
    z -= 0.035 * eyeSocket;
  }

  out.set(x * (w * 0.52), y * (h * 0.52), z * (d * 0.51));
  return out;
}

// Exact front surface Z on the sculpted head at local (x, y) so eyes/brows/nose/lips/chin sit flush.
const _surfTmp = new THREE.Vector3();
function surfaceZAt(lx, ly, dims) {
  const ux = Math.max(-0.92, Math.min(0.92, lx / (dims.w * 0.51)));
  const uy = Math.max(-0.92, Math.min(0.92, (ly - 0.16) / (dims.h * 0.51)));
  const uz = Math.sqrt(Math.max(0.08, 1 - ux * ux - uy * uy));
  sculptHeadPoint(ux, uy, uz, dims.w, dims.h, dims.d, _surfTmp);
  return _surfTmp.z;
}

function sculptedHeadGeometry(w, h, d) {
  const geo = new THREE.SphereGeometry(1, 18, 14);
  const pos = geo.attributes.position;
  const p = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    sculptHeadPoint(pos.getX(i), pos.getY(i), pos.getZ(i), w, h, d, p);
    pos.setXYZ(i, p.x, p.y + 0.16, p.z);
  }
  geo.computeVertexNormals();
  return geo;
}

// Fitted cranial hair cap wrapping directly over the sculpted head using `sculptHeadPoint`
// so every hairstyle hugs the skull with zero floating gap at the temples or crown.
function fittedHairCapGeometry(w, h, d, yCut = 0.36, backYCut = -0.35, expand = 1.055) {
  const geo = new THREE.SphereGeometry(1, 16, 12);
  const pos = geo.attributes.position;
  const p = new THREE.Vector3();
  const kept = [];
  for (let i = 0; i < pos.count; i++) {
    const ux = pos.getX(i), uy = pos.getY(i), uz = pos.getZ(i);
    sculptHeadPoint(ux, uy, uz, w, h, d, p);
    // Keep top crown down to forehead hairline; wrap further down the sides and back nape.
    const frontFactor = Math.max(0, Math.min(1, (uz + 0.15) / 0.8));
    const minY = backYCut + (yCut - backYCut) * frontFactor;
    kept.push(uy >= minY);
    const e = uy >= minY ? expand : 0.90; // tuck below hairline cleanly inside skull
    pos.setXYZ(i, p.x * e, p.y * e + 0.16, p.z * e);
  }
  if (geo.index) {
    const idx = geo.index.array;
    const outIdx = [];
    for (let i = 0; i < idx.length; i += 3) {
      if (kept[idx[i]] && kept[idx[i + 1]] && kept[idx[i + 2]]) {
        outIdx.push(idx[i], idx[i + 1], idx[i + 2]);
      }
    }
    geo.setIndex(outIdx);
  }
  geo.computeVertexNormals();
  return geo;
}

// Curved front-face patch conforming directly to the sculpted skull with a tiny radial offset
// so painted blush/wrinkles/stubble/tan lines wrap naturally over cheekbones and jawline.
function curvedFacePlateGeometry(w, h, d) {
  const cols = 10, rows = 10;
  const pw = w * 0.88, ph = h * 0.90;
  const geo = new THREE.PlaneGeometry(pw, ph, cols, rows);
  const pos = geo.attributes.position;
  const p = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    const lx = pos.getX(i);
    const ly = pos.getY(i);
    const ux = Math.max(-0.92, Math.min(0.92, lx / (w * 0.52)));
    const uy = Math.max(-0.92, Math.min(0.92, ly / (h * 0.52)));
    const uz2 = Math.max(0.06, 1 - ux * ux - uy * uy);
    const uz = Math.sqrt(uz2);
    sculptHeadPoint(ux, uy, uz, w, h, d, p);
    // Offset slightly outward along the surface direction to prevent z-fighting.
    pos.setXYZ(i, p.x + ux * 0.0022, p.y + 0.16 + uy * 0.0018, p.z + Math.max(0.0028, uz * 0.0038));
  }
  geo.computeVertexNormals();
  return geo;
}

// Merged sculpted human hand (palm + knuckle ridge + 4 curled fingers + opposable thumb).
// Single BufferGeometry so `joints['fist' + side]` stays one mesh tracking the strike anchor.
function buildHandGeometry(sideSign) {
  const parts = [];
  const palm = new RoundedBoxGeometry(0.095, 0.082, 0.068, 2, 0.022);
  palm.translate(0, -0.008, 0.002);
  parts.push(palm);

  // Knuckle ridge slightly proud at front.
  const knuckles = new THREE.CapsuleGeometry(0.024, 0.066, 3, 8);
  knuckles.rotateZ(Math.PI / 2);
  knuckles.translate(0, 0.008, 0.036);
  parts.push(knuckles);

  // Four curled fingers across the fist front.
  const fingerOffsets = [-0.034, -0.011, 0.012, 0.034];
  const fingerLens = [0.042, 0.049, 0.046, 0.038];
  for (let i = 0; i < 4; i++) {
    const fg = new THREE.CapsuleGeometry(0.0135, fingerLens[i], 3, 7);
    fg.rotateX(0.32);
    fg.translate(fingerOffsets[i], -0.022, 0.042);
    parts.push(fg);
  }

  // Opposable thumb folded diagonally over the inner knuckles.
  const thumb = new THREE.CapsuleGeometry(0.016, 0.044, 3, 8);
  thumb.rotateZ(sideSign * -0.95);
  thumb.rotateX(0.42);
  thumb.translate(-sideSign * 0.032, -0.038, 0.044);
  parts.push(thumb);

  const normalized = parts.map((g) => (g.index ? g.toNonIndexed() : g));
  const merged = mergeGeometries(normalized, false);
  for (const g of parts) g.dispose();
  for (const g of normalized) if (!parts.includes(g)) g.dispose();
  merged.computeVertexNormals();
  return merged;
}

// Sculpted human ear (pinna helix + inner concha depression) angled slightly backward.
function buildEarGeometry(earR, sideSign) {
  const parts = [];
  const outer = new THREE.SphereGeometry(earR, 12, 10);
  outer.scale(0.42, 1.28, 0.88);
  outer.rotateY(-sideSign * 0.24);
  parts.push(outer);
  const lobe = new THREE.SphereGeometry(earR * 0.56, 8, 8);
  lobe.scale(0.48, 0.72, 0.72);
  lobe.translate(0, -earR * 0.92, -earR * 0.08);
  parts.push(lobe);
  const normalized = parts.map((g) => (g.index ? g.toNonIndexed() : g));
  const merged = mergeGeometries(normalized, false);
  for (const g of parts) g.dispose();
  for (const g of normalized) if (!parts.includes(g)) g.dispose();
  merged.computeVertexNormals();
  return merged;
}

// Procedural suit-fabric weave: smooth diagonal wool-twill (zero binary square-wave moiré).
// Shared by all suits as both roughnessMap (sheen variation) and bumpMap (subtle thread relief).
let _weaveTex = null;
function weaveTexture() {
  if (_weaveTex) return _weaveTex;
  const size = 128;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  const img = g.createImageData(size, size);
  let seed = 4219;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      const twill = Math.sin((x + y) * Math.PI * 0.25) * 9 + Math.sin((x - y) * Math.PI * 0.25) * 4;
      const noise = (rnd() - 0.5) * 16;
      const v = Math.max(0, Math.min(255, Math.round(182 + twill + noise)));
      img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
      img.data[i + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  _weaveTex = new THREE.CanvasTexture(c);
  _weaveTex.wrapS = _weaveTex.wrapT = THREE.RepeatWrapping;
  _weaveTex.repeat.set(3, 3);
  _weaveTex.anisotropy = 4;
  return _weaveTex;
}

// Subtle pore/blotch noise for skin roughness.
let _skinTex = null;
function skinNoiseTexture() {
  if (_skinTex) return _skinTex;
  const c = document.createElement('canvas');
  c.width = c.height = 32;
  const g = c.getContext('2d');
  const img = g.createImageData(32, 32);
  for (let i = 0; i < img.data.length; i += 4) {
    const v = 175 + Math.floor(Math.random() * 80);
    img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
    img.data[i + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  _skinTex = new THREE.CanvasTexture(c);
  _skinTex.wrapS = _skinTex.wrapT = THREE.RepeatWrapping;
  return _skinTex;
}

// ── Procedural normal maps ──────────────────────────────────────────────────
// Tangent-space normal maps Sobel-derived from a height field, so detail
// catches directional light. Kept linear (no sRGB): data, not colour.
function normalFromHeight(size, heightFn, strength) {
  const h = new Float32Array(size * size);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++)
      h[y * size + x] = heightFn(x, y);
  const at = (x, y) => h[((y + size) % size) * size + ((x + size) % size)];
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  const img = g.createImageData(size, size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      // Sobel gradient → tangent-space normal.
      const dx = (at(x + 1, y) - at(x - 1, y)) * strength;
      const dy = (at(x, y + 1) - at(x, y - 1)) * strength;
      const len = Math.hypot(dx, dy, 1);
      const i = (y * size + x) * 4;
      img.data[i]     = ((-dx / len) * 0.5 + 0.5) * 255;
      img.data[i + 1] = ((-dy / len) * 0.5 + 0.5) * 255;
      img.data[i + 2] = ((1 / len) * 0.5 + 0.5) * 255;
      img.data[i + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

// Fabric weave normal: smooth diagonal wool-twill so directional light gives gentle
// tailored relief without horizontal zebra-striping moiré on jacket silhouettes.
let _weaveNormalTex = null;
function weaveNormalTexture() {
  if (_weaveNormalTex) return _weaveNormalTex;
  let seed = 8831;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  _weaveNormalTex = normalFromHeight(128, (x, y) => {
    const twill = Math.sin((x + y) * Math.PI * 0.25) * 0.35 + Math.sin((x - y) * Math.PI * 0.25) * 0.15;
    const microNoise = (rnd() - 0.5) * 0.12;
    return twill + microNoise;
  }, 0.45);
  _weaveNormalTex.repeat.set(3, 3);
  _weaveNormalTex.anisotropy = 4;
  return _weaveNormalTex;
}

// Multi-octave skin pore & dermal micro-crease normal: enough micro-relief
// to soften studio specular highlights like living skin rather than smooth plastic.
let _skinNormalTex = null;
function skinNormalTexture() {
  if (_skinNormalTex) return _skinNormalTex;
  let seed = 3109;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  _skinNormalTex = normalFromHeight(128, (x, y) => {
    const pore = (rnd() - 0.5) * 0.35;
    const fineCrease = Math.sin(x * Math.PI * 0.125 + Math.sin(y * Math.PI * 0.0625) * 0.6) * 0.12;
    const grain = Math.sin((x * 0.23 + y * 0.17) * 1.4) * 0.08;
    return pore + fineCrease + grain;
  }, 0.55);
  _skinNormalTex.repeat.set(3, 3);
  _skinNormalTex.anisotropy = 4;
  return _skinNormalTex;
}

// Combed hair-strand normal map: parallel flowing ridges for directional sheen breakup.
let _hairNormalTex = null;
function hairStrandNormalTexture() {
  if (_hairNormalTex) return _hairNormalTex;
  let seed = 7717;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  _hairNormalTex = normalFromHeight(128, (x, y) => {
    const wave = Math.sin(x * 0.72 + Math.sin(y * 0.098) * 1.1) * 0.45
      + Math.sin(x * 1.45 + 0.7) * 0.25
      + (rnd() - 0.5) * 0.12;
    return wave;
  }, 0.85);
  _hairNormalTex.repeat.set(2.5, 2);
  _hairNormalTex.anisotropy = 4;
  return _hairNormalTex;
}

// High-detail radial iris + limbal ring + dark pupil + subtle lower bounce catchlight.
const _irisTexCache = new Map();
function irisTexture(irisHex) {
  const key = irisHex ?? 0x4c6078;
  if (_irisTexCache.has(key)) return _irisTexCache.get(key);
  const S = 128;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d');
  const cx = S / 2, cy = S / 2;

  // Sclera edge base with tiny warm capillary hint at outer corners.
  g.fillStyle = '#ece7df';
  g.fillRect(0, 0, S, S);

  // Outer limbal ring (tighter radii so sclera whites frame the iris on sphere UVs).
  g.beginPath();
  g.arc(cx, cy, S * 0.34, 0, Math.PI * 2);
  g.fillStyle = shade(key, -0.58);
  g.fill();

  // Radial iris base gradient (richer outer ring, slightly brighter inner collarette).
  const rg = g.createRadialGradient(cx, cy, S * 0.11, cx, cy, S * 0.31);
  rg.addColorStop(0, shade(key, 0.28));
  rg.addColorStop(0.55, cssHex(key));
  rg.addColorStop(1, shade(key, -0.38));
  g.beginPath();
  g.arc(cx, cy, S * 0.31, 0, Math.PI * 2);
  g.fillStyle = rg;
  g.fill();

  // Fine radial iris stromal fibers.
  let seed = key ^ 0x5bd1e995;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  for (let i = 0; i < 64; i++) {
    const a = (i / 64) * Math.PI * 2 + (rnd() - 0.5) * 0.05;
    g.strokeStyle = rnd() > 0.45 ? shade(key, 0.35) : shade(key, -0.35);
    g.globalAlpha = 0.22 + rnd() * 0.24;
    g.lineWidth = 1.1 + rnd() * 1.3;
    g.beginPath();
    g.moveTo(cx + Math.cos(a) * S * 0.13, cy + Math.sin(a) * S * 0.13);
    g.lineTo(cx + Math.cos(a) * S * 0.30, cy + Math.sin(a) * S * 0.30);
    g.stroke();
  }
  g.globalAlpha = 1;

  // Deep pupil.
  g.beginPath();
  g.arc(cx, cy, S * 0.135, 0, Math.PI * 2);
  g.fillStyle = '#09090b';
  g.fill();

  // Subtle lower bounce glow inside iris + crisp upper-left arena catchlight.
  g.beginPath();
  g.arc(cx + S * 0.045, cy + S * 0.10, S * 0.075, 0, Math.PI * 2);
  g.fillStyle = 'rgba(255,248,235,0.24)';
  g.fill();
  g.beginPath();
  g.arc(cx - S * 0.085, cy - S * 0.095, S * 0.062, 0, Math.PI * 2);
  g.fillStyle = 'rgba(255,255,255,0.92)';
  g.fill();

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  _irisTexCache.set(key, tex);
  return tex;
}

// Tiny pixel US flag for the lapel pins (NearestFilter keeps the stripes crisp).
let _flagTex = null;
function flagTexture() {
  if (_flagTex) return _flagTex;
  const c = document.createElement('canvas');
  c.width = 24; c.height = 16;
  const g = c.getContext('2d');
  for (let i = 0; i < 7; i++) {
    g.fillStyle = i % 2 === 0 ? '#b22234' : '#f5f2ec';
    g.fillRect(0, Math.round(i * 16 / 7), 24, Math.ceil(16 / 7));
  }
  g.fillStyle = '#3c3b6e';
  g.fillRect(0, 0, 10, 9);
  g.fillStyle = '#f5f2ec';
  for (const [x, y] of [[2, 2], [6, 2], [4, 4], [2, 6], [6, 6]]) g.fillRect(x, y, 1, 1);
  _flagTex = new THREE.CanvasTexture(c);
  _flagTex.colorSpace = THREE.SRGBColorSpace;
  _flagTex.magFilter = THREE.NearestFilter;
  return _flagTex;
}

// ── Painted face detail ────────────────────────────────────────────────────
// A per-president canvas: base face tone, cheek blush, Trump's pale "goggle"
// tan lines, forehead/crow's-feet/nasolabial wrinkles, Nixon's five-o'clock
// shadow. Mapped onto a thin plate over the front of the skull; the 3D
// features (nose/brows/eyes/mouth) sit on top of it.
const _faceTexCache = new Map();
function faceDetailTexture(c) {
  if (_faceTexCache.has(c.id)) return _faceTexCache.get(c.id);
  const f = c.face || {};
  const S = 256;
  const W = (c.headW ?? 0.26) * 0.88;
  const H = (c.headH ?? 0.28) * 0.90;
  const y0 = 0.16 - H / 2;
  // Head-local coords → canvas pixels (y up → canvas y down).
  const px = (x) => (x / W + 0.5) * S;
  const py = (y) => (1 - (y - y0) / H) * S;

  const cv = document.createElement('canvas');
  cv.width = cv.height = S;
  const g = cv.getContext('2d');
  const base = c.faceTint ?? c.skin;
  g.fillStyle = cssHex(base);
  g.fillRect(0, 0, S, S);

  // Subtle biological facial tonal zones: slightly golden forehead, warmer vascular cheeks/nose,
  // cooler-toned lower jaw/chin region so the face reads like living skin instead of flat paint.
  const foreGrad = g.createRadialGradient(px(0), py(0.26), S * 0.04, px(0), py(0.26), S * 0.34);
  foreGrad.addColorStop(0, shade(base, 0.1));
  foreGrad.addColorStop(1, 'rgba(255,255,255,0)');
  g.globalAlpha = 0.22;
  g.fillStyle = foreGrad;
  g.fillRect(0, 0, S, S);
  g.globalAlpha = 1;

  // Deterministic fine skin-pore/freckle grain.
  let seed = (c.id.charCodeAt(0) * 97 + c.id.length * 31) ^ 0x9e3779b9;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  for (let i = 0; i < 650; i++) {
    g.fillStyle = shade(base, (rnd() - 0.5) * 0.14);
    g.globalAlpha = 0.12;
    g.fillRect(rnd() * S, rnd() * S, 2, 2);
  }
  g.globalAlpha = 1;

  const eyeY = 0.195, eyeX = 0.062, mouthY = 0.085;

  // Soft orbital eye-socket & under-eye AO shading for genuine skull depth.
  for (const s of [-1, 1]) {
    const sg = g.createRadialGradient(px(s * eyeX), py(eyeY + 0.008), S * 0.02, px(s * eyeX), py(eyeY + 0.004), S * 0.19);
    sg.addColorStop(0, 'rgba(38,18,10,0.22)');
    sg.addColorStop(0.65, 'rgba(48,22,12,0.09)');
    sg.addColorStop(1, 'rgba(48,22,12,0)');
    g.fillStyle = sg;
    g.fillRect(0, 0, S, S);
    // Subtle lower-lid tear-trough crease.
    g.strokeStyle = 'rgba(55,25,18,0.18)';
    g.lineWidth = 2.2;
    g.beginPath();
    g.arc(px(s * eyeX), py(eyeY - 0.002), S * 0.115, 0.25 * Math.PI, 0.78 * Math.PI);
    g.stroke();
  }

  // Subtle nose-bridge shadow flanks & philtrum dimple above the upper lip.
  for (const s of [-1, 1]) {
    const ng = g.createLinearGradient(px(s * 0.006), 0, px(s * 0.042), 0);
    ng.addColorStop(0, 'rgba(42,18,10,0.14)');
    ng.addColorStop(1, 'rgba(42,18,10,0)');
    g.fillStyle = ng;
    g.fillRect(px(Math.min(s * 0.006, s * 0.042)), py(0.22), Math.abs(px(0.036) - px(0)), py(0.115) - py(0.22));
  }
  const pg = g.createLinearGradient(px(0), py(0.12), px(0), py(0.09));
  pg.addColorStop(0, 'rgba(42,18,10,0.14)');
  pg.addColorStop(1, 'rgba(42,18,10,0)');
  g.fillStyle = pg;
  g.fillRect(px(-0.012), py(0.12), px(0.012) - px(-0.012), py(0.09) - py(0.12));

  // Trump's goggle tan: pale rings where the tanning bed didn't reach.
  if (f.tanLines) {
    const tg = g.createRadialGradient(px(-eyeX), py(eyeY), S * 0.06, px(-eyeX), py(eyeY), S * 0.165);
    tg.addColorStop(0, shade(base, 0.34));
    tg.addColorStop(0.75, shade(base, 0.28));
    tg.addColorStop(1, 'rgba(255,225,195,0)');
    g.globalAlpha = 0.85;
    for (const s of [-1, 1]) {
      const rg = g.createRadialGradient(px(s * eyeX), py(eyeY), S * 0.05, px(s * eyeX), py(eyeY), S * 0.165);
      rg.addColorStop(0, shade(base, 0.34));
      rg.addColorStop(0.75, shade(base, 0.26));
      rg.addColorStop(1, 'rgba(255,225,195,0)');
      g.fillStyle = rg;
      g.beginPath();
      g.ellipse(px(s * eyeX), py(eyeY), S * 0.17, S * 0.12, 0, 0, Math.PI * 2);
      g.fill();
    }
    void tg;
    g.globalAlpha = 1;
  }

  // Cheek vascular blush (subtle default warmth on every human, amplified by f.blush).
  const blushAmp = Math.max(0.22, f.blush ?? 0);
  for (const s of [-1, 1]) {
    const cx = px(s * 0.072), cy = py(0.132);
    const rg = g.createRadialGradient(cx, cy, 4, cx, cy, S * 0.17);
    rg.addColorStop(0, `rgba(196,78,66,${0.36 * blushAmp})`);
    rg.addColorStop(1, 'rgba(196,78,66,0)');
    g.fillStyle = rg;
    g.fillRect(0, 0, S, S);
  }
  // Faint nose-tip blood-flow warmth.
  const ntip = g.createRadialGradient(px(0), py(0.13), 2, px(0), py(0.13), S * 0.09);
  ntip.addColorStop(0, `rgba(192,72,58,${0.18 + 0.18 * blushAmp})`);
  ntip.addColorStop(1, 'rgba(192,72,58,0)');
  g.fillStyle = ntip;
  g.fillRect(0, 0, S, S);

  // Age wrinkles: forehead creases, crow's feet, nasolabial folds.
  const wr = f.wrinkles ?? 0;
  if (wr > 0) {
    g.strokeStyle = shade(base, -0.34);
    g.lineWidth = 2.0;
    g.lineCap = 'round';
    g.globalAlpha = 0.28 * wr;
    for (const fy of [0.256, 0.276]) {
      g.beginPath();
      g.moveTo(px(-0.074), py(fy));
      g.quadraticCurveTo(px(0), py(fy + 0.011), px(0.074), py(fy));
      g.stroke();
    }
    for (const s of [-1, 1]) {
      for (let i = 0; i < 3; i++) {
        g.beginPath();
        g.moveTo(px(s * (eyeX + 0.032)), py(eyeY + 0.01 - i * 0.012));
        g.lineTo(px(s * (eyeX + 0.056)), py(eyeY + 0.02 - i * 0.015));
        g.stroke();
      }
      // Nasolabial fold: nose wing curving around mouth corner.
      g.beginPath();
      g.moveTo(px(s * 0.028), py(0.155));
      g.quadraticCurveTo(px(s * 0.062), py(0.125), px(s * 0.058), py(mouthY + 0.004));
      g.stroke();
    }
    g.globalAlpha = 1;
  }

  // Nixon's five-o'clock shadow: fine speckled darkening over the jaw and upper lip.
  if (f.stubble) {
    g.fillStyle = shade(base, -0.44);
    for (let i = 0; i < 1800; i++) {
      const x = rnd() * S;
      const y = rnd() * S;
      const ly = 1 - y / S;
      const yy = y0 + ly * H;
      const jaw = yy < mouthY - 0.008;
      const lip = yy > mouthY + 0.012 && yy < 0.145 && Math.abs(x / S - 0.5) < 0.22;
      const sideburn = yy < eyeY && Math.abs(x / S - 0.5) > 0.39;
      if (!jaw && !lip && !sideburn) continue;
      g.globalAlpha = 0.14 + rnd() * 0.17;
      g.fillRect(x, y, 1.6, 1.6);
    }
    g.globalAlpha = 1;
  }

  // Soft shading along lower jaw & outer cheek edge for seamless wrap into the skull.
  for (const s of [-1, 1]) {
    const cx = px(s * 0.115), cy = py(0.05);
    const rg = g.createRadialGradient(cx, cy, 4, cx, cy, S * 0.24);
    rg.addColorStop(0, 'rgba(36,16,10,0.16)');
    rg.addColorStop(1, 'rgba(36,16,10,0)');
    g.fillStyle = rg;
    g.fillRect(0, 0, S, S);
  }
  const chinShade = g.createLinearGradient(0, py(0.065), 0, S);
  chinShade.addColorStop(0, 'rgba(36,16,10,0)');
  chinShade.addColorStop(1, 'rgba(36,16,10,0.14)');
  g.fillStyle = chinShade;
  g.fillRect(0, py(0.065), S, S - py(0.065));

  // Seamless perimeter blend back to exact skull base color so no rectangle edge ever shows.
  const edgeGrad = g.createRadialGradient(S * 0.5, S * 0.5, S * 0.28, S * 0.5, S * 0.5, S * 0.5);
  edgeGrad.addColorStop(0, `rgba(${(base >> 16) & 255},${(base >> 8) & 255},${base & 255},0)`);
  edgeGrad.addColorStop(1, cssHex(base));
  g.fillStyle = edgeGrad;
  g.fillRect(0, 0, S, S);

  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  _faceTexCache.set(c.id, tex);
  return tex;
}

// ── Bespoke hair ───────────────────────────────────────────────────────────
// One silhouette per president — hair is the strongest identity read at
// gameplay distance, so each style is built specifically rather than shared.
// All coordinates are head-local; dims carries the per-president skull size.
function buildHair(c, hairMat, dims) {
  const g = new THREE.Group();
  const { w, h, d, topY, hw } = dims;
  const style = c.hairStyle;

  // Fitted scalp cap hugging the sculpted cranium so hair never floats above the temples.
  if (style !== 'balding') {
    const yCut = style === 'combover' || style === 'comb' || style === 'combBack' ? 0.54
      : style === 'crop' ? 0.44 : 0.40;
    const backCut = style === 'crop' ? -0.22 : -0.34;
    const capGeo = fittedHairCapGeometry(w, h, d, yCut, backCut, style === 'crop' ? 1.045 : 1.06);
    const capMesh = new THREE.Mesh(capGeo, hairMat);
    capMesh.castShadow = true;
    capMesh.receiveShadow = true;
    g.add(capMesh);
  } else {
    // Balding fringe wrapping sides & back below the bare crown.
    const fringe = new THREE.Mesh(fittedHairCapGeometry(w, h, d, 0.95, -0.30, 1.055), hairMat);
    fringe.castShadow = true;
    g.add(fringe);
  }

  if (style === 'trumpSweep') {
    // Signature golden sweep: fused layered curved wave wrapping smoothly across the forehead.
    const crest = hairWave(w * 1.1, 0.095, d * 1.12, 0.024, hairMat);
    crest.position.set(0.008, topY + 0.01, -0.004);
    g.add(crest);
    const sweepMain = hairLock([
      [-hw * 0.88, topY - 0.014, d * 0.22],
      [-hw * 0.2, topY + 0.026, d * 0.42],
      [hw * 0.45, topY + 0.022, d * 0.4],
      [hw * 0.92, topY - 0.008, d * 0.14],
    ], 0.036, 0.04, hairMat, 8, 14);
    const sweepUpper = hairLock([
      [-hw * 0.78, topY + 0.002, d * 0.06],
      [-hw * 0.06, topY + 0.036, d * 0.24],
      [hw * 0.55, topY + 0.03, d * 0.22],
      [hw * 0.92, topY - 0.006, -d * 0.06],
    ], 0.032, 0.036, hairMat, 7, 14);
    const sweepLip = hairLock([
      [-hw * 0.56, topY + 0.008, d * 0.44],
      [0.01, topY + 0.014, d * 0.49],
      [hw * 0.62, topY + 0.004, d * 0.42],
    ], 0.026, 0.03, hairMat, 7, 12);
    g.add(sweepMain, sweepUpper, sweepLip);
    for (const s of [-1, 1]) {
      const wing = hairLock([
        [s * (hw * 0.88), topY - 0.022, d * 0.22],
        [s * (hw + 0.014), topY - 0.048, 0.0],
        [s * (hw * 0.88), topY - 0.052, -d * 0.36],
      ], 0.028, 0.032, hairMat, 7, 10);
      g.add(wing);
    }
    const nape = hairWave(w * 0.96, 0.082, 0.08, 0.018, hairMat);
    nape.position.set(0, topY - 0.048, -(d * 0.46));
    g.add(nape);
  } else if (style === 'combover') {
    // Biden: smooth feathered white hair slicked cleanly back off a high hairline.
    const crown = hairWave(w * 1.0, 0.05, d * 0.9, 0.024, hairMat);
    crown.position.set(0, topY - 0.008, -0.024);
    g.add(crown);
    for (let i = -2; i <= 2; i++) {
      const x = i * hw * 0.24;
      g.add(hairLock([
        [x * 0.95, topY + 0.002, d * 0.24 - Math.abs(i) * 0.01],
        [x, topY + 0.01, -0.01],
        [x * 0.86, topY - 0.028, -d * 0.45],
      ], 0.022, 0.024, hairMat, 6, 10));
    }
    for (const s of [-1, 1]) {
      g.add(hairLock([
        [s * (hw * 0.9), topY - 0.04, d * 0.14],
        [s * (hw + 0.006), topY - 0.058, -0.04],
        [s * (hw * 0.88), topY - 0.055, -d * 0.38],
      ], 0.02, 0.024, hairMat, 6, 10));
    }
  } else if (style === 'crop') {
    // Obama: tight contoured crop hugging the skull cleanly (no flat pancake slab) + subtle grey temples.
    const nape = hairWave(w * 0.92, 0.068, 0.065, 0.016, hairMat);
    nape.position.set(0, topY - 0.036, -(d * 0.44));
    g.add(nape);
    if (c.greyTemples) {
      const greyMat = new THREE.MeshStandardNodeMaterial({
        color: 0x9a9a9a, roughness: 0.78, metalness: 0.0,
      });
      for (const s of [-1, 1]) {
        const temple = hairLock([
          [s * (hw * 0.92), topY - 0.032, d * 0.24],
          [s * (hw + 0.005), topY - 0.046, d * 0.05],
          [s * (hw * 0.98), topY - 0.058, -d * 0.08],
        ], 0.013, 0.011, greyMat, 6, 8);
        g.add(temple);
      }
    }
  } else if (style === 'sidePart') {
    // Bush/Carter: smooth combed side-part crown with curved directional locks.
    const main = hairWave(w * 0.78, 0.068, d * 1.02, 0.024, hairMat);
    main.position.set(0.032, topY + 0.01, -0.006);
    const flat = hairWave(w * 0.46, 0.046, d * 0.92, 0.02, hairMat);
    flat.position.set(-0.066, topY + 0.002, -0.008);
    g.add(main, flat);
    g.add(hairLock([
      [-0.04, topY + 0.012, d * 0.34],
      [0.03, topY + 0.038, d * 0.22],
      [hw * 0.88, topY + 0.004, -0.02],
    ], 0.02, 0.024, hairMat, 7, 12));
    for (const s of [-1, 1]) {
      g.add(hairLock([
        [s * (hw * 0.88), topY - 0.028, d * 0.2],
        [s * (hw + 0.008), topY - 0.052, -0.02],
        [s * (hw * 0.88), topY - 0.048, -d * 0.38],
      ], 0.019, 0.023, hairMat, 6, 10));
    }
  } else if (style === 'silverSweep') {
    // Clinton: lush silver volume swept smoothly up and back with fused overlapping waves.
    const puff = hairWave(w * 1.14, 0.112, d * 1.1, 0.026, hairMat);
    puff.position.set(0, topY + 0.02, -0.012);
    const frontRoll = hairWave(w * 1.0, 0.072, 0.12, 0.018, hairMat);
    frontRoll.position.set(0, topY + 0.024, d * 0.28);
    frontRoll.rotation.x = -0.22;
    g.add(puff, frontRoll);
    for (const s of [-1, 1]) {
      g.add(hairLock([
        [s * (hw * 0.92), topY - 0.018, d * 0.2],
        [s * (hw + 0.016), topY - 0.042, -0.04],
        [s * (hw * 0.88), topY - 0.048, -d * 0.38],
      ], 0.028, 0.032, hairMat, 7, 10));
    }
  } else if (style === 'pompadour') {
    // Reagan: tall glossy sculpted front roll fused cleanly into a slick swept-back crown.
    const crown = hairWave(w * 1.06, 0.09, d * 1.04, 0.024, hairMat);
    crown.position.set(0, topY + 0.008, -0.022);
    const frontRoll = hairWave(w * 0.98, 0.088, 0.15, 0.02, hairMat);
    frontRoll.position.set(0, topY + 0.026, d * 0.24);
    frontRoll.rotation.x = -0.24;
    const crest = hairLock([
      [-hw * 0.65, topY + 0.018, d * 0.28],
      [0, topY + 0.048, d * 0.22],
      [hw * 0.65, topY + 0.018, d * 0.28],
    ], 0.032, 0.032, hairMat, 8, 12);
    g.add(crown, frontRoll, crest);
    for (const s of [-1, 1]) {
      g.add(hairLock([
        [s * (hw * 0.9), topY - 0.022, d * 0.18],
        [s * (hw + 0.01), topY - 0.046, -0.04],
        [s * (hw * 0.88), topY - 0.046, -d * 0.4],
      ], 0.024, 0.028, hairMat, 6, 10));
    }
  } else if (style === 'comb') {
    // Bush Sr.: refined thin combed crest set back off a patrician forehead.
    const crest = hairWave(w * 0.96, 0.052, d * 0.82, 0.022, hairMat);
    crest.position.set(0, topY + 0.004, -0.038);
    g.add(crest);
    for (const s of [-1, 1]) {
      g.add(hairLock([
        [s * (hw * 0.86), topY - 0.032, d * 0.14],
        [s * (hw + 0.006), topY - 0.052, -0.04],
        [s * (hw * 0.84), topY - 0.05, -d * 0.36],
      ], 0.016, 0.02, hairMat, 6, 10));
    }
  } else if (style === 'balding') {
    // Ford/Truman/Hoover: bare crown; curved hair fringe wrapping sides and nape.
    for (const s of [-1, 1]) {
      g.add(hairLock([
        [s * (hw * 0.92), topY - 0.056, d * 0.18],
        [s * (hw + 0.01), topY - 0.068, -0.02],
        [s * (hw * 0.82), topY - 0.066, -d * 0.4],
        [0, topY - 0.064, -d * 0.48],
      ], 0.022, 0.028, hairMat, 7, 12));
    }
  } else if (style === 'widow') {
    // Nixon: full dark curved hair with the unmistakable widow's-peak lock dipping onto the brow.
    const top = hairWave(w * 1.04, 0.072, d * 1.02, 0.026, hairMat);
    top.position.set(0, topY + 0.012, -0.016);
    const peak = hairLock([
      [0, topY + 0.026, d * 0.28],
      [0, topY + 0.01, d * 0.44],
      [0, topY - 0.024, d * 0.48],
    ], 0.028, 0.01, hairMat, 7, 10);
    g.add(top, peak);
    for (const s of [-1, 1]) {
      g.add(hairLock([
        [s * (hw * 0.9), topY - 0.022, d * 0.2],
        [s * (hw + 0.009), topY - 0.05, -0.02],
        [s * (hw * 0.88), topY - 0.048, -d * 0.4],
      ], 0.02, 0.024, hairMat, 6, 10));
    }
  } else if (style === 'brushBack') {
    // LBJ: thick hair brushed straight back off a high brow as one sculpted helmet-wave.
    const crown = hairWave(w * 1.08, 0.088, d * 1.04, 0.024, hairMat);
    crown.position.set(0, topY + 0.01, -0.02);
    const browRoll = hairWave(w * 0.94, 0.056, 0.11, 0.016, hairMat);
    browRoll.position.set(0, topY + 0.02, d * 0.24);
    browRoll.rotation.x = -0.25;
    g.add(crown, browRoll);
    for (const s of [-1, 1]) {
      g.add(hairLock([
        [s * (hw * 0.9), topY - 0.022, d * 0.16],
        [s * (hw + 0.01), topY - 0.044, -0.04],
        [s * (hw * 0.88), topY - 0.045, -d * 0.4],
      ], 0.024, 0.028, hairMat, 6, 10));
    }
  } else if (style === 'bouffant') {
    // JFK: iconic thick lifted bouffant wave sweeping back as one seamless organic mass.
    const puff = hairWave(w * 1.16, 0.122, d * 1.14, 0.026, hairMat);
    puff.position.set(0, topY + 0.024, -0.016);
    const frontWave = hairWave(w * 1.04, 0.092, 0.16, 0.02, hairMat);
    frontWave.position.set(0, topY + 0.028, d * 0.26);
    frontWave.rotation.x = -0.2;
    g.add(puff, frontWave);
    for (const s of [-1, 1]) {
      g.add(hairLock([
        [s * (hw * 0.94), topY - 0.014, d * 0.22],
        [s * (hw + 0.015), topY - 0.038, -0.02],
        [s * (hw * 0.9), topY - 0.042, -d * 0.4],
      ], 0.028, 0.032, hairMat, 7, 10));
    }
  } else if (style === 'combBack') {
    // FDR: distinguished silver waves combed smoothly back.
    const top = hairWave(w * 1.02, 0.068, d * 0.96, 0.024, hairMat);
    top.position.set(0, topY + 0.004, -0.028);
    const frontEdge = hairWave(w * 0.92, 0.038, 0.09, 0.016, hairMat);
    frontEdge.position.set(0, topY + 0.01, d * 0.24);
    frontEdge.rotation.x = -0.2;
    g.add(top, frontEdge);
  } else if (style === 'spiky') {
    // BOB: messy curved tufts springing from the rounded crown.
    const base = hairWave(w * 1.08, 0.072, d * 1.06, 0.026, hairMat);
    base.position.y = topY + 0.012;
    g.add(base);
    const spikes = [
      [[-0.06, topY + 0.02, 0.04], [-0.09, topY + 0.075, 0.05], [-0.11, topY + 0.11, 0.08]],
      [[0.0, topY + 0.025, 0.0], [0.02, topY + 0.09, -0.02], [0.05, topY + 0.125, -0.04]],
      [[0.06, topY + 0.02, 0.05], [0.09, topY + 0.072, 0.08], [0.12, topY + 0.105, 0.11]],
      [[-0.02, topY + 0.02, 0.07], [-0.02, topY + 0.07, 0.12], [-0.04, topY + 0.095, 0.16]],
      [[0.04, topY + 0.02, -0.06], [0.05, topY + 0.075, -0.1], [0.08, topY + 0.105, -0.13]],
    ];
    for (const pts of spikes) g.add(hairLock(pts, 0.028, 0.008, hairMat, 7, 9));
  } else {
    const top = hairWave(w * 1.04, 0.07, d * 1.02, 0.026, hairMat);
    top.position.y = topY + 0.014;
    const back = hairWave(w * 0.96, 0.088, 0.08, 0.02, hairMat);
    back.position.set(0, topY - 0.04, -(d * 0.44));
    g.add(top, back);
  }
  return g;
}

// Cached eye iris materials (shared across fighters, zero clearcoat fireflies or recompiles).
const _irisMatCache = new Map();
function irisMaterial(irisHex) {
  const key = irisHex ?? 0x4c6078;
  if (_irisMatCache.has(key)) return _irisMatCache.get(key);
  const mat = new THREE.MeshStandardNodeMaterial({
    map: irisTexture(key),
    roughness: 0.18,
    metalness: 0.05,
  });
  _irisMatCache.set(key, mat);
  return mat;
}

// ── Facial features ────────────────────────────────────────────────────────
// Parameterized primitives on the front of the skull. Returns the mouth
// expression groups so the engine can swap neutral/hurt/grin at runtime.
function buildFace(c, head, mats, dims) {
  const f = c.face || {};
  const zF = dims.d / 2;
  const { faceMat, skinMat, dress } = mats;

  // Curved painted detail patch (tan lines, eye-socket AO, blush, wrinkles, stubble)
  // sharing the exact same single TSL skin SSS graph as `faceMat` for zero seam & zero recompile.
  const plateMat = applySkinSss(dress({
    map: faceDetailTexture(c),
    roughness: 0.64, metalness: 0.0,
    sheen: 0.14, sheenRoughness: 0.58, sheenColor: new THREE.Color(0xff7852),
    normalMap: skinNormalTexture(),
    normalScale: new THREE.Vector2(0.24, 0.24),
    clearcoat: 0.001, clearcoatRoughness: 0.24,
  }));
  const plate = new THREE.Mesh(curvedFacePlateGeometry(dims.w, dims.h, dims.d), plateMat);
  head.add(plate);

  // Realistic multi-layered eyes using plain Standard materials so bakeRig merges sclera/lids
  // and cached irisMaterial avoids per-fighter shader recompiles and clearcoat fireflies.
  const eyes = f.eyes || {};
  const squint = eyes.squint ?? 0.15;
  const scleraMat = new THREE.MeshStandardNodeMaterial({
    color: 0xf4f0e8, roughness: 0.24, metalness: 0.0,
  });
  const corneaMat = irisMaterial(eyes.color ?? 0x4c6078);
  const eyelidColor = mixHex(c.faceTint ?? c.skin, 0x5c2e22, 0.24);
  const lidMat = new THREE.MeshStandardNodeMaterial({ color: eyelidColor, roughness: 0.64 });
  for (const s of [-1, 1]) {
    const eyeZ = surfaceZAt(s * 0.059, 0.195, dims);
    const eyeG = new THREE.Group();
    eyeG.position.set(s * 0.058, 0.195, eyeZ - 0.002);
    eyeG.rotation.y = s * 0.22;
    const sclera = sphere(0.031, scleraMat, 10, 8);
    sclera.scale.set(1.02, 0.72 * (1 - squint * 0.44), 0.56);
    const iris = sphere(0.0155, corneaMat, 10, 8);
    iris.rotation.y = -Math.PI / 2;
    iris.scale.set(0.55, Math.max(0.48, 1 - squint * 0.5), 1.0);
    iris.position.set(0, 0, 0.0135);
    const upperLid = new THREE.Mesh(
      new THREE.TorusGeometry(0.029, 0.0055, 5, 10, Math.PI),
      lidMat,
    );
    upperLid.scale.set(1.05, 0.72 * (1 - squint * 0.35), 0.8);
    upperLid.position.set(0, 0.004, 0.008);
    upperLid.rotation.x = 0.25;
    const lowerLid = new THREE.Mesh(
      new THREE.TorusGeometry(0.028, 0.0042, 5, 10, Math.PI),
      lidMat,
    );
    lowerLid.scale.set(1.02, 0.65 * (1 - squint * 0.3), 0.75);
    lowerLid.position.set(0, -0.003, 0.008);
    lowerLid.rotation.set(Math.PI - 0.18, 0, 0);
    eyeG.add(sclera, iris, upperLid, lowerLid);
    head.add(eyeG);
  }

  // Brows: soft arched rounded slabs (plain Standard so bakeRig merges cleanly).
  const brow = f.brow || {};
  const browMat = new THREE.MeshStandardNodeMaterial({
    color: brow.color ?? mixHex(c.hair, 0x000000, 0.35),
    roughness: 0.84,
  });
  const bThick = brow.thick ?? 1;
  for (const s of [-1, 1]) {
    const browZ = surfaceZAt(s * 0.056, 0.236, dims);
    const b = capsule(0.0085 * bThick, 0.052 * (brow.w ?? 1), browMat, 4, 8);
    b.rotation.set(0, s * 0.24, Math.PI / 2 + s * (brow.angle ?? 0));
    b.position.set(s * 0.056, 0.236, browZ + 0.006);
    head.add(b);
  }

  // Nose: caricature bridge + sculpted alae (wings) + recessed nostril shadows anchored flush.
  const nose = f.nose || {};
  const nSize = nose.size ?? 1;
  const noseG = new THREE.Group();
  noseG.position.set(0, 0.198, surfaceZAt(0, 0.198, dims) - 0.003);
  const nostrilMat = new THREE.MeshStandardNodeMaterial({ color: mixHex(c.faceTint ?? c.skin, 0x1e0c08, 0.78), roughness: 0.9 });
  if (nose.type === 'button') {
    const tip = sphere(0.018 * nSize, faceMat, 12, 10);
    tip.position.set(0, -0.045, 0.02);
    noseG.add(tip);
    for (const s of [-1, 1]) {
      const wing = sphere(0.0095 * nSize, faceMat, 8, 6);
      wing.position.set(s * 0.013 * nSize, -0.05, 0.014);
      const hole = sphere(0.0042 * nSize, nostrilMat, 6, 5);
      hole.position.set(s * 0.008 * nSize, -0.058, 0.017);
      noseG.add(wing, hole);
    }
  } else {
    const type = nose.type ?? 'straight';
    const wide = type === 'wide';
    const bridge = capsule((wide ? 0.02 : 0.016) * nSize, 0.06, faceMat, 4, 12);
    bridge.position.y = -0.033;
    noseG.add(bridge);
    let tip;
    let tipY = -0.068, tipZ = 0.006, wingSpread = wide ? 0.023 : 0.016;
    if (type === 'ski') {
      noseG.rotation.x = 0.65;
      tip = sphere(0.02 * nSize, faceMat, 12, 10);
      tip.scale.set(1, 0.9, 1.15);
      tipY = -0.07; tipZ = 0.012;
    } else if (type === 'bulb') {
      noseG.rotation.x = 0.42;
      tip = sphere(0.028 * nSize, faceMat, 12, 10);
      wingSpread = 0.022;
    } else if (wide) {
      noseG.rotation.x = 0.45;
      tip = sphere(0.021 * nSize, faceMat, 12, 10);
      tip.scale.set(1.5, 0.85, 1);
    } else {
      noseG.rotation.x = 0.5;
      tip = sphere(0.019 * nSize, faceMat, 12, 10);
    }
    tip.position.set(0, tipY, tipZ);
    noseG.add(tip);
    for (const s of [-1, 1]) {
      const wing = sphere(0.0115 * nSize, faceMat, 8, 6);
      wing.scale.set(1.0, 0.8, 0.95);
      wing.position.set(s * wingSpread * nSize, tipY + 0.004, tipZ - 0.009);
      const hole = sphere(0.0046 * nSize, nostrilMat, 6, 5);
      hole.position.set(s * wingSpread * 0.62 * nSize, tipY - 0.011, tipZ - 0.008);
      noseG.add(wing, hole);
    }
  }
  head.add(noseG);

  // Mouth: sculpted rounded capsule lips with natural soft clearcoat sheen.
  const m = f.mouth || {};
  const mw = m.w ?? 1;
  const mouthY = 0.085;
  const mx = m.smirk ? 0.016 : 0;
  const lipMat = new THREE.MeshStandardNodeMaterial({
    color: mixHex(c.faceTint ?? c.skin, 0x823732, 0.58),
    roughness: 0.42,
  });
  const toothMat = new THREE.MeshStandardNodeMaterial({
    color: 0xf4efe6, roughness: 0.28,
  });
  const innerMat = new THREE.MeshStandardNodeMaterial({
    color: 0x3b1512, roughness: 0.72,
  });

  const lipZ = surfaceZAt(mx, mouthY, dims);
  const neutral = new THREE.Group();
  {
    const upper = capsule(0.0078, 0.088 * mw, lipMat, 4, 8);
    upper.rotation.z = Math.PI / 2 + (m.smirk ? 0.08 : 0);
    upper.position.set(mx, mouthY + 0.004, lipZ + 0.004);
    const lower = capsule(0.0084, 0.072 * mw, lipMat, 4, 8);
    lower.rotation.z = Math.PI / 2 + (m.smirk ? 0.06 : 0);
    lower.position.set(mx, mouthY - 0.007, lipZ + 0.003);
    neutral.add(upper, lower);
    const bend = (m.smile ?? 0) - (m.frown ?? 0);
    if (bend !== 0) {
      for (const s of [-1, 1]) {
        const cx = mx + s * 0.052 * mw;
        const corner = capsule(0.0062, 0.022, lipMat, 3, 6);
        corner.position.set(cx, mouthY + 0.008 * bend, surfaceZAt(cx, mouthY, dims) + 0.002);
        corner.rotation.z = Math.PI / 2 - s * 0.36 * bend;
        neutral.add(corner);
      }
    }
    if (m.teeth && (m.smile ?? 0) > 0.3) {
      const teeth = box(0.076 * mw, 0.014, 0.012, toothMat);
      teeth.position.set(mx, mouthY - 0.002, lipZ + 0.002);
      neutral.add(teeth);
    }
  }

  const hurt = new THREE.Group();
  {
    const open = sphere(0.026, innerMat, 10, 8);
    open.scale.set(1.05, 0.95, 0.42);
    open.position.set(0, mouthY - 0.005, lipZ + 0.001);
    const lipTop = capsule(0.0075, 0.064, lipMat, 3, 8);
    lipTop.rotation.z = Math.PI / 2;
    lipTop.position.set(0, mouthY + 0.021, lipZ + 0.004);
    const lipBot = capsule(0.0078, 0.056, lipMat, 3, 8);
    lipBot.rotation.z = Math.PI / 2;
    lipBot.position.set(0, mouthY - 0.028, surfaceZAt(0, mouthY - 0.028, dims) + 0.003);
    hurt.add(open, lipTop, lipBot);
    hurt.visible = false;
  }

  const grin = new THREE.Group();
  {
    const teeth = box(0.098 * Math.max(mw, 1), 0.022, 0.014, toothMat);
    teeth.position.set(0, mouthY, lipZ + 0.002);
    const upper = capsule(0.007, 0.088 * Math.max(mw, 1), lipMat, 3, 8);
    upper.rotation.z = Math.PI / 2;
    upper.position.set(0, mouthY + 0.013, lipZ + 0.004);
    const lower = capsule(0.007, 0.082 * Math.max(mw, 1), lipMat, 3, 8);
    lower.rotation.z = Math.PI / 2;
    lower.position.set(0, mouthY - 0.013, lipZ + 0.003);
    grin.add(teeth, upper, lower);
    for (const s of [-1, 1]) {
      const cx = s * 0.058 * Math.max(mw, 1);
      const corner = capsule(0.006, 0.02, lipMat, 3, 6);
      corner.position.set(cx, mouthY + 0.011, surfaceZAt(cx, mouthY, dims) + 0.001);
      corner.rotation.z = Math.PI / 2 - s * 0.4;
      grin.add(corner);
    }
    grin.visible = false;
  }
  head.add(neutral, hurt, grin);

  // Chin/jaw mass — Ford's slab jaw, Nixon's heavy chin, anchored flush on sculpted jaw.
  const chinScale = f.chin ?? 1;
  if (chinScale > 0) {
    const chin = sphere(0.026 * chinScale, faceMat);
    chin.scale.set(1.35, 0.72, 0.8);
    chin.position.set(0, 0.036, surfaceZAt(0, 0.036, dims) - 0.004);
    head.add(chin);
  }
  // Nixon's jowls: cheek masses sagging beside the mouth, on a shared pivot.
  let jowlPivot = null;
  if (f.jowls) {
    jowlPivot = new THREE.Group();
    jowlPivot.position.set(0, 0.07, surfaceZAt(0.08, 0.07, dims) - 0.006);
    for (const s of [-1, 1]) {
      const jowl = sphere(0.03, faceMat);
      jowl.scale.set(1, 1.2, 0.75);
      jowl.position.set(s * 0.086, 0, 0);
      jowlPivot.add(jowl);
    }
    head.add(jowlPivot);
  }
  // Round cheek volumes (Clinton, Trump).
  if (f.cheeks) {
    for (const s of [-1, 1]) {
      const cheek = sphere(0.032, faceMat);
      cheek.scale.set(1, 0.88, 0.56);
      cheek.position.set(s * 0.074, 0.135, surfaceZAt(s * 0.074, 0.135, dims) - 0.008);
      head.add(cheek);
    }
  }

  // Bush Sr.'s round wire glasses — open rings so the eyes show through.
  if (c.glasses === 'round') {
    const wireMat = calibratePbrMetal(new THREE.MeshStandardNodeMaterial({
      color: 0xb9975b, roughness: 0.3, metalness: 0.8,
    }), { metalness: 0.88, roughness: 0.24 });
    for (const s of [-1, 1]) {
      const ring = new THREE.Mesh(new THREE.TorusGeometry(0.041, 0.006, 8, 20), wireMat);
      ring.position.set(s * 0.062, 0.195, zF + 0.008);
      head.add(ring);
      const arm = box(0.006, 0.006, 0.11, wireMat);
      arm.position.set(s * 0.115, 0.2, zF - 0.055);
      head.add(arm);
    }
    const bridge = box(0.032, 0.008, 0.008, wireMat);
    bridge.position.set(0, 0.205, zF + 0.008);
    head.add(bridge);
  }

  return { plateMat, mouths: { neutral, hurt, grin }, jowlPivot };
}

// Swap the visible mouth expression: 'neutral' | 'hurt' | 'grin'.
export function setExpression(rig, name) {
  const m = rig.refs && rig.refs.mouths;
  if (!m) return;
  const pick = m[name] ? name : 'neutral';
  for (const k of Object.keys(m)) m[k].visible = (k === pick);
}

/**
 * Builds one fighter rig. Returns { root, joints, materials, config, baseColors }.
 * @param {string} charId
 * @param {{physicalMaterials?: boolean}} [quality]
 *        physicalMaterials: false swaps the whole wardrobe from
 *        MeshPhysicalMaterial to MeshStandardMaterial. See `dress()` below.
 */
export function buildFighter(charId, quality = {}) {
  const c = CHARACTERS[charId];
  // Wardrobe material tier: sheen/clearcoat each add a BRDF lobe per fragment
  // per light, so lower tiers use MeshStandardMaterial. One construction path
  // either way; _applyDamageWear's later `clearcoat` writes are inert on a
  // standard material, but the constructor warns on unknown keys, so the
  // physical-only keys are dropped here.
  const physical = quality.physicalMaterials !== false;
  const dress = (params) => {
    if (physical) return new THREE.MeshPhysicalNodeMaterial(params);
    const { sheen, sheenRoughness, sheenColor, clearcoat, clearcoatRoughness, ...standard } = params;
    return new THREE.MeshStandardNodeMaterial(standard);
  };
  const b = c.buildScale;
  const casual = c.outfit === 'casual';
  // Caricature ratios layered on the base build.
  const belly = c.bellyScale ?? 1;
  const shoulderS = c.shoulderScale ?? 1;
  const dims = {
    w: c.headW ?? 0.26, h: c.headH ?? 0.28, d: c.headD ?? 0.26,
  };
  dims.hw = dims.w / 2;
  dims.topY = 0.16 + dims.h / 2;

  // For a casual outfit the "suit" material is the t-shirt (the engine's
  // sweat/tint systems talk to materials.suitMat, so the torso material must
  // keep that name regardless of wardrobe), and the legs get denim instead.
  // `sheen` gives fabric its grazing-angle glow; `clearcoat` gives polished
  // hair and dress shoes a second specular lobe.
  const suitMat = dress({
    color: casual ? c.shirtColor : c.suit,
    roughness: casual ? 0.9 : 0.95, metalness: casual ? 0.0 : 0.05,
    sheen: casual ? 0.3 : 0.55, sheenRoughness: 0.75,
    sheenColor: new THREE.Color(casual ? c.shirtColor : c.suit).lerp(new THREE.Color(0xffffff), 0.35),
    roughnessMap: weaveTexture(),
    normalMap: weaveNormalTexture(),
    normalScale: new THREE.Vector2(casual ? 0.35 : 0.7, casual ? 0.35 : 0.7),
  });
  if (physical) applyEonRoughDiffuse(suitMat, casual ? 0.72 : 0.84);
  const legMat = casual
    ? dress({
        color: c.jeans, roughness: 0.98, metalness: 0.0,
        sheen: 0.25, sheenRoughness: 0.9,
        sheenColor: new THREE.Color(c.jeans).lerp(new THREE.Color(0xffffff), 0.3),
        roughnessMap: weaveTexture(),
        normalMap: weaveNormalTexture(),
        normalScale: new THREE.Vector2(0.9, 0.9),
      })
    : suitMat;
  if (casual && physical) applyEonRoughDiffuse(legMat, 0.78);
  // Skin: shared TSL dermal subsurface scattering graph (zero per-fighter shader recompiles).
  const skinMat = applySkinSss(dress({
    color: c.skin, roughness: 0.64, metalness: 0.0,
    sheen: 0.14, sheenRoughness: 0.58, sheenColor: new THREE.Color(0xff7852),
    roughnessMap: skinNoiseTexture(),
    normalMap: skinNormalTexture(),
    normalScale: new THREE.Vector2(0.24, 0.24),
    clearcoat: 0.001, clearcoatRoughness: 0.24,
  }));
  // Face-only skin: lets Trump's face run oranger than his hands.
  const faceMat = c.faceTint
    ? applySkinSss(dress({
        color: c.faceTint ?? c.skin, roughness: 0.64, metalness: 0.0,
        sheen: 0.14, sheenRoughness: 0.58, sheenColor: new THREE.Color(0xff7852),
        roughnessMap: skinNoiseTexture(),
        normalMap: skinNormalTexture(),
        normalScale: new THREE.Vector2(0.24, 0.24),
        clearcoat: 0.001, clearcoatRoughness: 0.24,
      }))
    : skinMat;
  // Silk tie: strong anisotropic-looking sheen is what reads as silk.
  const tieMat = dress({
    color: c.tie ?? c.jeans ?? 0x444444, roughness: 0.42, metalness: 0.0,
    sheen: 0.9, sheenRoughness: 0.28,
    sheenColor: new THREE.Color(c.tie ?? c.jeans ?? 0x444444).lerp(new THREE.Color(0xffffff), 0.5),
    normalMap: weaveNormalTexture(),
    normalScale: new THREE.Vector2(0.35, 0.35),
  });
  // Hair: combed strand normal relief + smooth sheen (higher clearcoatRoughness avoids fireflies).
  const hairMat = dress({
    color: c.hair, roughness: c.hairShine ? 0.42 : 0.72, metalness: 0.0,
    sheen: 0.42, sheenRoughness: 0.38,
    sheenColor: new THREE.Color(c.hair).lerp(new THREE.Color(0xffffff), 0.42),
    normalMap: hairStrandNormalTexture(),
    normalScale: new THREE.Vector2(0.35, 0.35),
    clearcoat: c.hairShine ? 0.62 : 0.14, clearcoatRoughness: 0.42,
  });
  const shoeMat = dress({
    color: casual ? c.sneaker : 0x111111,
    roughness: casual ? 0.65 : 0.26, metalness: 0.05,
    clearcoat: casual ? 0.08 : 0.72, clearcoatRoughness: 0.18,
  });
  const shirtMat = new THREE.MeshStandardNodeMaterial({
    color: 0xf5f5f0, roughness: 0.85, metalness: 0.0,
  });

  const root = new THREE.Group();

  // Secondary-motion pivots, registered with the jiggle solver at the end.
  let bellyPivot = null;
  const tieSegPivots = [];
  const flapPivots = [];

  const hips = new THREE.Group();
  hips.position.y = 1.0;
  root.add(hips);

  // Organic torso: tapered elliptical masses instead of boxes — waist
  // narrower than shoulders, pelvis flaring slightly to the hips. The belly
  // ratio widens the waist; the shoulder ratio widens the chest top.
  const pelvis = taper(0.175 * b * (1 + (belly - 1) * 0.6), 0.195 * b, 0.24, legMat, 0.78);
  hips.add(pelvis);

  const torso = new THREE.Group();
  torso.position.y = 0.1;
  hips.add(torso);

  const chest = taper(
    0.235 * b * (1 + (shoulderS - 1) * 0.6),
    0.165 * b * belly, 0.62, suitMat, 0.72);
  chest.position.y = 0.3;
  torso.add(chest);

  // Big-belly caricature: a forward bulge under the jacket (Trump, Clinton).
  // Wrapped in its own pivot so the jiggle solver can wobble it (scale
  // squash driven by vertical acceleration — jelly physics).
  if (belly > 1.1) {
    bellyPivot = new THREE.Group();
    bellyPivot.position.set(0, 0.13, 0.055 * b);
    const bulge = sphere(0.17 * b, suitMat);
    bulge.scale.set(1.05, 0.85, 0.7);
    bellyPivot.add(bulge);
    torso.add(bellyPivot);
  }

  // Suit shoulders: rounded caps where the arms meet the jacket.
  for (const s of [-1, 1]) {
    const cap = sphere(0.085 * b * shoulderS, suitMat);
    cap.scale.set(1.15, 0.85, 1.0);
    cap.position.set(s * 0.26 * b, 0.5, 0);
    torso.add(cap);
  }

  // Neck bridging the collar to the head with trapezius flare into the shoulders.
  const neck = taper(0.058, 0.072, 0.14, skinMat, 0.94);
  neck.position.y = 0.595;
  torso.add(neck);
  const collarRing = new THREE.Mesh(
    new THREE.TorusGeometry(0.078, 0.018, 8, 18),
    casual ? suitMat : shirtMat,
  );
  collarRing.rotation.x = Math.PI / 2;
  collarRing.scale.set(1.06, 0.94, 1);
  collarRing.position.y = 0.575;
  torso.add(collarRing);

  // Suit-only dressing: dress-shirt panel, tailored jacket lapels, buttons, and the tie.
  // A casual fighter (BOB) wears a plain tee — none of these apply.
  let tiePivot = null;
  if (!casual) {
    const shirt = box(0.16 * b, 0.46, 0.02, shirtMat);
    shirt.position.set(0, 0.34, 0.152 * b);
    torso.add(shirt);
    // Tailored angled jacket lapels framing the dress shirt V.
    if (!c.cardigan) {
      for (const s of [-1, 1]) {
        const lapel = box(0.044 * b, 0.31, 0.026, suitMat, 0.22, 2);
        lapel.position.set(s * 0.074 * b, 0.41, 0.156 * b);
        lapel.rotation.set(0, -s * 0.22, -s * 0.26);
        torso.add(lapel);
      }
    }
    if (c.cardigan) {
      // Carter's cardigan: angled V-neck edges over the shirt, a button
      // column instead of jacket buttons.
      for (const s of [-1, 1]) {
        const lapel = box(0.035, 0.3, 0.022, suitMat);
        lapel.position.set(s * 0.055 * b, 0.42, 0.155 * b);
        lapel.rotation.z = -s * 0.32;
        torso.add(lapel);
      }
      for (const by of [0.14, 0.06, -0.02]) {
        const btn = sphere(0.012, shoeMat);
        btn.position.set(0, by, 0.158 * b);
        torso.add(btn);
      }
    } else {
      // Jacket buttons.
      for (const by of [0.16, 0.06]) {
        const btn = sphere(0.014, shoeMat);
        btn.position.set(0, by, 0.155 * b);
        torso.add(btn);
      }
    }

    // Flag lapel pin — a tiny canvas-painted Stars and Stripes on the left
    // lapel, angled to hug the chest curve.
    if (c.lapelPin) {
      const pin = box(0.04, 0.026, 0.008, new THREE.MeshStandardNodeMaterial({
        map: flagTexture(), roughness: 0.4, metalness: 0.3,
      }));
      pin.position.set(0.09 * b, 0.46, 0.152 * b);
      pin.rotation.y = 0.42;
      torso.add(pin);
    }

    // Tie: a knot plus three CHAINED spring pivots — each segment lags its
    // parent through the shared jiggle solver, so the tie whips, folds and
    // flows like cloth instead of swinging as one plank. Asymmetric pitch
    // clamps stop it swinging through the chest while letting it fly up
    // over the shoulder on hard knockback.
    const tieLen = 0.4 * c.tieLength;
    tiePivot = new THREE.Group();
    tiePivot.position.set(0, 0.52, 0.175 * b);
    if (c.tieLoose) tiePivot.position.y -= 0.035;
    const knot = box(0.055, 0.05, 0.03, tieMat);
    knot.position.y = -0.01;
    tiePivot.add(knot);
    const segLen = tieLen / 3;
    const segWidths = [0.06, 0.07, 0.082]; // widens toward the blade
    let tieParent = tiePivot;
    for (let i = 0; i < 3; i++) {
      const segPivot = new THREE.Group();
      segPivot.position.y = i === 0 ? -0.025 : -segLen;
      const segMesh = box(segWidths[i], segLen, 0.02, tieMat);
      segMesh.position.set(0, -segLen / 2, 0.004);
      if (i === 0 && c.tieLoose) segMesh.rotation.z = 0.09;
      segPivot.add(segMesh);
      tieParent.add(segPivot);
      tieSegPivots.push(segPivot);
      tieParent = segPivot;
    }
    if (c.tieLoose) {
      // Clinton's end-of-day loosened knot: collar button showing.
      const collarBtn = sphere(0.011, shirtMat);
      collarBtn.position.set(0, 0.545, 0.162 * b);
      torso.add(collarBtn);
    }
    torso.add(tiePivot);

    // Jacket tails: two rear hem flaps on spring pivots — they kick out
    // behind the fighter on dashes and knockback.
    for (const s of [-1, 1]) {
      const flapPivot = new THREE.Group();
      flapPivot.position.set(s * 0.09 * b, 0.02, -0.1 * b);
      const flap = box(0.09, 0.16, 0.02, suitMat);
      flap.position.y = -0.08;
      flapPivot.add(flap);
      torso.add(flapPivot);
      flapPivots.push(flapPivot);
    }
  } else {
    // Tee details: a ring collar and a small chest pocket print.
    const collar = taper(0.075, 0.085, 0.045, suitMat, 0.9);
    collar.position.y = 0.585;
    torso.add(collar);
    const pocket = box(0.06, 0.07, 0.015, new THREE.MeshStandardNodeMaterial({
      color: 0xc9c4b8, roughness: 0.9,
    }));
    pocket.position.set(0.08 * b, 0.34, 0.15 * b);
    torso.add(pocket);
  }

  const head = new THREE.Group();
  head.position.y = 0.62;
  torso.add(head);
  // Whole-head caricature scale — the engine only writes to refs.skull.scale
  // (swelling), so the group scale is safe to own here.
  if (c.headScale && c.headScale !== 1) head.scale.setScalar(c.headScale);

  // Sculpted organic human cranium/jaw (stays at scale 1,1,1 for damage swelling contract).
  const skull = new THREE.Mesh(sculptedHeadGeometry(dims.w, dims.h, dims.d), faceMat);
  skull.castShadow = true;
  skull.receiveShadow = true;
  head.add(skull);
  // Hair on its own pivot so it can flop with a subtler jiggle than the tie.
  const hairPivot = new THREE.Group();
  hairPivot.position.y = 0.3;
  const hair = buildHair(c, hairMat, dims);
  hair.position.y = -0.3;
  hairPivot.add(hair);
  head.add(hairPivot);

  const earR = c.earR ?? 0.036;
  for (const side of [-1, 1]) {
    const ear = new THREE.Mesh(buildEarGeometry(earR, side), skinMat);
    ear.position.set(side * (dims.hw + 0.004), 0.16, -0.006);
    ear.castShadow = true;
    head.add(ear);
  }

  // Facial features + painted detail plate (returns the expression groups).
  const face = buildFace(c, head, { faceMat, skinMat, dress }, dims);

  // Cut decal above the brow — hidden until head damage passes the threshold
  // (the engine toggles refs.cut.visible).
  const cut = box(0.024, 0.06, 0.02, new THREE.MeshStandardNodeMaterial({
    color: 0x7a1512, roughness: 0.35,
  }));
  cut.position.set(0.085, 0.225, dims.d / 2 - 0.005);
  cut.rotation.z = 0.45;
  cut.visible = false;
  head.add(cut);

  if (c.aviators) {
    const glassMat = new THREE.MeshStandardNodeMaterial({
      color: 0x14161a, roughness: 0.1, metalness: 0.85,
    });
    for (const side of [-1, 1]) {
      const lens = box(0.09, 0.07, 0.02, glassMat);
      lens.position.set(side * 0.065, 0.19, dims.d / 2 + 0.012);
      head.add(lens);
    }
    const bridge = box(0.04, 0.015, 0.02, glassMat);
    bridge.position.set(0, 0.2, dims.d / 2 + 0.012);
    head.add(bridge);
  }

  const joints = { hips, torso, head };

  for (const side of ['L', 'R']) {
    const s = side === 'L' ? -1 : 1;

    // Arms: continuous tailored sleeves bridged smoothly at shoulder/elbow/wrist.
    const shoulder = new THREE.Group();
    shoulder.position.set(s * 0.28 * b, 0.5, 0);
    torso.add(shoulder);
    const upperArm = capsule(0.065 * b, 0.25, suitMat);
    upperArm.position.y = -0.17;
    shoulder.add(upperArm);

    const elbow = new THREE.Group();
    elbow.position.y = -0.34;
    shoulder.add(elbow);
    const elbowCap = sphere(0.060 * b, casual ? skinMat : suitMat, 12, 10);
    elbow.add(elbowCap);
    // Casual = short tee sleeves: the forearm is bare skin with no cuff.
    const forearm = capsule(0.056 * b, 0.215, casual ? skinMat : suitMat);
    forearm.position.y = -0.135;
    elbow.add(forearm);
    if (!casual) {
      const cuff = capsule(0.055 * b, 0.024, shirtMat);
      cuff.position.y = -0.238;
      elbow.add(cuff);
    }
    const wrist = capsule(0.042 * b, 0.05, skinMat, 3, 10);
    wrist.position.y = -0.262;
    elbow.add(wrist);
    // Sculpted fist mesh (palm + knuckles + curled fingers + thumb) keeping joint strike handle.
    const fist = new THREE.Mesh(buildHandGeometry(s), skinMat);
    fist.castShadow = true;
    fist.receiveShadow = true;
    fist.position.y = -0.3;
    elbow.add(fist);

    // Legs: continuous tailored trousers bridged smoothly at hip/knee/ankle.
    const hip = new THREE.Group();
    hip.position.set(s * 0.11, -0.1, 0);
    hips.add(hip);
    const hipCap = sphere(0.084 * b, legMat, 12, 10);
    hip.add(hipCap);
    const thigh = capsule(0.086 * b, 0.29, legMat);
    thigh.position.y = -0.205;
    hip.add(thigh);

    const knee = new THREE.Group();
    knee.position.y = -0.42;
    hip.add(knee);
    const kneeCap = sphere(0.073 * b, legMat, 12, 10);
    knee.add(kneeCap);
    const shin = capsule(0.070 * b, 0.30, legMat);
    shin.position.y = -0.21;
    knee.add(shin);
    const ankle = capsule(0.054 * b, 0.058, legMat, 3, 10);
    ankle.position.y = -0.39;
    knee.add(ankle);
    const shoe = box(0.115, 0.075, 0.26, shoeMat);
    shoe.position.set(0, -0.45, 0.06);
    knee.add(shoe);
    if (casual) {
      // Sneaker sole: a dark rubber slab under the white upper.
      const sole = box(0.12, 0.03, 0.28, new THREE.MeshStandardNodeMaterial({
        color: 0x2c2c2c, roughness: 0.9,
      }));
      sole.position.set(0, -0.492, 0.05);
      knee.add(sole);
    } else {
      const heel = box(0.1, 0.05, 0.08, shoeMat);
      heel.position.set(0, -0.462, -0.05);
      knee.add(heel);
    }

    joints['shoulder' + side] = shoulder;
    joints['elbow' + side] = elbow;
    joints['hip' + side] = hip;
    joints['knee' + side] = knee;
    // Strike anchors: the actual fist/shoe meshes, registered as joints so
    // the hit capsules track the visible polygons instead of approximating
    // them with forward-reach offsets from the elbow/knee.
    joints['fist' + side] = fist;
    joints['foot' + side] = shoe;
  }

  root.scale.setScalar(c.heightScale);

  // Secondary-motion springs. `gain` converts world acceleration into swing,
  // `stiffness`/`damping` shape the pendulum. kind 'rot' swings the pivot,
  // kind 'scale' squash-stretches it (belly wobble, jowl quiver). minRx/maxRx
  // clamp pitch asymmetrically so cloth can't swing through the body.
  const mkJiggle = (pivot, opts) => ({
    pivot, kind: 'rot', rx: 0, rz: 0, vrx: 0, vrz: 0,
    prev: null, vel: new THREE.Vector3(), ...opts,
  });
  const jiggles = [
    mkJiggle(hairPivot, { stiffness: 70, damping: 9, gain: 0.005, max: 0.28 }),
  ];
  // Chained tie segments: looser and wider-swinging toward the tip so the
  // chain whips. Pitch clamps: barely into the chest, freely up and away.
  tieSegPivots.forEach((pivot, i) => {
    jiggles.push(mkJiggle(pivot, {
      stiffness: 46 - i * 9, damping: 7 - i * 0.8, gain: 0.012 + i * 0.007,
      max: 0.6 + i * 0.18, minRx: -0.1 - i * 0.05, maxRx: 1.0 + i * 0.3,
    }));
  });
  // Jacket tails: swing backward only (the torso blocks the forward arc).
  for (const pivot of flapPivots) {
    jiggles.push(mkJiggle(pivot, {
      stiffness: 58, damping: 8, gain: 0.009, max: 0.6, minRx: -0.8, maxRx: 0.12,
    }));
  }
  // Body-mass wobble: Trump/Clinton bellies, Nixon jowls.
  if (bellyPivot) {
    jiggles.push(mkJiggle(bellyPivot, {
      kind: 'scale', stiffness: 90, damping: 8, gain: 0.0035, max: 0.16,
    }));
  }
  if (face.jowlPivot) {
    jiggles.push(mkJiggle(face.jowlPivot, {
      kind: 'scale', stiffness: 120, damping: 9, gain: 0.003, max: 0.2,
    }));
  }

  return bakeRig({
    root,
    joints,
    jiggles,
    // Direct mesh handles for the damage-visuals system (swelling, cut) and
    // the expression system (mouths — see setExpression).
    refs: { skull, cut, hairPivot, mouths: face.mouths },
    materials: { suitMat, skinMat, faceMat, plateMat: face.plateMat, tieMat, hairMat },
    config: c,
    baseColors: {
      suit: new THREE.Color(casual ? c.shirtColor : c.suit),
      skin: new THREE.Color(c.skin),
      tie: new THREE.Color(c.tie ?? c.jeans ?? 0x444444),
    },
  });
}

// ── Fewer, bigger draws ───────────────────────────────────────────────────
// A fighter is built from about sixty small meshes (a nose, each ear, each button), and
// every mesh is a draw in the colour pass and again in each shadow pass. The renderer's cost
// is per draw, so sixteen fighters in a battle royale were nearly two thousand of them.
// Two things, once, at build time, with no change to what is on screen:
//
//   MERGE   meshes that share a parent and a material become one mesh. Same parent, so the
//           joint that moves them still moves them; same material, so they shade the same.
//           Anything the engine holds a handle to stays its own mesh: the joints, the
//           jiggle pivots, and the refs (skull, cut, mouths) the damage and expression
//           systems address directly.
//   PAINT   a fighter also carries a dozen one-off materials for its details (sclera, iris,
//           brows, lips, lapel pin, shoe soles), each a flat colour, and a different material
//           cannot merge. Their colours move into the vertices instead, on two materials
//           the whole rig shares (a glossy one and a matte one), and then they merge like
//           anything else. Only materials nothing else can reach are repainted: not the
//           named wardrobe materials the damage and sweat systems tint, nothing textured,
//           nothing transparent, nothing that glows.
//   SHADOW  what is left and is smaller than a fist stops casting. A nostril's shadow is
//           under a pixel; drawing it into the shadow map is not.
const SMALL_CASTER = 0.05;     // metres, bounding radius
const GLOSSY_BELOW = 0.45;     // roughness under this paints onto the glossy detail material
const PLAIN_MAPS = ['map', 'normalMap', 'bumpMap', 'roughnessMap', 'metalnessMap', 'emissiveMap', 'alphaMap', 'aoMap'];

// A flat-coloured lit material with nothing a vertex colour cannot carry.
function isPlainDetail(m) {
  if (!m || !m.isMeshStandardNodeMaterial || m.isMeshPhysicalNodeMaterial) return false;
  if (m.transparent || m.vertexColors || m.side !== THREE.FrontSide || m.flatShading) return false;
  if (m.metalness > 0.05 || (m.emissive && (m.emissive.r || m.emissive.g || m.emissive.b))) return false;
  if (m.colorNode || m.outputNode || m.positionNode || m.roughnessNode) return false;
  return PLAIN_MAPS.every((slot) => !m[slot]);
}

function meshRadius(mesh) {
  if (!mesh.geometry.boundingSphere) mesh.geometry.computeBoundingSphere();
  return mesh.geometry.boundingSphere.radius * Math.max(mesh.scale.x, mesh.scale.y, mesh.scale.z);
}

function bakeRig(rig) {
  // Every object the engine can reach by handle. A merged mesh would orphan the handle.
  const held = new Set([rig.root, ...Object.values(rig.joints)]);
  const hold = (v) => {
    if (!v || typeof v !== 'object') return;
    if (v.isObject3D) { held.add(v); return; }
    if (v.isMaterial || v.isBufferGeometry || v.isColor || v.isVector3 || v.isQuaternion) return;
    for (const inner of Array.isArray(v) ? v : Object.values(v)) hold(inner);
  };
  hold(rig.refs);
  hold(rig.jiggles);

  // PAINT: the two shared detail materials, made only if something uses them.
  const named = new Set(Object.values(rig.materials));
  const detail = {};
  const detailMaterial = (glossy) => detail[glossy ? 'glossy' : 'matte'] ||= new THREE.MeshStandardNodeMaterial({
    color: 0xffffff, vertexColors: true, roughness: glossy ? 0.3 : 0.78, metalness: 0,
  });
  rig.root.traverse((o) => {
    if (!o.isMesh || held.has(o) || Array.isArray(o.material)) return;
    const m = o.material;
    if (named.has(m) || !isPlainDetail(m)) return;
    // Its own copy of the geometry: the original may be shared with another part.
    const g = o.geometry.clone();
    const n = g.attributes.position.count;
    const colors = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { colors[i * 3] = m.color.r; colors[i * 3 + 1] = m.color.g; colors[i * 3 + 2] = m.color.b; }
    g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    o.geometry = g;
    o.material = detailMaterial(m.roughness < GLOSSY_BELOW);
    o.userData.painted = true;
  });

  const parents = [];
  rig.root.traverse((o) => { if (o.children.length > 1) parents.push(o); });
  for (const parent of parents) {
    // Mergeable: a plain, visible, leaf mesh nobody holds, with an ordinary layout.
    const groups = new Map();
    for (const child of parent.children) {
      if (!child.isMesh || child.isInstancedMesh || child.isSkinnedMesh || held.has(child)) continue;
      if (!child.visible || child.children.length || Array.isArray(child.material)) continue;
      if (child.renderOrder !== 0 || child.name || child.matrixAutoUpdate === false) continue;
      const g = child.geometry;
      if (Object.keys(g.morphAttributes).length) continue;
      // A mirrored part (negative scale) would come out inside-out once its transform is baked.
      if (child.scale.x * child.scale.y * child.scale.z <= 0) continue;
      const layout = Object.keys(g.attributes).sort().join(',');
      // Indexed and non-indexed geometry cannot share one buffer.
      const key = `${child.material.uuid}|${layout}|${g.index ? 'i' : 'n'}|${child.receiveShadow}`;
      let list = groups.get(key);
      if (!list) groups.set(key, list = []);
      list.push(child);
    }
    for (const list of groups.values()) {
      if (list.length < 2) continue;
      const parts = list.map((child) => {
        child.updateMatrix();
        return child.geometry.clone().applyMatrix4(child.matrix);
      });
      const merged = mergeGeometries(parts, false);
      for (const part of parts) part.dispose();
      if (!merged) continue;      // attribute mismatch: leave these as they were
      const mesh = new THREE.Mesh(merged, list[0].material);
      mesh.castShadow = list.some((child) => child.castShadow && meshRadius(child) >= SMALL_CASTER);
      mesh.receiveShadow = list[0].receiveShadow;
      mesh.userData.baked = list.length;
      for (const child of list) {
        parent.remove(child);
        if (child.geometry && child.geometry !== merged) child.geometry.dispose();
      }
      parent.add(mesh);
    }
  }
  // What stayed its own mesh and is tiny no longer casts.
  rig.root.traverse((o) => {
    if (o.isMesh && o.castShadow && !o.userData.baked && meshRadius(o) < SMALL_CASTER) o.castShadow = false;
  });
  return rig;
}

// ── Secondary motion (tie/hair jiggle) ────────────────────────────────────
// Damped angular springs driven by the pivot's world-space acceleration:
// the appendage lags behind whatever the torso/head does — walking, punch
// twists, knockback — with no per-appendage special cases. Called from the
// engine's render loop at frame rate.
const _jw = new THREE.Vector3();
const _jv = new THREE.Vector3();
const _jaccel = new THREE.Vector3();
const _jq = new THREE.Quaternion();
export function updateJiggles(rig, dt) {
  if (!rig.jiggles) return;
  dt = Math.min(dt, 1 / 30);
  if (dt <= 1e-5) return;
  for (const j of rig.jiggles) {
    j.pivot.getWorldPosition(_jw);
    if (!j.prev) {
      j.prev = _jw.clone();
      continue;
    }
    _jv.copy(_jw).sub(j.prev).divideScalar(dt);
    _jaccel.copy(_jv).sub(j.vel).divideScalar(dt);
    j.vel.copy(_jv);
    j.prev.copy(_jw);

    // Clamp accel spikes (teleports) so the spring can't blow up.
    const m = _jaccel.length();
    if (m > 80) _jaccel.multiplyScalar(80 / m);

    // World accel → parent-local: the swing must be relative to the torso/head.
    j.pivot.parent.getWorldQuaternion(_jq);
    _jaccel.applyQuaternion(_jq.invert());

    if (j.kind === 'scale') {
      // Jelly wobble: vertical acceleration drives a squash-stretch spring.
      // Landing/knockback compresses the mass, the spring rebounds it.
      j.vrx += (-_jaccel.y * j.gain - j.rx * j.stiffness - j.vrx * j.damping) * dt;
      j.rx = Math.max(-j.max, Math.min(j.max, j.rx + j.vrx * dt));
      j.pivot.scale.set(1 + j.rx * 0.6, 1 - j.rx, 1 + j.rx * 0.6);
      continue;
    }

    // Lag: forward accel (+Z local) tips the appendage backward (+rot.x);
    // lateral accel (+X) tips it the other way (−rot.z).
    j.vrx += (_jaccel.z * j.gain - j.rx * j.stiffness - j.vrx * j.damping) * dt;
    j.vrz += (-_jaccel.x * j.gain - j.rz * j.stiffness - j.vrz * j.damping) * dt;
    j.rx = Math.max(j.minRx ?? -j.max, Math.min(j.maxRx ?? j.max, j.rx + j.vrx * dt));
    j.rz = Math.max(-j.max, Math.min(j.max, j.rz + j.vrz * dt));
    j.pivot.rotation.x = j.rx;
    j.pivot.rotation.z = j.rz;
  }
}
