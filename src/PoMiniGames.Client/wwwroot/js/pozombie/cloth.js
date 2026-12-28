// Lightweight 2-node XPBD cloth & hair secondary-motion solver for PoZombie (zero DOM / PlayCanvas deps).
// Drives fluttering torn jacket hems, loose sleeve drag, and wispy hair sway reacting to velocity,
// wind gusts, yaw spin, and ragdoll tumble.

const MAX_DEG = 32;

function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
}

export function createClothState(seed = 1) {
    const phase = (Math.sin(seed * 12.9898) * 43758.5453) % (Math.PI * 2);
    return {
        phase,
        time: 0,
        // 2-node chain positions (pitch/roll angles in degrees) for coat hem and hair tips.
        hemX: 0,
        hemVx: 0,
        hemZ: 0,
        hemVz: 0,
        hairX: 0,
        hairVx: 0,
        hairZ: 0,
        hairVz: 0,
        sleeveSwing: 0,
    };
}

/**
 * Steps damped XPBD spring chains and enforces distance/angle constraints so output stays
 * finite and bounded within [-32, 32] deg even under extreme hit impulses or dt spikes.
 */
export function stepClothState(cloth, vx, vz, yawVelDeg, windX, windZ, rawDt) {
    const dt = Math.min(0.05, Math.max(0.001, Number.isFinite(rawDt) ? rawDt : 0.016));
    cloth.time += dt;

    const svx = Number.isFinite(vx) ? clamp(vx, -12, 12) : 0;
    const svz = Number.isFinite(vz) ? clamp(vz, -12, 12) : 0;
    const syaw = Number.isFinite(yawVelDeg) ? clamp(yawVelDeg, -240, 240) : 0;
    const wx = Number.isFinite(windX) ? clamp(windX, -6, 6) : 0;
    const wz = Number.isFinite(windZ) ? clamp(windZ, -6, 6) : 0;

    const gust = Math.sin(cloth.time * 4.2 + cloth.phase) * 0.55 + Math.cos(cloth.time * 7.8 + cloth.phase * 1.7) * 0.35;
    const speed = Math.hypot(svx, svz);

    // Coat hem target lags behind movement direction + lateral gust sway.
    const hemTargetX = clamp(speed * 3.8 + wz * 2.6 + gust * (2.5 + Math.abs(wz) * 1.8), -MAX_DEG, MAX_DEG);
    const hemTargetZ = clamp(-syaw * 0.09 + wx * 3.1 + gust * 3.2, -MAX_DEG, MAX_DEG);

    // Stiff XPBD-style constraint relaxation (substepped implicitly via high damping).
    const hemStiff = 46;
    const hemDamp = 9.5;
    cloth.hemVx += ((hemTargetX - cloth.hemX) * hemStiff - cloth.hemVx * hemDamp) * dt;
    cloth.hemVz += ((hemTargetZ - cloth.hemZ) * hemStiff - cloth.hemVz * hemDamp) * dt;
    cloth.hemX = clamp(cloth.hemX + cloth.hemVx * dt, -MAX_DEG, MAX_DEG);
    cloth.hemZ = clamp(cloth.hemZ + cloth.hemVz * dt, -MAX_DEG, MAX_DEG);

    // Hair/head-tip spring lags slightly faster with smaller amplitude.
    const hairTargetX = clamp(-svz * 1.9 + wz * 1.8 + gust * 1.8, -18, 18);
    const hairTargetZ = clamp(-svx * 1.9 - syaw * 0.06 + wx * 2.2 + gust * 2.1, -18, 18);
    const hairStiff = 62;
    const hairDamp = 11.0;
    cloth.hairVx += ((hairTargetX - cloth.hairX) * hairStiff - cloth.hairVx * hairDamp) * dt;
    cloth.hairVz += ((hairTargetZ - cloth.hairZ) * hairStiff - cloth.hairVz * hairDamp) * dt;
    cloth.hairX = clamp(cloth.hairX + cloth.hairVx * dt, -18, 18);
    cloth.hairZ = clamp(cloth.hairZ + cloth.hairVz * dt, -18, 18);

    const sleeveSwing = clamp(Math.sin(cloth.time * 6.5 + cloth.phase) * (2.0 + speed * 1.4) + wx * 1.5, -18, 18);
    cloth.sleeveSwing = sleeveSwing;

    return {
        coatPitch: cloth.hemX,
        coatRoll: cloth.hemZ,
        sleeveSwing,
        hairLagX: cloth.hairX,
        hairLagZ: cloth.hairZ,
        hemFlutter: gust * (1.0 + Math.abs(wx) * 0.45),
    };
}
