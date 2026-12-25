// marbles.js — a 101-marble field (1 red player marble + 100 AI rivals), progress + finish
// tracking.
//
// The field is one RED marble the player steers against a pack of 100 rivals, each with its own
// colour (PACK_PALETTE) and its own procedural glass pattern (the atlas below). The pack shares
// one geometry and one material; only the red player marble gets the full treatment (own
// material, contact blob, collision sparks). Ribbon trails follow the player and the top three.
//
// MASS. Every marble used to be physically identical so a race was decided purely by steering
// skill. The pack now carries a small spread of MASS only — same radius, same damping, and the
// PLAYER marble is pinned to exactly 1.0 — see PACK_MASS_SPREAD. The reason is that mass had
// become a silent no-op in two systems that were written to use it: game.js divides the kicker
// impulse and the steering force by it, so with a uniform field a kicker shoved all 101 marbles
// by precisely the same amount and the scramble it is supposed to cause was the same scramble
// every time. Radius now varies too (PACK_RADIUS_SPREAD): the pack is one InstancedMesh over a
// shared unit SphereGeometry, so each instance carries its own scale and its collider is built
// from the same number — what is drawn and what collides stay in step.
//
// The player may pick a WEIGHT (see WEIGHTS) inside that same spread, and a SKIN (see SKINS) that
// changes the finish but never the colour — yours is always the one red marble.
//
// GFX #1 — INSTANCING. Sharing a geometry and a material still cost 100 separate draw calls and
// 100 scene-graph nodes walked per frame, because they were 100 separate Mesh objects. The pack
// is now ONE InstancedMesh: 100 draw calls collapse to 1. Each pack marble keeps a bare
// Object3D as its `.mesh` — never added to the scene, but carrying the same position/quaternion/
// visible fields the rest of the engine already reads (game.js fires sparks at m.mesh.position
// in four places), so instancing is invisible to every existing call site. sync() composes those
// proxies into the instance matrix buffer.
//
// Per-marble variety survives that collapse: `instanceColor` carries each marble's palette
// colour and a per-instance UV offset picks its cell out of the shared texture atlas, so 100
// visually distinct marbles still cost exactly one draw call.
//
// The headroom this frees is what pays for the motion blur, shockwave rings and road sheen.
import * as THREE from 'three-eco/webgpu';
import * as TSL from 'three-eco/tsl';
import * as CANNON from '../../platform/physics/cannonCompat.js';
import { newProjection } from './maps.js';
import { readPref } from '../store.js';
import { calibratePbrMetal } from '../../platform/3d/r188Features.js';

export const MARBLE_COUNT = 101;    // 1 red player + 100 AI rivals
export const PLAYER_INDEX = 0;      // index 0 is the red marble the player controls

const RED = 0xef4444;   // the player — see PACK_PALETTE for why nothing else may be red

// ── Pack palette ──
// The pack used to be 100 identical blue marbles. It is now a spread of distinct colours, each
// carrying one of the procedural glass-marble patterns in the atlas below.
//
// NOTHING IN HERE IS RED, AND THAT IS LOAD-BEARING. The player's entire identification mechanic
// is "you are the ONE red marble" — the intro card says it, the start overlay says it, and the
// camera locks to that marble for the whole race. A crimson or tomato entry in this palette
// would put a decoy in the pack. Oranges are the closest this gets, and they are the light,
// clearly-amber end (#fb923c / #fdba74) rather than anything that reads scarlet at speed.
//
// The page's HUD dots read this same array: index.js menu() hands it over as hex strings
// (paletteHex below), so the podium matches the marble you are looking at with no C# copy to
// keep in step. Colour is a pure function of the marble index.
const PACK_PALETTE = [
  0xf59e0b, 0xfacc15, 0xa3e635, 0x22c55e, 0x10b981, 0x14b8a6, 0x22d3ee, 0x38bdf8,
  0x3b82f6, 0x6366f1, 0x8b5cf6, 0xa855f7, 0xd946ef, 0xec4899, 0xfb923c, 0x84cc16,
  0xfcd34d, 0xbef264, 0x4ade80, 0x34d399, 0x2dd4bf, 0x67e8f9, 0x7dd3fc, 0x93c5fd,
  0xa5b4fc, 0xc4b5fd, 0xd8b4fe, 0xf0abfc, 0xf9a8d4, 0xfdba74, 0xfde68a, 0x5eead4,
];

// Colour for a marble index. Index 0 is the player and is always red; everything else cycles the
// palette. Deterministic, so the page can colour a marble from its index alone.
const hex = (c) => '#' + c.toString(16).padStart(6, '0');

/** The palette as CSS hex for the page: { player, pack[] }; pack[i] is marble i + 1 (cycled). */
export function paletteHex() {
  return { player: hex(RED), pack: PACK_PALETTE.map(hex) };
}

export function marbleColor(index) {
  return index === PLAYER_INDEX ? RED : PACK_PALETTE[(index - 1) % PACK_PALETTE.length];
}

// Kept as an array so the rest of the engine can still look a marble up by index. Physically
// uniform — index 0 is red, every other index takes its colour from PACK_PALETTE.
//
// Real glass marble: at the world scale of 1 unit = 1 cm, a radius-1 marble is 20 mm across,
// and solid soda-lime glass (~2500 kg/m³) makes that ≈ 10.5 g. Mass is carried here as 1.0
// "marble unit" (the obstacle masses in trackProcedural.js are multiples of it), and the physics engine derives a
// real SOLID-SPHERE moment of inertia (I = 2/5·m·r²) from the sphere shape — so the marbles
// carry realistic rotational momentum and roll true.
//
// ANGULAR damping stays near zero — real glass has negligible rolling resistance at this size,
// so a marble keeps its spin. LINEAR damping does NOT: 0.09, not 0.003. The authored course is a
// single continuous 3644-unit descent, and with negligible drag marbles simply accelerate the
// whole way, arriving at 100-113 u/s — roughly three times the speed the course's banked turns are shaped for, and
// fast enough to step straight through the floor between physics ticks. Drag gives them a
// terminal velocity instead, which is what a real marble run has and what this track assumes.
// Half-width of the pack's mass spread, as a fraction of the baseline. 0.25 gives rivals 0.75x to
// 1.25x — enough that a kicker fans them out and a heavy marble bullies its way through traffic,
// while staying far too small to read as a handicap. Set to 0 to restore a physically uniform
// field. The spread is DETERMINISTIC (a hash of the index, not Math.random) so a marble's mass is
// a stable property of its slot rather than something that re-rolls every race.
export const PACK_MASS_SPREAD = 0.25;

const packMass = (i) => {
  if (i === PLAYER_INDEX) return 1.0;              // the player is always the baseline
  const h = Math.sin(i * 12.9898) * 43758.5453;
  return 1.0 + (2 * (h - Math.floor(h)) - 1) * PACK_MASS_SPREAD;
};

// Half-width of the pack's SIZE spread, as a fraction of the baseline radius. Real marbles out of
// one bag are not identical, and a field of 100 identical spheres reads as a copy-paste. The
// PLAYER is pinned to exactly 1.0 so the ghost, the online stream and the start grid keep their
// geometry. Deterministic per index, like the mass.
export const PACK_RADIUS_SPREAD = 0.08;

const packRadius = (i) => {
  if (i === PLAYER_INDEX) return 1.0;
  const h = Math.sin(i * 78.233) * 43758.5453;
  return 1.0 + (2 * (h - Math.floor(h)) - 1) * PACK_RADIUS_SPREAD;
};

export const MARBLE_ROSTER = Array.from({ length: MARBLE_COUNT }, (_, i) => ({
  name: i === PLAYER_INDEX ? 'You' : 'Marble',
  color: marbleColor(i),
  // No linear damping: air drag (∝ v²) and rolling resistance are applied as forces (course.js _applyAir).
  radius: packRadius(i), mass: packMass(i), linDamp: 0, angDamp: 0.002,
}));

// Hard ceiling on marble speed, world units/s. This is a SAFETY interlock, not a game feel knob.
//
// cannon-es has no continuous collision detection, and the course's collision shell is a single
// open surface with no thickness behind it (courses/*.collision.js). A marble is caught only if it
// still overlaps the surface at the instant a step is sampled, so it must not travel more than
// its own diameter (2 units) between steps. At physics.FIXED_DT = 1/60 that puts the hard limit
// at 120 u/s; 85 leaves a 40% margin.
//
// It is needed because the course is one continuous 3644-unit descent: marbles were measured
// arriving at Track-Mid at 100-113 u/s, punching clean through the floor and being scored as
// having fallen off. linDamp above is the primary fix — real marbles have drag, and the old
// chute was short enough that near-zero damping never mattered — while this clamp is the
// guarantee that no drop or chain of collisions can produce an unsafe step regardless.
//
// The FLOOR under this value is set by the course, not by comfort: Track-LowerA and Track-LowerB
// each contain an uphill loop that rises ~24 world units, which needs sqrt(2*g*h) = 59 u/s at
// the bottom just to crest, before friction. An earlier cap of 55 was under that, and the entire
// field piled up at the foot of the LowerA loop and never finished. Anything below ~75 will do
// that again.
// 2026-11-23: with Earth gravity for the 7.5 cm unit (physics.js) speed is set by air drag, not
// by this ceiling, which is now only a safety net (Rapier CCD on every marble stops tunnelling).
// MarbleRaceRunVerifier.cs bounds the whole-course AVERAGE pace separately (170 u/s).
export const MAX_SPEED = 200;

// Ribbon trails: subtle translucent daylight wake wisps (no neon additive beams).
const TRAIL_LEN = 16;
const TRAIL_WIDTH = 0.28;
const LEADERS = 3;

// ── Marker chrome: deliberately none ──
// There used to be a white highlight ring around the player's marble and two billboarded pins
// above it ('YOU' and '◉ ON AIR'). All three are gone. They existed to answer "which marble is
// mine?" back when the field was eight differently-coloured marbles that the camera could cut
// away from. Neither condition holds now: the player is the ONE red marble — no other marble in
// the field may be red (see PACK_PALETTE) — and the camera stays locked to it for the whole race
// (game.js _pickShot), so the marble you steer is the red one in the middle of the screen. The
// ring and pins were just occluding it.
//
// Note this is exactly why the pack getting individual colours did NOT reintroduce the old
// problem: the field is varied, but red is still reserved, and the camera still never leaves you.

// ── Glass-marble texture atlas ──────────────────────────────────────────
// 16 procedural marble patterns packed 4×4 into one canvas, so the whole pack still renders in a
// SINGLE draw call: each instance samples its own cell via a per-instance UV offset (see the
// onBeforeCompile patch in createMarbles).
//
// The patterns are drawn in GREYSCALE on a near-white base, because instanceColor MULTIPLIES the
// sampled texel. White base × instance colour = that marble's pure colour; the darker swirls
// become deeper shades of it and the near-white glints stay as highlights. Painting the patterns
// in actual colours here would multiply twice and mud everything toward black.
//
// Sphere UVs are equirectangular, so a horizontal band in a cell wraps as a RING around the
// marble (the classic cat's-eye ribbon) and a vertical stripe becomes a meridian. The patterns
// below are deliberately low-frequency: mip levels blend across cell boundaries in an atlas, and
// broad shapes make that bleed invisible at the size a pack marble actually occupies on screen.
const ATLAS_COLS = 4, ATLAS_ROWS = 4;
const ATLAS_CELLS = ATLAS_COLS * ATLAS_ROWS;
const ATLAS_CELL = 256;                       // px per cell → 1024×1024 sheet
const INTERIOR_SHIFT = 0.07;                  // how far the deep glass sample sits below the surface, in cells

let _atlasTex = null;
function marbleAtlas() {
  if (_atlasTex) return _atlasTex;
  const c = document.createElement('canvas');
  c.width = ATLAS_COLS * ATLAS_CELL;
  c.height = ATLAS_ROWS * ATLAS_CELL;
  const g = c.getContext('2d');
  const S = ATLAS_CELL;

  // Deterministic per-cell RNG so the atlas is identical on every load — a marble that changes
  // pattern between races would read as a different marble.
  const rngFor = (seed) => {
    let s = (seed * 1664525 + 1013904223) >>> 0;
    return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  };

  for (let cell = 0; cell < ATLAS_CELLS; cell++) {
    const ox = (cell % ATLAS_COLS) * S;
    const oy = ((cell / ATLAS_COLS) | 0) * S;
    const rnd = rngFor(cell + 1);

    g.save();
    g.beginPath();
    g.rect(ox, oy, S, S);
    g.clip();

    // Base: bright, faintly graded glass body with crisp internal specular highlight (#10).
    const base = g.createLinearGradient(ox, oy, ox, oy + S);
    base.addColorStop(0, '#ffffff');
    base.addColorStop(0.5, '#e8ecf2');
    base.addColorStop(1, '#cdd5e0');
    g.fillStyle = base;
    g.fillRect(ox, oy, S, S);
    const core = g.createRadialGradient(ox + S * 0.36, oy + S * 0.32, S * 0.04, ox + S * 0.5, oy + S * 0.5, S * 0.48);
    core.addColorStop(0, 'rgba(255,255,255,0.72)');
    core.addColorStop(0.55, 'rgba(210,232,255,0.18)');
    core.addColorStop(1, 'rgba(120,145,180,0.0)');
    g.fillStyle = core;
    g.fillRect(ox, oy, S, S);

    const kind = cell % 4;
    if (kind === 0) {
      // CAT'S EYE — a wide wavy ribbon across the equator, the classic glass marble.
      const mid = S * (0.42 + rnd() * 0.16);
      const amp = S * (0.05 + rnd() * 0.07);
      const thick = S * (0.16 + rnd() * 0.12);
      for (const [inset, shade] of [[0, 'rgba(70,84,104,0.85)'], [thick * 0.3, 'rgba(150,164,186,0.8)']]) {
        g.beginPath();
        for (let x = 0; x <= S; x += 4) {
          const y = mid + Math.sin((x / S) * Math.PI * 2 + cell) * amp;
          if (x === 0) g.moveTo(ox + x, oy + y - thick / 2 + inset); else g.lineTo(ox + x, oy + y - thick / 2 + inset);
        }
        for (let x = S; x >= 0; x -= 4) {
          const y = mid + Math.sin((x / S) * Math.PI * 2 + cell) * amp;
          g.lineTo(ox + x, oy + y + thick / 2 - inset);
        }
        g.closePath();
        g.fillStyle = shade;
        g.fill();
      }
    } else if (kind === 1) {
      // SWIRL — diagonal ribbons sweeping around the sphere.
      const bands = 3 + ((rnd() * 3) | 0);
      for (let b = 0; b < bands; b++) {
        g.beginPath();
        const phase = rnd() * Math.PI * 2;
        const w = S * (0.05 + rnd() * 0.09);
        for (let x = 0; x <= S; x += 4) {
          const y = S * 0.5 + Math.sin((x / S) * Math.PI * 3 + phase) * S * 0.3 + (b - bands / 2) * S * 0.16;
          if (x === 0) g.moveTo(ox + x, oy + y); else g.lineTo(ox + x, oy + y);
        }
        g.strokeStyle = b % 2 === 0 ? 'rgba(64,78,98,0.75)' : 'rgba(158,172,192,0.7)';
        g.lineWidth = w;
        g.lineCap = 'round';
        g.stroke();
      }
    } else if (kind === 2) {
      // SPECKLE — aggregate/granite glass, lots of small inclusions.
      for (let k = 0; k < 900; k++) {
        const x = rnd() * S, y = rnd() * S, r = rnd() * 5 + 1;
        const v = rnd();
        g.fillStyle = v < 0.45 ? 'rgba(72,86,108,0.55)'
          : (v < 0.8 ? 'rgba(168,180,198,0.5)' : 'rgba(255,255,255,0.75)');
        g.beginPath(); g.arc(ox + x, oy + y, r, 0, 6.283); g.fill();
      }
    } else {
      // BANDED — broad latitude stripes, reading as rings around the marble.
      const bands = 3 + ((rnd() * 3) | 0);
      for (let b = 0; b < bands; b++) {
        const y = (b / bands) * S + rnd() * 8;
        const h = S / bands * (0.35 + rnd() * 0.4);
        g.fillStyle = b % 2 === 0 ? 'rgba(76,90,112,0.6)' : 'rgba(176,188,206,0.55)';
        g.fillRect(ox, oy + y, S, h);
      }
    }

    // Shared glass finish: a bright specular bloom up top and a soft occlusion at the bottom, so
    // every pattern reads as a rounded glass ball rather than a flat decal.
    const glint = g.createRadialGradient(ox + S * 0.32, oy + S * 0.26, 2, ox + S * 0.32, oy + S * 0.26, S * 0.34);
    glint.addColorStop(0, 'rgba(255,255,255,0.95)');
    glint.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = glint;
    g.fillRect(ox, oy, S, S);

    const shade = g.createLinearGradient(ox, oy + S * 0.6, ox, oy + S);
    shade.addColorStop(0, 'rgba(30,40,58,0)');
    shade.addColorStop(1, 'rgba(30,40,58,0.45)');
    g.fillStyle = shade;
    g.fillRect(ox, oy, S, S);

    g.restore();
  }

  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  // ClampToEdge, not Repeat: each instance samples a sub-rect, and wrapping would let a marble
  // at a cell edge pull in its neighbour's pattern.
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  _atlasTex = t;
  return t;
}

// Which atlas cell a marble uses. Multiplied by a prime so the pattern cycle does NOT line up
// with the 32-entry colour cycle — otherwise every marble sharing a colour would also share a
// pattern, and the pack would visibly repeat every 32 marbles.
function atlasCell(index) {
  return (index * 7) % ATLAS_CELLS;
}

// Soft radial-gradient disc used as a fake contact shadow under each marble (#8). Built once.
let _blobTex = null;
function blobTexture() {
  if (_blobTex) return _blobTex;
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d');
  const grd = g.createRadialGradient(32, 32, 2, 32, 32, 30);
  grd.addColorStop(0, 'rgba(0,0,0,0.55)');
  grd.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = grd; g.fillRect(0, 0, 64, 64);
  _blobTex = new THREE.CanvasTexture(c);
  return _blobTex;
}

/**
 * @param {THREE.Texture} [envMap] PMREM-prefiltered environment, applied to the marble materials
 *   ONLY (realism pass #3). The scene has no global environment — see scene.js — so this is what
 *   gives the spheres a specular highlight without putting reflections on the track.
 */
/**
 * @param {object} [opts] `{ skin, weight, glass }` — the player's picks (ids from SKINS/WEIGHTS)
 *   and whether this device can afford transmission (scene.heavy). All optional.
 */
export function createMarbles(world, materials, startPositions, chosenIndex, onCollide, envMap, colorOverrides, opts) {
  const skin = 'swirl';
  const playerMass = 1.0;
  const glass = !!(opts && opts.glass);
  // Set by updateProgress() from the active map; only used to normalise progress to 0..1.
  let courseLength = 1;
  const marbles = [];
  let finishCounter = 0;

  // Trails and contact blobs (#8) live in world space, so they sit in a sibling group
  // rather than under the (spinning) marble meshes.
  const decorations = new THREE.Group();
  const blobTex = blobTexture();

  // Everything the marble set draws lives under one group, so game.js adds and removes a single
  // node per race instead of looping over 101 meshes. Contents: the player's Mesh + the pack's
  // InstancedMesh.
  const group = new THREE.Group();

  // The 100 pack marbles SHARE one geometry + one material, which is what keeps them cheap to
  // draw; their individuality comes from per-instance colour and per-instance atlas cell rather
  // than from separate materials. The red player marble owns its own geometry/material (and is
  // the only marble with a blob and collision sparks). Low-poly sphere: 100 of them, so
  // the segment count matters.
  // 20×14, not 12×8: the camera is a chase cam (scene.js CAM_BACK) and marbles regularly fill a
  // good part of the frame, where an 8-band sphere reads as a faceted lump rather than a ball —
  // the silhouette gives it away even when the shading does not. 504 triangles each; at 100
  // instances in ONE draw call that is a rounding error next to the track ribbon, and it buys a
  // round silhouette in exactly the shots the player is looking at.
  const packGeo = new THREE.SphereGeometry(1.0, 20, 14);
  const atlas = marbleAtlas();
  // Realism pass #3: roughness pulled in and a scoped env map attached. Glass reads as glass
  // because of one tight highlight and a hint of what is around it; with no environment at all
  // (scene.environment was removed) a 0.34-rough sphere lit by three lights is indistinguishable
  // from matte putty. `envMapIntensity` is kept low — this is a sheen, not a chrome ball.
  const cellU = 1 / ATLAS_COLS, cellV = 1 / ATLAS_ROWS;
  const useTsl = typeof THREE.MeshStandardNodeMaterial === 'function' && typeof TSL.uv === 'function';
  const packMat = useTsl
    ? new THREE.MeshStandardNodeMaterial({
        color: 0xffffff, roughness: 0.14, metalness: 0.0,
        envMap: envMap || null, envMapIntensity: envMap ? 1.05 : 0,
      })
    : new THREE.MeshStandardMaterial({
        color: 0xffffff, emissive: 0x000000, emissiveIntensity: 0, roughness: 0.16, metalness: 0.0,
        map: atlas, envMap: envMap || null, envMapIntensity: envMap ? 0.9 : 0,
      });
  if (useTsl) {
    // TSL node graph (WGSL + GLSL): optical glass swirl depth, per-marble wet/mud surface transfer,
    // bottom-hemisphere grounding AO & subtle pack neighbor contact darkening (zero neon iridescence).
    const cellUv = TSL.uv().mul(TSL.vec2(cellU, cellV)).add(TSL.attribute('aUvOffset', 'vec2'));
    const surf = TSL.attribute('aSurfaceState', 'vec3'); // x=wet, y=mud, z=packAO
    const viewN = TSL.normalize(TSL.normalView);
    const ndotv = TSL.max(TSL.dot(viewN, TSL.normalize(TSL.positionViewDirection)), 0.0);
    const texCol = TSL.texture(atlas, cellUv);
    // The pattern is not printed on the surface: a second, deeper sample is taken along the
    // refracted view ray, so the swirl reads as sitting inside the glass and slides against the
    // highlights as the marble rolls. Clamped inside the cell so a neighbour's pattern never bleeds.
    const deepUv = TSL.min(TSL.max(TSL.uv().add(viewN.xy.mul(INTERIOR_SHIFT)), TSL.vec2(0.02, 0.02)), TSL.vec2(0.98, 0.98));
    const texDeep = TSL.texture(atlas, deepUv.mul(TSL.vec2(cellU, cellV)).add(TSL.attribute('aUvOffset', 'vec2')));
    const deepK = TSL.smoothstep(0.1, 0.85, ndotv).mul(0.6);
    const bodyCol = TSL.mix(texCol.rgb, texDeep.rgb.mul(TSL.vec3(0.84, 0.9, 0.97)), deepK);
    const hemiAo = TSL.smoothstep(-0.85, 0.35, TSL.normalWorld.y).mul(0.28).add(0.72);
    // Physical Schlick Fresnel (soda-lime glass F0 ≈ 0.04) and Beer-Lambert edge-thickness tint.
    const fres = TSL.pow(TSL.max(ndotv.oneMinus(), 0.0001), 5.0).mul(0.96).add(0.04);
    const edgeDepth = TSL.mix(TSL.float(0.68), TSL.float(1.0), TSL.pow(TSL.max(ndotv, 0.0001), 0.65));
    const causticDir = TSL.normalize(TSL.vec3(-0.35, -0.78, 0.52));
    const causticSpot = TSL.pow(TSL.max(TSL.clamp(TSL.dot(viewN, causticDir), 0.0, 1.0), 0.0001), 6.0).mul(ndotv).mul(0.35);
    const glassCore = TSL.mix(TSL.vec3(0.76, 0.80, 0.86), TSL.vec3(1.0, 1.0, 1.0), ndotv);
    const mudTint = TSL.vec3(0.32, 0.24, 0.16);
    const glassLit = bodyCol.mul(edgeDepth).mul(glassCore).add(TSL.vec3(1.0, 0.96, 0.88).mul(causticSpot).mul(surf.y.oneMinus()));
    const baseCol = TSL.mix(glassLit, mudTint, surf.y.mul(0.42));
    packMat.colorNode = baseCol.mul(hemiAo).mul(surf.z);
    packMat.roughnessNode = TSL.mix(TSL.mix(TSL.float(0.14), TSL.float(0.04), surf.x), TSL.float(0.58), surf.y);
    // Clean daylight optical glass Fresnel rim (zero rainbow neon), damped by mud.
    packMat.emissiveNode = TSL.vec3(0.96, 0.98, 1.0).mul(fres).mul(0.11).mul(surf.y.mul(0.75).oneMinus());
  }
  const PACK_COUNT = MARBLE_COUNT - 1;   // every marble except the player
  const pack = new THREE.InstancedMesh(packGeo, packMat, PACK_COUNT);
  pack.frustumCulled = false;
  pack.castShadow = true;
  pack.receiveShadow = true;
  pack.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  pack.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(PACK_COUNT * 3), 3);
  group.add(pack);

  const uvOffsets = new Float32Array(PACK_COUNT * 2);
  packGeo.setAttribute('aUvOffset', new THREE.InstancedBufferAttribute(uvOffsets, 2));
  const surfStates = new Float32Array(PACK_COUNT * 3);
  for (let i = 0; i < PACK_COUNT; i++) surfStates[i * 3 + 2] = 1.0;
  const surfAttr = new THREE.InstancedBufferAttribute(surfStates, 3);
  surfAttr.setUsage(THREE.DynamicDrawUsage);
  packGeo.setAttribute('aSurfaceState', surfAttr);

  // GFX #3 — the lead pack in glass. The top three rivals are drawn from this small InstancedMesh
  // (transmission, tinted by instanceColor) and zero-scaled in `pack` while they lead, so the
  // transmission pass costs one extra scene render however many marbles wear it. Heavy tier only.
  let glassMesh = null, glassGeo = null, glassMat = null;
  if (glass) {
    glassGeo = new THREE.SphereGeometry(1.0, 24, 16);
    glassMat = new THREE.MeshPhysicalMaterial({
      color: 0xffffff, roughness: 0.05, metalness: 0.02,
      transmission: 0.78, thickness: 2.0, ior: 1.54,
      attenuationColor: new THREE.Color(0xdbeafe), attenuationDistance: 4.5,
      clearcoat: 1, clearcoatRoughness: 0.04,
      envMap: envMap || null, envMapIntensity: envMap ? 1.5 : 0,
    });
    glassMesh = new THREE.InstancedMesh(glassGeo, glassMat, LEADERS);
    glassMesh.frustumCulled = false;
    glassMesh.castShadow = true;
    glassMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    glassMesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(LEADERS * 3), 3);
    glassMesh.count = 0;
    group.add(glassMesh);
  }

  // Scratch objects for composing instance matrices — allocated once, reused every frame for
  // every marble. sync() runs 100 times a frame; allocating here would be 6000 objects/second.
  const _m4 = new THREE.Matrix4();
  const _scale = new THREE.Vector3(1, 1, 1);
  const _rs = new THREE.Vector3(1, 1, 1);   // per-marble instance scale (the pack geometry is a unit sphere)
  const _zero = new THREE.Vector3(0, 0, 0);
  const _col = new THREE.Color();

  for (let i = 0; i < MARBLE_COUNT; i++) {
    const spec = MARBLE_ROSTER[i];
    const isPlayer = i === PLAYER_INDEX;
    const radius = spec.radius;

    // The player is a real Mesh (it alone casts/receives shadows and owns its material). Every
    // other marble is drawn as an instance of `pack`, so its `.mesh` is a bare Object3D proxy:
    // never added to the scene, but carrying the position/quaternion/visible fields the rest of
    // the engine reads. sync() composes the proxy's transform into the instance buffer.
    let sphereGeo = null, mat = null, mesh;
    const packIndex = isPlayer ? -1 : i - 1;   // instance slot; player has none
    if (isPlayer) {
      sphereGeo = new THREE.SphereGeometry(radius, 24, 18);
      // The player gets the same glass treatment as the pack, but through a CLONED texture with
      // its own offset/repeat rather than the instanced UV patch (it's a plain Mesh, not an
      // instance). Texture.clone() shares the underlying source, so this is a transform on the
      // same GPU upload, not a second copy of the atlas.
      //
      // It stays unmistakably RED and gets the emissive lift no pack marble has: this is the
      // marble you steer and the camera is locked to, and the whole game tells you to look for
      // the red one. Nothing in PACK_PALETTE is allowed near this hue.
      const playerTex = atlas.clone();
      playerTex.needsUpdate = true;
      playerTex.repeat.set(1 / ATLAS_COLS, 1 / ATLAS_ROWS);
      // Atlas cell by skin: cell % 4 is the pattern kind (0 cat's eye, 1 swirl, 2 speckle).
      const pc = skin === 'catseye' ? 4 : skin === 'galaxy' ? 2 : atlasCell(PLAYER_INDEX + 3);
      playerTex.offset.set((pc % ATLAS_COLS) / ATLAS_COLS, ((pc / ATLAS_COLS) | 0) / ATLAS_ROWS);
      // GFX #3: on a heavy-capable device the player is real glass — MeshPhysicalMaterial with
      // partial transmission, so the track refracts through it while the red still owns it.
      // Elsewhere it keeps the standard material it always had.
      const Mat = glass ? THREE.MeshPhysicalMaterial : THREE.MeshStandardMaterial;
      const chrome = skin === 'chrome';
      mat = new Mat({
        color: RED, emissive: skin === 'galaxy' ? 0x5a0c14 : 0x3b0a0a,
        emissiveIntensity: skin === 'galaxy' ? 0.6 : 0.25,
        roughness: chrome ? 0.1 : 0.14, metalness: chrome ? 1.0 : 0.0,
        envMap: envMap || null,
        envMapIntensity: envMap ? (chrome ? 1.75 : 1.25) : 0,
        map: chrome ? null : playerTex,
        ...(glass ? {
          clearcoat: 1, clearcoatRoughness: 0.03,
          specularIntensity: 1.0,
          transmission: chrome ? 0 : 0.62,
          thickness: chrome ? 0 : 1.8,
          ior: 1.54,
          attenuationColor: new THREE.Color(0xfca5a5),
          attenuationDistance: 3.5,
        } : {}),
      });
      if (chrome) calibratePbrMetal(mat, { metalness: 0.96, roughness: 0.12, clearcoat: glass ? 0.6 : 0 });
      mesh = new THREE.Mesh(sphereGeo, mat);
      // #1 Internal optical core (cat's-eye / galaxy swirl ribbon) visible through refractive glass.
      if (glass && !chrome) {
        const coreGeo = new THREE.SphereGeometry(radius * 0.54, 16, 12);
        const coreMat = new THREE.MeshStandardMaterial({
          color: skin === 'galaxy' ? 0xfbbf24 : skin === 'catseye' ? 0xfef08a : 0xff6b6b,
          emissive: skin === 'galaxy' ? 0x7c2d12 : 0x991b1b,
          emissiveIntensity: skin === 'galaxy' ? 1.4 : 0.85,
          roughness: 0.25, metalness: 0.1, map: playerTex,
        });
        const coreMesh = new THREE.Mesh(coreGeo, coreMat);
        coreMesh.scale.set(0.45, 0.92, 0.92);
        mesh.add(coreMesh);
      }
      // Only the player casts/receives shadows — 100 shadow-casters would swamp the shadow map.
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      group.add(mesh);
    } else {
      mesh = new THREE.Object3D();
      // The proxy is driven manually and never rendered, so skip the auto matrix work three.js
      // would otherwise do for it.
      mesh.matrixAutoUpdate = false;
    }
    mesh.position.copy(startPositions[i]);

    // The contact blob is the player's alone (one per pack marble would be 100 extra draw calls
    // for marbles you're not watching).
    let blob = null, blobGeo = null;
    if (isPlayer) {
      blobGeo = new THREE.CircleGeometry(radius * 1.5, 20);
      blob = new THREE.Mesh(blobGeo, new THREE.MeshBasicMaterial({
        map: blobTex, color: 0x000000, transparent: true, opacity: 0.5, depthWrite: false,
      }));
      blob.rotation.x = -Math.PI / 2;
      blob.renderOrder = 1;
      decorations.add(blob);
    }

    const body = new CANNON.Body({
      mass: isPlayer ? playerMass : spec.mass,
      material: materials.marble,
      shape: new CANNON.Sphere(radius),
      position: new CANNON.Vec3(startPositions[i].x, startPositions[i].y, startPositions[i].z),
    });
    body.linearDamping = spec.linDamp;
    body.angularDamping = spec.angDamp;
    body.trackContacts = true;   // course.js reads world.contacts to know who is grounded / on what
    // Only the player's collisions make sound — 100 marbles clattering would be an audio wall.
    if (onCollide && isPlayer) {
      body.addEventListener('collide', (e) => {
        const v = Math.abs(e.contact.getImpactVelocityAlongNormal());
        // The other body's material names the impact sound; mass scales pitch (f ∝ m^-1/3).
        if (v > 1.2) {
          const otherMass = e.body && e.body.mass > 0 ? e.body.mass : body.mass;
          onCollide(v, body.position, RED, e.body && e.body.material ? e.body.material.name : 'surface', otherMass);
        }
      });
    }
    world.addBody(body);

    // #4 Wet-track darkening trail ribbon behind the player marble after exiting the Water Flume.
    let wetPoints = null;
    if (isPlayer) {
      const wGeo = new THREE.BufferGeometry();
      const wPos = new Float32Array(28 * 3);
      wGeo.setAttribute('position', new THREE.BufferAttribute(wPos, 3));
      const wMat = new THREE.PointsMaterial({
        color: 0x0f172a, size: 1.5, transparent: true, opacity: 0.45, depthWrite: false,
      });
      wetPoints = new THREE.Points(wGeo, wMat);
      wetPoints.frustumCulled = false;
      wetPoints.userData.noAO = true;
      decorations.add(wetPoints);
      wetPoints.userData = { buf: wPos, head: 0, count: 0, accum: 0, geo: wGeo, mat: wMat, noAO: true };
    }

    const marble = {
      index: i, body, mesh, packIndex,
      blob, wetPoints, _wetTimer: 0,
      spec, radius, sphereGeo, blobGeo,
      finished: false, finishOrder: -1, place: -1, finishTime: 0,
      // prevPlace lets the director spot an overtake without re-deriving standings.
      prevPlace: -1,
      eliminated: false,
      speed: 0,
      // Progress along the baked centerline, in world units, plus the sample index it was found
      // at. The course branches and descends in -Y, so there is no world coordinate that orders
      // the field — `s` is the ONLY ranking key, and `pathIndex` is the hint that keeps the
      // per-frame projection to a short local scan instead of a search over 1041 samples.
      // Both are refreshed once per frame by updateProgress(); nothing else may write them.
      s: 0,
      pathIndex: -1,
      // Owned and reused, never reallocated — updateProgress() writes into it in place.
      proj: newProjection(),
    };
    marbles.push(marble);
    // World-level collision events arrive as collider metadata: this is how one maps back to its marble.
    body.userData = marble;
  }

  // ── Subtle translucent wake wisps (no neon additive beams) ──
  const ribbonMat = new THREE.MeshBasicMaterial({
    vertexColors: true, transparent: true, opacity: 0.22, blending: THREE.NormalBlending,
    depthWrite: false, side: THREE.DoubleSide,
  });
  const ribbonIndex = [];
  for (let j = 0; j < TRAIL_LEN - 1; j++) {
    const a = j * 2;
    ribbonIndex.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
  }
  const ribbons = Array.from({ length: LEADERS + 1 }, () => {
    const geo = new THREE.BufferGeometry();
    const pos = new Float32Array(TRAIL_LEN * 2 * 3);
    const col = new Float32Array(TRAIL_LEN * 2 * 3);
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    geo.setIndex(ribbonIndex);
    const mesh = new THREE.Mesh(geo, ribbonMat);
    mesh.frustumCulled = false;
    mesh.visible = false;
    mesh.userData.noAO = true;   // additive, no depth: keep it out of GTAO's prepass (scene.js)
    decorations.add(mesh);
    return { mesh, geo, pos, col, hist: new Float32Array(TRAIL_LEN * 3), owner: null };
  });
  const _rc = new THREE.Color();
  const colorOf = (m) => (colorOverrides && colorOverrides[m.index] !== undefined ? colorOverrides[m.index] : m.spec.color);

  function claimRibbon(r, m) {
    r.owner = m;
    const p = m.mesh.position;
    for (let j = 0; j < TRAIL_LEN; j++) { r.hist[j * 3] = p.x; r.hist[j * 3 + 1] = p.y; r.hist[j * 3 + 2] = p.z; }
    _rc.setHex(colorOf(m));
    for (let j = 0; j < TRAIL_LEN; j++) {
      const f = Math.pow(1 - j / (TRAIL_LEN - 1), 1.6) * 0.85;
      for (let side = 0; side < 2; side++) {
        const o = (j * 2 + side) * 3;
        r.col[o] = _rc.r * f; r.col[o + 1] = _rc.g * f; r.col[o + 2] = _rc.b * f;
      }
    }
    r.geo.attributes.color.needsUpdate = true;
  }

  const _d = new THREE.Vector3(), _toEye = new THREE.Vector3(), _side = new THREE.Vector3(), _p = new THREE.Vector3();
  function updateRibbon(r, eye) {
    const m = r.owner;
    if (!m || m.eliminated || (m.speed || 0) < 32) { r.mesh.visible = false; return; }
    const h = r.hist;
    if (!m.finished) {
      h.copyWithin(3, 0, (TRAIL_LEN - 1) * 3);
      h[0] = m.mesh.position.x; h[1] = m.mesh.position.y; h[2] = m.mesh.position.z;
    }
    for (let j = 0; j < TRAIL_LEN; j++) {
      const a = Math.max(0, j - 1) * 3, b = Math.min(TRAIL_LEN - 1, j + 1) * 3;
      _d.set(h[a] - h[b], h[a + 1] - h[b + 1], h[a + 2] - h[b + 2]);
      _p.set(h[j * 3], h[j * 3 + 1], h[j * 3 + 2]);
      _toEye.copy(eye).sub(_p);
      _side.crossVectors(_d, _toEye);
      const len = _side.length();
      // Taper toward the tail; a stationary marble (len ≈ 0) collapses its ribbon to nothing.
      _side.multiplyScalar(len > 1e-6 ? (TRAIL_WIDTH * (1 - 0.7 * j / TRAIL_LEN)) / len : 0);
      const o = j * 6;
      r.pos[o] = _p.x + _side.x; r.pos[o + 1] = _p.y + _side.y; r.pos[o + 2] = _p.z + _side.z;
      r.pos[o + 3] = _p.x - _side.x; r.pos[o + 4] = _p.y - _side.y; r.pos[o + 5] = _p.z - _side.z;
    }
    r.geo.attributes.position.needsUpdate = true;
    r.mesh.visible = true;
  }

  // Seed the instance buffers from the starting grid. This is NOT redundant with sync(): the
  // pick phase never calls sync() (game.js _frame only syncs while racing or showing a result),
  // so without this the whole pack would render stacked at the world origin while the camera
  // frames the start gate.
  // Colour and atlas cell are seeded here too, and never touched again — both are constant for a
  // marble's whole life, so they cost nothing per frame.
  for (const m of marbles) {
    if (m.packIndex < 0) continue;
    _m4.compose(m.mesh.position, m.mesh.quaternion, _rs.setScalar(m.radius));
    pack.setMatrixAt(m.packIndex, _m4);
    // Online mode recolours one pack marble for the guest (tuning.js GUEST_COLOR); everything
    // else keeps its palette entry.
    _col.setHex(colorOverrides && colorOverrides[m.index] !== undefined ? colorOverrides[m.index] : m.spec.color);
    pack.setColorAt(m.packIndex, _col);
    const cell = atlasCell(m.index);
    uvOffsets[m.packIndex * 2] = (cell % ATLAS_COLS) / ATLAS_COLS;
    uvOffsets[m.packIndex * 2 + 1] = ((cell / ATLAS_COLS) | 0) / ATLAS_ROWS;
  }
  pack.instanceMatrix.needsUpdate = true;
  pack.instanceColor.needsUpdate = true;
  packGeo.getAttribute('aUvOffset').needsUpdate = true;

  // Remove a marble that has fallen off the track: pull its body out of the
  // world (safe here — this runs from the frame loop, never inside a contact
  // callback) and hide its visuals. It no longer counts toward the race.
  // A marble has left the course. It is out of the race at once — standings, finishes, progress
  // and every course force skip an eliminated marble — but its body and its visuals stay, so it
  // visibly falls away instead of vanishing. course.js calls eliminate() a moment later.
  function lose(m) {
    if (m.eliminated) return;
    m.eliminated = true;
    m.place = -1;
    m.falling = true;
  }

  function eliminate(m) {
    if (m.eliminated && !m.falling) return;
    m.eliminated = true;
    m.falling = false;
    // Clear the stale placing. leaderboard() only ranks marbles still in the race, so an
    // eliminated marble would otherwise keep whatever place it held on the frame before it
    // fell — and a player eliminated while running 2nd would be scored a top-3 finish.
    m.place = -1;
    try { world.removeBody(m.body); } catch { }
    m.mesh.visible = false;
    // A pack marble has no Mesh to hide — `visible` on the proxy is inert. Collapse its instance
    // to zero scale instead, which is how an instance is "removed" without resizing the buffer.
    // sync() skips eliminated marbles, so this write is never undone.
    if (m.packIndex >= 0) {
      _m4.compose(m.body.position, m.mesh.quaternion, _zero);
      pack.setMatrixAt(m.packIndex, _m4);
      pack.instanceMatrix.needsUpdate = true;
    }
    if (m.blob) m.blob.visible = false;
  }

  /**
   * Hold every marble under MAX_SPEED. Must run immediately after each physics step, so no
   * unsafe velocity is ever carried into the next one — see MAX_SPEED for why this is a
   * correctness interlock rather than a tuning choice.
   */
  function clampSpeeds() {
    for (const m of marbles) {
      if (m.eliminated || m.finished) continue;
      const v = m.body.velocity;
      const sp = v.length();
      if (sp > MAX_SPEED) v.scale(MAX_SPEED / sp, v);
    }
  }

  /**
   * Refresh every live marble's position along the course. Must run once per physics frame,
   * BEFORE anything reads standings, finishes or bounds — `s` is the ranking key for the whole
   * game and a stale one silently mis-orders the field.
   *
   * Each marble re-projects from its own previous sample index, so this is a short local scan
   * per marble rather than a search of the full centerline. track.project() re-acquires globally
   * on its own when a marble has been flung far enough that the hint is useless.
   *
   * @param {object} track the object returned by buildTrack()
   */
  function updateProgress(track) {
    // The two maps have very different lengths, so progress is normalised against whichever one
    // is loaded rather than a module-level constant.
    courseLength = track.length;
    for (const m of marbles) {
      if (m.eliminated || m.finished) continue;
      const p = track.project(m.body.position, m.pathIndex, m.proj);
      m.s = p.s;
      m.pathIndex = p.index;
    }
  }

  /**
   * Push physics transforms into the render meshes.
   *
   * @param {object} [track] the built track. Optional — without it the contact blob falls back
   *   to riding under the marble. With it the blob is planted on the floor PLANE
   *   (which is banked to near-vertical in places, so a world-Y height would not do) and reacts
   *   to the gap.
   */
  /**
   * @param {THREE.Vector3} [eye] camera position, for the camera-facing trails. Without it the
   *   trails are skipped.
   * @param {object[]} [leaders] the current top rivals (never the player), drawn in glass and trailed.
   */
  const _pose = { x: 0, y: 0, z: 0, qx: 0, qy: 0, qz: 0, qw: 1 };
  function sync(track, eye, leaders) {
    const pw = world._pw;
    const canInterp = !!(pw && world.stepnumber > 0);
    let packDirty = false;
    for (const m of marbles) {
      if (m.eliminated && !m.falling) continue;
      if (canInterp && m.body._rec && !m.finished && !(m.respawnT > 0)) {
        pw.getPose(m.body._rec, _pose, true);
        m.mesh.position.set(_pose.x, _pose.y, _pose.z);
        m.mesh.quaternion.set(_pose.qx, _pose.qy, _pose.qz, _pose.qw);
      } else {
        m.mesh.position.copy(m.body.position);
        m.mesh.quaternion.copy(m.body.quaternion);
      }
      m.speed = m.body.velocity.length();
      // Pack marbles are drawn as instances: push the proxy's transform into the matrix buffer.
      // Colour is NOT written here — each marble's palette colour is constant and was seeded at
      // construction, so the per-frame cost is the transform alone.
      if (m.packIndex >= 0) {
        _m4.compose(m.mesh.position, m.mesh.quaternion, _rs.setScalar(m.radius));
        pack.setMatrixAt(m.packIndex, _m4);
        packDirty = true;
        // #8 Per-marble wet/mud surface transfer + pack contact darkening
        const o3 = m.packIndex * 3;
        surfStates[o3] = Math.min(1, (m._wetTimer || 0) * 0.45);
        surfStates[o3 + 1] = Math.min(1, (m._mudTimer || 0) * 0.35);
        let crowd = 0;
        const px = m.mesh.position.x, py = m.mesh.position.y, pz = m.mesh.position.z;
        for (let k = Math.max(0, m.index - 5); k < Math.min(MARBLE_COUNT, m.index + 6); k++) {
          if (k === m.index) continue;
          const nb = marbles[k];
          if (nb.eliminated) continue;
          const dx = nb.mesh.position.x - px, dy = nb.mesh.position.y - py, dz = nb.mesh.position.z - pz;
          if (dx * dx + dy * dy + dz * dz < 14.0) crowd++;
        }
        surfStates[o3 + 2] = Math.max(0.72, 1.0 - crowd * 0.06);
      }

      // Contact blob. Pinned a fixed distance under the marble it would fly with it — a
      // "contact" shadow that left the ground the moment the marble did, always the same size
      // and always the same 50% black. A real one stays on the floor and reads the gap: tight
      // and dark on contact, wide and faint as the marble climbs a berm or takes air off a kicker. That gap is the cue the eye uses to
      // judge height, and it is free here because the track can report its own floor.
      if (m.blob) {
        if (track && m.pathIndex >= 0) {
          // `proj.height` is the marble's signed offset along the track's LOCAL up axis, so this
          // reads the true gap to the floor on a banked turn where a world-Y difference would
          // report the marble metres in the air while it is in fact hugging the surface.
          const gap = Math.max(0, m.proj.height - m.radius) / m.radius;
          // 0 at contact → 1 fully airborne, saturating at 6 radii up.
          const t = Math.min(1, gap / 6);
          track.floorPoint(m.mesh.position, m.proj, m.blob.position);
          // Spread as it rises (1.0 → 2.2×) and fade hard (0.55 → 0.06).
          const s = 1 + t * 1.2;
          m.blob.scale.set(s, s, s);
          m.blob.material.opacity = 0.55 * (1 - t) * (1 - t) + 0.06;
          m.blob.visible = true;
        } else {
          m.blob.position.set(m.mesh.position.x, m.mesh.position.y - m.radius * 0.92, m.mesh.position.z);
        }
      }
      // #13 Dynamic wet-glass sheen & mud-fleck coating on the player marble
      if (m.index === PLAYER_INDEX && m.mesh?.material && 'clearcoat' in m.mesh.material) {
        const wetK = Math.min(1, (m._wetTimer || 0) * 0.45);
        const mudK = Math.min(1, (m._mudTimer || 0) * 0.35);
        if (wetK > 0.01) {
          m.mesh.material.clearcoat = 1.0;
          m.mesh.material.clearcoatRoughness = 0.02;
        }
        if (mudK > 0.01 && m.mesh.material.roughness !== undefined) {
          m.mesh.material.roughness = Math.min(0.62, 0.14 + mudK * 0.42);
        } else if (m.mesh.material.roughness !== undefined) {
          m.mesh.material.roughness = m.spec.name === 'You' && skin === 'chrome' ? 0.1 : 0.14;
        }
      }
      // #4 Wet-track darkening droplets after exiting puddles / Water Flume.
      if (m.wetPoints) {
        const wd = m.wetPoints.userData;
        if (m._wetTimer > 0 && track && m.pathIndex >= 0 && m.proj.height < m.radius + 1.2) {
          wd.accum = (wd.accum + 1) % 2;
          if (wd.accum === 0) {
            const p = m.blob ? m.blob.position : m.mesh.position;
            const hi = wd.head * 3;
            wd.buf[hi] = p.x; wd.buf[hi + 1] = p.y + 0.08; wd.buf[hi + 2] = p.z;
            wd.head = (wd.head + 1) % 28;
            wd.count = Math.min(28, wd.count + 1);
            wd.geo.attributes.position.needsUpdate = true;
          }
          m.wetPoints.visible = true;
          wd.mat.opacity = Math.min(0.45, m._wetTimer * 0.16);
        } else if (m._wetTimer <= 0) {
          wd.count = 0;
          m.wetPoints.visible = false;
        }
      }
    }
    // Glass leaders: draw each from glassMesh and hide its pack instance. The loop above rewrote
    // every pack matrix, so a marble that has just lost the lead is back in the pack unaided.
    const lead = leaders ? leaders.slice(0, LEADERS) : [];
    if (glassMesh) {
      let n = 0;
      for (const m of lead) {
        if (m.eliminated || m.packIndex < 0) continue;
        _m4.compose(m.mesh.position, m.mesh.quaternion, _rs.setScalar(m.radius));
        glassMesh.setMatrixAt(n, _m4);
        glassMesh.setColorAt(n, _col.setHex(colorOf(m)));
        _m4.compose(m.mesh.position, m.mesh.quaternion, _zero);
        pack.setMatrixAt(m.packIndex, _m4);
        packDirty = true;
        n++;
      }
      glassMesh.count = n;
      glassMesh.instanceMatrix.needsUpdate = true;
      glassMesh.instanceColor.needsUpdate = true;
    }

    // One upload per frame for the whole 100-marble pack, not one per marble. Only the matrices
    // move — instanceColor and the atlas offsets are static after construction.
    if (packDirty) {
      pack.instanceMatrix.needsUpdate = true;
      surfAttr.needsUpdate = true;
    }

    if (eye) {
      const want = [marbles[PLAYER_INDEX], ...lead];
      // Keep ribbons on marbles still wanted; hand the freed ones to new arrivals.
      const free = ribbons.filter((r) => !want.includes(r.owner));
      for (const m of want) {
        if (!ribbons.some((r) => r.owner === m) && free.length) claimRibbon(free.shift(), m);
      }
      for (const r of free) r.owner = null;
      for (const r of ribbons) updateRibbon(r, eye);
    }
  }

  // Record finish order + time as marbles cross the finish plane. Returns
  // { allDone, justFinished } where justFinished lists marbles that crossed on
  // THIS tick (so the caller can fire confetti + a chime per finisher).
  // Stop a marble dead on the finish line: zero its motion and pull the body out
  // of the physics world so it freezes exactly where it crossed instead of rolling
  // off the end and falling. The mesh stays visible (sync keeps drawing it at the
  // frozen position), and with no body it can't block or bump trailing marbles.
  // Safe here — called from the frame loop, never inside a contact callback.
  function freezeMarble(m) {
    m.body.velocity.set(0, 0, 0);
    m.body.angularVelocity.set(0, 0, 0);
    try { world.removeBody(m.body); } catch { }
  }

  function checkFinishes(finishS, raceClock) {
    const justFinished = [];
    for (const m of marbles) {
      if (m.eliminated || m.finished) continue;
      if (m.s >= finishS) {
        m.finished = true;
        m.finishOrder = finishCounter++;
        m.finishTime = raceClock || 0;
        freezeMarble(m);
        justFinished.push(m);
      }
    }
    // The race is done once every marble still in it has finished (eliminated
    // marbles are out and no longer block completion).
    const allDone = marbles.every((m) => m.finished || m.eliminated);
    return { allDone, justFinished };
  }

  // Force-finish any stragglers (failsafe) ordered by current progress.
  function forceFinishRemaining(raceClock) {
    const rest = marbles.filter((m) => !m.finished && !m.eliminated).sort((a, b) => b.s - a.s);
    for (const m of rest) { m.finished = true; m.finishOrder = finishCounter++; m.finishTime = raceClock || 0; freezeMarble(m); }
  }

  // Live ordering (excludes eliminated marbles): finished first (by finish
  // order), then unfinished by progress.
  function leaderboard() {
    const order = marbles.filter((m) => !m.eliminated).sort((a, b) => {
      if (a.finished && b.finished) return a.finishOrder - b.finishOrder;
      if (a.finished) return -1;
      if (b.finished) return 1;
      return b.s - a.s;
    });
    order.forEach((m, idx) => { m.place = idx + 1; });
    return order;
  }

  // Max progress (0..1) across the marbles still in the race — the LEADER's progress.
  function progress() {
    let max = 0;
    for (const m of marbles) { if (!m.eliminated) max = Math.max(max, m.s); }
    return Math.max(0, Math.min(1, max / courseLength));
  }

  // One marble's own progress (0..1). The HUD showed only progress() above, so the bar
  // tracked the leader — a player running last watched a bar that wasn't theirs fill up.
  function progressOf(m) {
    if (!m) return 0;
    return Math.max(0, Math.min(1, m.s / courseLength));
  }

  function dispose() {
    // The pack shares one geometry + one material — dispose them ONCE here, not per-marble.
    // The InstancedMesh owns the instance buffers, so disposing it releases those too.
    pack.dispose();
    packGeo.dispose();
    packMat.dispose();
    if (glassMesh) { glassMesh.dispose(); glassGeo.dispose(); glassMat.dispose(); }
    for (const r of ribbons) r.geo.dispose();
    ribbonMat.dispose();
    for (const m of marbles) {
      // Eliminated/finished marbles already had their body pulled out of the world.
      try { world.removeBody(m.body); } catch { }
      // Blob/red-material/red-geometry are owned by the player marble only.
      if (m.blob) m.blob.material.dispose();
      if (m.wetPoints) { m.wetPoints.userData.geo.dispose(); m.wetPoints.userData.mat.dispose(); }
      if (m.index === PLAYER_INDEX) {
        // The player's map is a CLONE of the atlas. Dispose the clone (it owns its own GPU
        // texture entry) but never the atlas itself — that's a module-level singleton shared by
        // every track, like the other procedural textures in this game.
        if (m.mesh.material.map) m.mesh.material.map.dispose();
        m.mesh.material.dispose();
        m.sphereGeo.dispose();
        if (m.blobGeo) m.blobGeo.dispose();
        m.mesh.children?.forEach?.((c) => { c.geometry?.dispose?.(); c.material?.dispose?.(); });
      }
    }
  }

  return { marbles, group, pack, decorations, clampSpeeds, updateProgress, sync, lose, eliminate, checkFinishes, forceFinishRemaining, leaderboard, progress, progressOf, dispose };
}
