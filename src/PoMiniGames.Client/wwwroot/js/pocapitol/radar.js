// PoCapitol Tactical Radar & Crowd Pressure Heatmap
// Renders an overhead tactical HUD tablet with campus floorplan, police line statuses,
// and real-time crowd pressure gradient heatmap.

import { areas, lineDefs, obstacles, milestones } from './world.js';
import { bindCanvas } from '../platform/2d/canvas2d.js';

/**
 * Two palettes: the tablet's own, and the Okabe–Ito set the rest of the app switches to when
 * <html data-colorsafe> is present (appPrefs.applyColorSafe). `setPalette` pins one for this
 * canvas from the game's settings; 'auto' follows the document.
 */
const PALETTES = {
    default: {
        raider: '#54a0ff', pusher: '#ff9f43', medic: '#55efc4', police: '#00d2d3',
        hot: 'rgba(255, 60, 40, 0.45)', warm: 'rgba(255, 180, 0, 0.25)',
        mid: 'rgba(255, 190, 20, 0.35)', cool: 'rgba(60, 220, 100, 0.15)',
        low: 'rgba(40, 180, 240, 0.22)', low2: 'rgba(20, 120, 220, 0.08)',
        line: 'rgba(70, 160, 255, 0.95)', warn: 'rgba(255, 200, 40, 0.95)', critical: 'rgba(255, 60, 50, 0.95)',
    },
    colorsafe: {
        raider: '#0072B2', pusher: '#E69F00', medic: '#009E73', police: '#56B4E9',
        hot: 'rgba(213, 94, 0, 0.45)', warm: 'rgba(230, 159, 0, 0.25)',
        mid: 'rgba(240, 228, 66, 0.35)', cool: 'rgba(0, 158, 115, 0.16)',
        low: 'rgba(86, 180, 233, 0.22)', low2: 'rgba(0, 114, 178, 0.08)',
        line: 'rgba(0, 114, 178, 0.95)', warn: 'rgba(230, 159, 0, 0.95)', critical: 'rgba(213, 94, 0, 0.95)',
    },
};

export function createRadar(canvas, { onSelectUnit } = {}) {
    if (!canvas) return null;
    let width = canvas.width, height = canvas.height;
    let cachedDpr = 1;
    // Backing size through the shared DPR policy and a deferred observer (no per-frame layout read).
    const bound = bindCanvas(canvas, {
        maxDpr: 2, maxPixels: 1e9,
        onResize(view) { cachedDpr = view.dpr; width = view.w; height = view.h; },
    });
    const ctx = bound.ctx;
    let paletteMode = 'auto';
    const colors = () => PALETTES[paletteMode === 'auto'
        ? (document.documentElement.hasAttribute('data-colorsafe') ? 'colorsafe' : 'default')
        : paletteMode] ?? PALETTES.default;

    // Mapping from world coordinates (x in [-40, 40], z in [-75, 110]) to canvas coords
    const WORLD_X_MIN = -45, WORLD_X_MAX = 45;
    const WORLD_Z_MIN = -78, WORLD_Z_MAX = 108;
    const WORLD_W = WORLD_X_MAX - WORLD_X_MIN;
    const WORLD_D = WORLD_Z_MAX - WORLD_Z_MIN;
    // The current map's frame. Capitol fills the tablet, -Z (inside) at the top. A scanned map (it
    // carries its walkable grid as `state.nav`) keeps its own proportions, centred, with +Z (the
    // far end, where the police come from) at the top and the player at the bottom.
    let xMin = WORLD_X_MIN, zMin = WORLD_Z_MIN, zMax = WORLD_Z_MAX, flip = false, sx = 1, sy = 1, offX = 0, offY = 0;
    function layout(state) {
        const nav = state?.nav;
        if (nav) {
            const w = nav.cols * nav.cell, d = nav.rows * nav.cell, scale = Math.min(width / w, height / d);
            xMin = nav.ox; zMin = nav.oz; zMax = nav.oz + d; flip = true; sx = sy = scale;
            offX = (width - w * scale) / 2; offY = (height - d * scale) / 2;
        } else {
            xMin = WORLD_X_MIN; zMin = WORLD_Z_MIN; zMax = WORLD_Z_MAX; flip = false; sx = width / WORLD_W; sy = height / WORLD_D; offX = offY = 0;
        }
    }
    layout(null);

    function toCanvas(wx, wz) {
        return { x: offX + (wx - xMin) * sx, y: offY + (flip ? zMax - wz : wz - zMin) * sy };
    }

    function toWorld(cx, cy) {
        return { x: xMin + (cx - offX) / sx, z: flip ? zMax - (cy - offY) / sy : zMin + (cy - offY) / sy };
    }

    // A scanned map's walkable grid as a small image, built once per grid: open ground blue, blocked ground brown.
    const masks = new WeakMap();
    function maskOf(nav) {
        let mask = masks.get(nav);
        if (mask) return mask;
        mask = document.createElement('canvas');
        mask.width = nav.cols; mask.height = nav.rows;
        const mctx = mask.getContext('2d'), image = mctx.createImageData(nav.cols, nav.rows);
        for (let r = 0; r < nav.rows; r++) for (let c = 0; c < nav.cols; c++) {
            const at = ((nav.rows - 1 - r) * nav.cols + c) * 4, open = nav.open[r * nav.cols + c] === 1;
            image.data[at] = open ? 22 : 75; image.data[at + 1] = open ? 48 : 55; image.data[at + 2] = open ? 80 : 40; image.data[at + 3] = open ? 190 : 215;
        }
        mctx.putImageData(image, 0, 0);
        masks.set(nav, mask);
        return mask;
    }
    let lastState = null;

    // Offscreen buffer for heatmap density accumulation
    const heatCanvas = document.createElement('canvas');
    heatCanvas.width = 120;
    heatCanvas.height = 170;
    const heatCtx = heatCanvas.getContext('2d');

    let currentUnits = [];

    // Pointer click interaction to select units
    const onPointerDown = e => {
        if (!onSelectUnit || !currentUnits.length) return;
        layout(lastState);
        const rect = canvas.getBoundingClientRect();
        const cx = (e.clientX - rect.left) * cachedDpr;
        const cy = (e.clientY - rect.top) * cachedDpr;
        const worldPos = toWorld(cx, cy);

        // Find closest unit within 6 meters
        let best = null, bestDist = 6.0;
        for (const u of currentUnits) {
            const d = Math.hypot(u.x - worldPos.x, u.z - worldPos.z);
            if (d < bestDist) {
                bestDist = d;
                best = u;
            }
        }
        if (best) onSelectUnit(best);
    };
    canvas.addEventListener('pointerdown', onPointerDown);

    let pulseTime = 0;

    function render(state, selectedUnit = null, dt = 0.016) {
        if (!state) return;
        lastState = state;
        layout(state);
        const C = colors();
        pulseTime += dt;
        ctx.save();
        ctx.clearRect(0, 0, width, height);

        // 1. Tactical Blueprint Background
        ctx.fillStyle = '#070e17';
        ctx.fillRect(0, 0, width, height);

        // Crisp tactical grid
        ctx.strokeStyle = 'rgba(70, 130, 200, 0.22)';
        ctx.lineWidth = 1 * cachedDpr;
        const stepX = width / 8, stepY = height / 14;
        ctx.beginPath();
        for (let x = 0; x <= width; x += stepX) { ctx.moveTo(x, 0); ctx.lineTo(x, height); }
        for (let y = 0; y <= height; y += stepY) { ctx.moveTo(0, y); ctx.lineTo(width, y); }
        ctx.stroke();

        // 2. Blueprint Architectural Spaces
        ctx.fillStyle = 'rgba(22, 48, 80, 0.75)';
        ctx.strokeStyle = 'rgba(110, 190, 255, 0.7)';
        ctx.lineWidth = 1.4 * cachedDpr;

        if (state.nav) {
            const w = state.nav.cols * state.nav.cell * sx, d = state.nav.rows * state.nav.cell * sy;
            ctx.imageSmoothingEnabled = false;
            ctx.drawImage(maskOf(state.nav), offX, offY, w, d);
            ctx.imageSmoothingEnabled = true;
            ctx.strokeStyle = 'rgba(110, 190, 255, 0.7)';
            ctx.strokeRect(offX, offY, w, d);
        }
        for (const area of state.nav ? [] : areas) {
            const p0 = toCanvas(area.x - area.w / 2, area.z - area.d / 2);
            const p1 = toCanvas(area.x + area.w / 2, area.z + area.d / 2);
            const rw = p1.x - p0.x, rh = p1.y - p0.y;
            ctx.fillRect(p0.x, p0.y, rw, rh);
            ctx.strokeRect(p0.x, p0.y, rw, rh);

            // Room label
            ctx.fillStyle = 'rgba(180, 220, 255, 0.7)';
            ctx.font = `bold ${Math.round(7.5 * cachedDpr)}px sans-serif`;
            const shortName = area.name.replace('West front grounds', 'Lawn').replace('Connecting doorway', 'Doorway');
            ctx.fillText(shortName, p0.x + 4 * cachedDpr, p0.y + 10 * cachedDpr);

            // Special Rotunda circle highlight
            if (area.name === 'Rotunda') {
                const center = toCanvas(area.x, area.z);
                const rx = area.w / 2 * sx;
                const ry = area.d / 2 * sy;
                ctx.beginPath();
                ctx.ellipse(center.x, center.y, rx, ry, 0, 0, Math.PI * 2);
                ctx.strokeStyle = 'rgba(140, 210, 255, 0.85)';
                ctx.stroke();
            }
        }

        // Obstacles (Inauguration bleachers)
        ctx.fillStyle = 'rgba(75, 55, 40, 0.85)';
        ctx.strokeStyle = 'rgba(210, 160, 100, 0.7)';
        for (const obs of state.nav ? [] : obstacles) {
            const p0 = toCanvas(obs.x - obs.w / 2, obs.z - obs.d / 2);
            const p1 = toCanvas(obs.x + obs.w / 2, obs.z + obs.d / 2);
            ctx.fillRect(p0.x, p0.y, p1.x - p0.x, p1.y - p0.y);
            ctx.strokeRect(p0.x, p0.y, p1.x - p0.x, p1.y - p0.y);
        }

        // 3. Crowd Pressure Heatmap Accumulation
        heatCtx.clearRect(0, 0, heatCanvas.width, heatCanvas.height);
        heatCtx.globalCompositeOperation = 'lighter';


        for (const c of state.companions) {
            if (c.health <= 0) continue;
            const at = toCanvas(c.x, c.z);
            const hx = at.x / width * heatCanvas.width;
            const hy = at.y / height * heatCanvas.height;
            const pressure = (c.crowding || 1) / 5;
            const rad = Math.max(6, Math.min(20, (c.crowding + 2) * 2.5));

            const grad = heatCtx.createRadialGradient(hx, hy, 1, hx, hy, rad);
            if (pressure > 0.7) {
                grad.addColorStop(0, C.hot);
                grad.addColorStop(0.5, C.warm);
            } else if (pressure > 0.35) {
                grad.addColorStop(0, C.mid);
                grad.addColorStop(0.6, C.cool);
            } else {
                grad.addColorStop(0, C.low);
                grad.addColorStop(0.7, C.low2);
            }
            grad.addColorStop(1, 'rgba(0, 0, 0, 0)');

            heatCtx.fillStyle = grad;
            heatCtx.beginPath();
            heatCtx.arc(hx, hy, rad, 0, Math.PI * 2);
            heatCtx.fill();
        }

        // Draw heat buffer onto main tactical map with screen blend
        ctx.globalAlpha = 0.85;
        ctx.globalCompositeOperation = 'screen';
        ctx.drawImage(heatCanvas, 0, 0, width, height);
        ctx.globalCompositeOperation = 'source-over';
        ctx.globalAlpha = 1.0;

        // 4. Police Lines and Integrity Bars
        for (let i = 0; i < lineDefs.length; i++) {
            const def = lineDefs[i];
            const line = state.lines[i];
            if (state.nav && !line?.spawned) continue;
            const p0 = toCanvas(def.x0, def.z);
            const p1 = toCanvas(def.x1, def.z);
            const integrity = line ? line.integrity : 100;
            const broken = line && line.state === 'broken';

            ctx.lineWidth = (broken ? 1.5 : 3.0) * cachedDpr;
            ctx.strokeStyle = broken
                ? 'rgba(180, 50, 50, 0.4)'
                : integrity > 60
                ? C.line
                : integrity > 25
                ? C.warn
                : C.critical;

            ctx.beginPath();
            ctx.moveTo(p0.x, p0.y);
            ctx.lineTo(p1.x, p1.y);
            ctx.stroke();

            // Line label and integrity tag
            if (!broken) {
                ctx.fillStyle = '#d0e5ff';
                ctx.font = `bold ${Math.round(8.5 * cachedDpr)}px monospace`;
                ctx.fillText(`${state.nav ? 'W' : 'L'}${i + 1} ${Math.round(integrity)}%`, p1.x + 4 * cachedDpr, p1.y + 3 * cachedDpr);
            }
        }

        // 5. Units & Factions Rendering
        const units = [];

        // Demonstrate crowd
        for (const c of state.companions) {
            units.push({ ...c, faction: 'raider' });
            const p = toCanvas(c.x, c.z);
            const downed = c.health <= 0;

            ctx.fillStyle = downed
                ? 'rgba(140, 140, 150, 0.45)'
                : c.temperament === 'medic'
                ? C.medic
                : c.temperament === 'pusher'
                ? C.pusher
                : C.raider;

            const dotR = (downed ? 1.6 : 2.5) * cachedDpr;
            ctx.beginPath();
            ctx.arc(p.x, p.y, dotR, 0, Math.PI * 2);
            ctx.fill();
        }

        // Police officers
        for (const e of state.enemies) {
            units.push({ ...e, faction: 'police' });
            const p = toCanvas(e.x, e.z);
            const downed = e.health <= 0;

            ctx.fillStyle = downed ? 'rgba(100, 90, 100, 0.4)' : C.police;
            const dotR = (downed ? 1.5 : 2.7) * cachedDpr;
            ctx.beginPath();
            ctx.arc(p.x, p.y, dotR, 0, Math.PI * 2);
            ctx.fill();
            if (!downed) {
                ctx.strokeStyle = '#ffffff88';
                ctx.lineWidth = 0.6 * cachedDpr;
                ctx.stroke();
            }
        }

        // Player / Subject Beacon
        const playerOrSubject = state.role === 'none' ? state.companions.find(c => c.id === state.subject) : state.player;
        if (playerOrSubject) {
            const p = toCanvas(playerOrSubject.x, playerOrSubject.z);
            const pulse = (Math.sin(pulseTime * 5) + 1) * 0.5;
            ctx.strokeStyle = '#feca57';
            ctx.lineWidth = 1.8 * cachedDpr;
            ctx.beginPath();
            ctx.arc(p.x, p.y, (5 + pulse * 5) * cachedDpr, 0, Math.PI * 2);
            ctx.stroke();

            ctx.fillStyle = '#ffd32a';
            ctx.beginPath();
            ctx.arc(p.x, p.y, 3.2 * cachedDpr, 0, Math.PI * 2);
            ctx.fill();
        }

        // 6. Selected Unit Highlight Reticle
        if (selectedUnit) {
            const p = toCanvas(selectedUnit.x, selectedUnit.z);
            ctx.strokeStyle = '#ff3838';
            ctx.lineWidth = 1.8 * cachedDpr;
            const r = 7 * cachedDpr;
            ctx.beginPath();
            ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
            ctx.moveTo(p.x - r - 3 * cachedDpr, p.y); ctx.lineTo(p.x + r + 3 * cachedDpr, p.y);
            ctx.moveTo(p.x, p.y - r - 3 * cachedDpr); ctx.lineTo(p.x, p.y + r + 3 * cachedDpr);
            ctx.stroke();
        }

        currentUnits = units;
        ctx.restore();
    }

    function destroy() {
        canvas.removeEventListener('pointerdown', onPointerDown);
        bound.dispose();
    }

    return { render, destroy, dispose: destroy, canvas, setPalette(mode) { paletteMode = mode ?? 'auto'; } };
}
