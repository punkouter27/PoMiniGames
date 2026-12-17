// worldPresets.js — deterministic world and preset scene generators for SandPlayground.
// Extracted from sand-playground-engine.js so terrain generation stays pure and testable.

import { W, H, AIR, SAND, WATER, BEDROCK, MATBYTE, BEDROCK_TOP } from './sand-playground-constants.js';

export function surfaceHeight(x) {
    // Terrain top in texture rows (bigger = higher). Base world row 300 -> y 299.
    let h = 299 + Math.round(4 * Math.sin(x * 0.021) + 3 * Math.sin(x * 0.0537 + 1.7));
    const d = Math.abs(x - 360);
    if (d < 130) h -= Math.round(90 * Math.pow(Math.cos((d / 130) * Math.PI / 2), 2)); // deep central basin
    return h;
}

export function soilByteAt(x, y) {
    const band1 = 120 + 18 * Math.sin(x * 0.011 + 2.1);
    const band2 = 45 + 12 * Math.sin(x * 0.017);
    if (y < band2) return 30;                  // gravel
    if (y < band1) return 40;                  // clay
    if (y < band1 + 14) return 50;             // silt transition
    return 60;                                 // quartz sand
}

export function sandWetByte(r) {
    if (r >= 85 && r <= 88) return 20;
    if (r >= 81 && r <= 84) return 0;
    if (r >= 60) return r - 60;
    if (r >= 50) return (r - 50) * 2;
    if (r >= 40) return (r - 40) * 2;
    return Math.max(0, (r - 30) * 2);
}

export function sandSoilName(r) {
    if (r >= 81 && r <= 84) return 'Glass (fused sand)';
    if (r === 86 || (r >= 30 && r < 40)) return 'Gravel';
    if (r === 87 || (r >= 40 && r < 50)) return 'Clay';
    if (r === 88 || (r >= 50 && r < 60)) return 'Silt';
    return 'Sand';
}

function carveNest(carve, ax, yTop, yBot, rnd) {
    const phase = rnd() * 6.28;
    const shaftX = y => ax + Math.sin(y * 0.07 + phase) * 3;
    for (let y = yTop; y > yBot; y -= 2) carve(shaftX(y), y, 3.5);
    carve(shaftX(yBot), yBot, 5);
    let side = rnd() < 0.5 ? -1 : 1;
    for (let y = yTop - 16 - rnd() * 10; y > Math.max(yBot + 26, 70); y -= 24 + rnd() * 16) {
        const len = 16 + rnd() * 12, slope = 1.15 + rnd() * 0.55;
        const nx = side / Math.hypot(1, slope), ny = -slope / Math.hypot(1, slope);
        let x = shaftX(y), yy = y;
        for (let d = 0; d < len; d += 1.5) { carve(x, yy, 3.2); x += nx * 1.5; yy += ny * 1.5; }
        carve(x, yy, 4.5 + rnd() * 2.5);
        side = -side;
    }
}

function dataSet(data, i, m) {
    data[i] = MATBYTE[m];
    data[i + 1] = m === WATER ? 128 : 0;
    data[i + 2] = m === WATER ? 128 : 0;
    data[i + 3] = m === WATER ? 0 : 255;
}

/**
 * Create the preset world builder dictionary bound to the engine's current RNG and bar spawner.
 * @param {() => number} getRnd  returns the active RNG function
 * @param {(x: number, y: number, w: number, h: number) => void} addBar  pushes a concrete bar onto bodies
 */
export function createWorldPresets(getRnd, addBar) {
    function blankWorld(surf) {
        const data = new Uint8Array(W * H * 4);
        const set = (x, y, m, a = 0) => {
            if (x < 0 || x >= W || y < 0 || y >= H) return;
            const i = (y * W + x) * 4, rest = m === WATER ? 128 : 0;
            data[i] = m === SAND ? soilByteAt(x, y) : MATBYTE[m];
            data[i + 1] = rest; data[i + 2] = rest; data[i + 3] = a;
        };
        const matOf = (x, y) => (data[(y * W + x) * 4] + 30) / 60 | 0;
        for (let y = 0; y < H; y++)
            for (let x = 0; x < W; x++) {
                if (y < BEDROCK_TOP) set(x, y, BEDROCK, 255);
                else if (y <= surf(x)) set(x, y, SAND, 255);
            }
        return {
            data, set,
            pool(x0, x1, level) {
                for (let x = x0; x <= x1; x++)
                    for (let y = BEDROCK_TOP; y <= level; y++) if (matOf(x, y) === AIR) set(x, y, WATER, 0);
            },
            carve(cx, cy, r) {
                for (let y = Math.round(cy - r); y <= Math.round(cy + r); y++)
                    for (let x = Math.round(cx - r); x <= Math.round(cx + r); x++) {
                        if (x < 0 || x >= W || y < BEDROCK_TOP || y >= H) continue;
                        if ((x - cx) * (x - cx) + (y - cy) * (y - cy) <= r * r && matOf(x, y) === SAND) set(x, y, AIR, 0);
                    }
            },
            chamber(cx, cy, rx, ry) {
                for (let dx = -rx; dx <= rx; dx++) {
                    const topH = Math.min(rx - Math.abs(dx), Math.round(ry * 1.4));
                    const botH = Math.round(ry * Math.sqrt(Math.max(0, 1 - (dx / rx) * (dx / rx))));
                    for (let y = cy - botH; y <= cy + topH; y++)
                        if (y >= BEDROCK_TOP && matOf(Math.round(cx + dx), Math.round(y)) === SAND) set(Math.round(cx + dx), Math.round(y), WATER, 0);
                }
            },
            bar: addBar,
        };
    }

    function buildScene() {
        const rnd = getRnd();
        const data = new Uint8Array(W * H * 4);
        const set = (x, y, m, a) => {
            const i = (y * W + x) * 4;
            const rest = m === WATER ? 128 : 0;
            data[i] = m === SAND ? soilByteAt(x, y) : MATBYTE[m];
            data[i + 1] = rest;
            data[i + 2] = rest;
            data[i + 3] = a;
        };

        for (let y = 0; y < H; y++) {
            for (let x = 0; x < W; x++) {
                if (y < BEDROCK_TOP) set(x, y, BEDROCK, 255);
                else if (y <= surfaceHeight(x)) set(x, y, SAND, 255);
                else set(x, y, AIR, 0);
            }
        }

        const LAKE_LEVEL = 284;
        for (let x = 232; x <= 488; x++) {
            const h = surfaceHeight(x);
            for (let y = h + 1; y <= LAKE_LEVEL; y++) if (y < H) set(x, y, WATER, 0);
        }

        const barsEarly = [
            [500, 250, 140, 10], [100, 216, 110, 9], [430, 80, 9, 120], [560, 158, 140, 9],
        ];
        const pockets = [];
        const pocketCount = 3 + (rnd() * 3 | 0);
        let pGuard = 0;
        while (pockets.length < pocketCount && pGuard++ < 400) {
            const rx = 14 + (rnd() * 12 | 0);
            const ry = 8 + (rnd() * 6 | 0);
            let cx;
            for (let g = 0; g < 50; g++) {
                cx = 110 + rnd() * 540;
                if (Math.abs(cx - 360) < 140) continue;
                if (cx > 556 && cx < 704) continue;
                break;
            }
            const surfAtCx = surfaceHeight(cx);
            const cyTop = Math.max(BEDROCK_TOP + ry + 4, 30);
            const cyBot = Math.min(surfAtCx - ry - 8, 260);
            if (cyBot <= cyTop + 4) continue;
            const cy = cyTop + rnd() * (cyBot - cyTop);
            let blocked = false;
            for (const [bx, by, bw, bh] of barsEarly) {
                if (cx + rx + 16 > bx && cx - rx - 16 < bx + bw
                    && cy + ry + 6 > by && cy - ry - 6 < by + bh + 80) { blocked = true; break; }
            }
            if (blocked) continue;
            let tooClose = false;
            for (const [px, py, prx, pry] of pockets) {
                if (Math.hypot((cx - px) / (prx + rx + 18), (cy - py) / (pry + ry + 14)) < 1) {
                    tooClose = true; break;
                }
            }
            if (tooClose) continue;
            pockets.push([cx, cy, rx, ry]);
        }
        if (pockets.length < 2) {
            if (!pockets.length) pockets.push([180, 150, 22, 12]);
            if (pockets.length < 2) pockets.push([600, 80, 22, 12]);
        }
        for (const [cx, cy, rx, ry] of pockets) {
            for (let dx = -rx; dx <= rx; dx++) {
                const x = cx + dx;
                const topH = Math.min(rx - Math.abs(dx), Math.round(ry * 1.4));
                const botH = Math.round(ry * Math.sqrt(Math.max(0, 1 - (dx / rx) * (dx / rx))));
                for (let y = cy - botH; y <= cy + topH; y++)
                    if (y >= BEDROCK_TOP && y < surfaceHeight(x) - 6) set(x, y, WATER, 0);
            }
        }

        const bars = [
            [500, 250, 140, 10],
            [100, 216, 110, 9],
            [430, 80, 9, 120],
            [560, 158, 140, 9],
        ];
        for (const [bx, by, bw, bh] of bars) addBar(bx, by, bw, bh);

        for (let y = 108; y < 158; y++) {
            for (let x = 580; x <= 680; x++) {
                if (x > 622 && x < 638) continue;
                const dx = (x - 630) / 50;
                const inRect = y >= 140;
                const inEll = !inRect && dx * dx + Math.pow((y - 140) / 32, 2) <= 1;
                if (inRect || inEll) set(x, y, WATER, 0);
            }
        }

        const avoid = (x, y) => {
            if (x < 95 || x > 665 || y < 16) return true;
            const minH = Math.min(surfaceHeight(x - 10), surfaceHeight(x), surfaceHeight(x + 10));
            if (y > minH - (Math.abs(x - 360) < 150 ? 26 : 14)) return true;
            for (const [px, py, prx, pry] of pockets)
                if (Math.pow((x - px) / (prx + 12), 2) + Math.pow((y - py) / (pry + 14), 2) <= 1) return true;
            if (x > 556 && x < 704 && y > 86 && y < 182) return true;
            for (const [bx, by, bw, bh] of bars)
                if (x > bx - 20 && x < bx + bw + 20 && y < by + bh + 10 && y > by - 46) return true;
            return false;
        };
        const carve = (cx2, cy2, r) => {
            for (let y = Math.round(cy2 - r); y <= Math.round(cy2 + r); y++)
                for (let x = Math.round(cx2 - r); x <= Math.round(cx2 + r); x++) {
                    if (x < 0 || x >= W || y < BEDROCK_TOP || y >= H) continue;
                    if ((x - cx2) * (x - cx2) + (y - cy2) * (y - cy2) > r * r) continue;
                    if (avoid(x, y)) continue;
                    const i = (y * W + x) * 4;
                    if (((data[i] + 30) / 60 | 0) === SAND) { data[i] = 0; data[i + 1] = 0; data[i + 2] = 0; data[i + 3] = 0; }
                }
        };
        const lanes = [135, 205, 290, 375, 465, 545, 640].map(x => x + (rnd() - 0.5) * 24);
        const banks = lanes.filter(x => Math.abs(x - 360) >= 140);
        const open = new Set([banks[rnd() * banks.length | 0], banks[rnd() * banks.length | 0]]);
        for (const ax of lanes) {
            const top = surfaceHeight(Math.round(ax));
            const yTop = open.has(ax) ? top + 2 : top - (Math.abs(ax - 360) < 140 ? 30 : 20);
            carveNest(carve, ax, yTop, 20 + rnd() * 10, rnd);
        }
        for (let k = 0; k < 60; k++) carve(105 + rnd() * 550, 25 + rnd() * 230, 2 + rnd() * 2.5);
        return data;
    }

    function sceneDunes() {
        const rnd = getRnd();
        const p = [rnd() * 6.28, rnd() * 6.28, rnd() * 6.28];
        const surf = x => Math.round(250 + 44 * Math.sin(x * 0.011 + p[0])
            + 18 * Math.sin(x * 0.029 + p[1]) + 6 * Math.sin(x * 0.083 + p[2]));
        const w = blankWorld(surf);
        let lo = 140;
        for (let x = 140; x < 660; x++) if (surf(x) < surf(lo)) lo = x;
        const level = surf(lo) + 14;
        let x0 = lo, x1 = lo;
        while (x0 > 110 && surf(x0 - 1) < level) x0--;
        while (x1 < 690 && surf(x1 + 1) < level) x1++;
        w.pool(x0, x1, level);
        return w.data;
    }

    function sceneDam() {
        const floor = 190;
        const surf = x => x < 120 ? 430
            : x < 280 ? Math.round(430 - (x - 120) * 1.5)
                : floor + Math.round(4 * Math.sin(x * 0.03));
        const w = blankWorld(surf);
        w.bar(440, floor - 24, 14, 250);
        w.pool(121, 439, 400);
        for (const hx of [520, 610, 700]) {
            w.bar(hx, floor - 6, 8, 44);
            w.bar(hx + 52, floor - 6, 8, 44);
            w.bar(hx - 4, floor + 38, 68, 9);
        }
        return w.data;
    }

    function sceneTower() {
        const rnd = getRnd();
        const floor = 200;
        const ph = rnd() * 6.28;
        const surf = x => (x > 250 && x < 550) ? floor : floor + Math.round(8 * Math.sin(x * 0.02 + ph));
        const w = blankWorld(surf);
        for (let s = 0; s < 5; s++) {
            const y = floor + 1 + s * 56;
            for (const cx of [330, 396, 462]) w.bar(cx, y, 9, 46);
            w.bar(322, y + 46, 157, 10);
        }
        w.carve(600, floor, 46);
        w.pool(556, 644, floor - 6);
        return w.data;
    }

    function sceneCaverns() {
        const rnd = getRnd();
        const surf = x => 340 + Math.round(6 * Math.sin(x * 0.017 + 0.6));
        const w = blankWorld(surf);
        for (let k = 0; k < 6; k++) {
            const ax = 130 + k * 108 + (rnd() - 0.5) * 30;
            const top = surf(Math.round(ax));
            carveNest(w.carve, ax, k % 2 === 0 ? top + 2 : top - 22, 22 + rnd() * 10, rnd);
        }
        for (let k = 0; k < 5; k++) w.chamber(Math.round(184 + k * 108 + (rnd() - 0.5) * 16), Math.round(110 + rnd() * 150), 14 + (rnd() * 6 | 0), 9);
        return w.data;
    }

    function sceneCanyon() {
        const gap = x => (x > 205 && x < 285) || (x > 515 && x < 595);
        const w = blankWorld(x => gap(x) ? 150 : 330);
        w.pool(206, 284, 178);
        w.pool(516, 594, 178);
        w.bar(185, 331, 120, 10);
        w.bar(495, 331, 120, 10);
        return w.data;
    }

    function sceneBunker() {
        const surf = x => {
            if (x < 115) return 430;
            if (x < 135) return 345;
            if (x < 340) return 300;
            if (x < 400) return 352;
            if (x < 556) return Math.round(352 - (x - 400) * 0.78);
            if (x < 566) return 230;
            if (x < 675) return 169;
            if (x < 690) return 230;
            return 268;
        };
        const w = blankWorld(surf);
        w.pool(135, 339, 330);
        w.bar(556, 160, 128, 10);
        w.bar(556, 170, 9, 62);
        w.bar(675, 170, 9, 62);
        return w.data;
    }

    function sceneConvection() {
        const surf = x => (x > 160 && x < 640) ? 210 : 340;
        const w = blankWorld(surf);
        w.carve(400, 140, 140);
        w.bar(250, 210, 300, 12);
        w.pool(240, 560, 340);
        return w.data;
    }

    function sceneErosion() {
        const surf = x => x < 140 ? 440 : x < 540 ? Math.round(440 - (x - 140) * 0.62) : 192;
        const w = blankWorld(surf);
        w.carve(640, 175, 45);
        w.pool(585, 695, 180);
        return w.data;
    }

    function sceneAquifer() {
        const surf = x => 310 + Math.round(14 * Math.sin(x * 0.015));
        const w = blankWorld(surf);
        for (let y = 70; y < 170; y++) {
            for (let x = 140; x <= 660; x++) {
                const i = (y * W + x) * 4;
                dataSet(w.data, i, WATER);
            }
        }
        w.bar(135, 172, 530, 14);
        w.bar(360, 186, 12, 120);
        return w.data;
    }

    return {
        classic: buildScene, dunes: sceneDunes, dam: sceneDam, tower: sceneTower, caverns: sceneCaverns,
        convection: sceneConvection, erosion: sceneErosion, aquifer: sceneAquifer,
        canyon: sceneCanyon, bunker: sceneBunker,
    };
}
