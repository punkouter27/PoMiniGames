// Pure wave director, scoring, streak multiplier, and pickup drop rules for PoZombie.
// Zero DOM / PlayCanvas imports so Node unit tests verify the ~60-second pacing curve directly.

export const INTRO_GRACE_SECONDS = 2.5;
export const STREAK_WINDOW_SECONDS = 4.0;
export const MAX_STREAK = 5;
export const PICKUP_LIFETIME_SECONDS = 18.0;

export const ARCHETYPES = Object.freeze({
    shambler: {
        id: 'shambler',
        label: 'Shambler',
        hp: 75,
        speed: 2.35,
        damage: 14,
        attackRange: 1.5,
        attackCooldown: 0.9,
        score: 100,
        headRadius: 0.27,
        headY: 1.52,
        bodyRadius: 0.42,
        bodyHeight: 1.38,
        scale: 1.0,
        dropChance: 0.16,
    },
    runner: {
        id: 'runner',
        label: 'Runner',
        hp: 50,
        speed: 4.35,
        damage: 12,
        attackRange: 1.55,
        attackCooldown: 0.72,
        score: 150,
        headRadius: 0.26,
        headY: 1.46,
        bodyRadius: 0.36,
        bodyHeight: 1.32,
        scale: 0.95,
        dropChance: 0.22,
    },
    brute: {
        id: 'brute',
        label: 'Brute',
        hp: 220,
        speed: 1.85,
        damage: 25,
        attackRange: 1.85,
        attackCooldown: 1.15,
        score: 350,
        headRadius: 0.34,
        headY: 1.88,
        bodyRadius: 0.6,
        bodyHeight: 1.72,
        scale: 1.28,
        dropChance: 1.0,
    },
});

export function waveForTime(elapsed) {
    if (elapsed < 15) return 1;
    if (elapsed < 32) return 2;
    if (elapsed < 50) return 3;
    return 4 + Math.floor((elapsed - 50) / 16);
}

export function getWaveConfig(wave) {
    const w = Math.max(1, wave | 0);
    if (w === 1) {
        return { wave: 1, maxActive: 7, spawnInterval: 1.9, speedScale: 1.0, runnerChance: 0.0, bruteChance: 0.0 };
    }
    if (w === 2) {
        return { wave: 2, maxActive: 12, spawnInterval: 1.3, speedScale: 1.08, runnerChance: 0.36, bruteChance: 0.0 };
    }
    if (w === 3) {
        return { wave: 3, maxActive: 17, spawnInterval: 0.98, speedScale: 1.16, runnerChance: 0.38, bruteChance: 0.16 };
    }
    const extra = w - 3;
    return {
        wave: w,
        maxActive: Math.min(34, 17 + extra * 4),
        spawnInterval: Math.max(0.48, 0.98 - extra * 0.11),
        speedScale: Math.min(1.65, 1.16 + extra * 0.08),
        runnerChance: 0.42,
        bruteChance: Math.min(0.28, 0.16 + extra * 0.03),
    };
}

export function pickArchetype(wave, rng = Math.random) {
    const cfg = getWaveConfig(wave);
    const r = rng();
    if (r < cfg.bruteChance) return ARCHETYPES.brute;
    if (r < cfg.bruteChance + cfg.runnerChance) return ARCHETYPES.runner;
    return ARCHETYPES.shambler;
}

export function pickDropKind(_playerHp, _rng = Math.random) {
    // No weapon/ammo drops — player is strictly limited to 50 pistol bullets then knife only.
    return 'medkit';
}

export function createRunState() {
    return {
        elapsed: 0,
        graceRemaining: INTRO_GRACE_SECONDS,
        wave: 1,
        score: 0,
        kills: 0,
        headshots: 0,
        streak: 0,
        streakTimer: 0,
        spawnTimer: 0.4,
    };
}

/** Advances wave timer, streak decay, and spawn cadence. Returns { waveChanged, shouldSpawn, wave }. */
export function stepWaveDirector(run, dt, activeZombieCount) {
    run.elapsed = Math.max(0, run.elapsed + dt);
    if (run.streakTimer > 0) {
        run.streakTimer -= dt;
        if (run.streakTimer <= 0) {
            run.streakTimer = 0;
            run.streak = 0;
        }
    }

    if (run.graceRemaining > 0) {
        run.graceRemaining = Math.max(0, run.graceRemaining - dt);
        return { waveChanged: false, shouldSpawn: false, wave: run.wave };
    }

    const activeTime = Math.max(0, run.elapsed - INTRO_GRACE_SECONDS);
    const nextWave = waveForTime(activeTime);
    const waveChanged = nextWave > run.wave;
    if (waveChanged) run.wave = nextWave;

    const cfg = getWaveConfig(run.wave);
    let shouldSpawn = false;
    run.spawnTimer -= dt;
    if (run.spawnTimer <= 0 && activeZombieCount < cfg.maxActive) {
        shouldSpawn = true;
        run.spawnTimer = cfg.spawnInterval;
    } else if (run.spawnTimer < 0) {
        run.spawnTimer = 0.25;
    }

    return { waveChanged, shouldSpawn, wave: run.wave };
}

/** Records a zombie kill and returns { points, streak, dropKind }. */
export function recordKill(run, archetype, isHeadshot, playerHp, rng = Math.random) {
    run.kills += 1;
    if (isHeadshot) run.headshots += 1;
    run.streak = run.streakTimer > 0 ? Math.min(MAX_STREAK, run.streak + 1) : 1;
    run.streakTimer = STREAK_WINDOW_SECONDS;

    const base = archetype.score;
    const headBonus = isHeadshot ? 1.5 : 1.0;
    const points = Math.round(base * headBonus * run.streak);
    run.score = Math.max(0, run.score + points);

    const dropKind = rng() < archetype.dropChance ? pickDropKind(playerHp, rng) : null;
    return { points, streak: run.streak, dropKind };
}

export function assertRunInvariants(run) {
    return run.score >= 0
        && run.wave >= 1
        && run.kills >= 0
        && run.headshots >= 0
        && run.headshots <= run.kills
        && run.elapsed >= 0;
}
