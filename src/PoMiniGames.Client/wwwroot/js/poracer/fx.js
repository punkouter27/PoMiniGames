// PoRacer's effect layer: what sits on top of the drawn circuit. The cars carry no special
// effects and nothing is drawn on the road (owner, 2026-12-02: no smoke, sparks, skid marks,
// wear, lights, glow, reflections or slipstream). What is left, tier-gated by the `data-gfx`
// attribute qualityTiers.js owns:
//
//   • SHADOWS — a soft ellipse under each car.
//   • STREAKS — edge-only radial streaks at speed, in screen space.
//   • AMBIENT — a themed haze of drifting motes, in screen space.
//   • MINIMAP — the circuit polyline plus a dot per car, drawn into a HUD canvas.

/* ── tier / motion ───────────────────────────────────────────────────────── */

let tier = 'high';
let tierAt = 0;

/** Re-read the app's quality tier. Cheap; called once a second rather than per frame. */
export function syncTier(now) {
    if (now - tierAt < 1000 && tierAt) return tier;
    tierAt = now || 1;
    try { tier = document.documentElement.getAttribute('data-gfx') || 'high'; }
    catch { tier = 'high'; }
    return tier;
}

export function getTier() { return tier; }

const calm = () => {
    try {
        return document.documentElement.getAttribute('data-motion') === 'reduce'
            || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
    } catch { return false; }
};

/* ── speed streaks ───────────────────────────────────────────────────────── */

/**
 * Edge-only radial streaks: the middle of the screen stays readable, the frame's rim rushes.
 * `intensity` is 0..1 (already the speed curve the caller chose).
 */
export function streaks(g, w, h, intensity, now) {
    if (intensity <= 0.02 || calm() || tier === 'low') return;
    const cx = w * 0.5, cy = h * 0.5;
    const count = Math.round(6 + intensity * 26);
    g.save();
    g.globalCompositeOperation = 'lighter';
    g.lineCap = 'round';
    for (let i = 0; i < count; i++) {
        // Deterministic per streak, animated by the clock: no allocation, no random walk.
        const a = (i * 2.399963) % (Math.PI * 2);
        const phase = ((now * 0.0016 + i * 0.137) % 1);
        const r0 = Math.min(w, h) * (0.34 + phase * 0.3);
        const len = Math.min(w, h) * (0.05 + intensity * 0.09);
        const x0 = cx + Math.cos(a) * r0, y0 = cy + Math.sin(a) * r0;
        const x1 = cx + Math.cos(a) * (r0 + len), y1 = cy + Math.sin(a) * (r0 + len);
        if (Math.max(x0, x1) < 0 || Math.min(x0, x1) > w || Math.max(y0, y1) < 0 || Math.min(y0, y1) > h) continue;
        g.strokeStyle = `rgba(226,244,255,${(0.05 + intensity * 0.16) * (1 - phase * 0.7)})`;
        g.lineWidth = 1 + intensity * 2;
        g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.stroke();
    }
    g.restore();
}

/* ── ambient motes ───────────────────────────────────────────────────────── */
// A themed haze of tiny drifting points over the whole frame. Screen-space, so it costs
// nothing to keep alive while the camera moves.

const MOTE_MIX = {
    circuit: 'rgba(190,235,180,',      // pollen
    desertdustway: 'rgba(240,206,150,', // dust
    neonskyline: 'rgba(150,240,255,',   // neon embers
    crossfire: 'rgba(255,214,120,',     // yard sparks
};
let motes = [], moteW = 0, moteH = 0, moteTheme = '';

function seedMotes(w, h, theme) {
    motes = []; moteW = w; moteH = h; moteTheme = theme;
    const n = tier === 'low' ? 0 : tier === 'medium' ? 26 : 54;
    const rng = (() => { let s = 12345; return () => (s = (s * 1664525 + 1013904223) >>> 0) / 4294967296; })();
    for (let i = 0; i < n; i++) {
        motes.push({ x: rng() * w, y: rng() * h, r: 0.7 + rng() * 1.9, v: 6 + rng() * 26, a: 0.12 + rng() * 0.28, p: rng() * 6.28 });
    }
}

export function ambient(g, w, h, theme, dt, now) {
    if (calm() || tier === 'low') return;
    if (moteW !== w || moteH !== h || moteTheme !== theme) seedMotes(w, h, theme);
    const tint = MOTE_MIX[theme] || MOTE_MIX.circuit;
    g.save();
    for (const m of motes) {
        m.y -= m.v * dt;
        m.x += Math.sin(now * 0.0004 + m.p) * 12 * dt;
        if (m.y < -4) { m.y = h + 4; m.x = Math.random() * w; }
        // Filled rects, not arcs: a mote is one or two pixels, and a path a point is the
        // difference between a free layer and 54 rasterizations a frame.
        g.fillStyle = tint + (m.a * (0.6 + 0.4 * Math.sin(now * 0.001 + m.p))).toFixed(3) + ')';
        g.fillRect(m.x, m.y, m.r * 2, m.r * 2);
    }
    g.restore();
}

/* ── car shadows ─────────────────────────────────────────────────────────── */
/** A soft ellipse under each car, offset away from the sun. Depth cue for a flat drawing. */
export function drawShadows(g, cars, camX, camY, scale, w, h) {
    if (tier === 'low' || !cars?.length) return;
    const hw = w * 0.5, hh = h * 0.5;
    g.save();
    g.fillStyle = 'rgba(0,0,0,0.26)';
    for (let i = 0; i < cars.length; i++) {
        const c = cars[i];
        if (!c) continue;
        const x = hw + (c.x - camX) * scale + 3.5 * scale, y = hh + (c.y - camY) * scale + 4.5 * scale;
        if (x < -40 || x > w + 40 || y < -40 || y > h + 40) continue;
        g.save();
        g.translate(x, y); g.rotate(c.h);
        g.beginPath(); g.ellipse(0, 0, 17 * scale, 8.5 * scale, 0, 0, Math.PI * 2); g.fill();
        g.restore();
    }
    g.restore();
}

/* ── minimap ─────────────────────────────────────────────────────────────── */

let mapPath = null;
let mapW = 0, mapH = 0, mapCtx = null;

/** Draw the circuit and the field into the HUD's minimap canvas. */
export function minimap(canvas, centerXY, centerN, cars, localIdx) {
    if (!canvas || !centerXY || centerN < 3) return;
    if (!mapCtx || mapCtx.canvas !== canvas) {
        mapCtx = canvas.getContext('2d');
        if (!mapCtx) return;
        mapPath = null;
    }
    const dpr = window.PoCanvasDpr.ceiling(2);
    const cssW = canvas.clientWidth || 132, cssH = canvas.clientHeight || 88;
    // Hidden on a phone (the strip carries the field instead): nothing to draw into a 0x0 box.
    if (cssW < 8 || cssH < 8) return;
    const bw = Math.max(1, Math.round(cssW * dpr)), bh = Math.max(1, Math.round(cssH * dpr));
    if (canvas.width !== bw || canvas.height !== bh) {
        canvas.width = bw; canvas.height = bh;
        mapPath = null;
    }
    if (mapPath && mapW === bw && mapH === bh) {
        // cached path is still valid for this size
    } else {
        mapW = bw; mapH = bh;
        let minX = 1e9, minY = 1e9, maxX = -1e9, maxY = -1e9;
        for (let i = 0; i < centerN; i++) {
            const x = centerXY[i * 2], y = centerXY[i * 2 + 1];
            if (x < minX) minX = x; if (x > maxX) maxX = x;
            if (y < minY) minY = y; if (y > maxY) maxY = y;
        }
        const pad = 5 * dpr;
        const k = Math.min((bw - pad * 2) / Math.max(1, maxX - minX), (bh - pad * 2) / Math.max(1, maxY - minY));
        const ox = (bw - (maxX - minX) * k) / 2 - minX * k, oy = (bh - (maxY - minY) * k) / 2 - minY * k;
        mapPath = { k, ox, oy };
        mapCtx.setTransform(1, 0, 0, 1, 0, 0);
        mapCtx.clearRect(0, 0, bw, bh);
        mapCtx.beginPath();
        for (let i = 0; i <= centerN; i++) {
            const j = i % centerN;
            const x = centerXY[j * 2] * k + ox, y = centerXY[j * 2 + 1] * k + oy;
            if (i === 0) mapCtx.moveTo(x, y); else mapCtx.lineTo(x, y);
        }
        mapCtx.closePath();
        mapCtx.strokeStyle = 'rgba(148,200,228,0.55)';
        mapCtx.lineWidth = Math.max(1.4, 2.2 * dpr);
        mapCtx.lineJoin = 'round';
        mapCtx.stroke();
    }

    const g = mapCtx, m = mapPath;
    g.setTransform(1, 0, 0, 1, 0, 0);
    // Redraw the outline each frame over the previous dots: the canvas is tiny, and clearing
    // only the dots would need their old positions.
    g.clearRect(0, 0, bw, bh);
    g.beginPath();
    for (let i = 0; i <= centerN; i++) {
        const j = i % centerN;
        const x = centerXY[j * 2] * m.k + m.ox, y = centerXY[j * 2 + 1] * m.k + m.oy;
        if (i === 0) g.moveTo(x, y); else g.lineTo(x, y);
    }
    g.closePath();
    g.strokeStyle = 'rgba(148,200,228,0.4)';
    g.lineWidth = Math.max(1.2, 2 * dpr);
    g.stroke();

    for (let i = 0; i < cars.length; i++) {
        const c = cars[i];
        if (!c) continue;
        const x = c.x * m.k + m.ox, y = c.y * m.k + m.oy;
        if (i === localIdx) {
            g.fillStyle = '#ffe9a6';
            g.beginPath(); g.arc(x, y, 3.4 * dpr, 0, Math.PI * 2); g.fill();
            g.strokeStyle = 'rgba(0,0,0,0.55)'; g.lineWidth = 1; g.stroke();
        } else {
            g.fillStyle = c.finished ? 'rgba(150,170,190,0.5)' : 'rgba(238,247,255,0.85)';
            g.beginPath(); g.arc(x, y, 2 * dpr, 0, Math.PI * 2); g.fill();
        }
    }
}

/** Ghost trail on the minimap: where your best lap went, faint. */
export function minimapGhost(canvas, points, k, ox, oy) {
    if (!canvas || !points?.length) return;
    const g = canvas.getContext('2d');
    if (!g) return;
    g.strokeStyle = 'rgba(120,224,252,0.35)';
    g.lineWidth = 1;
    g.beginPath();
    for (let i = 0; i < points.length; i += 2) {
        const x = points[i] * k + ox, y = points[i + 1] * k + oy;
        if (i === 0) g.moveTo(x, y); else g.lineTo(x, y);
    }
    g.stroke();
}
