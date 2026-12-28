// Pure local adaptive pacing director for PoZombie (<0.1 ms/tick, $0 runtime cost).
// Tunes spawn cadence and archetype pressure to hit a tense ~60s survival climax curve
// based on remaining bullets, HP, knife transition, streak, and active horde size.

function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
}

export function createPacingDirector() {
    let knifeTransitionTime = -1;

    const reset = () => {
        knifeTransitionTime = -1;
    };

    /**
     * Evaluates current combat tension and returns bounded director adjustments.
     */
    const evaluate = ({
        elapsed = 0,
        wave = 1,
        hp = 100,
        ammo = 50,
        isMelee = false,
        activeZombies = 0,
        streak = 0,
        kills = 0,
    } = {}) => {
        if (isMelee && ammo <= 0 && knifeTransitionTime < 0) {
            knifeTransitionTime = elapsed;
        }

        const tensionTarget = clamp(0.30 + (Math.max(0, elapsed) / 60) * 0.70, 0.30, 1.0);
        const lowHp = hp <= 30;
        const knifeBreather = knifeTransitionTime >= 0 && (elapsed - knifeTransitionTime) < 2.5;
        const cruising = hp >= 80 && streak >= 3 && activeZombies <= 8;
        const lowAmmo = !isMelee && ammo <= 10;

        let spawnIntervalMult = 1.0;
        let speedMult = 1.0;
        let runnerBoost = 0;
        let bruteBoost = 0;

        // Quantized heuristic pressure adjustments (keeps difficulty thrilling, never unfair).
        if (lowHp) {
            spawnIntervalMult += 0.16;
            speedMult -= 0.04;
        } else if (cruising) {
            spawnIntervalMult -= 0.15;
            speedMult += 0.06;
            runnerBoost += 0.08;
        }

        if (knifeBreather) {
            // Brief 2.5s window when bullet #50 spends so the player registers the knife draw!
            spawnIntervalMult += 0.18;
        } else if (isMelee && kills >= 8) {
            runnerBoost += 0.06;
        }

        if (lowAmmo && !isMelee) {
            // Subtle dramatic tension boost when approaching empty magazine.
            speedMult += 0.03;
        }

        if (wave >= 3 && hp >= 60) {
            bruteBoost += Math.min(0.08, (wave - 2) * 0.03);
        }

        const hpStress = 1 - clamp(hp / 100, 0, 1);
        const hordeStress = clamp(activeZombies / 18, 0, 1);
        const intensity = clamp(tensionTarget * 0.45 + hpStress * 0.30 + hordeStress * 0.25, 0.1, 1.0);

        return {
            tensionTarget: +tensionTarget.toFixed(3),
            spawnIntervalMult: +clamp(spawnIntervalMult, 0.76, 1.28).toFixed(3),
            speedMult: +clamp(speedMult, 0.94, 1.12).toFixed(3),
            runnerBoost: +clamp(runnerBoost, 0, 0.18).toFixed(3),
            bruteBoost: +clamp(bruteBoost, 0, 0.14).toFixed(3),
            intensity: +intensity.toFixed(3),
        };
    };

    return { reset, evaluate };
}
