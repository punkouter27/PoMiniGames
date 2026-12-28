// Pure client-side run telemetry heatmap recorder, replay ghost interpolator, and zero-cost
// local tactical coach for PoZombie (zero DOM / PlayCanvas / server AI deps).

const SVG_W = 220;
const SVG_H = 160;
const MAX_PATH_POINTS = 240;
const MAX_KILL_DOTS = 64;
const SAMPLE_INTERVAL = 0.5;

const DEFAULT_BOUNDS = {
    minX: -14,
    maxX: 12,
    minZ: -21,
    maxZ: 4,
};

function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
}

function toMapCoord(x, z, bounds) {
    const nx = (x - bounds.minX) / Math.max(1, bounds.maxX - bounds.minX);
    const nz = (z - bounds.minZ) / Math.max(1, bounds.maxZ - bounds.minZ);
    // Keep z=-21 (forest treeline) at top of map and z=+4 (porch stairs) at bottom.
    return {
        x: Math.round(clamp(nx, 0.03, 0.97) * SVG_W),
        y: Math.round(clamp(nz, 0.04, 0.96) * SVG_H),
    };
}

/**
 * Generates a crisp 1-sentence local tactical coaching tip on Game Over ($0 runtime AI cost).
 */
export function generateTacticalTip({
    kills = 0,
    headshots = 0,
    knifeKills = 0,
    survivalSeconds = 0,
    weatherId = 'autumn',
    ammoEmpty = false,
} = {}) {
    const hsPct = kills > 0 ? Math.round((headshots / kills) * 100) : 0;
    if (kills === 0) {
        return 'Aim slightly higher at the treeline—headshots drop Shamblers cleanly before they reach the stairs.';
    }
    if (ammoEmpty && knifeKills === 0) {
        return 'Once the pistol locks empty, circle-strafe around trees and slash backward instead of standing still.';
    }
    if (hsPct < 28 && kills >= 4) {
        return `Headshot rate was ${hsPct}%—save your 50 bullets for headshots and leg-shots to slow Brutes into crawlers.`;
    }
    if ((weatherId === 'dusk' || weatherId === 'bloodmoon') && survivalSeconds < 45) {
        return 'Use the tactical flashlight [F] to spot Runners flanking early through the dark mist.';
    }
    if (knifeKills >= 3) {
        return `Strong blade work (${knifeKills} knife kills)! Funnel hordes up the wooden stairs to slash one at a time.`;
    }
    if (survivalSeconds >= 60) {
        return `Solid ${Math.round(survivalSeconds)}s stand with ${hsPct}% headshots—try Blood Moon or Cold Rain next for higher intensity.`;
    }
    return `Good pace (${kills} kills, ${hsPct}% HS)—feather shots down the stairs to stretch those 50 rounds into Wave 3.`;
}

/**
 * Interpolates a recorded run path for the optional 3D Replay Ghost.
 */
export function sampleGhostPose(ghostPath, elapsed) {
    if (!Array.isArray(ghostPath) || ghostPath.length === 0) return null;
    if (elapsed <= ghostPath[0].t) {
        const p = ghostPath[0];
        return { x: p.x, y: p.y, z: p.z, yawDeg: p.yaw };
    }
    const last = ghostPath[ghostPath.length - 1];
    if (elapsed >= last.t) {
        return { x: last.x, y: last.y, z: last.z, yawDeg: last.yaw };
    }
    for (let i = 1; i < ghostPath.length; i++) {
        const b = ghostPath[i];
        if (elapsed <= b.t) {
            const a = ghostPath[i - 1];
            const span = Math.max(0.001, b.t - a.t);
            const f = (elapsed - a.t) / span;
            let dy = b.yaw - a.yaw;
            while (dy > 180) dy -= 360;
            while (dy < -180) dy += 360;
            return {
                x: a.x + (b.x - a.x) * f,
                y: a.y + (b.y - a.y) * f,
                z: a.z + (b.z - a.z) * f,
                yawDeg: a.yaw + dy * f,
            };
        }
    }
    return { x: last.x, y: last.y, z: last.z, yawDeg: last.yaw };
}

export function createRunTelemetry(customBounds = null) {
    const bounds = { ...DEFAULT_BOUNDS, ...(customBounds ?? {}) };
    let path = [];
    let killDots = [];
    let ammoEmptyWorld = null;
    let deathWorld = null;
    let lastSampleTime = -1;
    let knifeKills = 0;

    const reset = () => {
        path = [];
        killDots = [];
        ammoEmptyWorld = null;
        deathWorld = null;
        lastSampleTime = -1;
        knifeKills = 0;
    };

    const samplePath = (elapsed, x, y, z, yawDeg) => {
        if (path.length >= MAX_PATH_POINTS) return;
        if (lastSampleTime >= 0 && elapsed - lastSampleTime < SAMPLE_INTERVAL) return;
        lastSampleTime = elapsed;
        path.push({
            t: +elapsed.toFixed(1),
            x: +x.toFixed(2),
            y: +y.toFixed(2),
            z: +z.toFixed(2),
            yaw: Math.round(yawDeg),
        });
    };

    const recordKill = (x, z, isHeadshot = false, isKnife = false) => {
        if (isKnife) knifeKills += 1;
        if (killDots.length >= MAX_KILL_DOTS) return;
        const m = toMapCoord(x, z, bounds);
        killDots.push({ x: m.x, y: m.y, head: !!isHeadshot, knife: !!isKnife });
    };

    const recordAmmoEmpty = (x, z, elapsed) => {
        if (ammoEmptyWorld) return;
        const m = toMapCoord(x, z, bounds);
        ammoEmptyWorld = { x: m.x, y: m.y, t: +elapsed.toFixed(1) };
    };

    const recordDeath = (x, z, elapsed) => {
        const m = toMapCoord(x, z, bounds);
        deathWorld = { x: m.x, y: m.y, t: +elapsed.toFixed(1) };
    };

    const buildSummary = ({
        score = 0,
        wave = 1,
        kills = 0,
        headshots = 0,
        survivalSeconds = 0,
        weatherId = 'autumn',
    } = {}) => {
        const hsPct = kills > 0 ? Math.round((headshots / kills) * 100) : 0;
        const pts = path.map((p) => toMapCoord(p.x, p.z, bounds));
        const pathPoints = pts.map((p) => `${p.x},${p.y}`).join(' ');
        const coachTip = generateTacticalTip({
            score,
            wave,
            kills,
            headshots,
            knifeKills,
            survivalSeconds,
            weatherId,
            ammoEmpty: !!ammoEmptyWorld,
        });

        return {
            svgWidth: SVG_W,
            svgHeight: SVG_H,
            pathPoints,
            killDots,
            ammoEmptyDot: ammoEmptyWorld,
            deathDot: deathWorld,
            knifeKills,
            headshotPct: hsPct,
            coachTip,
        };
    };

    return {
        reset,
        samplePath,
        recordKill,
        recordAmmoEmpty,
        recordDeath,
        getGhostPath: () => path.slice(),
        buildSummary,
    };
}
