// Canvas scene renderer for PoRacer: a flat top-down drawing of the race the server is
// running. Lifecycle is owned by index.js; nothing in here listens or schedules, and the only
// thing it fetches is the trackside sprites (see "Trackside props" below).
//
// What sits on top of this scene (car shadows, speed streaks, ambient motes and the minimap)
// lives in fx.js. The road carries no objects and the cars no special effects (owner, 2026-12-02).
import * as Fx from './fx.js';
import { addTrauma } from '../platform/impactBus.js';
import { makeLayer } from '../platform/2d/canvas2d.js';
import { clamp, damp } from '../platform/2d/tween.js';
import { mulberry32 } from '../platform/rng.js';

let centerXY = null;
let centerN = 0, wallsXY = null, wallsM = 0, trackWidth = 0;
let currentTheme = 'circuit';
let parallaxTheme = null;
let grassTheme = null;

let grassTex = null, grassW = 0, grassH = 0, grassDpr = 0;
// Track is cached in WORLD space (origin = bbox min) at a given scale, then
// blitted with a camera offset each frame. trackOriginX/Y is the world
// coordinate that maps to the bitmap's TRACK_MARGIN,TRACK_MARGIN pixel.
const TRACK_MARGIN = 64;
let trackTex = null;
let trackOriginX = 0, trackOriginY = 0, trackScale = 1;
// trackTexCssW/H: the bitmap's size in CSS pixels, which is what the blit needs
// now that its backing store is trackDpr times that. trackReqDpr is the dpr draw()
// last asked for — the rebuild key, kept separate from the trackDpr actually
// granted, because the area budget can hand back less and a key that never
// matches would rebuild the whole track every frame.
let trackTexCssW = 0, trackTexCssH = 0, trackDpr = 0, trackReqDpr = 0;
// World bounding box of the track, for the finish zoom-out.
let boxMinX = 0, boxMinY = 0, boxMaxX = 0, boxMaxY = 0;

let mainCanvas = null, mainCtx = null;
let vignetteTex = null, vignetteW = 0, vignetteH = 0, vignetteDpr = 0;
let parallaxFar = null, parallaxMid = null, parallaxW = 0, parallaxH = 0, parallaxDpr = 0;

// Spectator follow-cam smoothing (demo/no-local-player). Tracks the race
// leader; eased by the same spring as the player camera so leadership changes
// and marshal rescues pan smoothly instead of snapping.
// Finish sequence: performance.now() when the camera started pulling back to frame the
// whole circuit, and where it was looking at that moment. 0 = live camera.
let finishAt = 0, finishFrom = null;

/* ── Camera rig ──────────────────────────────────────────────────────────
   The camera is a spring, not a leash. A hard-locked camera makes every steering
   correction arrive as a lateral jump on screen; a critically damped follow reads
   as weight, and it is what lets the look-ahead, the speed zoom and the drift roll
   below blend into one motion instead of three competing offsets. */
let springX = 0, springY = 0, springScale = 1, springRoll = 0, springReady = false;
let lastDrawAt = 0;
let hitstopUntil = 0;        // a hit freezes the camera for a few dozen ms (see impact())
let weatherWet = 1;          // 1 dry; rain and snow lower it, same as the sim's grip
let lastCars = null;         // the frame's cars, for the minimap

// Background fills are drawn as one tiled pattern each instead of four wrapped
// drawImages; the pattern is cached per bitmap. Null when the engine has no
// DOMMatrix pattern transform (then the four-draw path is used).
const bgPatterns = new Map();
// Ground and parallax are soft gradients: rendering them under full dpr halves the
// fill cost of the largest layers on the frame and is invisible on that content.
const bgScale = () => (Fx.getTier() === 'low' ? 0.5 : 0.75);

const carSprites = new Map();
const profiled = new URLSearchParams(location.search).get('perf') === '1';
const drawProfile = { count: 0, backgroundMs: 0, trackMs: 0, effectsMs: 0, carsMs: 0, totalMs: 0 };
// <html data-motion> is the OS preference OR the player's own switch in the settings sheet.
const calm = () => document.documentElement.dataset.motion === 'reduce'
    || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/**
 * A car just hit something: the impact's weight on the camera (no sparks: the cars carry no
 * effects). `strength` is 0..1 (the damage the hit added, capped).
 */
export function impact(x, y, heading, strength) {
    if (calm()) return;
    addTrauma(0.12 + strength * 0.5);
    // A real hit holds the camera still for a moment before the shake starts to decay. The
    // race clock and the HUD keep running: only the view locks, so a hit reads as force
    // rather than as a dropped frame.
    if (strength > 0.45) hitstopUntil = performance.now() + 55;
}

// ── Trackside props ─────────────────────────────────────────────────────────
// Grandstands by the start, tyre walls round the outside of the tight bends, cones on the
// inside, and trees, rocks, tents and barrels on the ground between. The sprites are Kenney's
// "Racing Pack" (kenney.nl, CC0; licence beside them in img/poracer/). They are scenery only:
// every one is placed clear of every stretch of road, the sim knows nothing about them, and
// they are baked into the track bitmap, so they cost nothing per frame. The cars stay vector
// drawings because a driver's paint and livery are any colour, and the pack's cars are five.
const PROP_SIZE = {   // width on the track, in world units (a car is 32 long)
    tribune_full: 300, tires_red: 24, tires_white: 24, cone_straight: 16, tree_large: 120, tree_small: 78,
    tent_blue: 96, tent_red: 96, rock1: 46, rock2: 38, barrel_blue: 22, barrier_red_race: 84, barrier_white_race: 84,
};
// What is scattered on the open ground, by theme: [sprite, share]. No trees in the city.
const PROP_MIX = {
    circuit: [['tree_large', 4], ['tree_small', 4], ['rock1', 1], ['tent_blue', 1], ['tent_red', 1]],
    desertdustway: [['rock1', 4], ['rock2', 4], ['barrel_blue', 1], ['tent_red', 1], ['tree_small', 1]],
    neonskyline: [['barrier_red_race', 3], ['barrier_white_race', 3], ['barrel_blue', 3], ['tent_blue', 1], ['tent_red', 1]],
    crossfire: [['tree_small', 3], ['tree_large', 2], ['tent_blue', 1], ['tent_red', 1], ['barrel_blue', 2], ['rock2', 2]],
};
const propImgs = {};
let propsState = 0;          // 0 not asked for, 1 loading, 2 loaded (or failed: a missing sprite is skipped)
let props = [];              // [{ name, x, y, rot }] for the current track, in world space

function loadProps() {
    if (propsState || typeof Image === 'undefined') return;
    propsState = 1;
    let left = Object.keys(PROP_SIZE).length;
    for (const name of Object.keys(PROP_SIZE)) {
        const img = new Image();
        // The track bitmap is built without them if they are late, and once more when they land.
        img.onload = img.onerror = () => { if (--left === 0) { propsState = 2; trackTex = null; } };
        img.src = new URL('../../img/poracer/' + name + '.png', import.meta.url).href;
        propImgs[name] = img;
    }
}

/** Place this track's props. Seeded by the theme, so a track looks the same every race. */
function layoutProps() {
    props = [];
    if (!centerXY || centerN < 8) return;
    const half = trackWidth * 0.5, n = centerN;
    const cx = i => centerXY[((i % n) + n) % n * 2], cy = i => centerXY[((i % n) + n) % n * 2 + 1];
    // Distance from a point to the road's centerline, optionally ignoring the stretch round `own`.
    const roadGap = (x, y, own) => {
        let best = 1e12;
        for (let j = 0; j < n; j++) {
            if (own >= 0) { const apart = Math.abs(j - own); if (Math.min(apart, n - apart) < 12) continue; }
            const dx = centerXY[j * 2] - x, dy = centerXY[j * 2 + 1] - y, d = dx * dx + dy * dy;
            if (d < best) best = d;
        }
        return Math.sqrt(best);
    };
    const free = (x, y, r) => props.every(p => Math.hypot(p.x - x, p.y - y) > r + PROP_SIZE[p.name] * 0.5);
    const heading = i => Math.atan2(cy(i + 1) - cy(i - 1), cx(i + 1) - cx(i - 1));
    const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));

    // Grandstands: one each side of the road a little way past the line, facing it.
    const standDepth = PROP_SIZE.tribune_full * 223 / 448;
    const at = Math.round(n * 0.035), h0 = heading(at), nx = -Math.sin(h0), ny = Math.cos(h0);
    for (const side of [-1, 1]) {
        const off = half + 26 + standDepth * 0.5, x = cx(at) + nx * off * side, y = cy(at) + ny * off * side;
        const ends = [-1, 0, 1].map(k => [x + Math.cos(h0) * k * 130, y + Math.sin(h0) * k * 130]);
        if (ends.every(e => roadGap(e[0], e[1], at) > half + standDepth * 0.5 + 10)) {
            props.push({ name: 'tribune_full', x, y, rot: h0 + (side > 0 ? Math.PI : 0) });
        }
    }

    // Tyre walls and cones. A bend is "tight" when the road turns more than 0.2 rad over the
    // six nodes round a point; tyres go a stack every 26 units round its outside, a cone every
    // 70 on the inside kerb.
    let sinceTyre = 1e9, sinceCone = 1e9, colour = 0;
    for (let i = 0; i < n; i++) {
        const step = Math.hypot(cx(i + 1) - cx(i), cy(i + 1) - cy(i));
        sinceTyre += step; sinceCone += step;
        const turn = wrap(heading(i + 3) - heading(i - 3));
        if (Math.abs(turn) < 0.2) continue;
        const h = heading(i), ox = -Math.sin(h), oy = Math.cos(h), out = turn > 0 ? -1 : 1;   // the normal points right
        if (sinceTyre >= 26) {
            const x = cx(i) + ox * out * (half + 22), y = cy(i) + oy * out * (half + 22);
            if (roadGap(x, y, i) > half + 24 && free(x, y, 12)) {
                props.push({ name: (colour++ & 1) ? 'tires_white' : 'tires_red', x, y, rot: 0 });
                sinceTyre = 0;
            }
        }
        if (sinceCone >= 70) {
            const x = cx(i) - ox * out * (half + 14), y = cy(i) - oy * out * (half + 14);
            if (roadGap(x, y, i) > half + 18 && free(x, y, 8)) {
                props.push({ name: 'cone_straight', x, y, rot: 0 });
                sinceCone = 0;
            }
        }
    }

    // Scatter on the open ground: inside the track's own bounding box plus a margin, never
    // nearer the road than its own half width plus 50.
    const mix = PROP_MIX[currentTheme] || PROP_MIX.circuit;
    const total = mix.reduce((s, m) => s + m[1], 0);
    let seed = 7; for (let i = 0; i < currentTheme.length; i++) seed = Math.imul(seed ^ currentTheme.charCodeAt(i), 16777619);
    const rng = mulberry32(seed);
    let minX = 1e9, minY = 1e9, maxX = -1e9, maxY = -1e9;
    for (let i = 0; i < n; i++) { minX = Math.min(minX, cx(i)); maxX = Math.max(maxX, cx(i)); minY = Math.min(minY, cy(i)); maxY = Math.max(maxY, cy(i)); }
    const pad = trackWidth * 0.9;
    minX -= pad; minY -= pad; maxX += pad; maxY += pad;
    const want = Math.min(70, Math.round((maxX - minX) * (maxY - minY) / 62000));
    for (let tries = 0, placed = 0; tries < want * 12 && placed < want; tries++) {
        let pick = rng() * total, name = mix[0][0];
        for (const m of mix) { pick -= m[1]; if (pick <= 0) { name = m[0]; break; } }
        const r = PROP_SIZE[name] * 0.5, x = minX + r + rng() * (maxX - minX - 2 * r), y = minY + r + rng() * (maxY - minY - 2 * r);
        const rot = name.startsWith('tent') ? Math.floor(rng() * 4) * Math.PI / 2 : rng() * Math.PI * 2;
        if (roadGap(x, y, -1) < half + 50 + r || !free(x, y, r + 14)) continue;
        props.push({ name, x, y, rot });
        placed++;
    }
}

function drawProps(g, scale) {
    if (propsState !== 2) return;
    // The night track's ground is nearly black; daylight sprites at full strength would glow on it.
    g.globalAlpha = currentTheme === 'neonskyline' ? 0.72 : 1;
    for (const p of props) {
        const img = propImgs[p.name];
        if (!img || !img.naturalWidth) continue;
        const w = PROP_SIZE[p.name] * scale, h = w * img.naturalHeight / img.naturalWidth;
        const [x, y] = trackTx(p.x, p.y);
        g.save();
        g.translate(x, y);
        // Soft directional radial sun-cast ground shadow under props (stronger for tall structures).
        if (PROP_SIZE[p.name] >= 24) {
            const tall = PROP_SIZE[p.name] >= 70;
            const ox = w * (tall ? 0.09 : 0.06), oy = h * (tall ? 0.11 : 0.08);
            const rx = w * 0.54, ry = h * 0.52;
            const sh = g.createRadialGradient(ox, oy, rx * 0.15, ox, oy, Math.max(rx, ry));
            sh.addColorStop(0, tall ? 'rgba(0,0,0,0.32)' : 'rgba(0,0,0,0.22)');
            sh.addColorStop(0.65, tall ? 'rgba(0,0,0,0.16)' : 'rgba(0,0,0,0.09)');
            sh.addColorStop(1, 'rgba(0,0,0,0)');
            g.save();
            g.rotate(p.rot);
            g.fillStyle = sh;
            g.beginPath();
            g.ellipse(ox, oy, rx, ry, 0, 0, Math.PI * 2);
            g.fill();
            g.restore();
        }
        g.rotate(p.rot);
        g.drawImage(img, -w / 2, -h / 2, w, h);
        g.restore();
    }
    g.globalAlpha = 1;
}

function project(x, y, camX, camY, scale, w, h) {
    return [w * 0.5 + (x - camX) * scale, h * 0.5 + (y - camY) * scale];
}
function createOffscreen(w, h) {
    if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
    const c = document.createElement('canvas'); c.width = w; c.height = h; return c;
}

// Full-screen layers (grass, both parallax planes, fog, vignette)
// are cached as offscreen bitmaps and blitted with drawImage(tex, 0, 0, w, h).
// `w`/`h` are CSS pixels — draw() takes them from the stage view, which is
// clientWidth/clientHeight — while the destination context carries a
// setTransform(dpr, ...). A bitmap built at the CSS size would be stretched over
// w*dpr x h*dpr device pixels and the browser would upscale it. Those layers cover
// essentially the whole frame, so on any HiDPI screen the picture would read as out
// of focus even though the track and cars (vector-drawn straight into the
// scaled context) stay sharp. It would be worst where it is most visible: the
// spectator camera frames mostly background.
//
// So build them at the BACKING-STORE size and pre-apply the same dpr transform,
// so every drawing call below still works in CSS units and the blit lands 1:1
// on device pixels. dpr belongs in each layer's cache key too — a window
// dragged between monitors of different scaling changes it without changing
// the CSS size, which would otherwise keep a stale, wrong-resolution bitmap.

/** Backing-store pixels per CSS pixel for the context being drawn into. The
 *  canvas element is the single source of truth here, so this cannot drift
 *  from whatever resize() last decided (see PoCanvasDpr). */
function dprOf(g, w) {
    const c = g && g.canvas;
    return (c && w > 0 && c.width > 0) ? c.width / w : 1;
}

/**
 * A background layer is a viewport-sized tile drawn up to four times to wrap it. One tiled
 * pattern fill does the same in a single call, which is most of the frame's fill-rate on a
 * flat background. Falls back to null where the engine cannot scale a pattern, and the caller
 * keeps the four draws.
 */
function tiledPattern(g, tex, key, texDpr) {
    const k = key + '|' + texDpr + '|' + currentTheme;
    const hit = bgPatterns.get(k);
    if (hit !== undefined) return hit;
    let pat = null;
    try {
        pat = g.createPattern(tex, 'repeat');
        if (!pat || typeof pat.setTransform !== 'function' || typeof DOMMatrix === 'undefined') pat = null;
        // The bitmap is texDpr device pixels per CSS pixel; the pattern must lay it out at
        // its CSS size, so undo that scale in the pattern's own matrix.
        if (pat) pat.setTransform(new DOMMatrix([1 / texDpr, 0, 0, 1 / texDpr, 0, 0]));
    } catch { pat = null; }
    bgPatterns.set(k, pat);
    return pat;
}

function blitTiled(g, tex, key, texDpr, offX, offY, w, h, alpha) {
    if (!tex) return;
    const pat = tiledPattern(g, tex, key, texDpr);
    if (pat) {
        g.globalAlpha = alpha;
        g.fillStyle = pat;
        // The pattern is anchored at the origin, so filling from the negative offset covers the
        // viewport exactly where the four wrapped draws would have put the bitmap.
        g.fillRect(-offX, -offY, w, h);
        g.globalAlpha = 1;
        return;
    }
    g.globalAlpha = alpha;
    for (const dx of [0, w]) for (const dy of [0, h]) g.drawImage(tex, dx - offX, dy - offY, w, h);
    g.globalAlpha = 1;
}

// ── Parallax layers ────────────────────────────────────────────────────────
function ensureParallaxLayers(w, h, dpr) {
    const bdpr = Math.max(0.5, dpr * bgScale());
    if (parallaxW === w && parallaxH === h && parallaxDpr === bdpr && parallaxFar && parallaxMid && parallaxTheme === currentTheme) return;
    parallaxW = w; parallaxH = h; parallaxDpr = bdpr; parallaxTheme = currentTheme;
    const farLayer = makeLayer(w, h, bdpr);
    const farOff = farLayer.canvas;
    const farCtx = farLayer.ctx;

    if (currentTheme === 'neonskyline') {
        const farGrad = farCtx.createLinearGradient(0, 0, 0, h);
        farGrad.addColorStop(0, 'rgba(6, 8, 16, 0.9)'); farGrad.addColorStop(1, 'rgba(22, 10, 36, 0.95)');
        farCtx.fillStyle = farGrad; farCtx.fillRect(0, 0, w, h);
        const rng = mulberry32(101);
        for (let i = 0; i < 26; i++) {
            const bw = 24 + rng() * 50, bx = rng() * (w + 40) - 20, bh = 60 + rng() * 120, by = h - bh;
            farCtx.fillStyle = 'rgba(12, 16, 28, 0.85)'; farCtx.fillRect(bx, by, bw, bh);
            const neonCol = rng() > 0.5 ? 'rgba(0, 240, 255, 0.7)' : 'rgba(255, 0, 128, 0.7)';
            farCtx.fillStyle = neonCol; farCtx.fillRect(bx + bw * 0.45, by - 10, 3, 10);
            for (let wy = by + 8; wy < h - 10; wy += 12) {
                for (let wx = bx + 4; wx < bx + bw - 4; wx += 9) {
                    if (rng() > 0.65) {
                        farCtx.fillStyle = rng() > 0.4 ? 'rgba(0, 240, 255, 0.4)' : 'rgba(255, 230, 100, 0.45)';
                        farCtx.fillRect(wx, wy, 3, 5);
                    }
                }
            }
        }
        parallaxFar = farOff;

        const midLayer = makeLayer(w, h, bdpr);
        const midOff = midLayer.canvas;
        const midCtx = midLayer.ctx;
        const rng2 = mulberry32(202);
        for (let i = 0; i < 18; i++) {
            const mx = rng2() * w, my = h * 0.35 + rng2() * (h * 0.45), mw = 30 + rng2() * 50, mh = 12 + rng2() * 18;
            midCtx.fillStyle = 'rgba(18, 22, 38, 0.7)'; midCtx.fillRect(mx, my, mw, mh);
            midCtx.strokeStyle = rng2() > 0.5 ? 'rgba(0, 240, 255, 0.6)' : 'rgba(255, 0, 128, 0.6)';
            midCtx.lineWidth = 1.5; midCtx.strokeRect(mx, my, mw, mh);
        }
        parallaxMid = midOff;
    } else if (currentTheme === 'desertdustway') {
        const farGrad = farCtx.createLinearGradient(0, 0, 0, h);
        farGrad.addColorStop(0, 'rgba(90, 48, 20, 0.5)'); farGrad.addColorStop(0.5, 'rgba(145, 85, 38, 0.6)'); farGrad.addColorStop(1, 'rgba(185, 115, 55, 0.7)');
        farCtx.fillStyle = farGrad; farCtx.fillRect(0, 0, w, h);
        farCtx.fillStyle = 'rgba(100, 52, 22, 0.65)';
        const rng = mulberry32(303);
        for (let i = 0; i < 16; i++) {
            const tx = rng() * (w + 100) - 50, ty = h * 0.35 + rng() * (h * 0.35), tw = 60 + rng() * 100;
            farCtx.beginPath(); farCtx.moveTo(tx - tw * 0.5, h); farCtx.lineTo(tx - tw * 0.32, ty); farCtx.lineTo(tx + tw * 0.32, ty); farCtx.lineTo(tx + tw * 0.5, h); farCtx.closePath(); farCtx.fill();
        }
        parallaxFar = farOff;

        const midLayer = makeLayer(w, h, bdpr);
        const midOff = midLayer.canvas;
        const midCtx = midLayer.ctx;
        midCtx.fillStyle = 'rgba(125, 70, 30, 0.45)';
        const rng2 = mulberry32(404);
        for (let i = 0; i < 40; i++) { midCtx.beginPath(); midCtx.arc(rng2() * w, rng2() * h, 5 + rng2() * 15, 0, Math.PI * 2); midCtx.fill(); }
        parallaxMid = midOff;
    } else {
        const farGrad = farCtx.createLinearGradient(0, 0, 0, h);
        farGrad.addColorStop(0, 'rgba(8,20,12,0.3)'); farGrad.addColorStop(1, 'rgba(4,10,6,0.5)');
        farCtx.fillStyle = farGrad; farCtx.fillRect(0, 0, w, h);
        farCtx.fillStyle = 'rgba(15,35,20,0.4)';
        const rng = mulberry32(42);
        for (let i = 0; i < 40; i++) { const tx = rng() * w, ty = rng() * h * 0.6 + h * 0.2, th = 20 + rng() * 40, tw = 10 + rng() * 15; farCtx.beginPath(); farCtx.moveTo(tx, ty); farCtx.lineTo(tx - tw, ty + th); farCtx.lineTo(tx + tw, ty + th); farCtx.closePath(); farCtx.fill(); }
        parallaxFar = farOff;

        const midLayer = makeLayer(w, h, bdpr);
        const midOff = midLayer.canvas;
        const midCtx = midLayer.ctx;
        midCtx.fillStyle = 'rgba(20,50,30,0.25)';
        const rng2 = mulberry32(99);
        for (let i = 0; i < 60; i++) { midCtx.beginPath(); midCtx.arc(rng2() * w, rng2() * h, 4 + rng2() * 12, 0, Math.PI * 2); midCtx.fill(); }
        midCtx.fillStyle = 'rgba(60,65,70,0.2)';
        for (let i = 0; i < 25; i++) { midCtx.fillRect(rng2() * w, rng2() * h, 3 + rng2() * 5, 2 + rng2() * 3); }
        parallaxMid = midOff;
    }
}

function drawVignette(g, w, h, dpr) {
    if (!vignetteTex || vignetteW !== w || vignetteH !== h || vignetteDpr !== dpr) {
        vignetteW = w; vignetteH = h; vignetteDpr = dpr;
        const layer = makeLayer(w, h, dpr);
        vignetteTex = layer.canvas;
        const vc = layer.ctx;
        const vg = vc.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.3, w / 2, h / 2, Math.max(w, h) * 0.8);
        vg.addColorStop(0, 'rgba(0,0,0,0)'); vg.addColorStop(1, 'rgba(0,0,0,0.6)');
        vc.fillStyle = vg; vc.fillRect(0, 0, w, h);
    }
    g.drawImage(vignetteTex, 0, 0, w, h);
}

// ── Ground ─────────────────────────────────────────────────────────────────
// All four ground layers wrap seamlessly across all 4 edges when tiled by
// blitTiled() — no viewport-centered radial gradients (drawVignette handles edge
// darkening in screen space).
function ensureGrass(w, h, dpr) {
    const bdpr = Math.max(0.5, dpr * bgScale());
    if (grassTex && grassW === w && grassH === h && grassDpr === bdpr && grassTheme === currentTheme) return;
    const layer = makeLayer(w, h, bdpr), off = layer.canvas, g = layer.ctx;
    grassDpr = bdpr; grassTheme = currentTheme;

    if (currentTheme === 'neonskyline') {
        g.fillStyle = '#080a12';
        g.fillRect(0, 0, w, h);

        const cols = Math.max(8, Math.round(w / 40));
        const rows = Math.max(6, Math.round(h / 40));
        const sx = w / cols, sy = h / rows;

        g.strokeStyle = 'rgba(0, 240, 255, 0.09)';
        g.lineWidth = 1;
        g.beginPath();
        for (let i = 0; i < cols; i++) {
            const x = i * sx + 0.5;
            g.moveTo(x, 0); g.lineTo(x, h);
        }
        for (let j = 0; j < rows; j++) {
            const y = j * sy + 0.5;
            g.moveTo(0, y); g.lineTo(w, y);
        }
        g.stroke();

        g.fillStyle = 'rgba(255, 0, 128, 0.16)';
        for (let j = 0; j < rows; j += 2) {
            for (let i = 0; i < cols; i += 2) {
                g.fillRect(i * sx - 1.5, j * sy - 1.5, 3, 3);
            }
        }
    } else if (currentTheme === 'desertdustway') {
        g.fillStyle = '#7d5027';
        g.fillRect(0, 0, w, h);

        // Periodic wind-rippled sand strata (integer cycles along y so wrap seams vanish).
        const waves = Math.max(6, Math.round(h / 44));
        g.lineWidth = 1.5;
        for (let y = 0; y < h; y += 3) {
            const phase = (y / h) * Math.PI * 2 * waves;
            const s = Math.sin(phase);
            g.fillStyle = s > 0
                ? `rgba(240, 195, 130, ${(0.055 * s).toFixed(3)})`
                : `rgba(60, 30, 10, ${(0.065 * -s).toFixed(3)})`;
            g.fillRect(0, y, w, 3);
        }

        const rng = mulberry32(515);
        for (let i = 0; i < 420; i++) {
            const px = rng() * w, py = rng() * h, sz = 1.5 + rng() * 2.2;
            g.fillStyle = rng() > 0.45 ? 'rgba(245, 208, 148, 0.16)' : 'rgba(72, 38, 16, 0.22)';
            g.fillRect(px, py, sz, sz);
        }
    } else if (currentTheme === 'crossfire') {
        g.fillStyle = '#334a35';
        g.fillRect(0, 0, w, h);

        const cols = Math.max(8, Math.round(w / 52));
        const rows = Math.max(6, Math.round(h / 52));
        const sx = w / cols, sy = h / rows;
        const rng = mulberry32(717);

        for (let j = 0; j < rows; j++) {
            for (let i = 0; i < cols; i++) {
                const shade = rng();
                g.fillStyle = shade > 0.55
                    ? 'rgba(255, 255, 255, 0.028)'
                    : shade < 0.35 ? 'rgba(0, 0, 0, 0.045)' : 'rgba(0, 0, 0, 0)';
                g.fillRect(i * sx, j * sy, sx, sy);
            }
        }

        g.strokeStyle = 'rgba(255, 255, 255, 0.055)';
        g.lineWidth = 1;
        g.beginPath();
        for (let i = 0; i < cols; i++) {
            const x = i * sx + 0.5;
            g.moveTo(x, 0); g.lineTo(x, h);
        }
        for (let j = 0; j < rows; j++) {
            const y = j * sy + 0.5;
            g.moveTo(0, y); g.lineTo(w, y);
        }
        g.stroke();
    } else {
        g.fillStyle = '#153d21';
        g.fillRect(0, 0, w, h);

        // Even integer count of mown lawn stripes so opposite horizontal edges match identically.
        const stripePairs = Math.max(4, Math.round(w / 140));
        const stripeW = w / (stripePairs * 2);
        g.fillStyle = 'rgba(130, 210, 125, 0.042)';
        for (let i = 0; i < stripePairs; i++) {
            g.fillRect(i * 2 * stripeW, 0, stripeW, h);
        }

        // Seeded organic turf tufts & subtle dark clover patches.
        const rng = mulberry32(313);
        for (let i = 0; i < 620; i++) {
            const px = rng() * w, py = rng() * h;
            const s = rng() > 0.8 ? 3 : 2;
            g.fillStyle = rng() > 0.42
                ? 'rgba(142, 214, 128, 0.09)'
                : 'rgba(8, 28, 14, 0.16)';
            g.fillRect(px, py, s, s);
        }
    }
    grassTex = off; grassW = w; grassH = h;
}

// Reusable 64x64 procedural asphalt aggregate grain tile for track bitmap baking.
let asphaltGrainTex = null;
function getAsphaltGrain() {
    if (asphaltGrainTex) return asphaltGrainTex;
    const c = createOffscreen(64, 64);
    const ctx = c.getContext('2d');
    const rng = mulberry32(909);
    for (let y = 0; y < 64; y += 2) {
        for (let x = 0; x < 64; x += 2) {
            const v = rng();
            if (v > 0.52) {
                ctx.fillStyle = `rgba(255,255,255,${(0.03 + (v - 0.52) * 0.14).toFixed(3)})`;
                ctx.fillRect(x, y, 2, 2);
            } else if (v < 0.38) {
                ctx.fillStyle = `rgba(0,0,0,${(0.05 + (0.38 - v) * 0.18).toFixed(3)})`;
                ctx.fillRect(x, y, 2, 2);
            }
        }
    }
    asphaltGrainTex = c;
    return c;
}

// ── Track bitmap ───────────────────────────────────────────────────────────
//
// PERF: The track is rasterized ONCE into a world-space offscreen bitmap
// (sized to the track bounding box + margin, at the current `scale`). The
// camera no longer invalidates it; each frame we just blit the bitmap with
// a camera-relative offset (see draw()). Previously this redrew ~156-point
// polylines every frame because the follow-camera pans continuously, which
// defeated the cache entirely. Now it only rebuilds when geometry or zoom
// (scale) changes.
function trackTx(x, y) {
    // World -> track-texture pixel space (fixed origin at the bbox min).
    return [(x - trackOriginX) * trackScale + TRACK_MARGIN, (y - trackOriginY) * trackScale + TRACK_MARGIN];
}
function buildTrackBitmap(scale, dpr) {
    if (!centerXY) return;

    // World bounding box of the centerline (+0.92 inset used by patches).
    let minX = 1e9, minY = 1e9, maxX = -1e9, maxY = -1e9;
    for (let i = 0; i < centerN; i++) {
        const x = centerXY[i * 2], y = centerXY[i * 2 + 1];
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
    }
    // Pad by half track width so curbs/rumble strips fit inside the bitmap.
    const pad = trackWidth;
    minX -= pad; minY -= pad; maxX += pad; maxY += pad;

    trackOriginX = minX; trackOriginY = minY; trackScale = scale;
    boxMinX = minX; boxMinY = minY; boxMaxX = maxX; boxMaxY = maxY;
    const texW = Math.max(1, Math.ceil((maxX - minX) * scale + TRACK_MARGIN * 2));
    const texH = Math.max(1, Math.ceil((maxY - minY) * scale + TRACK_MARGIN * 2));

    // Same CSS-vs-device mismatch as the full-screen layers, and the one that hurt
    // most: the asphalt, curbs and rumble strips ARE the subject of the frame. The
    // blit below (see draw()) had no destination size, so one bitmap pixel became
    // one CSS pixel and the whole track was upscaled by dpr.
    //
    // Unlike those layers this bitmap is sized to the track's bounding box at the
    // current zoom, not to the viewport, so it can be far larger than the screen —
    // squaring dpr into it without a limit risks a canvas the browser refuses to
    // allocate, and a failed allocation here means no track at all. Cap the
    // resolution by area, including ratios below 1x when necessary; the
    // texture keeps its CSS-space coordinate system either way, so nothing below
    // this line needs to know which happened.
    const TRACK_TEX_BUDGET = 24e6;   // ~24 Mpx, comfortably inside browser limits
    // The viewport pixel budget can grant less than 1x; retain that ratio as the
    // cache key so draw() does not rebuild the track on every frame.
    const reqDpr = dpr > 0 ? dpr : 1;
    let texDpr = reqDpr;
    const over = (texW * texH * texDpr * texDpr) / TRACK_TEX_BUDGET;
    if (over > 1) texDpr /= Math.sqrt(over);
    trackDpr = texDpr;          // what we actually got
    trackReqDpr = reqDpr;       // what draw() asked for; the rebuild key
    trackTexCssW = texW; trackTexCssH = texH;

    const off = createOffscreen(Math.max(1, Math.round(texW * texDpr)), Math.max(1, Math.round(texH * texDpr)));
    const g = off.getContext('2d');
    g.setTransform(texDpr, 0, 0, texDpr, 0, 0);
    const wpx = trackWidth * scale;

    // The road is the centerline stroked at track width; its edges are the kerbs peeking out
    // from under it. Filling the centerline polygon instead would make the infield asphalt
    // and the road nothing but the kerb strokes: white and red, which reads as a pink track
    // around a grey lake. The gradient is built here and laid down after the kerbs below.
    const grad = g.createLinearGradient(0, 0, texW, texH);
    if (currentTheme === 'neonskyline') {
        grad.addColorStop(0, '#161922'); grad.addColorStop(0.5, '#10121a'); grad.addColorStop(1, '#090b10');
    } else if (currentTheme === 'desertdustway') {
        grad.addColorStop(0, '#554230'); grad.addColorStop(0.5, '#423324'); grad.addColorStop(1, '#2f2216');
    } else if (currentTheme === 'crossfire') {
        grad.addColorStop(0, '#474b52'); grad.addColorStop(0.5, '#383c43'); grad.addColorStop(1, '#2b2f36');
    } else {
        grad.addColorStop(0, '#3d424a'); grad.addColorStop(0.5, '#2a2e36'); grad.addColorStop(1, '#1f242c');
    }

    // Soft turf drop-edge, rumble strips + kerbs, crisp shoulder lines, road asphalt + aggregate grain
    g.save();
    g.beginPath();
    for (let i = 0; i <= centerN; i++) { const [sx, sy] = trackTx(centerXY[(i % centerN) * 2], centerXY[(i % centerN) * 2 + 1]); if (i === 0) g.moveTo(sx, sy); else g.lineTo(sx, sy); }
    g.closePath();
    g.lineJoin = 'round'; g.lineCap = 'round';
    g.strokeStyle = 'rgba(0,0,0,0.34)'; g.lineWidth = wpx + 22; g.stroke();
    if (currentTheme === 'neonskyline') {
        g.strokeStyle = '#ff007f'; g.lineWidth = wpx + 14; g.stroke();
        g.strokeStyle = '#00f0ff'; g.lineWidth = wpx + 10; g.stroke();
        g.lineCap = 'butt'; g.setLineDash([16, 16]); g.strokeStyle = '#ff007f'; g.lineWidth = wpx + 10; g.stroke(); g.setLineDash([]);
    } else if (currentTheme === 'desertdustway') {
        g.strokeStyle = '#b85d19'; g.lineWidth = wpx + 14; g.stroke();
        g.strokeStyle = '#f3cf7a'; g.lineWidth = wpx + 10; g.stroke();
        g.lineCap = 'butt'; g.setLineDash([16, 16]); g.strokeStyle = '#b85d19'; g.lineWidth = wpx + 10; g.stroke(); g.setLineDash([]);
    } else if (currentTheme === 'crossfire') {
        // Hazard kerbs, yellow and black: this is the track where the road crosses itself.
        g.strokeStyle = '#16181c'; g.lineWidth = wpx + 14; g.stroke();
        g.strokeStyle = '#f2c230'; g.lineWidth = wpx + 10; g.stroke();
        g.lineCap = 'butt'; g.setLineDash([16, 16]); g.strokeStyle = '#16181c'; g.lineWidth = wpx + 10; g.stroke(); g.setLineDash([]);
    } else {
        g.strokeStyle = '#cc2222'; g.lineWidth = wpx + 14; g.stroke();
        g.strokeStyle = '#ffffff'; g.lineWidth = wpx + 10; g.stroke();
        g.lineCap = 'butt'; g.setLineDash([16, 16]); g.strokeStyle = '#cc2222'; g.lineWidth = wpx + 10; g.stroke(); g.setLineDash([]);
    }
    g.strokeStyle = 'rgba(255,255,255,0.18)'; g.lineWidth = wpx; g.stroke();
    g.strokeStyle = grad; g.lineWidth = Math.max(2, wpx - 3); g.stroke();
    const grainPat = g.createPattern(getAsphaltGrain(), 'repeat');
    if (grainPat) {
        g.strokeStyle = grainPat;
        g.lineWidth = Math.max(2, wpx - 3);
        g.stroke();
    }
    g.restore();

    // Barrier lines: static, so they are baked here instead of stroked every frame. A wall
    // segment that lies on another stretch of road is left out: on the figure-8 each loop's
    // barriers run straight across the other loop at the crossing, where the sim has no wall
    // (it only keeps a car within the width of the stretch it is on) and the lines drew an X.
    if (wallsM > 0) {
        const reach = (trackWidth * 0.5 - 6) ** 2;
        const onOtherRoad = (x, y, own) => {
            for (let j = 0; j < centerN; j++) {
                const apart = Math.abs(j - own);
                if (Math.min(apart, centerN - apart) < 12) continue;
                const dx = centerXY[j * 2] - x, dy = centerXY[j * 2 + 1] - y;
                if (dx * dx + dy * dy < reach) return true;
            }
            return false;
        };
        g.strokeStyle = 'rgba(255,80,80,0.3)'; g.lineWidth = 2; g.lineCap = 'round';
        g.beginPath();
        for (let i = 0; i < wallsM; i++) {
            // Two walls per centerline segment, in order (PoRacerTrackRegistry.GenerateWalls).
            if (onOtherRoad((wallsXY[i * 4] + wallsXY[i * 4 + 2]) / 2, (wallsXY[i * 4 + 1] + wallsXY[i * 4 + 3]) / 2, i >> 1)) continue;
            const [x1, y1] = trackTx(wallsXY[i * 4], wallsXY[i * 4 + 1]);
            const [x2, y2] = trackTx(wallsXY[i * 4 + 2], wallsXY[i * 4 + 3]);
            g.moveTo(x1, y1); g.lineTo(x2, y2);
        }
        g.stroke();
    }

    // Centerline
    g.setLineDash([14, 14]);
    if (currentTheme === 'neonskyline') {
        g.strokeStyle = 'rgba(0,240,255,0.7)'; g.shadowColor = '#00f0ff'; g.shadowBlur = 6; g.lineWidth = 2.5;
    } else if (currentTheme === 'desertdustway') {
        g.strokeStyle = 'rgba(240,225,180,0.5)'; g.shadowBlur = 0; g.lineWidth = 2;
    } else {
        g.strokeStyle = 'rgba(255,255,255,0.55)'; g.shadowBlur = 0; g.lineWidth = 2;
    }
    g.beginPath();
    for (let i = 0; i < centerN; i++) { const [sx, sy] = trackTx(centerXY[i * 2], centerXY[i * 2 + 1]); if (i === 0) g.moveTo(sx, sy); else g.lineTo(sx, sy); }
    g.closePath(); g.stroke(); g.setLineDash([]); g.shadowBlur = 0;

    // Start/finish
    const [ax, ay] = trackTx(centerXY[0], centerXY[1]);
    const [bx, by] = trackTx(centerXY[2], centerXY[3]);
    const ddx = bx - ax, ddy = by - ay, llen = Math.hypot(ddx, ddy) || 1;
    const nx = -ddy / llen, ny = ddx / llen, half = wpx * 0.5;
    drawProps(g, scale);
    for (let i = 0; i < 10; i++) { const t0 = i / 10, t1 = (i + 1) / 10; g.fillStyle = (i % 2 === 0) ? '#fff' : '#111'; g.beginPath(); g.moveTo(ax + nx * (-half + t0 * wpx), ay + ny * (-half + t0 * wpx)); g.lineTo(bx + nx * (-half + t0 * wpx), by + ny * (-half + t0 * wpx)); g.lineTo(bx + nx * (-half + t1 * wpx), by + ny * (-half + t1 * wpx)); g.lineTo(ax + nx * (-half + t1 * wpx), ay + ny * (-half + t1 * wpx)); g.closePath(); g.fill(); }

    trackTex = off;
}

// ── Cars ───────────────────────────────────────────────────────────────────

/**
 * One car, in its own frame (nose toward +x, 32 x 18 units). `g` is already translated,
 * rotated and scaled, which is what lets the paint-shop preview reuse this as it is: there
 * is one copy of the livery art, not a canvas one and an SVG one.
 */
function paintCar(g, car) {
    // Soft shadow
    g.save(); g.translate(4, 6); g.fillStyle = 'rgba(0,0,0,0.35)'; g.beginPath(); g.ellipse(0, 0, 20, 12, 0, 0, Math.PI * 2); g.fill(); g.restore();

    // Subtle wheel-well arch recesses where tyres meet the chassis, then tyres.
    g.fillStyle = 'rgba(0,0,0,0.45)';
    g.beginPath();
    g.roundRect(-13.3, -10.0, 8.1, 2.2, 1.0);
    g.roundRect(-13.3, 7.8, 8.1, 2.2, 1.0);
    g.roundRect(5.7, -10.0, 8.1, 2.2, 1.0);
    g.roundRect(5.7, 7.8, 8.1, 2.2, 1.0);
    g.fill();
    g.fillStyle = '#111318';
    g.beginPath();
    g.roundRect(-12.5, -10.5, 6.5, 3, 1.2);
    g.roundRect(-12.5, 7.5, 6.5, 3, 1.2);
    g.roundRect(6.5, -10.5, 6.5, 3, 1.2);
    g.roundRect(6.5, 7.5, 6.5, 3, 1.2);
    g.fill();

    // Body: flat fill + dark overlay on the nose half + top-down metallic sheen
    g.fillStyle = car.color; g.beginPath(); g.roundRect(-16, -9, 32, 18, 5); g.fill();
    g.fillStyle = car.colorDark || '#222'; g.globalAlpha = 0.4; g.beginPath(); g.roundRect(0, -9, 16, 18, [0, 5, 5, 0]); g.fill(); g.globalAlpha = 1;
    const sheen = g.createLinearGradient(0, -9, 0, 9);
    sheen.addColorStop(0, 'rgba(255,255,255,0.16)');
    sheen.addColorStop(0.5, 'rgba(255,255,255,0)');
    sheen.addColorStop(1, 'rgba(0,0,0,0.16)');
    g.fillStyle = sheen; g.beginPath(); g.roundRect(-16, -9, 32, 18, 5); g.fill();
    g.strokeStyle = 'rgba(0,0,0,0.55)'; g.lineWidth = 1.2;
    g.beginPath(); g.roundRect(-16, -9, 32, 18, 5); g.stroke();

    // Livery
    const liv = car.livery || 'stripe';
    if (liv === 'dual') {
        g.fillStyle = 'rgba(255,255,255,0.85)';
        g.fillRect(-14, -4.5, 28, 1.8);
        g.fillRect(-14, 2.7, 28, 1.8);
    } else if (liv === 'carbon') {
        g.fillStyle = 'rgba(25,25,30,0.7)';
        g.fillRect(-14, -7, 10, 14);
        g.fillRect(8, -8, 6, 16);
        g.fillStyle = 'rgba(255,255,255,0.6)';
        g.fillRect(-14, -1, 28, 2);
    } else if (liv === 'neon') {
        g.strokeStyle = '#00ffff'; g.lineWidth = 1.5;
        g.strokeRect(-12, -7, 24, 14);
        g.fillStyle = '#ff007f';
        g.fillRect(-14, -1.2, 28, 2.4);
    } else {
        g.fillStyle = 'rgba(255,255,255,0.85)';
        g.fillRect(-14, -1.2, 28, 2.4);
    }

    // Crisp rear spoiler bar
    g.fillStyle = 'rgba(18,20,26,0.9)';
    g.fillRect(-16.2, -8, 2.4, 16);
    g.fillStyle = 'rgba(255,255,255,0.18)';
    g.fillRect(-14.6, -7.5, 0.8, 15);

    // Contoured hood & rear-deck panel-line bevels (static chassis detail, zero FX).
    g.strokeStyle = 'rgba(0,0,0,0.22)'; g.lineWidth = 0.7;
    g.beginPath();
    g.moveTo(9.8, -6.2); g.lineTo(14.0, -5.0);
    g.moveTo(9.8, 6.2); g.lineTo(14.0, 5.0);
    g.moveTo(-12.2, -6.4); g.lineTo(-14.4, -5.4);
    g.moveTo(-12.2, 6.4); g.lineTo(-14.4, 5.4);
    g.stroke();

    // Sculpted tinted wraparound canopy: two-tone directional glass gradient + catchlight strip.
    const glassGrad = g.createLinearGradient(0, -7, 0, 7);
    glassGrad.addColorStop(0, 'rgba(34,54,84,0.94)');
    glassGrad.addColorStop(0.45, 'rgba(14,22,36,0.95)');
    glassGrad.addColorStop(1, 'rgba(8,12,22,0.97)');
    g.fillStyle = glassGrad; g.beginPath(); g.roundRect(1.5, -7, 8.5, 14, 2.5); g.fill();
    g.fillStyle = 'rgba(255,255,255,0.28)';
    g.beginPath();
    g.moveTo(6.5, -5.8); g.lineTo(8.4, -5.8); g.lineTo(5.0, 5.8); g.lineTo(3.1, 5.8);
    g.closePath();
    g.fill();

    // Lamps: plain shapes, brighter red while the car is slowing. No glow, no beams, no damage
    // marks: the cars carry no special effects (owner, 2026-12-02).
    g.fillStyle = car.braking ? '#ff2a2a' : '#7a1414';
    g.fillRect(-16.5, -7.5, 2, 3.4); g.fillRect(-16.5, 4.1, 2, 3.4);
    g.fillStyle = '#fff6cf';
    g.fillRect(14.6, -7, 1.6, 2.8); g.fillRect(14.6, 4.2, 1.6, 2.8);
}

function spriteFor(car) {
    const key = `${car.color}|${car.colorDark}|${car.livery}|${!!car.braking}`;
    let sprite = carSprites.get(key);
    if (sprite) return sprite;
    const canvas = createOffscreen(96, 80), ctx = canvas.getContext('2d');
    ctx.scale(2, 2); ctx.translate(24, 20);
    paintCar(ctx, { ...car, braking: !!car.braking });
    sprite = canvas;
    carSprites.set(key, sprite);
    if (carSprites.size > 256) carSprites.delete(carSprites.keys().next().value);
    return sprite;
}

function drawSimpleCar(g, car, x, y, scale) {
    g.save();
    g.translate(x, y);
    g.rotate(car.h);
    g.scale(scale, scale);
    g.fillStyle = car.color;
    g.fillRect(-15, -8, 30, 16);
    g.fillStyle = car.colorDark || '#222';
    g.fillRect(1, -7, 12, 14);
    g.fillStyle = car.braking ? '#ff2a2a' : '#7a1414';
    g.fillRect(-15, -7, 2, 3);
    g.fillRect(-15, 4, 2, 3);
    g.restore();
}

function drawCar(g, car, camX, camY, scale, w, h, detailed) {
    const x = w * 0.5 + (car.x - camX) * scale, y = h * 0.5 + (car.y - camY) * scale;
    if (!detailed) {
        drawSimpleCar(g, car, x, y, scale);
        return;
    }
    g.save();
    g.translate(x, y);
    g.rotate(car.h);
    g.scale(scale, scale);
    g.drawImage(spriteFor(car), -24, -20, 48, 40);
    // Your car: a white outline round the body, so it reads at a glance in a full field
    // (owner, 2026-12-02). A dark edge under it keeps it clear on the pale kerbs too.
    if (car.isPlayer) {
        g.lineJoin = 'round';
        g.strokeStyle = 'rgba(0,0,0,0.6)'; g.lineWidth = 8;
        g.beginPath(); g.roundRect(-21, -14, 42, 28, 10); g.stroke();
        g.strokeStyle = '#ffffff'; g.lineWidth = 4.5;
        g.beginPath(); g.roundRect(-21, -14, 42, 28, 10); g.stroke();
    }
    g.restore();
}

function drawPlayerMarker(g, c, camX, camY, scale, w, h) {
    const [x, y] = project(c.x, c.y, camX, camY, scale, w, h);
    g.save();
    // The label, with the white outline drawCar puts round the car, marks yours in a full grid.
    g.fillStyle = '#06111f'; g.beginPath(); g.roundRect(x - 25, y - 53, 50, 24, 7); g.fill();
    g.fillStyle = '#ffffff'; g.font = 'bold 13px system-ui'; g.textAlign = 'center';
    g.fillText('YOU', x, y - 36);
    g.beginPath(); g.moveTo(x - 5, y - 27); g.lineTo(x + 5, y - 27); g.lineTo(x, y - 22); g.fill();
    g.restore();
}

let lastRacerSector = -1, lastRacerSectorAt = 0;
function drawRacerCues(g, player, cars, camX, camY, scale, w, h, now) {
    // 1. Live gap pill above the rival immediately ahead (within view).
    let ahead = null;
    if (player.rank > 1) {
        ahead = cars.find(c => !c.isPlayer && c.rank === player.rank - 1);
    }
    if (ahead) {
        const dist = Math.hypot(ahead.x - player.x, ahead.y - player.y);
        if (dist > 14 && dist < 480) {
            const [ax, ay] = project(ahead.x, ahead.y, camX, camY, scale, w, h);
            if (ax > 36 && ax < w - 36 && ay > 46 && ay < h - 24) {
                const gap = Math.max(0.05, dist / Math.max(95, Math.abs(player.v || 180)));
                g.save();
                g.fillStyle = 'rgba(15, 23, 42, 0.84)';
                g.beginPath(); g.roundRect(ax - 32, ay - 46, 64, 20, 6); g.fill();
                g.fillStyle = '#4ade80';
                g.font = 'bold 11px system-ui';
                g.textAlign = 'center';
                g.fillText(`▲ -${gap.toFixed(2)}s`, ax, ay - 32);
                g.restore();
            }
        }
    }

    // 2. World-space turn-ahead chevron + live PB sector splits along centerline.
    if (!centerXY || centerN < 12) return;
    let bestI = 0, bestD2 = Infinity;
    const step = Math.max(1, Math.floor(centerN / 120));
    for (let i = 0; i < centerN; i += step) {
        const dx = centerXY[i * 2] - player.x, dy = centerXY[i * 2 + 1] - player.y;
        const d2 = dx * dx + dy * dy;
        if (d2 < bestD2) { bestD2 = d2; bestI = i; }
    }

    const sector = Math.min(2, Math.floor((bestI / centerN) * 3));
    if (lastRacerSector >= 0 && sector !== lastRacerSector && Math.abs(player.v || 0) > 40) {
        const elapsed = (now - lastRacerSectorAt) / 1000;
        if (elapsed > 1.2 && elapsed < 90 && (sector === (lastRacerSector + 1) % 3)) {
            const key = `pominigames:poracer:pb-s${lastRacerSector}:${currentTheme}`;
            let prev = 0;
            try { prev = parseFloat(localStorage.getItem(key) || '0') || 0; } catch { /* private */ }
            if (prev > 0) {
                const delta = elapsed - prev;
                const sign = delta <= 0 ? '' : '+';
                window.PoHudHint?.show(`S${lastRacerSector + 1} ${elapsed.toFixed(2)}s (${sign}${delta.toFixed(2)}s)`, 2000, delta <= 0 ? 'good' : 'info');
            }
            if (prev <= 0 || elapsed < prev) {
                try { localStorage.setItem(key, elapsed.toFixed(3)); } catch { /* private */ }
            }
        }
        lastRacerSectorAt = now;
        lastRacerSector = sector;
    } else if (lastRacerSector < 0) {
        lastRacerSector = sector;
        lastRacerSectorAt = now;
    }

    const look = Math.max(4, Math.floor(centerN * 0.045));
    const i1 = (bestI + 2) % centerN;
    const i2 = (bestI + look) % centerN;
    const i3 = (bestI + look + 3) % centerN;
    const h0 = Math.atan2(centerXY[i1 * 2 + 1] - centerXY[bestI * 2 + 1], centerXY[i1 * 2] - centerXY[bestI * 2]);
    const h1 = Math.atan2(centerXY[i3 * 2 + 1] - centerXY[i2 * 2 + 1], centerXY[i3 * 2] - centerXY[i2 * 2]);
    const turn = Math.atan2(Math.sin(h1 - h0), Math.cos(h1 - h0));
    if (Math.abs(turn) > 0.42 && Math.abs(player.v || 0) > 85) {
        const [tx, ty] = project(centerXY[i2 * 2], centerXY[i2 * 2 + 1], camX, camY, scale, w, h);
        const cx = Math.max(38, Math.min(w - 38, tx));
        const cy = Math.max(70, Math.min(h - 46, ty));
        g.save();
        g.fillStyle = Math.abs(turn) > 0.9 ? 'rgba(239, 68, 68, 0.88)' : 'rgba(251, 191, 36, 0.88)';
        g.beginPath(); g.roundRect(cx - 22, cy - 13, 44, 26, 8); g.fill();
        g.fillStyle = '#0f172a';
        g.font = 'bold 15px system-ui';
        g.textAlign = 'center';
        g.fillText(turn > 0 ? '►►' : '◄◄', cx, cy + 5);
        g.restore();
    }
}

// ── Public API (index.js is the only caller) ───────────────────────────────

/** Bind the race canvas. */
export function mount(mainId) {
    mainCanvas = document.getElementById(mainId);
    mainCtx = mainCanvas ? mainCanvas.getContext('2d') : null;
}

export function dispose() {
    // Wipe the last frame: the start card is drawn over this canvas, and a frozen race under it
    // reads as one still running.
    if (mainCtx && mainCanvas) { mainCtx.save(); mainCtx.setTransform(1, 0, 0, 1, 0, 0); mainCtx.clearRect(0, 0, mainCanvas.width, mainCanvas.height); mainCtx.restore(); }
    centerXY = wallsXY = null;
    props = [];
    mainCanvas = mainCtx = null;
    trackTex = grassTex = parallaxFar = parallaxMid = vignetteTex = null;
    carSprites.clear();
    springReady = false;
    finishAt = 0; finishFrom = null;
    lastDrawAt = 0;
    bgPatterns.clear();
}

/** The track is bare tarmac: index.js still hands over the (empty) pad and zone lists, unused. */
export function setStatic(center, width, walls, _boostPads, _surfaceZones, theme) {
    centerXY = new Float32Array(center); centerN = centerXY.length / 2;
    wallsXY = new Float32Array(walls); wallsM = wallsXY.length / 4;
    trackWidth = width;
    currentTheme = (typeof theme === 'string' && theme) ? theme.toLowerCase() : 'circuit';
    loadProps();
    layoutProps();
    trackTex = null;
    carSprites.clear();
    grassTex = null; parallaxFar = null; parallaxMid = null;
    grassTheme = null; parallaxTheme = null;
    springReady = false; springRoll = 0;
    finishAt = 0; finishFrom = null;
    // Patterns point at the bitmaps that were just dropped.
    bgPatterns.clear();
}

// Also clears the per-layer dpr keys. input.js calls this when the backing
// store changes, which is exactly when those keys are stale.
export function invalidateBitmaps() {
    grassTex = null; trackTex = null; trackReqDpr = 0; trackDpr = 0;
    parallaxFar = null; parallaxMid = null; vignetteTex = null;
    grassDpr = 0; parallaxDpr = 0; vignetteDpr = 0; grassTheme = null; parallaxTheme = null;
    bgPatterns.clear();
    if (mainCanvas) mainCtx = mainCanvas.getContext('2d');
}

export function takeDrawProfile() {
    if (!drawProfile.count) return null;
    const count = drawProfile.count;
    const result = {
        backgroundMs: drawProfile.backgroundMs / count,
        trackMs: drawProfile.trackMs / count,
        effectsMs: drawProfile.effectsMs / count,
        carsMs: drawProfile.carsMs / count,
        totalMs: drawProfile.totalMs / count,
        frames: count,
    };
    drawProfile.count = 0;
    drawProfile.backgroundMs = drawProfile.trackMs = drawProfile.effectsMs = drawProfile.carsMs = drawProfile.totalMs = 0;
    return result;
}

/** Start (or cancel) the finish pull-back: the camera eases out until the whole circuit is in frame. */
export function finish(on) {
    finishAt = on ? performance.now() : 0;
    finishFrom = null;
}

/** The paint-shop preview: the same paintCar the race uses, on a small canvas of its own. */
export function preview(canvasId, color, colorDark, livery) {
    const c = document.getElementById(canvasId);
    const g = c && c.getContext('2d');
    if (!g) return;
    const saved = currentTheme;
    currentTheme = 'circuit';   // no headlight beam on the swatch
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, c.width, c.height);
    g.translate(c.width / 2, c.height / 2);
    const k = c.width / 48; g.scale(k, k);
    paintCar(g, { id: 0, color, colorDark, livery, braking: false });
    g.setTransform(1, 0, 0, 1, 0, 0);
    currentTheme = saved;
}

const FINISH_MS = 2200;

/**
 * Draw one frame. `cars` is the roster merged with an interpolated snapshot:
 * { id, x, y, h, v, color, colorDark, livery, isPlayer, position, damage, braking }.
 * `w`/`h` are CSS pixels (input.js getSize()).
 */
export function draw(cars, w, h) {
    const g = mainCtx;
    if (!g || !cars || cars.length === 0 || !w || !h) return;
    const totalStart = profiled ? performance.now() : 0;
    const now = performance.now();
    const dt = lastDrawAt ? Math.min(0.05, (now - lastDrawAt) / 1000) : 1 / 60;
    lastDrawAt = now;
    lastCars = cars;
    Fx.syncTier(now);

    // ── Where the camera wants to be (smoothly damped look-ahead, no shake/roll/punch) ──
    const player = cars.find(c => c.isPlayer);
    const base = Math.min(w, h) / 900;
    let wantX, wantY, wantScale;
    if (!player && centerXY && centerN > 0) {
        // Spectator / demo view: follow the leader.
        const lead = cars.reduce((a, c) => c.position < a.position ? c : a, cars[0]);
        wantX = lead.x + Math.cos(lead.h) * 60;
        wantY = lead.y + Math.sin(lead.h) * 60;
        wantScale = clamp(base * 1.1, 0.35, 1.2);
    } else {
        // Smooth follow-cam on the local player with gentle speed look-ahead.
        const target = player || cars[0];
        const speed = Math.abs(target.v || 0);
        const look = 32 + Math.min(80, speed * 0.22);
        wantX = target.x + Math.cos(target.h) * look;
        wantY = target.y + Math.sin(target.h) * look;
        // Zoom out gently at speed: smooth, no sudden pops.
        wantScale = clamp(base * (1 + Math.min(0.05, speed / 6500)), 0.25, 1.2);
    }

    // ── Smooth critically-damped camera glide (no impact shake, zoom punch, or roll) ──
    if (!springReady) { springX = wantX; springY = wantY; springScale = wantScale; springRoll = 0; springReady = true; }
    else {
        springX = damp(springX, wantX, 5.2, dt);
        springY = damp(springY, wantY, 5.2, dt);
        springScale = damp(springScale, wantScale, 3.0, dt);
    }
    springRoll = 0;

    let camX = springX, camY = springY, scale = springScale;

    // Finish pull-back. The live camera above is where it starts from; the end is the track's
    // bounding box, fitted. Captured once so the start point does not drift under the ease.
    let zooming = false;
    if (finishAt && centerXY) {
        if (!finishFrom) finishFrom = { camX, camY, scale };
        const t = Math.min(1, (now - finishAt) / FINISH_MS);
        const e = t * t * (3 - 2 * t);
        const fit = Math.min(w / (boxMaxX - boxMinX || 1), h / (boxMaxY - boxMinY || 1)) * 0.82;
        camX = finishFrom.camX + ((boxMinX + boxMaxX) / 2 - finishFrom.camX) * e;
        camY = finishFrom.camY + ((boxMinY + boxMaxY) / 2 - finishFrom.camY) * e;
        scale = finishFrom.scale + (fit - finishFrom.scale) * e;
        zooming = true;
    }

    // Resolution of the cached full-screen layers below. Read off the canvas
    // rather than window.devicePixelRatio: resize() derives the backing store
    // through PoCanvasDpr, which lowers the ratio once the pixel budget is hit,
    // so the two are NOT the same number on a large window.
    const layerDpr = dprOf(g, w);
    const bgDpr = Math.max(0.5, layerDpr * bgScale());

    // The drift roll rotates the whole scene about the centre; the 3% over-scale keeps the
    // corners covered.
    g.save();
    if (Math.abs(springRoll) > 0.0004) {
        g.translate(w / 2, h / 2); g.rotate(springRoll); g.scale(1.03, 1.03); g.translate(-w / 2, -h / 2);
    }

    // Parallax backgrounds: one tiled fill a layer instead of four blits.
    const backgroundStart = profiled ? performance.now() : 0;
    ensureParallaxLayers(w, h, layerDpr); ensureGrass(w, h, layerDpr);
    g.drawImage(grassTex, 0, 0, w, h);
    const farOffX = ((camX * 0.3) % w + w) % w, farOffY = ((camY * 0.3) % h + h) % h;
    blitTiled(g, parallaxFar, 'far', bgDpr, farOffX, farOffY, w, h, 0.5);
    if (Fx.getTier() !== 'low') {
        const midOffX = ((camX * 0.6) % w + w) % w, midOffY = ((camY * 0.6) % h + h) % h;
        blitTiled(g, parallaxMid, 'mid', bgDpr, midOffX, midOffY, w, h, 0.6);
    }
    const backgroundMs = profiled ? performance.now() - backgroundStart : 0;

    if (!centerXY) { g.restore(); return; }

    // Track — cached in world space, rebuilt only when zoom (scale) changes (not when the
    // camera pans). The finish pull-back changes the zoom every frame, so it scales the
    // bitmap it already has instead of rasterising the circuit sixty times a second.
    const trackStart = profiled ? performance.now() : 0;
    if (!trackTex || trackReqDpr !== layerDpr || (!zooming && Math.abs(trackScale - scale) > 0.001))
        buildTrackBitmap(scale, layerDpr);
    const k = scale / trackScale;
    const [tox, toy] = project(trackOriginX, trackOriginY, camX, camY, scale, w, h);
    // Explicit destination size: the bitmap is backed by texDpr device pixels per CSS pixel.
    g.drawImage(trackTex, tox - TRACK_MARGIN * k, toy - TRACK_MARGIN * k, trackTexCssW * k, trackTexCssH * k);
    const trackMs = profiled ? performance.now() - trackStart : 0;

    // Under the cars: their shadows. Nothing else is drawn on the road and nothing on the
    // cars (owner, 2026-12-02): no pads, skid marks, wear, smoke, sparks, lights or glow.
    const effectsStart = profiled ? performance.now() : 0;
    Fx.drawShadows(g, cars, camX, camY, scale, w, h);
    const effectsMs = profiled ? performance.now() - effectsStart : 0;

    const hw = w * 0.5, hh = h * 0.5;
    const carMargin = (currentTheme === 'neonskyline' ? 100 : 40) * scale;
    const carStart = profiled ? performance.now() : 0;
    const detailedBelow = 18;
    for (const c of cars) {
        const x = (c.x - camX) * scale, y = (c.y - camY) * scale;
        if (x < -hw - carMargin || x > hw + carMargin || y < -hh - carMargin || y > hh + carMargin) continue;
        const detailed = c.isPlayer || 32 * scale * layerDpr >= detailedBelow;
        drawCar(g, c, camX, camY, scale, w, h, detailed);
    }
    const carsMs = profiled ? performance.now() - carStart : 0;

    // Speed streaks + ambient motes: both screen space, both switched off by reduced motion.
    const speedFrac = player ? Math.min(1, Math.abs(player.v || 0) / 345) : 0;
    Fx.streaks(g, w, h, Math.pow(speedFrac, 3) * 0.85, now);
    Fx.ambient(g, w, h, currentTheme, dt, now);

    // A constant 10% dusk tint, then the vignette. Both were the "ambient" and "post" steps
    // of the old pipeline at their fixed midday settings; this is what they always drew.
    g.fillStyle = 'rgba(0,0,0,0.105)'; g.fillRect(0, 0, w, h);
    drawVignette(g, w, h, layerDpr);
    g.restore();

    if (player && !zooming) {
        drawPlayerMarker(g, player, camX, camY, scale, w, h);
        drawRacerCues(g, player, cars, camX, camY, scale, w, h, now);
    }
    if (profiled) {
        drawProfile.count++;
        drawProfile.backgroundMs += backgroundMs;
        drawProfile.trackMs += trackMs;
        drawProfile.effectsMs += effectsMs;
        drawProfile.carsMs += carsMs;
        drawProfile.totalMs += performance.now() - totalStart;
    }
}

/** The HUD's minimap canvas. Named once at race start; the frame loop redraws it. */
let mapCanvasId = null, mapCanvas = null, mapLocal = -1;
export function minimap(canvasId, localId) {
    mapCanvasId = canvasId || null;
    mapCanvas = mapCanvasId ? document.getElementById(mapCanvasId) : null;
    mapLocal = localId ?? -1;
    drawMinimap();
}

/**
 * Redraw the minimap from the last frame's field. Cheap: a tiny canvas, one dot a car.
 * The element is re-resolved when it is missing, because the roster arrives before the HUD is
 * on the page and Blazor can replace the canvas on a re-render.
 */
export function drawMinimap() {
    if (!mapCanvasId) return;
    if (!mapCanvas || !mapCanvas.isConnected) {
        mapCanvas = document.getElementById(mapCanvasId);
        if (!mapCanvas) return;
    }
    if (lastCars) Fx.minimap(mapCanvas, centerXY, centerN, lastCars, mapLocal);
}

/** Weather changes grip and what the road looks like. Called once per race. */
export function setWeather(weather) {
    const w = String(weather || 'clear').toLowerCase();
    weatherWet = w === 'rain' ? 0.72 : w === 'snow' ? 0.6 : w === 'fog' ? 0.9 : 1;
}
