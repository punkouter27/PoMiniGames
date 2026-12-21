// pocabinet/cars.js
//
// Car models for PoCabinet. One shared set of geometries per body style per page;
// per-car materials (paint colour, light intensities) so a livery never touches
// another car.
//
// The model: an extruded side profile for the body, a glass greenhouse with a
// painted roof and pillars, mirrors and trim merged into as few draw calls as
// possible (paint / trim / glass / lights), four wheels (tyre + spoked rim) on
// pivots so the fronts steer, and a soft contact shadow. The body styles (STYLES:
// coupe, hatchback, pickup, van, muscle car) share the lower body and the wheels and
// differ in the cabin and what is behind it. Paint is satin: a thin clearcoat over a
// rough base (the showroom gloss it had made the field a hundred mirrors).
//
// Living paint (paint.js) goes on top of the dent hook on the paint, glass and trim of every
// car drawn in full: the dirt the car has picked up (road grime from the arches, a grass smear
// on the sills, gravel dust or Mar-a-Lago's sand, runs of grime in the rain; weather() takes
// the surface race.js reads off the sim each frame), rain beads and rivulets that run back with
// the speed, scars round the dents (scuffed, primer, bare metal with scrape lines and a brushed
// glint, which replace the dent hook's primer scratches on the body) and a sparse metallic flake in
// the satin base. The far crowd gets none of it.
//
// Everything is derived from the pose race.js already has: steering angle from
// yaw rate, body roll from lateral acceleration, pitch and brake lights from
// longitudinal acceleration. Nothing here reads or changes physics.
//
// Damage is per car. addHit() takes a hit where the sim says it landed and the way it
// pushed (physics.js reports every one); addDamage() takes a bare world point (online,
// where only the fx layer sees the contacts). Up to sixteen dents, each a point on the
// skin, a depth, a radius and a crush direction; a hit near an old dent deepens and widens
// it instead. One onBeforeCompile hook on every chassis material (paint, glass, trim,
// lights: they share the car's dents, so nothing is left floating where a panel used to
// be) pushes the metal in along the hit's own direction with a deeper core and buckle
// creases across it, shades the bent metal by its own folds, dulls the clearcoat and
// scuffs through to primer. The loose parts (bumpers, wing, mirrors, tailgate: tagged per
// vertex in `aPart`) ride on a matrix each: a hard enough knock leaves one hanging off a
// hinge and flapping, the next tears it off: that part (its own mesh in the car's paint)
// leaves from the pose it was hanging at as a rigid body (debris.js) that tumbles, bounces
// off the road and the barriers and lies there to be kicked about. A wreck loses whatever
// was hanging and sheds a wheel, which bounces and rolls away; its corner sags. A corner hit
// breaks that lamp, a heavy one cracks the glass,
// a crushed corner sags the body onto it and a hit by a wheel bends it. A full car is drawn
// from a tessellated copy of the body (`fine`): the plain one is a few long panels with
// nothing between their edges to bend. Every car shares the programs (one cache key); only
// the uniforms differ. The far cars (CarCrowd) lose their torn-off parts and wheels too. What a hit
// does to the driving is physics.js's business, not this file's.
//
// World: sim (x, y) → three (x / 10, 0, y / 10); the car is built along +X and
// rotated by −heading about Y (unchanged from the box cars it replaces).

import * as THREE from './three.js';
import {
    Fn, If, uniform, attribute, varying, reference, positionGeometry, positionView, normalLocal, transformNormalToView, vec2, vec3, vec4, mat3,
    float, int, length, dot, sin, floor, fract, step, smoothstep, clamp, mix, max, min, sqrt, normalize, cross, dFdx, dFdy, fwidth, select, mod, exp2,
} from 'three-eco/tsl';
import { mergeGeometries } from 'three-eco/addons/utils/BufferGeometryUtils.js';
import { TessellateModifier } from 'three-eco/addons/modifiers/TessellateModifier.js';
import { LivingPaint, livingPaint, paintSeed } from './paint.js';
import { reflective } from './materials.js';
import { throwPiece } from './debris.js';
import { WORLD_SCALE as WS, addHook, canvasTexture } from './util.js';

const CAR_PAINT_REFL = uniform(0.36);
const CAR_GLASS_REFL = uniform(0.76);
const CROWD_PAINT_REFL = uniform(0.24);

const WHEEL_R = 0.36;
const WHEELS = [[1.2, 0.8, true], [1.2, -0.8, true], [-1.22, 0.8, false], [-1.22, -0.8, false]];

function extrude(shape, width, bevel) {
    const g = new THREE.ExtrudeGeometry(shape, {
        depth: width - bevel * 2, bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel,
        bevelSegments: 3, curveSegments: 12,
    });
    g.translate(0, 0, -(width - bevel * 2) / 2);
    return g;
}

/** A box placed by a matrix, de-indexed so it merges with extrusions. */
function box(w, h, d, x, y, z, rz = 0, ry = 0) {
    const g = new THREE.BoxGeometry(w, h, d);
    const m = new THREE.Matrix4().compose(
        new THREE.Vector3(x, y, z),
        new THREE.Quaternion().setFromEuler(new THREE.Euler(0, ry, rz)),
        new THREE.Vector3(1, 1, 1));
    g.applyMatrix4(m);
    return g.toNonIndexed();
}

/** The parts that can hang off and tear away; 0 is the body itself. Index into a car's uParts (id − 1). */
const PART = Object.freeze({ FRONT: 1, REAR: 2, WING: 3, MIRROR_L: 4, MIRROR_R: 5, TAILGATE: 6 });
const PARTS = 6;

/**
 * Tag every vertex of `g` as part `part`. It rides in `uv1` because that is the one spare
 * attribute TessellateModifier carries through; withPart() renames it once tessellated.
 */
function tag(g, part) {
    const n = g.attributes.position.count;
    g.setAttribute('uv1', new THREE.Float32BufferAttribute(new Float32Array(n * 2).fill(part), 2));
    return g;
}

function withPart(g) {
    g.setAttribute('aPart', g.getAttribute('uv1'));
    g.deleteAttribute('uv1');
    return g;
}

function strut(x0, y0, x1, y1, z, t) {
    const len = Math.hypot(x1 - x0, y1 - y0);
    return box(len, t, t, (x0 + x1) / 2, (y0 + y1) / 2, z, Math.atan2(y1 - y0, x1 - x0));
}

/**
 * Body styles. One footprint and wheelbase for all of them (the physics hull is one size
 * for everyone); what differs is the silhouette: where the cabin sits, how tall it is and
 * what is behind it. `cabin` is the x of its rear base, rear top, front top and front base.
 */
const STYLES = [
    { cabin: [-1.08, -0.5, 0.34, 0.96], roof: 1.06, wing: true },    // coupe (the player's)
    { cabin: [-1.74, -1.5, 0.3, 0.98], roof: 1.14 },                 // hatchback
    { cabin: [-0.3, -0.18, 0.42, 1.0], roof: 1.2, bed: true },       // pickup
    { cabin: [-1.8, -1.72, 0.95, 1.5], roof: 1.42 },                 // van
    { cabin: [-1.2, -0.7, -0.05, 0.5], roof: 1.02, wing: true },     // long-bonnet muscle car
];

let COMMON = null;
const GEO = [];

/** Parts every style shares: the lower body's profile, lights, wheels, contact shadow. */
function common() {
    if (COMMON) return COMMON;
    // Side profile: x forward, y up, extruded across the width (z).
    const body = new THREE.Shape();
    body.moveTo(-1.84, 0.22);
    body.lineTo(1.8, 0.22);
    body.quadraticCurveTo(1.95, 0.24, 1.94, 0.4);
    body.quadraticCurveTo(1.9, 0.52, 1.7, 0.56);
    body.quadraticCurveTo(1.3, 0.63, 0.98, 0.66);
    body.lineTo(-1.1, 0.69);
    body.quadraticCurveTo(-1.62, 0.71, -1.84, 0.66);
    body.quadraticCurveTo(-1.96, 0.46, -1.84, 0.22);

    const head = mergeGeometries([box(0.05, 0.09, 0.34, 1.9, 0.5, 0.52), box(0.05, 0.09, 0.34, 1.9, 0.5, -0.52)]);
    const tail = mergeGeometries([box(0.05, 0.1, 0.36, -1.9, 0.56, 0.56), box(0.05, 0.1, 0.36, -1.9, 0.56, -0.56)]);

    const tyre = new THREE.CylinderGeometry(WHEEL_R, WHEEL_R, 0.28, 24, 1);
    tyre.rotateX(Math.PI / 2);
    const rimParts = [];
    const disc = new THREE.CylinderGeometry(0.25, 0.25, 0.29, 20, 1);
    disc.rotateX(Math.PI / 2);
    rimParts.push(disc.toNonIndexed());
    for (let i = 0; i < 5; i++) {
        const a = i / 5 * Math.PI * 2;
        for (const z of [0.147, -0.147]) {
            const s = new THREE.BoxGeometry(0.22, 0.045, 0.012);
            s.translate(0.11, 0, 0);
            s.rotateZ(a);
            s.translate(0, 0, z);
            rimParts.push(s.toNonIndexed());
        }
    }
    const rim = mergeGeometries(rimParts);

    const shadow = new THREE.PlaneGeometry(4.6, 2.5);
    shadow.rotateX(-Math.PI / 2);

    COMMON = { body: extrude(body, 1.66, 0.07), head: withPart(tag(head, 0)), tail: withPart(tag(tail, 0)), tyre, rim, shadow };
    return COMMON;
}

/** The geometries of body style `index`: the shared parts plus its own paint, glass and trim. */
function geometry(index) {
    if (GEO[index]) return GEO[index];
    const c = common();
    const s = STYLES[index];
    const [rb, rt, ft, fb] = s.cabin;
    const top = s.roof, mid = (rt + ft) / 2;

    // Wheel arches: dark cut-outs are faked by the trim arches below.
    const cabin = new THREE.Shape();
    cabin.moveTo(rb, 0.66);
    cabin.lineTo(fb, 0.66);
    cabin.quadraticCurveTo((fb + ft) / 2 - 0.05, (0.66 + top) / 2 + 0.065, ft, top - 0.01);
    cabin.lineTo(rt, top);
    cabin.quadraticCurveTo((rb + rt) / 2, (0.66 + top) / 2 + 0.09, rb, 0.66);
    const glass = tag(extrude(cabin, 1.3, 0.04), 0);

    const painted = [
        c.body,
        box(ft - rt + 0.06, 0.045, 1.26, mid, top + 0.015, 0),                           // roof
        strut(fb, 0.67, ft, top, 0.62, 0.06), strut(fb, 0.67, ft, top, -0.62, 0.06),     // A-pillars
        strut(rb, 0.67, rt, top + 0.01, 0.62, 0.07), strut(rb, 0.67, rt, top + 0.01, -0.62, 0.07),   // C-pillars
        box(0.06, top - 0.66, 0.06, mid, (top + 0.66) / 2, 0.63), box(0.06, top - 0.66, 0.06, mid, (top + 0.66) / 2, -0.63),   // B-pillars
        tag(box(0.12, 0.2, 0.08, fb - 0.24, 0.74, 0.86), PART.MIRROR_R), tag(box(0.12, 0.2, 0.08, fb - 0.24, 0.74, -0.86), PART.MIRROR_L),   // mirrors
    ];
    const trimmed = [
        tag(box(0.1, 0.16, 1.5, 1.96, 0.3, 0), PART.FRONT),          // front bumper lip
        box(0.08, 0.14, 1.1, 1.93, 0.43, 0),                         // grille
        tag(box(0.1, 0.16, 1.5, -1.95, 0.3, 0), PART.REAR),          // rear diffuser
        box(3.3, 0.06, 1.5, 0, 0.2, 0),                              // floor
        box(2.0, 0.08, 0.04, 0, 0.26, 0.86), box(2.0, 0.08, 0.04, 0, 0.26, -0.86),     // sills
    ];
    if (s.wing) {
        painted.push(tag(box(0.34, 0.035, 1.72, -1.72, 0.9, 0), PART.WING));
        trimmed.push(tag(box(0.06, 0.16, 0.05, -1.66, 0.8, 0.5), PART.WING), tag(box(0.06, 0.16, 0.05, -1.66, 0.8, -0.5), PART.WING));   // wing stands
    }
    if (s.bed) {
        // Load bed: two rails and a tailgate on the rear deck.
        painted.push(box(1.42, 0.16, 0.07, -1.1, 0.77, 0.76), box(1.42, 0.16, 0.07, -1.1, 0.77, -0.76), tag(box(0.07, 0.16, 1.59, -1.8, 0.77, 0), PART.TAILGATE));
    }
    const paint = mergeGeometries(painted.map(g => g.attributes.uv1 ? g : tag(g, 0)));
    const trim = mergeGeometries(trimmed.map(g => g.attributes.uv1 ? g : tag(g, 0)));

    // The chassis again with no edge longer than a hand's width, for the cars drawn in full:
    // a dent can only move vertices, and the bonnet is otherwise one quad from wing to wing.
    const tess = new TessellateModifier(0.3, 6);
    const fine = { paint: withPart(tess.modify(paint)), glass: withPart(tess.modify(glass)), trim: withPart(tess.modify(trim)) };
    withPart(paint); withPart(glass); withPart(trim);

    GEO[index] = { ...c, paint, glass, trim, fine };
    return GEO[index];
}

let shadowTex = null;
function contactShadowTexture() {
    return shadowTex || (shadowTex = canvasTexture(128, 64, (g) => {
        const grd = g.createRadialGradient(64, 32, 4, 64, 32, 62);
        grd.addColorStop(0, 'rgba(0,0,0,0.85)');
        grd.addColorStop(0.55, 'rgba(0,0,0,0.45)');
        grd.addColorStop(1, 'rgba(0,0,0,0)');
        g.fillStyle = grd;
        g.fillRect(0, 0, 128, 64);
    }, { srgb: false }));
}

// Shared (colour-independent) materials.
let SHARED = null;
let coneTex = null;
function brakeConeTexture() {
    return coneTex || (coneTex = canvasTexture(64, 64, (g) => {
        const grad = g.createRadialGradient(32, 8, 2, 32, 30, 32);
        grad.addColorStop(0.0, 'rgba(255, 70, 50, 0.92)');
        grad.addColorStop(0.4, 'rgba(255, 32, 18, 0.36)');
        grad.addColorStop(1.0, 'rgba(180, 10, 0, 0.0)');
        g.fillStyle = grad;
        g.fillRect(0, 0, 64, 64);
    }));
}
function shared() {
    if (SHARED) return SHARED;
    SHARED = {
        glass: new THREE.MeshPhysicalMaterial({
            color: '#0c1116', roughness: 0.12, metalness: 0.14,
            clearcoat: 0.85, clearcoatRoughness: 0.08, iridescence: 0.45, iridescenceIOR: 1.48,
        }),
        trim: new THREE.MeshStandardMaterial({ color: '#15171a', roughness: 0.55, metalness: 0.2 }),
        tyre: new THREE.MeshStandardMaterial({ color: '#141414', roughness: 0.92, metalness: 0 }),
        rim: new THREE.MeshStandardMaterial({ color: '#c9ccd2', roughness: 0.5, metalness: 0.7 }),
        shadow: new THREE.MeshBasicMaterial({ map: contactShadowTexture(), transparent: true, depthWrite: false, opacity: 0.75 }),
        coneGeom: new THREE.PlaneGeometry(0.95, 1.55),
        coneTex: brakeConeTexture(),
    };
    return SHARED;
}

const MAX_DENTS = 16;
const DENT_MERGE = 0.45;   // a hit this close to an existing dent deepens and widens it instead
const MAX_CRUSH = 0.62;    // no vertex is pushed further than this (the body is 1.66 wide)

/** Distance to the nearest crack: the edges of a Voronoi tiling (3 x 3 cells), as a function with real variables. */
const dmgHash = (p) => {
    const q = vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3)));
    return fract(sin(q).mul(43758.5453));
};
const dmgCracks = Fn(([p]) => {
    const i = floor(p), f = fract(p);
    const d1 = float(8).toVar(), d2 = float(8).toVar();
    for (let y = -1; y <= 1; y++) for (let x = -1; x <= 1; x++) {
        const g = vec2(x, y);
        const r = g.add(dmgHash(i.add(g))).sub(f);
        const d = dot(r, r);
        If(d.lessThan(d1), () => { d2.assign(d1); d1.assign(d); }).ElseIf(d.lessThan(d2), () => { d2.assign(d); });
    }
    return sqrt(d2).sub(sqrt(d1));
});

/**
 * The damage hook on one of a car's chassis materials (TSL, r186). The values the GLSL took as
 * uniforms are read per material through reference, so every car shares ONE program:
 *   material.userData.pcDmg = { dentP, dentD: Vector4[MAX_DENTS] (a point on the skin, w = depth;
 *   the way the metal was pushed, w = radius), parts: Matrix4[PARTS], crack: {value}, scorch: {value} },
 *   material.userData.lamp = { value: Vector2 } (this material's own left/right broken flags).
 * `crackable` (the glass) adds the crazing; `scratches` (not the body, whose paint layer has its own
 * scars) draws the scrape streaks. A material without lamps simply never reads them.
 */
function damageable(material, d, lamp, { crackable = false, scratches = true } = {}) {
    material.userData.pcDmg = d;
    material.userData.lamp = lamp;
    return addHook(material, `pocabinet-damage:${crackable ? 1 : 0}${scratches ? 1 : 0}`, () => {
        const dentP = reference('userData.pcDmg.dentP.value', 'vec4');
        const dentD = reference('userData.pcDmg.dentD.value', 'vec4');
        const parts = reference('userData.pcDmg.parts.value', 'mat4');
        const uCrack = reference('userData.pcDmg.crack.value', 'float');
        const uScorch = reference('userData.pcDmg.scorch.value', 'float');
        const uLamp = reference('userData.lamp.value', 'vec2');
        const aPart = attribute('aPart', 'vec2');
        const part = int(aPart.x.add(0.5));
        const partM = parts.element(max(part.sub(1), 0));
        const pos = positionGeometry;
        // Vertex: the dents push the skin the way the hit was going; loose parts hang on their own matrices.
        let crush = vec3(0), damage = float(0);
        for (let i = 0; i < MAX_DENTS; i++) {
            const p = dentP.element(i), dd = dentD.element(i);
            const rel = pos.sub(p.xyz);
            const dist = length(rel);
            // A dish the width of the hit, a sharper core where it landed, and buckle creases
            // across it: the metal is pushed the way the hit was going, not toward the middle.
            let dish = smoothstep(0, dd.w, dist).oneMinus();
            dish = dish.mul(dish).mul(float(3).sub(dish.mul(2)));
            const core = smoothstep(0, dd.w.mul(0.35), dist).oneMinus();
            const buckle = sin(dot(rel, vec3(21, 13, 25)).add(i * 1.7)).mul(0.5).add(sin(dot(rel, vec3(-15, 31, 9)).sub(i)).mul(0.5));
            const live = select(p.w.greaterThan(0), float(1), float(0));
            crush = crush.add(dd.xyz.mul(p.w).mul(dish.mul(buckle.mul(0.3).add(0.75)).add(core.mul(0.45))).mul(live));
            damage = max(damage, dish.mul(clamp(p.w.mul(3.5), 0, 1)).mul(live));
        }
        const crushed = length(crush);
        crush = select(crushed.greaterThan(MAX_CRUSH), crush.mul(float(MAX_CRUSH).div(crushed)), crush);
        const moved = pos.add(crush);
        const vDamage = varying(damage, 'vPcDamage'), vPanel = varying(pos, 'vPcPanel');
        const hash2 = dmgHash;
        return {
            position: () => select(part.greaterThan(0), partM.mul(vec4(moved, 1)).xyz, moved),
            normal: () => {
                const nl = normalLocal;
                const turned = mat3(partM[0].xyz, partM[1].xyz, partM[2].xyz).mul(nl);
                const nObj = select(part.greaterThan(0).and(dot(turned, turned).greaterThan(1e-6)), normalize(turned), nl);
                const nView = normalize(transformNormalToView(nObj));
                // Bent metal catches the light fold by fold: where the body is crushed, shade it by the
                // crushed surface itself (the vertex normals still describe the undamaged car).
                const folded = normalize(cross(dFdx(positionView), dFdy(positionView)));
                return normalize(mix(nView, folded, smoothstep(0.03, 0.3, vDamage)));
            },
            color: (c) => {
                let rgb = c.rgb;
                const scuff = smoothstep(0.1, 0.8, vDamage);
                rgb = rgb.mul(float(1).sub(scuff.mul(0.5)));
                if (scratches) {
                    // Scrapes: thin streaks along the panel (cells long in x and z, thin in y) through to primer.
                    const cell = floor(vPanel.mul(vec3(5, 64, 5)).add(vec3(floor(vPanel.y.mul(64)).mul(0.37), 0, 0)));
                    let scratch = step(0.84, fract(sin(dot(cell, vec3(12.9898, 78.233, 37.719))).mul(43758.5453)));
                    // Gone at a distance, where a streak is finer than a pixel and would only sparkle.
                    scratch = scratch.mul(smoothstep(0.35, 1, fwidth(vPanel.y.mul(64))).oneMinus());
                    rgb = mix(rgb, vec3(0.56, 0.57, 0.6), scratch.mul(0.8).mul(smoothstep(0.4, 0.95, vDamage)));
                }
                // A wreck is scorched and sooted, darkest round the engine bay.
                rgb = rgb.mul(float(1).sub(uScorch.mul(float(0.45).add(smoothstep(0.4, 1.6, vPanel.x).mul(0.35)))));
                // A broken lamp is a dark hole with a few shards left in it.
                const lampSide = select(vPanel.z.greaterThan(0), uLamp.y, uLamp.x);
                rgb = rgb.mul(float(1).sub(lampSide.mul(0.92)));
                if (crackable) {
                    // Crazed glass: white crack lines, finer and denser where it took the hit. The web
                    // shows in patches that spread as the crack grows, never the whole pane at once.
                    const pp = vPanel.zy.mul(17).add(vPanel.x.mul(4));
                    const web = dmgCracks(pp);
                    const patchCell = floor(vPanel.zy.mul(3).add(vPanel.x));
                    const patchOn = step(float(1).sub(uCrack), hash2(patchCell).x);
                    const aa = fwidth(web);
                    const line = smoothstep(0, float(0.035).add(aa), web).oneMinus().mul(smoothstep(0.03, 0.1, aa).oneMinus());
                    rgb = mix(rgb, vec3(0.7, 0.74, 0.78), line.mul(patchOn).mul(0.7).mul(step(0.0001, uCrack)));
                }
                return vec4(rgb, c.a);
            },
            rough: (r) => mix(r, 0.9, max(smoothstep(0.1, 0.7, vDamage), uScorch.mul(0.8))),
            clearcoat: (cc) => cc.mul(smoothstep(0.1, 0.6, vDamage).oneMinus()).mul(float(1).sub(uScorch)),
        };
    });
}

const HEAD_DAY = new THREE.Color('#fff4dc').multiplyScalar(1.2);
const TAIL = new THREE.Color('#ff1a12');

/** How hard each loose part has to be hit to hang off, and to tear away (summed strength of
 *  the hits of at least PART_KNOCK there: a rub or a tap never takes a part off). */
const PART_KNOCK = 0.25;
const PART_LIMITS = {
    [PART.FRONT]: [0.6, 1.3], [PART.REAR]: [0.6, 1.3], [PART.WING]: [0.5, 1.1],
    [PART.MIRROR_L]: [0.4, 0.8], [PART.MIRROR_R]: [0.4, 0.8], [PART.TAILGATE]: [0.55, 1.2],
};
/** How far a hanging part swings down off its hinge, radians. */
const PART_DROOP = { [PART.FRONT]: 0.2, [PART.REAR]: 0.2, [PART.WING]: 0.45, [PART.MIRROR_L]: 1.25, [PART.MIRROR_R]: 1.25, [PART.TAILGATE]: 0.35 };

/** Bounds of every part in a body style's plain geometry: where its hinge can go. */
const BOUNDS = [];
function partBounds(style) {
    if (BOUNDS[style]) return BOUNDS[style];
    const g = geometry(style);
    const out = [];
    for (const geom of [g.paint, g.trim]) {
        const pos = geom.attributes.position, part = geom.attributes.aPart;
        for (let i = 0; i < pos.count; i++) {
            const id = Math.round(part.getX(i));
            if (!id) continue;
            const b = out[id] || (out[id] = new THREE.Box3());
            b.expandByPoint(new THREE.Vector3(pos.getX(i), pos.getY(i), pos.getZ(i)));
        }
    }
    BOUNDS[style] = out;
    return out;
}

const DEBRIS_GEO = new Map();
/** Part `id` of `style` as its own geometries (paint and trim), centred on the part. */
function debrisGeometry(style, id) {
    const key = `${style}:${id}`;
    if (DEBRIS_GEO.has(key)) return DEBRIS_GEO.get(key);
    const g = geometry(style);
    const centre = new THREE.Vector3();
    partBounds(style)[id]?.getCenter(centre);
    const pick = (geom) => {
        const pos = geom.attributes.position, nrm = geom.attributes.normal, part = geom.attributes.aPart;
        const p = [], n = [];
        for (let i = 0; i < pos.count; i += 3) {
            if (Math.round(part.getX(i)) !== id) continue;
            for (let k = i; k < i + 3; k++) {
                p.push(pos.getX(k) - centre.x, pos.getY(k) - centre.y, pos.getZ(k) - centre.z);
                n.push(nrm.getX(k), nrm.getY(k), nrm.getZ(k));
            }
        }
        if (!p.length) return null;
        const out = new THREE.BufferGeometry();
        out.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
        out.setAttribute('normal', new THREE.Float32BufferAttribute(n, 3));
        return out;
    };
    const entry = { paint: pick(g.paint), trim: pick(g.trim), centre };
    DEBRIS_GEO.set(key, entry);
    return entry;
}

// Torn-off parts and lost wheels become rigid bodies in debris.js (throwPiece), which flies,
// bounces, rolls and settles them, lets the cars kick them about, caps them and clears them away.

const _m = new THREE.Matrix4();
const _r = new THREE.Matrix4();
const _sc = new THREE.Vector3();
const _sz = new THREE.Vector3();
const _q = new THREE.Quaternion();
const X_AXIS = new THREE.Vector3(1, 0, 0);

// One material for every torn-off part of every car, its paint carried as vertex colours on the
// piece's own copy of the geometry. A fresh material per part cost a node-graph build on the
// WebGPU renderer every time (about 1.2 s of every 8 s of a race, in frames of 200 ms and more),
// and a material per car would still be one build per car in a 64-car field. Copying a few
// hundred vertices is cheap; the copy is the piece's own, freed when the piece goes.
let DEBRIS_PAINT = null;
function debrisPaint() {
    return DEBRIS_PAINT ??= new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6, metalness: 0.2 });
}
function paintedCopy(geometry, color) {
    const out = geometry.clone();
    const n = out.attributes.position.count;
    const c = new Float32Array(n * 3);
    for (let i = 0; i < n * 3; i += 3) { c[i] = color.r; c[i + 1] = color.g; c[i + 2] = color.b; }
    out.setAttribute('color', new THREE.Float32BufferAttribute(c, 3));
    return out;
}

/**
 * Throw part `id` of car `handle` off it, from the pose it was hanging at (`hang`, the part's
 * matrix in the chassis), moving with the car plus a kick off it.
 */
function spawnDebris(handle, id, hang) {
    const parent = handle.group.parent;
    if (!parent) return;
    const geo = debrisGeometry(handle.style, id);
    if (!geo.paint && !geo.trim) return;
    const piece = new THREE.Group();
    piece.name = 'pocabinet-debris-part';
    const painted = geo.paint ? paintedCopy(geo.paint, handle.paint.color) : null;
    if (painted) piece.add(new THREE.Mesh(painted, debrisPaint()));
    if (geo.trim) piece.add(new THREE.Mesh(geo.trim, shared().trim));
    for (const m of piece.children) m.receiveShadow = true;
    // Where the part is now in the world: the chassis, then the hinge it was hanging off.
    handle.group.updateMatrixWorld(true);
    _m.copy(handle.chassis.matrixWorld).multiply(hang || _r.identity())
        .multiply(_r.makeTranslation(geo.centre.x, geo.centre.y, geo.centre.z));
    _m.decompose(piece.position, piece.quaternion, _sc);
    partBounds(handle.style)[id].getSize(_sz);
    const h = handle.last?.h ?? 0, v = handle.last?.v ?? 0;
    const fx = Math.cos(h), fz = Math.sin(h);
    // Out the side it was on (a bumper: off its end as well), up, and still doing most of the car's speed.
    const side = geo.centre.z >= 0 ? 1 : -1;
    const end = Math.abs(geo.centre.x) > 1.4 ? Math.sign(geo.centre.x) : 0;
    const rnd = Math.random;
    const out = 0.8 + rnd() * 1.8, keep = 0.72 + rnd() * 0.18;
    const sideK = end ? 0.35 : 1;
    const vel = new THREE.Vector3(
        fx * v * keep - fz * side * out * sideK + fx * end * out * 0.4,
        1.2 + rnd() * 2.2,
        fz * v * keep + fx * side * out * sideK + fz * end * out * 0.4);
    const spin = new THREE.Vector3((rnd() - 0.5) * 12, (rnd() - 0.5) * 9, (rnd() - 0.5) * 12);
    throwPiece(parent, piece, {
        box: [_sz.x / 2, Math.max(0.03, _sz.y / 2), _sz.z / 2], v: vel, w: spin, e: 0.3,
        owner: handle, floor: handle.group.position.y, dispose: () => painted?.dispose(),
    });
}

class CarHandle {
    constructor(group, chassis, mats, dmg, wheels, style, cones) {
        this.group = group;
        this.chassis = chassis;
        this.mats = mats;               // this car's own materials, all damaged from `dmg`
        this.paint = mats.paint;
        this.tailMat = mats.tail;
        this.cones = cones || [];       // left & right volumetric additive brake light cones
        this.dmg = dmg;                 // the uniforms damageable() shares across them
        this.wheels = wheels;
        this.style = style;             // index into STYLES (the crowd draws by it)
        this.disposed = false;
        this.spin = 0;
        this.steer = 0;
        this.roll = 0;
        this.pitch = 0;
        this.braking = 0;
        this.last = null;
        // Damage as drawn: the zones that took it (sag, HUD), each loose part's knocks and
        // state (0 on, 1 hanging, 2 gone) and hinge, the lamps and the glass.
        this.zones = { front: 0, rear: 0, left: 0, right: 0 };
        this.parts = Array.from({ length: PARTS + 1 }, () => ({ hits: 0, state: 0, hinge: null, angle: 0, phase: Math.random() * 6 }));
        this.lamps = { headL: 0, headR: 0, tailL: 0, tailR: 0 };
        this.lost = 0;                  // bit (id − 1) set once part id is gone: CarCrowd hides it too
        this.scorch = 0;
        this._v = new THREE.Vector3();
        this.applyLights();
    }

    /** Paint colour as '#rrggbb' (debris flakes match the car). */
    get paintHex() {
        return `#${this.paint.color.getHexString()}`;
    }

    /** 0..1: how bent the body looks overall (the HUD reads it online, where the sim's is the server's). */
    get wear() {
        const z = this.zones;
        return Math.min(1, (z.front + z.rear + z.left + z.right) / 3);
    }

    /**
     * A hit at world (x, z), `strength` 0..1, with no direction known (online, from the fx
     * layer): it pushes in toward the middle of the car. Returns false when the car is
     * already as bent as it gets there.
     */
    addDamage(x, z, strength) {
        if (this.disposed) return false;
        const p = this.group.worldToLocal(this._v.set(x, 0.5, z));
        return this.hit(p.x, p.z, -p.x * 0.45, -p.z, strength);
    }

    /**
     * A hit the sim reported (physics.js reportHits): (fwd, side) from the car's centre and
     * (nx, ny) the way it pushed, both in sim units in the car's own frame (+ ahead, + right).
     */
    addHit(fwd, side, nx, ny, strength) {
        if (this.disposed) return false;
        return this.hit(fwd / WS, side / WS, nx, ny, strength);
    }

    /** Dent the body at local (x, z), crushed along local (dx, dz). The car's right is +Z. */
    hit(x, z, dx, dz, strength) {
        const s = Math.min(1, Math.max(0, Number(strength) || 0));
        if (s < 0.05) return false;
        // Onto the body's skin: clamp into its footprint, then out to the nearest face.
        x = Math.max(-1.9, Math.min(1.94, x));
        z = Math.max(-0.83, Math.min(0.83, z));
        if (1.9 - Math.abs(x) < 0.83 - Math.abs(z)) x = Math.sign(x || 1) * 1.9;
        else z = Math.sign(z || 1) * 0.83;
        const y = 0.48;
        const dir = this._v.set(dx, -0.12, dz);
        if (dir.lengthSq() < 1e-6) dir.set(-x, -0.12, -z);
        dir.normalize();

        this.zoneHit(x, z, s);
        // A hard hit by a wheel bends it for good (update() leans it in, toes it out and wobbles it).
        for (const w of this.wheels) {
            const d = Math.hypot(w.pivot.position.x - x, w.pivot.position.z - z);
            if (s > 0.35 && d < 0.9) w.bent = Math.min(1, w.bent + (s - 0.35) * (1 - d / 0.9) * 1.6);
        }

        const P = this.dmg.dentP.value, D = this.dmg.dentD.value;
        const depth = 0.07 + 0.36 * s, radius = 0.3 + 0.55 * s;
        let near = -1, nearD = Infinity, free = -1;
        for (let i = 0; i < MAX_DENTS; i++) {
            if (P[i].w <= 0) { if (free < 0) free = i; continue; }
            const d = Math.hypot(P[i].x - x, P[i].z - z);
            if (d < nearD) { nearD = d; near = i; }
        }
        // Close to an old dent, or nowhere left to put a new one: that dent deepens and widens,
        // and its direction leans toward this hit's.
        if (near >= 0 && (nearD < DENT_MERGE || free < 0)) {
            const p = P[near], q = D[near];
            if (p.w >= 0.6 && q.w >= 1.1) return false;
            const k = depth / (p.w + depth);
            q.x += (dir.x - q.x) * k; q.y += (dir.y - q.y) * k; q.z += (dir.z - q.z) * k;
            const len = Math.hypot(q.x, q.y, q.z) || 1;
            q.set(q.x / len, q.y / len, q.z / len, Math.min(1.1, Math.max(q.w, radius) + 0.05 * s));
            p.w = Math.min(0.6, p.w + depth * 0.6);
            return true;
        }
        P[free].set(x, y, z, depth);
        D[free].set(dir.x, dir.y, dir.z, radius);
        return true;
    }

    /** What a hit at local (x, z) did beyond the dent: zones, loose parts, lamps, glass. */
    zoneHit(x, z, s) {
        const zn = this.zones;
        if (x > 1.0) zn.front += s;
        if (x < -1.0) zn.rear += s;
        if (z < -0.4) zn.left += s;
        if (z > 0.4) zn.right += s;
        const b = partBounds(this.style);
        const knock = (id, amount) => {
            const part = this.parts[id];
            if (!b[id] || part.state === 2 || s < PART_KNOCK) return;
            part.hits += amount;
            const [loose, gone] = PART_LIMITS[id];
            if (part.state === 0 && part.hits >= loose) {
                part.state = 1;
                // It tears free at the end that was hit and hangs off the other.
                const bb = b[id];
                const mirror = id === PART.MIRROR_L || id === PART.MIRROR_R;
                const hz = mirror ? (bb.min.z + bb.max.z > 0 ? bb.min.z : bb.max.z) : (z > 0 ? bb.min.z : bb.max.z);
                part.hinge = new THREE.Vector3((bb.min.x + bb.max.x) / 2, (bb.min.y + bb.max.y) / 2, hz);
                const free = (bb.min.z + bb.max.z) / 2 - hz;
                part.angle = Math.sign(free || 1) * PART_DROOP[id];
            }
            if (part.hits >= gone) this.tearOff(id);
        };
        if (x > 1.45) knock(PART.FRONT, s);
        if (x < -1.45) { knock(PART.REAR, s); knock(PART.TAILGATE, s); }
        if (x < -1.2) knock(PART.WING, s * 0.9);
        if (z < -0.5 && x > 0 && x < 1.5) knock(PART.MIRROR_L, s);
        if (z > 0.5 && x > 0 && x < 1.5) knock(PART.MIRROR_R, s);
        const l = this.lamps;
        if (s > 0.35) {
            if (x > 1.3 && z < 0.1) l.headL = 1;
            if (x > 1.3 && z > -0.1) l.headR = 1;
            if (x < -1.3 && z < 0.1) l.tailL = 1;
            if (x < -1.3 && z > -0.1) l.tailR = 1;
            this.mats.head.userData.lamp.value.set(l.headL, l.headR);
            this.mats.tail.userData.lamp.value.set(l.tailL, l.tailR);
        }
        // The glass only goes from a big hit; a badly bent shell lets a smaller one finish it.
        if (s > 0.55 || (s > 0.3 && this.wear > 1)) this.dmg.crack.value = Math.min(1, this.dmg.crack.value + (s - 0.25) * 0.8);
    }

    /**
     * The sim's word on the car (race.js, every frame): a wreck is scorched, loses what is
     * hanging and sheds a wheel.
     */
    setCondition(wrecked) {
        const target = wrecked ? 1 : 0;
        if (target === this.scorch) return;
        this.scorch = target;
        this.dmg.scorch.value = target;
        if (!wrecked) return;
        for (let id = 1; id <= PARTS; id++) if (this.parts[id].state === 1) this.tearOff(id);
        this.loseWheel();
    }

    /** Part `id` comes off for good: folded away on the car, a rigid body from the pose it hung at. */
    tearOff(id) {
        const part = this.parts[id];
        if (part.state === 2) return;
        part.state = 2;
        this.lost |= 1 << (id - 1);
        const m = this.dmg.parts.value[id - 1];
        const hang = m.clone();
        m.makeScale(0, 0, 0);
        spawnDebris(this, id, hang);
    }

    /**
     * A wreck sheds a wheel (the most bent one; else, half the time, any): it bounces and rolls
     * off across the run-off (debris.js), and the corner it came off sags.
     */
    loseWheel() {
        const parent = this.group.parent;
        if (!parent) return;
        let k = -1, worst = 0.25;
        this.wheels.forEach((w, i) => { if (!w.gone && w.bent > worst) { worst = w.bent; k = i; } });
        if (k < 0 && Math.random() < 0.5) k = Math.floor(Math.random() * this.wheels.length);
        const w = this.wheels[k];
        if (!w || w.gone) return;
        this.group.updateMatrixWorld(true);
        // Its axle (the tyre's Z) on the body's disc axis (its Y).
        const piece = new THREE.Group();
        piece.name = 'pocabinet-debris-wheel';
        const inner = new THREE.Group();
        inner.rotation.x = -Math.PI / 2;
        inner.add(new THREE.Mesh(w.tyre.geometry, w.tyre.material), new THREE.Mesh(w.rim.geometry, w.rim.material));
        for (const m of inner.children) m.receiveShadow = true;
        piece.add(inner);
        w.pivot.getWorldPosition(piece.position);
        w.pivot.getWorldQuaternion(piece.quaternion).multiply(_q.setFromAxisAngle(X_AXIS, Math.PI / 2));
        const h = this.last?.h ?? 0, v = this.last?.v ?? 0;
        const fx = Math.cos(h), fz = Math.sin(h);
        const side = w.pivot.position.z > 0 ? 1 : -1;
        const rnd = Math.random;
        const out = 1.4 + rnd() * 2.2, keep = 0.8 + rnd() * 0.15;
        const thrown = throwPiece(parent, piece, {
            disc: [WHEEL_R, 0.14], e: 0.45, metal: false, owner: this, roll: true, floor: this.group.position.y,
            v: new THREE.Vector3(fx * (v * keep + 0.5) - fz * side * out, 1.6 + rnd() * 2.2, fz * (v * keep + 0.5) + fx * side * out),
            w: new THREE.Vector3((rnd() - 0.5) * 4, (rnd() - 0.5) * 4, (rnd() - 0.5) * 4),
        });
        if (!thrown) return;
        w.gone = true;
        w.pivot.visible = false;
        this.lost |= 1 << (PARTS + k);
        const zn = this.zones;
        if (w.front) zn.front = Math.max(zn.front, 2); else zn.rear = Math.max(zn.rear, 2);
        if (side > 0) zn.right = Math.max(zn.right, 2); else zn.left = Math.max(zn.left, 2);
    }

    /**
     * What the paint picks up (race.js, every rendered frame): `surface` is the sim's SURF_* under
     * the car. Dirt and the water on it build from that and the speed drawn; render only.
     */
    weather(dt, surface) {
        if (!this.disposed) this.livery?.tick(dt, surface, this.last?.v ?? 0);
    }

    /** World points where a hanging part is dragging on the road (sparks), into `out`. */
    dragging(out) {
        for (let id = 1; id <= PARTS; id++) {
            const p = this.parts[id];
            if (p.state !== 1 || (id !== PART.FRONT && id !== PART.REAR)) continue;
            const b = partBounds(this.style)[id];
            const free = this._v.set(p.hinge.x, 0.12, b.min.z + b.max.z - p.hinge.z);
            out.push(this.group.localToWorld(free).clone());
        }
        return out;
    }

    /**
     * Place the car. `snap` = { x, y, heading, speedKmh } (sim units), plus on a track with
     * height { h, pitch, roll }: the road's height (world units), slope and bank under it.
     * Called every rendered frame by race.js; the secondary motion is time-based.
     */
    update(snap) {
        if (this.disposed || !snap) return;
        const now = performance.now();
        const x = snap.x / WS, z = snap.y / WS;
        const speed = (Number(snap.speedKmh) || 0) / 3.6;        // true world m/s (1:1 with WHEEL_R)
        this.group.position.set(x, Number(snap.h) || 0, z);
        // Yaw, then the road's slope about the car's own lateral axis, then its bank about
        // the car's length (+ roll = right side up; the car's right is local +Z).
        this.group.rotation.set(-(Number(snap.roll) || 0), -snap.heading, Number(snap.pitch) || 0, 'YZX');

        if (this.last) {
            const dt = Number(snap.dt) > 0
                ? Math.min(0.05, Math.max(1 / 240, Number(snap.dt)))
                : Math.min(0.05, Math.max(1e-3, (now - this.last.t) / 1000));
            let dh = snap.heading - this.last.h;
            dh = Math.atan2(Math.sin(dh), Math.cos(dh));
            const rawYaw = Math.max(-4.5, Math.min(4.5, dh / dt));
            const rawAccel = Math.max(-22, Math.min(18, (speed - this.last.v) / dt));
            const fFilt = 1 - Math.exp(-dt * 14);
            this._yawRate = (this._yawRate ?? 0) + (rawYaw - (this._yawRate ?? 0)) * fFilt;
            this._accel = (this._accel ?? 0) + (rawAccel - (this._accel ?? 0)) * fFilt;
            const yawRate = this._yawRate;
            const accel = this._accel;
            const k = 1 - Math.exp(-dt * 10);
            const rawSteer = Number(snap.steer) || 0;
            const steerTarget = Math.max(-0.48, Math.min(0.48,
                Math.abs(rawSteer) > 0.01 ? -rawSteer * 0.44 : yawRate * 0.35 * (speed > 0.5 ? 1 : 0)));
            this.steer += (steerTarget - this.steer) * k;
            this.roll += (Math.max(-0.095, Math.min(0.095, -yawRate * speed * 0.0054)) - this.roll) * k;
            this.pitch += (Math.max(-0.072, Math.min(0.072, accel * 0.0040)) - this.pitch) * k;
            const brake = (Number(snap.brake) || 0) > 0.12 || accel < -2.6 ? 1 : 0;
            if (brake !== this.braking) { this.braking = brake; this.applyLights(); }
            // R13: Brake rotor thermal glow under hard braking at speed.
            const targetHeat = brake && speed > 11 ? Math.min(1, (speed - 10) / 38) : 0;
            this.rotorHeat = (this.rotorHeat || 0) + (targetHeat - (this.rotorHeat || 0)) * (1 - Math.exp(-dt * (targetHeat > (this.rotorHeat || 0) ? 5.5 : 1.4)));
            if (this.rotorMat) {
                this.rotorMat.emissiveIntensity = (this.rotorHeat || 0) * 2.4;
                this.rotorMat.color.setHex(this.rotorHeat > 0.25 ? 0x6b2814 : 0x3b3f46);
            }
            // R15: Compression-reactive under-chassis contact AO shadow.
            if (this.shadowMesh?.material) {
                const sComp = Math.max(-0.15, Math.min(0.15, Number(snap.susp) || 0));
                this.shadowMesh.material.opacity = Math.max(0.35, Math.min(0.88, 0.72 + sComp * 1.4));
                const aoScale = 1 - sComp * 0.45;
                this.shadowMesh.scale.set(aoScale, 1, aoScale);
            }
            this.spin -= speed * dt / WHEEL_R;

            // 4-corner visual suspension spring-damper solver (#6): per-wheel load transfer,
            // kerb/sausage hop excitation, and damaged-corner sag.
            const latLoad = Math.max(-1, Math.min(1, yawRate * speed * 0.045));
            const longLoad = Math.max(-1, Math.min(1, accel * 0.055));
            const surf = Number(snap.surface) || 0;
            const kerbHit = (surf === 1 || surf === 2) && speed > 1.5 ? (surf === 2 ? 0.085 : 0.032) : 0;
            const suspBase = Math.max(-0.1, Math.min(0.1, Number(snap.susp) || 0)) * 0.11;
            const tSec = now * 0.001;
            const subSteps = dt > 0.025 ? 2 : 1;
            const sdt = dt / subSteps;
            for (let wi = 0; wi < this.wheels.length; wi++) {
                const w = this.wheels[wi];
                if (w.baseY === undefined) { w.baseY = w.pivot.position.y; w.comp = 0; w.compV = 0; }
                const sideSign = w.pivot.position.z > 0 ? 1 : -1;
                const endSign = w.front ? 1 : -1;
                const bump = kerbHit > 0 ? Math.sin(tSec * (28 + speed * 2.2) + wi * 1.9) * kerbHit : 0;
                const targetComp = suspBase + (-longLoad * endSign * 0.045) + (latLoad * sideSign * 0.04) + bump;
                for (let ss = 0; ss < subSteps; ss++) {
                    const fSpring = (targetComp - w.comp) * 95 - w.compV * 14;
                    w.compV += fSpring * sdt;
                    w.comp = Math.max(-0.11, Math.min(0.11, w.comp + w.compV * sdt));
                }
                w.pivot.position.y = w.baseY + w.comp;
            }
        }
        this.last = { t: now, h: snap.heading, v: speed };
        // A crushed corner sits low: the body sags onto whatever is bent under it (+ x roll
        // drops the right side, + z pitch lifts the nose).
        const zn = this.zones, sag = (v) => Math.min(1, v * 0.5);
        this.chassis.rotation.x = this.roll + 0.035 * (sag(zn.right) - sag(zn.left));
        this.chassis.rotation.z = this.pitch + 0.03 * (sag(zn.rear) - sag(zn.front));
        const suspDrop = Math.max(-0.08, Math.min(0.08, Number(snap.susp) || 0)) * 0.09;
        this.chassis.position.y = -0.04 * Math.max(sag(zn.front), sag(zn.rear), sag(zn.left), sag(zn.right)) - suspDrop;
        for (const w of this.wheels) {
            // The car's right is +Z: a bent wheel leans in at the top, points away from the car
            // and wobbles as it turns.
            const out = w.pivot.position.z > 0 ? -w.bent : w.bent;
            const wobble = Math.sin(this.spin) * w.bent * 0.07;
            w.pivot.rotation.x = out * 0.2 + wobble;
            w.pivot.rotation.y = (w.front ? this.steer : 0) + out * 0.12 + wobble;
            w.tyre.rotation.z = this.spin;
            w.rim.rotation.z = this.spin;
        }
        // Hanging parts flap off their hinges, the harder the faster the car is going.
        const t = now / 1000;
        for (let id = 1; id <= PARTS; id++) {
            const p = this.parts[id];
            if (p.state !== 1) continue;
            const flap = Math.sin(t * 17 + p.phase) * 0.05 * Math.min(1, speed / 6) + Math.sin(t * 5.3 + p.phase) * 0.03;
            const h = p.hinge;
            _m.makeTranslation(h.x, h.y, h.z)
                .multiply(_r.makeRotationX(p.angle + Math.sign(p.angle) * flap))
                .multiply(_r.makeTranslation(-h.x, -h.y, -h.z));
            this.dmg.parts.value[id - 1].copy(_m);
        }
    }

    applyLights() {
        // A smashed lamp stays dark (the shader draws the hole); HDR emissive drives tail bloom & wash (#3).
        this.tailMat.color.copy(TAIL).multiplyScalar(this.braking ? 5.2 : 1.35);
        const coneOp = this.braking ? 0.42 : 0.08;
        const coneScale = this.braking ? 1.2 : 0.55;
        for (let i = 0; i < this.cones.length; i++) {
            const c = this.cones[i];
            const broken = i === 0 ? this.lamps.tailL : this.lamps.tailR;
            c.visible = !broken;
            if (!broken) {
                c.material.opacity = coneOp;
                c.scale.set(coneScale, coneScale, 1);
            }
        }
    }

    setLivery(mode, accentHex = null) {
        this.livery?.setLivery(mode, accentHex);
    }

    dispose() {
        if (this.disposed) return;
        this.disposed = true;
        if (this.group.parent) this.group.parent.remove(this.group);
        for (const m of Object.values(this.mats)) m.dispose();
        for (const c of this.cones) c.material.dispose();
        this.rotorMat?.dispose();
    }
}

/**
 * Build a car and add it to `parent`. Returns a handle with `update(snap)`, `addHit(...)`,
 * `addDamage(x, z, s)`, `setCondition(wrecked)` and `dispose()`.
 * @param {THREE.Object3D} parent
 * @param {{ id?: string, name: string, color?: string, style?: number }} opts  style: any
 *        integer, taken round the body styles (0 = the coupe)
 */
export function mountCar(parent, opts) {
    if (!parent) throw new Error('pocabinet/cars: parent object is required');
    if (!opts || !opts.name) throw new Error('pocabinet/cars: opts.name is required');
    const style = (((opts.style | 0) % STYLES.length) + STYLES.length) % STYLES.length;
    const g = geometry(style);
    const m = shared();

    // The car's damage uniforms, shared by all its chassis materials (damageable()).
    const dmg = {
        dentP: { value: Array.from({ length: MAX_DENTS }, () => new THREE.Vector4(0, 0, 0, 0)) },
        dentD: { value: Array.from({ length: MAX_DENTS }, () => new THREE.Vector4(0, 0, 0, 0)) },
        parts: { value: Array.from({ length: PARTS }, () => new THREE.Matrix4()) },
        crack: { value: 0 },
        scorch: { value: 0 },
    };
    const lamp = (mat) => { mat.userData.lamp = { value: new THREE.Vector2(0, 0) }; return mat; };
    const glass = m.glass.clone();
    const mats = {
        // Satin, not showroom: a thin clearcoat over a rough base, so a field of a hundred
        // reads as paint colours rather than as a hundred mirrors of the sky.
        paint: lamp(new THREE.MeshPhysicalMaterial({
            color: opts.color || '#888888', roughness: 0.58, metalness: 0.15,
            clearcoat: 0.25, clearcoatRoughness: 0.4,
        })),
        glass: lamp(glass),
        trim: lamp(m.trim.clone()),
        head: lamp(new THREE.MeshBasicMaterial({ color: HEAD_DAY.clone() })),
        tail: lamp(new THREE.MeshBasicMaterial({ color: TAIL.clone() })),
    };
    // Only the glass crazes: the others read a crack that stays 0.
    const noCrack = { value: 0 };   // (the glass reads dmg.crack; the other materials a crack that stays 0)
    // Living paint (paint.js) over the dents: dirt, rain, scars and flake on the body; dirt,
    // parallax cabin & rain on the glass; dirt on the trim; clearcoat SSR masks (#3/#5).
    const livMode = opts.livery ?? (opts.id === 'player' ? 0 : Math.abs(paintSeed(opts.id || opts.name) * 10 | 0) % 5);
    const livery = new LivingPaint(paintSeed(opts.id || opts.name), dmg.dentP.value, livMode, opts.liveryAccent || '#f4f6fa');
    for (const [key, mat] of Object.entries(mats)) {
        damageable(mat, key === 'glass' ? dmg : { ...dmg, crack: noCrack }, mat.userData.lamp, { crackable: key === 'glass', scratches: key !== 'paint' });
        if (key === 'paint' || key === 'glass' || key === 'trim') livingPaint(mat, key, livery);
        if (key === 'paint') reflective(mat, CAR_PAINT_REFL);
        else if (key === 'glass') reflective(mat, CAR_GLASS_REFL);
    }

    const group = new THREE.Group();
    group.name = `pocabinet-car-${opts.id || opts.name}`;
    const chassis = new THREE.Group();
    group.add(chassis);

    const add = (geom, mat, parentObj = chassis, cast = true, receive = cast) => {
        const mesh = new THREE.Mesh(geom, mat);
        // The hooks (damageable, livingPaint) read their per-car values off the rendered OBJECT: the
        // shadow pass draws with a derived material that carries no userData of ours.
        Object.assign(mesh.userData, { pcDmg: mat.userData.pcDmg, lamp: mat.userData.lamp, pcPaint: mat.userData.pcPaint });
        mesh.castShadow = cast;
        mesh.receiveShadow = receive;
        parentObj.add(mesh);
        return mesh;
    };
    add(g.fine.paint, mats.paint, chassis, true, true);
    add(g.fine.glass, mats.glass, chassis, false, true);
    add(g.fine.trim, mats.trim, chassis, false, true);
    add(g.head, mats.head, chassis, false, false);
    add(g.tail, mats.tail, chassis, false, false);

    const wheels = [];
    // R13: Inner brake rotor discs that glow incandescent orange under heavy braking.
    const rotorMat = new THREE.MeshStandardMaterial({
        color: 0x3b3f46, roughness: 0.42, metalness: 0.85,
        emissive: new THREE.Color(0xff4810), emissiveIntensity: 0,
    });
    const rotorGeo = m.rotorGeo || (m.rotorGeo = new THREE.CylinderGeometry(WHEEL_R * 0.56, WHEEL_R * 0.56, 0.06, 12).rotateX(Math.PI / 2));
    for (const [x, z, front] of WHEELS) {
        const pivot = new THREE.Group();
        pivot.position.set(x, WHEEL_R, z);
        group.add(pivot);
        const tyre = add(g.tyre, m.tyre, pivot, false, true);
        const rim = add(g.rim, m.rim, pivot, false, true);
        const rotor = new THREE.Mesh(rotorGeo, rotorMat);
        rotor.position.z = z > 0 ? -0.05 : 0.05;
        pivot.add(rotor);
        wheels.push({ pivot, tyre, rim, front, bent: 0 });
    }

    // R13: Driver helmet & dark visor seated inside the greenhouse.
    const helmetGeo = m.helmetGeo || (m.helmetGeo = new THREE.SphereGeometry(0.17, 10, 8));
    const helmetMat = m.helmetMat || (m.helmetMat = new THREE.MeshStandardMaterial({ color: 0xf4f6fa, roughness: 0.25, metalness: 0.2 }));
    const visorGeo = m.visorGeo || (m.visorGeo = new THREE.BoxGeometry(0.14, 0.07, 0.22));
    const visorMat = m.visorMat || (m.visorMat = new THREE.MeshStandardMaterial({ color: 0x0b1020, roughness: 0.12, metalness: 0.9 }));
    const helmet = new THREE.Mesh(helmetGeo, helmetMat);
    helmet.position.set(-0.08, 0.92, -0.26);
    const visor = new THREE.Mesh(visorGeo, visorMat);
    visor.position.set(0.1, 0.02, 0);
    helmet.add(visor);
    chassis.add(helmet);

    const cones = [-0.56, 0.56].map((zOff) => {
        const mat = new THREE.MeshBasicMaterial({
            map: m.coneTex, color: 0xff2b16, transparent: true, opacity: 0.14,
            blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
        });
        const cone = new THREE.Mesh(m.coneGeom, mat);
        cone.rotation.x = -Math.PI * 0.44;
        cone.rotation.z = -Math.PI * 0.5;
        cone.position.set(-2.55, 0.34, zOff);
        cone.renderOrder = 3;
        chassis.add(cone);
        return cone;
    });

    const shadow = new THREE.Mesh(g.shadow, m.shadow);
    shadow.position.y = 0.03;
    shadow.renderOrder = 1;
    group.add(shadow);

    parent.add(group);
    const handle = new CarHandle(group, chassis, mats, dmg, wheels, style, cones);
    handle.livery = livery;
    handle.rotorMat = rotorMat;
    handle.shadowMesh = shadow;
    return handle;
}

export function unmountCar(handle) {
    if (!handle) return;
    handle.dispose();
}

/**
 * Every car that is not drawn in full, as one instanced mesh per body style (for the
 * 100-car field). A full car is fourteen draw calls and as many again in the shadow
 * pass; a hundred of them would take a 29 fps frame to 3. A crowd mesh is the plain body, glass,
 * trim and tyres of its style merged into one geometry: the paint is the instance colour,
 * the rest is baked dark in vertex colour, and it casts its shadow in one call too. A torn-off
 * part or a shed wheel stays gone from a far car and a wreck stays sooted (per-instance aWear: x the lost-part bits, y the scorch).
 * One vec2, not two floats: with position, uv, normal, aPart, color and the instance matrix and colour it is
 * the eighth vertex buffer, WebGPU's default maximum (two floats made nine and the crowd's pipeline failed). race.js
 * fills them each frame from the handles it is not showing (CarHandle.update has already
 * placed them).
 */
export class CarCrowd {
    constructor(parent, max) {
        const shaded = (geom, v) => {
            const c = geom.index ? geom.toNonIndexed() : geom.clone();
            c.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(c.attributes.position.count * 3).fill(v), 3));
            if (!c.attributes.aPart) c.setAttribute('aPart', new THREE.Float32BufferAttribute(new Float32Array(c.attributes.position.count * 2), 2));
            return c;
        };
        this.material = reflective(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.18 }), CROWD_PAINT_REFL);
        // Per instance: the parts it has lost (bit id − 1) fold away, and a wreck is sooted.
        addHook(this.material, 'pocabinet-crowd', () => {
            const aPart = attribute('aPart', 'vec2'), aWear = attribute('aWear', 'vec2');
            const aLost = aWear.x, aScorch = aWear.y;
            const crowdPart = floor(aPart.x.add(0.5));
            const gone = crowdPart.greaterThan(0.5).and(mod(floor(aLost.div(exp2(crowdPart.sub(1)))), 2).greaterThan(0.5));
            const vScorch = varying(aScorch, 'vCrowdScorch');
            return {
                // The parts it has lost fold away; a wreck is sooted.
                position: (p) => select(gone, vec3(0), p),
                color: (c) => vec4(c.rgb.mul(float(1).sub(vScorch.mul(0.55))), c.a),
            };
        });
        this.max = max;
        this.slotCount = STYLES.map(() => 0);
        this.active = STYLES.map(() => new Uint8Array(max));
        this._zeroMatrix = new THREE.Matrix4().makeScale(0, 0, 0);
        this.meshes = STYLES.map((_, style) => {
            const g = geometry(style);
            const parts = [shaded(g.paint, 1), shaded(g.glass, 0.04), shaded(g.trim, 0.07)];
            // Each tyre is a part of its own (PARTS + 1 + k), so a wheel a wreck shed stays off.
            WHEELS.forEach(([x, z], k) => {
                const tyre = shaded(g.tyre, 0.05).translate(x, WHEEL_R, z);
                tyre.attributes.aPart.array.fill(PARTS + 1 + k);
                parts.push(tyre);
            });
            const merged = mergeGeometries(parts);
            merged.setAttribute('aWear', new THREE.InstancedBufferAttribute(new Float32Array(max * 2), 2).setUsage(THREE.DynamicDrawUsage));
            const mesh = new THREE.InstancedMesh(merged, this.material, max);
            for (const p of parts) p.dispose();
            mesh.name = `pocabinet-car-crowd-${style}`;
            mesh.castShadow = true;
            mesh.receiveShadow = true;
            mesh.frustumCulled = false;   // its bounds are wherever the field is
            mesh.count = 0;
            mesh.userData.prevInstanceMatrix = new Float32Array(max * 16);
            parent.add(mesh);
            return mesh;
        });
    }

    begin() {
        for (let s = 0; s < this.active.length; s++) {
            this.active[s].fill(0);
        }
    }

    /** Draw `handle`'s car here this frame (its own group should be hidden). */
    add(handle) {
        const style = handle.style;
        const mesh = this.meshes[style];
        if (handle.disposed) return;
        const idx = handle._crowdSlot !== undefined ? handle._crowdSlot : (handle._crowdSlot = this.slotCount[style]++);
        if (idx >= this.max) return;
        handle.group.updateMatrix();
        mesh.setMatrixAt(idx, handle.group.matrix);
        const pm = handle._prevCrowdM || (handle._prevCrowdM = new THREE.Matrix4().copy(handle.group.matrix));
        pm.toArray(mesh.userData.prevInstanceMatrix, idx * 16);
        pm.copy(handle.group.matrix);
        mesh.setColorAt(idx, handle.paint.color);
        const wear = mesh.geometry.attributes.aWear.array;
        wear[idx * 2] = handle.lost;
        wear[idx * 2 + 1] = handle.scorch;
        this.active[style][idx] = 1;
    }

    end() {
        for (let s = 0; s < this.meshes.length; s++) {
            const m = this.meshes[s];
            const count = this.slotCount[s];
            const act = this.active[s];
            for (let i = 0; i < count; i++) {
                if (!act[i]) m.setMatrixAt(i, this._zeroMatrix);
            }
            m.count = count;
            m.instanceMatrix.needsUpdate = true;
            if (m.instanceColor) m.instanceColor.needsUpdate = true;
            m.geometry.attributes.aWear.needsUpdate = true;
        }
    }

    dispose() {
        for (const m of this.meshes) {
            m.parent?.remove(m);
            m.geometry.dispose();
            m.dispose();
        }
        this.material.dispose();
    }
}
