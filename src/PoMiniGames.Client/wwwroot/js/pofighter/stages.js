// pofighter/stages.js — the arenas. Every fighter has a home stage, and a fight is held on the
// home stage of the fighter in the right-hand corner (in the arcade, the opponent), so each
// arcade stage looks different. All drawn on the canvas, no images:
//
//   gym      the training gym (art.js drawWall / drawFloor): high windows and light shafts
//   dojo     paper screens lit warm from behind, a brush-circle scroll, two swaying lanterns,
//            tatami mats
//   rooftop  a city at night: a moon, two layers of skyline with lit windows that switch on and
//            off, a water tower and a blinking mast, a gravel roof
//   street   a brick alley at dusk: a flickering neon sign, a crowd of silhouettes that bobs and
//            jumps on a big hit (cheer()), wet asphalt with a painted line
//
// stageFor(id) is pure (the tests read it); the drawing helpers need a 2D context.

import { drawWall, drawFloor } from './art.js';

export const STAGES = Object.freeze({
    gym: { id: 'gym', name: 'The Gym' },
    dojo: { id: 'dojo', name: 'Paper Dojo' },
    rooftop: { id: 'rooftop', name: 'Night Rooftop' },
    street: { id: 'street', name: 'Neon Alley' },
});

const HOME = { p1: 'rooftop', kim: 'dojo', matt: 'street' };
const SPARE = ['street', 'gym', 'dojo', 'rooftop'];

/** A fighter's home stage id: built-in fighters have one, a Studio fighter gets one from its id. */
export function stageFor(id) {
    if (HOME[id]) return HOME[id];
    let h = 0;
    for (const c of String(id)) h = (h * 31 + c.charCodeAt(0)) >>> 0;
    return SPARE[h % SPARE.length];
}

const FAR = 4000;   // the backdrop runs past the world so wide screens show no bars

// A small seeded generator, so the skyline and the crowd are the same every frame.
function seeded(seed) {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6D2B79F5) >>> 0;
        let t = Math.imul(a ^ (a >>> 15), a | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

// ---- dojo ----

const isReducedMotion = () => {
    try { return typeof document !== 'undefined' && document.documentElement.dataset.motion === 'reduce'; }
    catch { return false; }
};

const dojoBamboo = (() => {
    const rnd = seeded(19);
    const list = [];
    for (let x = -1260; x < 2400; x += 240) {
        if (rnd() < 0.35) continue;
        list.push({ x: x + 40 + rnd() * 110, lean: (rnd() - 0.5) * 0.14, nodes: 4 + Math.floor(rnd() * 3) });
    }
    return list;
})();

function dojoWall(ctx, width, ground, t) {
    const wall = ctx.createLinearGradient(0, 0, 0, ground);
    wall.addColorStop(0, '#23140b');
    wall.addColorStop(0.55, '#462a16');
    wall.addColorStop(1, '#633d21');
    ctx.fillStyle = wall;
    ctx.fillRect(-FAR, -FAR, FAR * 2 + width, FAR + ground);
    // Paper screens lit warm from behind, with subtle bamboo silhouettes inside.
    for (let x = -1300; x < width + 1300; x += 240) {
        const top = 70, h = ground - 150;
        const glow = ctx.createLinearGradient(0, top, 0, top + h);
        glow.addColorStop(0, 'rgba(255,222,162,0.34)');
        glow.addColorStop(0.65, 'rgba(255,198,128,0.20)');
        glow.addColorStop(1, 'rgba(255,174,104,0.12)');
        ctx.fillStyle = glow;
        ctx.fillRect(x + 12, top, 210, h);
    }
    ctx.save();
    ctx.fillStyle = 'rgba(42,26,14,0.22)';
    for (const b of dojoBamboo) {
        ctx.save();
        ctx.translate(b.x, ground - 75);
        ctx.rotate(b.lean + (isReducedMotion() ? 0 : Math.sin(t * 0.7 + b.x * 0.01) * 0.015));
        ctx.fillRect(-4, -360, 8, 360);
        for (let i = 1; i <= b.nodes; i++) {
            const ny = -i * (320 / b.nodes);
            ctx.beginPath();
            ctx.ellipse(16, ny, 16, 4.5, -0.35, 0, Math.PI * 2);
            ctx.fill();
            ctx.beginPath();
            ctx.ellipse(-14, ny + 12, 13, 3.8, 0.4, 0, Math.PI * 2);
            ctx.fill();
        }
        ctx.restore();
    }
    ctx.restore();
    for (let x = -1300; x < width + 1300; x += 240) {
        const top = 70, h = ground - 150;
        ctx.fillStyle = 'rgba(38,20,10,0.88)';
        for (let gx = 1; gx < 4; gx++) ctx.fillRect(x + 12 + gx * 52.5 - 2, top, 4, h);
        for (let gy = 1; gy < 6; gy++) ctx.fillRect(x + 12, top + gy * (h / 6) - 2, 210, 4);
        ctx.fillRect(x, top - 10, 234, 12);
        ctx.fillRect(x, top + h, 234, 12);
        ctx.fillRect(x, top - 10, 12, h + 22);
        // Subtle warm wood bevel catch-light along the top rail.
        ctx.fillStyle = 'rgba(255,214,158,0.14)';
        ctx.fillRect(x, top - 10, 234, 2);
        ctx.fillRect(x, top + h, 234, 2);
    }
    // The scroll in the middle: a brushed circle that does not quite close.
    const cx = width / 2;
    ctx.fillStyle = '#efe3c8';
    ctx.fillRect(cx - 70, 60, 140, 250);
    ctx.fillStyle = '#3a2214';
    ctx.fillRect(cx - 80, 52, 160, 10);
    ctx.fillRect(cx - 80, 308, 160, 10);
    ctx.strokeStyle = 'rgba(25,15,10,0.9)';
    ctx.lineCap = 'round';
    ctx.lineWidth = 14;
    ctx.beginPath();
    ctx.arc(cx, 175, 48, -1.2, 4.6);
    ctx.stroke();
    ctx.fillStyle = '#b3261e';
    ctx.fillRect(cx + 34, 270, 18, 18);   // the seal
    // Two lanterns that sway on their cords.
    for (const [lx, ph] of [[220, 0], [width - 220, 1.4]]) {
        const sway = isReducedMotion() ? 0 : Math.sin(t * 1.3 + ph) * 0.08;
        ctx.save();
        ctx.translate(lx, 0);
        ctx.rotate(sway);
        ctx.strokeStyle = 'rgba(20,12,8,0.9)';
        ctx.lineWidth = 2;
        ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(0, 120); ctx.stroke();
        const halo = ctx.createRadialGradient(0, 160, 6, 0, 160, 170);
        halo.addColorStop(0, 'rgba(255,180,90,0.40)');
        halo.addColorStop(1, 'rgba(255,170,80,0)');
        ctx.fillStyle = halo;
        ctx.fillRect(-170, -10, 340, 340);
        ctx.fillStyle = '#d2452b';
        ctx.beginPath(); ctx.ellipse(0, 160, 34, 44, 0, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = 'rgba(255,220,150,0.5)';
        ctx.beginPath(); ctx.ellipse(-8, 152, 12, 26, 0, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#1c120c';
        ctx.fillRect(-18, 112, 36, 8);
        ctx.fillRect(-18, 200, 36, 8);
        ctx.restore();
    }
    // Gentle drifting golden dust motes & cherry petals.
    if (!isReducedMotion()) {
        const prnd = seeded(27);
        for (let i = 0; i < 22; i++) {
            const px = ((prnd() * (width + 400) + t * (10 + prnd() * 14)) % (width + 400)) - 200;
            const py = ((prnd() * (ground - 40) + t * (14 + prnd() * 12)) % (ground - 40));
            ctx.fillStyle = i % 3 === 0 ? 'rgba(255,198,214,0.42)' : 'rgba(255,224,152,0.34)';
            ctx.beginPath();
            ctx.ellipse(px, py, i % 3 === 0 ? 4 : 2, i % 3 === 0 ? 2 : 2, t * 0.9 + i, 0, Math.PI * 2);
            ctx.fill();
        }
    }
    ctx.fillStyle = '#2b1a0f';
    ctx.fillRect(-FAR, ground - 70, FAR * 2 + width, 70);
}

function dojoFloor(ctx, width, ground, height) {
    const floor = ctx.createLinearGradient(0, ground - 34, 0, height);
    floor.addColorStop(0, '#c0b072');
    floor.addColorStop(1, '#6f6436');
    ctx.fillStyle = floor;
    ctx.fillRect(-FAR, ground - 34, FAR * 2 + width, FAR);
    // Warm lantern pools spilling onto the tatami floor.
    ctx.save();
    for (const lx of [220, width - 220]) {
        const pool = ctx.createRadialGradient(lx, ground + 12, 10, lx, ground + 12, 190);
        pool.addColorStop(0, 'rgba(255,196,112,0.22)');
        pool.addColorStop(1, 'rgba(255,196,112,0)');
        ctx.fillStyle = pool;
        ctx.beginPath();
        ctx.ellipse(lx, ground + 12, 190, 48, 0, 0, Math.PI * 2);
        ctx.fill();
    }
    ctx.restore();
    // Tatami borders.
    ctx.fillStyle = 'rgba(40,30,15,0.55)';
    for (let x = -1320; x < width + 1320; x += 330) ctx.fillRect(x, ground - 34, 6, height - ground + 34);
    ctx.fillRect(-FAR, ground + 14, FAR * 2 + width, 4);
    ctx.fillStyle = 'rgba(0,0,0,0.05)';
    for (let x = -1320; x < width + 1320; x += 11) ctx.fillRect(x, ground - 34, 1, height - ground + 34);
}

// ---- rooftop ----

const skyline = (() => {
    const rnd = seeded(7);
    const layer = (n, minH, maxH, w0, w1, withDetails) => {
        const list = [];
        let x = -1400;
        for (let i = 0; i < n && x < 2600; i++) {
            const w = w0 + rnd() * (w1 - w0), h = minH + rnd() * (maxH - minH);
            const lit = [];
            for (let wy = 14; wy < h - 14; wy += 22) {
                for (let wx = 10; wx < w - 12; wx += 18) if (rnd() < 0.35) lit.push([wx, wy, rnd() * 40]);
            }
            const crown = rnd() < 0.32 ? 'stepped' : rnd() < 0.55 ? 'sloped' : 'flat';
            const spire = withDetails && rnd() < 0.28 ? 22 + rnd() * 34 : 0;
            const ac = withDetails && rnd() < 0.5 ? [8 + rnd() * Math.max(8, w - 34), 12 + rnd() * 14, 7 + rnd() * 7] : null;
            list.push({ x, w, h, lit, crown, spire, ac, beaconPh: rnd() * 6 });
            x += w + 6 + rnd() * 20;
        }
        return list;
    };
    return { far: layer(60, 120, 265, 60, 130, false), near: layer(40, 85, 210, 90, 170, true) };
})();

function drawBuildingSilhouette(ctx, b, base, color) {
    const top = base - b.h;
    ctx.fillStyle = color;
    ctx.fillRect(b.x, top, b.w, b.h);
    if (b.crown === 'stepped') {
        ctx.fillRect(b.x + b.w * 0.16, top - 16, b.w * 0.68, 16);
        ctx.fillRect(b.x + b.w * 0.34, top - 28, b.w * 0.32, 12);
    } else if (b.crown === 'sloped') {
        ctx.beginPath();
        ctx.moveTo(b.x, top);
        ctx.lineTo(b.x + b.w, top - 18);
        ctx.lineTo(b.x + b.w, top);
        ctx.closePath();
        ctx.fill();
    }
    if (b.ac) ctx.fillRect(b.x + b.ac[0], top - b.ac[2], b.ac[1], b.ac[2]);
    if (b.spire > 0) {
        const sx = b.x + b.w * 0.5;
        ctx.fillRect(sx - 1.5, top - b.spire - (b.crown === 'stepped' ? 28 : 0), 3, b.spire);
    }
}

function rooftopWall(ctx, width, ground, t) {
    const calm = isReducedMotion();
    const sky = ctx.createLinearGradient(0, -200, 0, ground);
    sky.addColorStop(0, '#040618');
    sky.addColorStop(0.52, '#181642');
    sky.addColorStop(0.84, '#4e295d');
    sky.addColorStop(1, '#7a3b58');
    ctx.fillStyle = sky;
    ctx.fillRect(-FAR, -FAR, FAR * 2 + width, FAR + ground);
    // Warm magenta-amber distant city horizon glow.
    const hGlow = ctx.createRadialGradient(width * 0.52, ground - 40, 30, width * 0.52, ground - 40, width * 0.72);
    hGlow.addColorStop(0, 'rgba(255,142,108,0.22)');
    hGlow.addColorStop(0.45, 'rgba(182,78,148,0.12)');
    hGlow.addColorStop(1, 'rgba(60,24,80,0)');
    ctx.fillStyle = hGlow;
    ctx.fillRect(-FAR, ground - 360, FAR * 2 + width, 360);
    // Stars.
    const rnd = seeded(3);
    ctx.fillStyle = 'rgba(255,255,255,0.75)';
    for (let i = 0; i < 95; i++) {
        const sx = -1300 + rnd() * (width + 2600), sy = rnd() * 260, k = calm ? 0.7 : 0.5 + 0.5 * Math.sin(t * 2 + i);
        ctx.globalAlpha = 0.25 + 0.55 * k;
        ctx.fillRect(sx, sy, i % 7 === 0 ? 3 : 2, i % 7 === 0 ? 3 : 2);
    }
    ctx.globalAlpha = 1;
    // Layered atmospheric moon halo + lunar maria shading.
    const moonOuter = ctx.createRadialGradient(840, 110, 20, 840, 110, 210);
    moonOuter.addColorStop(0, 'rgba(255,244,218,0.34)');
    moonOuter.addColorStop(0.4, 'rgba(190,198,255,0.14)');
    moonOuter.addColorStop(1, 'rgba(140,150,255,0)');
    ctx.fillStyle = moonOuter;
    ctx.fillRect(620, -100, 440, 420);
    ctx.fillStyle = '#f6eed9';
    ctx.beginPath(); ctx.arc(840, 110, 42, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = 'rgba(165,155,142,0.38)';
    for (const [cx, cy, cr] of [[828, 100, 11], [854, 122, 8], [848, 92, 5]]) {
        ctx.beginPath();
        ctx.arc(cx, cy, cr, 0, Math.PI * 2);
        ctx.fill();
    }
    // Drifting translucent moonlit cloud wisps.
    ctx.save();
    for (let i = 0; i < 4; i++) {
        const drift = calm ? 0 : t * (6 + i * 2.5);
        const cx = ((i * 380 + drift) % (width + 620)) - 280;
        const cy = 78 + (i % 2) * 44;
        const cg = ctx.createRadialGradient(cx, cy, 8, cx, cy, 130);
        cg.addColorStop(0, 'rgba(205,212,248,0.13)');
        cg.addColorStop(1, 'rgba(205,212,248,0)');
        ctx.fillStyle = cg;
        ctx.beginPath();
        ctx.ellipse(cx, cy, 145, 22, 0, 0, Math.PI * 2);
        ctx.fill();
    }
    ctx.restore();
    // Far skyline with richer silhouettes.
    const base = ground - 70;
    for (const b of skyline.far) {
        drawBuildingSilhouette(ctx, b, base, '#231f4a');
        ctx.fillStyle = 'rgba(255,214,140,0.34)';
        for (const [wx, wy, ph] of b.lit) if (Math.sin((calm ? 0 : t * 0.25) + ph) > -0.7) ctx.fillRect(b.x + wx, base - b.h + wy, 8, 10);
    }
    // Indigo atmospheric mist veil between far and near skylines.
    const mist = ctx.createLinearGradient(0, base - 220, 0, base);
    mist.addColorStop(0, 'rgba(62,48,108,0)');
    mist.addColorStop(1, 'rgba(72,46,102,0.44)');
    ctx.fillStyle = mist;
    ctx.fillRect(-FAR, base - 220, FAR * 2 + width, 220);
    // Near skyline with soft warm window halos and spire beacons.
    for (const b of skyline.near) {
        drawBuildingSilhouette(ctx, b, base, '#120f2a');
        for (const [wx, wy, ph] of b.lit) {
            if (Math.sin((calm ? 0 : t * 0.25) + ph) <= -0.7) continue;
            ctx.fillStyle = 'rgba(255,210,126,0.18)';
            ctx.fillRect(b.x + wx - 2, base - b.h + wy - 2, 12, 14);
            ctx.fillStyle = 'rgba(255,226,158,0.82)';
            ctx.fillRect(b.x + wx, base - b.h + wy, 8, 10);
        }
        if (b.spire > 0 && Math.floor((calm ? 0 : t * 1.4) + b.beaconPh) % 2 === 0) {
            const bx = b.x + b.w * 0.5;
            const by = base - b.h - b.spire - (b.crown === 'stepped' ? 28 : 0);
            const rGlow = ctx.createRadialGradient(bx, by, 1, bx, by, 14);
            rGlow.addColorStop(0, 'rgba(255,70,70,0.95)');
            rGlow.addColorStop(1, 'rgba(255,70,70,0)');
            ctx.fillStyle = rGlow;
            ctx.fillRect(bx - 14, by - 14, 28, 28);
        }
    }
    // The parapet, a water tower on the left and a mast with a blinking light on the right.
    ctx.fillStyle = '#0c0a1e';
    ctx.fillRect(40, base - 190, 120, 110);
    ctx.fillRect(50, base - 80, 8, 80);
    ctx.fillRect(142, base - 80, 8, 80);
    ctx.beginPath(); ctx.moveTo(30, base - 190); ctx.lineTo(100, base - 230); ctx.lineTo(170, base - 190); ctx.fill();
    ctx.fillRect(width - 140, base - 260, 6, 260);
    if (calm || Math.floor(t * 1.2) % 2 === 0) {
        const red = ctx.createRadialGradient(width - 137, base - 262, 1, width - 137, base - 262, 24);
        red.addColorStop(0, 'rgba(255,60,60,1)');
        red.addColorStop(1, 'rgba(255,60,60,0)');
        ctx.fillStyle = red;
        ctx.fillRect(width - 162, base - 287, 50, 50);
    }
    const parapet = ctx.createLinearGradient(0, base, 0, ground);
    parapet.addColorStop(0, '#444162');
    parapet.addColorStop(0.14, '#36344f');
    parapet.addColorStop(1, '#222036');
    ctx.fillStyle = parapet;
    ctx.fillRect(-FAR, base, FAR * 2 + width, 70);
    // Coping bevel + cool moonlight rim.
    ctx.fillStyle = 'rgba(218,228,255,0.22)';
    ctx.fillRect(-FAR, base, FAR * 2 + width, 4);
    ctx.fillStyle = 'rgba(0,0,0,0.28)';
    ctx.fillRect(-FAR, base + 10, FAR * 2 + width, 3);
}

function rooftopFloor(ctx, width, ground, height) {
    const floor = ctx.createLinearGradient(0, ground - 34, 0, height);
    floor.addColorStop(0, '#4c4a64');
    floor.addColorStop(1, '#201e2d');
    ctx.fillStyle = floor;
    ctx.fillRect(-FAR, ground - 34, FAR * 2 + width, FAR);
    // Subtle perspective tar-paper panel seams.
    ctx.strokeStyle = 'rgba(0,0,0,0.18)';
    ctx.lineWidth = 2;
    for (let x = -1320; x < width + 1320; x += 180) {
        ctx.beginPath();
        ctx.moveTo(x, ground - 34);
        ctx.lineTo(x + (x - width * 0.5) * 0.14, height);
        ctx.stroke();
    }
    // Soft cool moonlight sheen across the roof center-right.
    const sheen = ctx.createRadialGradient(840, ground + 16, 15, 840, ground + 16, 360);
    sheen.addColorStop(0, 'rgba(195,208,255,0.14)');
    sheen.addColorStop(1, 'rgba(195,208,255,0)');
    ctx.fillStyle = sheen;
    ctx.beginPath();
    ctx.ellipse(840, ground + 16, 360, 52, 0, 0, Math.PI * 2);
    ctx.fill();
    const rnd = seeded(11);
    ctx.fillStyle = 'rgba(255,255,255,0.09)';
    for (let i = 0; i < 260; i++) ctx.fillRect(-1300 + rnd() * (width + 2600), ground - 30 + rnd() * (height - ground + 30), 2, 2);
    ctx.fillStyle = 'rgba(0,0,0,0.28)';
    ctx.fillRect(-FAR, ground - 34, FAR * 2 + width, 3);
}

// ---- street ----

const crowd = (() => {
    const rnd = seeded(5);
    return Array.from({ length: 46 }, (_, i) => ({ x: -1300 + i * 82 + rnd() * 40, s: 0.8 + rnd() * 0.45, ph: rnd() * 6.3,
        shade: 18 + Math.floor(rnd() * 16) }));
})();
let crowdJump = 0, crowdAt = 0;   // a cheer makes the crowd jump for a moment

/** The crowd reacts to a big moment (street stage). k: 0..1. */
export function cheer(k = 1) {
    crowdJump = Math.max(crowdJump, k);
    crowdAt = performance.now() / 1000;
}

function streetWall(ctx, width, ground, t) {
    const wall = ctx.createLinearGradient(0, 0, 0, ground);
    wall.addColorStop(0, '#1a1020');
    wall.addColorStop(1, '#4a2630');
    ctx.fillStyle = wall;
    ctx.fillRect(-FAR, -FAR, FAR * 2 + width, FAR + ground);
    // Bricks.
    ctx.fillStyle = 'rgba(0,0,0,0.22)';
    for (let row = 0, y = 20; y < ground - 70; row++, y += 26) {
        ctx.fillRect(-FAR, y, FAR * 2 + width, 3);
        for (let x = -1320 + (row % 2) * 30; x < width + 1320; x += 60) ctx.fillRect(x, y, 3, 26);
    }
    // A fire escape on the left.
    ctx.strokeStyle = 'rgba(10,6,12,0.9)';
    ctx.lineWidth = 4;
    for (const y of [150, 290]) {
        ctx.strokeRect(60, y, 230, 8);
        for (let x = 66; x < 290; x += 22) { ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x, y - 40); ctx.stroke(); }
        ctx.strokeRect(60, y - 40, 230, 2);
    }
    ctx.beginPath(); ctx.moveTo(100, 158); ctx.lineTo(240, 250); ctx.stroke();
    // Warm distant streetlamp glow cone + iron wall-bracket lamp hood & glowing bulb.
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const lampCone = ctx.createLinearGradient(175, 110, 175, ground - 20);
    lampCone.addColorStop(0, 'rgba(255,202,126,0.22)');
    lampCone.addColorStop(1, 'rgba(255,180,96,0)');
    ctx.fillStyle = lampCone;
    ctx.beginPath();
    ctx.moveTo(158, 110); ctx.lineTo(192, 110);
    ctx.lineTo(310, ground - 20); ctx.lineTo(40, ground - 20);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
    ctx.fillStyle = '#141019';
    ctx.fillRect(156, 98, 38, 6);
    ctx.beginPath();
    ctx.moveTo(152, 111); ctx.lineTo(158, 102); ctx.lineTo(192, 102); ctx.lineTo(198, 111);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#fff0c4';
    ctx.beginPath();
    ctx.ellipse(175, 111, 14, 4, 0, 0, Math.PI * 2);
    ctx.fill();
    // The neon sign: flickers now and then with layered cyan + magenta bloom.
    const calm = isReducedMotion();
    const flick = calm ? 1 : (Math.sin(t * 37) > 0.93 || Math.sin(t * 0.7) > 0.985 ? 0.25 : 1);
    const nx = width - 330, ny = 90;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const halo = ctx.createRadialGradient(nx + 110, ny + 50, 10, nx + 110, ny + 50, 250);
    halo.addColorStop(0, `rgba(255,60,180,${0.38 * flick})`);
    halo.addColorStop(0.5, `rgba(90,220,255,${0.14 * flick})`);
    halo.addColorStop(1, 'rgba(255,60,180,0)');
    ctx.fillStyle = halo;
    ctx.fillRect(nx - 140, ny - 190, 500, 480);
    ctx.restore();
    ctx.lineWidth = 6;
    ctx.strokeStyle = `rgba(255,90,200,${flick})`;
    ctx.strokeRect(nx, ny, 220, 100);
    ctx.font = "64px 'Arial Black', Impact, sans-serif";
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = `rgba(120,240,255,${0.4 + 0.6 * flick})`;
    ctx.fillText('PO', nx + 110, ny + 52);
    // Subtle diagonal neon-lit rain streaks (skipped under reduced motion).
    if (!calm) {
        ctx.save();
        ctx.strokeStyle = 'rgba(185,220,255,0.14)';
        ctx.lineWidth = 1.2;
        const rrnd = seeded(31);
        ctx.beginPath();
        for (let i = 0; i < 42; i++) {
            const rx = ((rrnd() * (width + 200) - t * 90) % (width + 200) + (width + 200)) % (width + 200) - 100;
            const ry = ((rrnd() * (ground + 60) + t * (280 + rrnd() * 140)) % (ground + 60)) - 30;
            ctx.moveTo(rx, ry);
            ctx.lineTo(rx - 7, ry + 24);
        }
        ctx.stroke();
        ctx.restore();
    }
    ctx.fillStyle = '#1a0e16';
    ctx.fillRect(-FAR, ground - 70, FAR * 2 + width, 70);
    // The crowd along the back, bobbing; a cheer makes it jump.
    const now = performance.now() / 1000;
    const jump = crowdJump * Math.max(0, 1 - (now - crowdAt) / 1.2);
    if (jump <= 0) crowdJump = 0;
    for (const p of crowd) {
        const bob = Math.abs(Math.sin(t * 2.2 + p.ph)) * 4 + jump * Math.abs(Math.sin(now * 12 + p.ph)) * 16;
        const y = ground - 52 - bob;
        ctx.fillStyle = `rgb(${p.shade},${p.shade - 6},${p.shade + 8})`;
        ctx.beginPath();
        ctx.ellipse(p.x, y + 30 * p.s, 26 * p.s, 34 * p.s, 0, Math.PI, 0);
        ctx.fill();
        ctx.beginPath();
        ctx.arc(p.x, y - 14 * p.s, 13 * p.s, 0, Math.PI * 2);
        ctx.fill();
        if (jump > 0.3) {   // arms up
            ctx.fillRect(p.x - 24 * p.s, y - 34 * p.s, 5, 34 * p.s);
            ctx.fillRect(p.x + 19 * p.s, y - 34 * p.s, 5, 34 * p.s);
        }
    }
}

function streetFloor(ctx, width, ground, height) {
    const floor = ctx.createLinearGradient(0, ground - 34, 0, height);
    floor.addColorStop(0, '#3a3440');
    floor.addColorStop(1, '#17141c');
    ctx.fillStyle = floor;
    ctx.fillRect(-FAR, ground - 34, FAR * 2 + width, FAR);
    ctx.fillStyle = 'rgba(255,214,90,0.5)';
    for (let x = -1300; x < width + 1300; x += 140) ctx.fillRect(x, ground + 30, 80, 5);
    // Dual-color shimmering wet-asphalt neon reflection puddles.
    const puddle = ctx.createRadialGradient(width - 220, ground + 10, 4, width - 220, ground + 10, 160);
    puddle.addColorStop(0, 'rgba(255,90,200,0.26)');
    puddle.addColorStop(0.55, 'rgba(90,235,255,0.12)');
    puddle.addColorStop(1, 'rgba(255,90,200,0)');
    ctx.fillStyle = puddle;
    ctx.beginPath();
    ctx.ellipse(width - 220, ground + 10, 165, 20, 0, 0, Math.PI * 2);
    ctx.fill();
    const lampPool = ctx.createRadialGradient(175, ground + 14, 6, 175, ground + 14, 150);
    lampPool.addColorStop(0, 'rgba(255,198,120,0.20)');
    lampPool.addColorStop(1, 'rgba(255,198,120,0)');
    ctx.fillStyle = lampPool;
    ctx.beginPath();
    ctx.ellipse(175, ground + 14, 150, 20, 0, 0, Math.PI * 2);
    ctx.fill();
}

const PAINTERS = {
    gym: { wall: drawWall, floor: drawFloor },
    dojo: { wall: dojoWall, floor: dojoFloor },
    rooftop: { wall: rooftopWall, floor: rooftopFloor },
    street: { wall: streetWall, floor: streetFloor },
};

/** The backdrop of `stage` (drawn on the slower, far camera). t: seconds, for what moves. */
export function drawStageWall(ctx, stage, width, ground, t = 0) {
    (PAINTERS[stage] ?? PAINTERS.gym).wall(ctx, width, ground, t);
}

/** The floor of `stage`. */
export function drawStageFloor(ctx, stage, width, ground, height) {
    (PAINTERS[stage] ?? PAINTERS.gym).floor(ctx, width, ground, height);
}
