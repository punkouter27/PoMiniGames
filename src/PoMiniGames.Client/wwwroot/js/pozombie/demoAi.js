// Autonomous Demo Mode AI controller for PoZombie.
// Starts at the top of the stairs with the 50-bullet Pistol, holds and shoots for 5 full
// seconds once zombies appear, then descends into the yard. Once switched to the Knife,
// closes into melee range, slashes threats, and grabs medkits when injured. Never submits scores.

export const STAIRS_HOLD_SECONDS = 5.0;

export function createDemoAi(nav) {
    let waypointIdx = 0;
    let strafeSign = 1;
    let modeTimer = 0;
    let stairsShootTimer = 0;
    let descendBias = false;
    let shotBurstTimer = 0;

    const wrapAngle = (a) => {
        while (a > 180) a -= 360;
        while (a < -180) a += 360;
        return a;
    };

    const reset = () => {
        waypointIdx = 0;
        strafeSign = 1;
        modeTimer = 0;
        stairsShootTimer = 0;
        descendBias = false;
        shotBurstTimer = 0;
    };

    const step = (dt, player, zombies, pickups, weaponState) => {
        modeTimer += dt;
        if (modeTimer > 5.5) {
            modeTimer = 0;
            strafeSign = -strafeSign;
            descendBias = !descendBias || Math.random() < 0.65;
            if (nav.spawn.yardWaypoints?.length) {
                waypointIdx = (waypointIdx + 1 + Math.floor(Math.random() * 2)) % nav.spawn.yardWaypoints.length;
            }
        }

        const pPos = player.state.pos;
        const eye = player.getEyePosition();
        const isKnife = weaponState.weaponId === 'knife';

        // Find highest-priority living zombie.
        let target = null;
        let bestScore = Infinity;
        let nearestDist = Infinity;
        for (const z of zombies) {
            if (z.dead) continue;
            const d = Math.hypot(z.x - pPos.x, z.z - pPos.z);
            if (d < nearestDist) nearestDist = d;
            const weight = z.arch.id === 'runner' ? 0.72 : z.arch.id === 'brute' ? 0.92 : 1.0;
            const s = d * weight;
            if (s < bestScore) { bestScore = s; target = z; }
        }

        let fire = false;
        let yawDelta = 0;
        let pitchDelta = 0;
        let absDYaw = 180;

        if (target) {
            if (!isKnife && stairsShootTimer < STAIRS_HOLD_SECONDS) {
                stairsShootTimer += dt;
                if (stairsShootTimer >= STAIRS_HOLD_SECONDS) {
                    descendBias = true;
                }
            }
            const aimHead = !isKnife && Math.random() < 0.45;
            const tx = target.x;
            const ty = target.y + (aimHead ? target.arch.headY : target.arch.bodyHeight * 0.68);
            const tz = target.z;
            const dx = tx - eye.x;
            const dy = ty - eye.y;
            const dz = tz - eye.z;
            const horiz = Math.hypot(dx, dz) || 1;

            const wantYaw = (Math.atan2(-dx, -dz) * 180) / Math.PI;
            const wantPitch = (Math.atan2(dy, horiz) * 180) / Math.PI;
            const dYaw = wrapAngle(wantYaw - player.state.yawDeg);
            const dPitch = wantPitch - player.state.pitchDeg;
            absDYaw = Math.abs(dYaw);

            const turnSpeed = 240 * dt;
            yawDelta = Math.max(-turnSpeed, Math.min(turnSpeed, dYaw * Math.min(1, dt * 8.5)));
            pitchDelta = Math.max(-turnSpeed, Math.min(turnSpeed, dPitch * Math.min(1, dt * 8.5)));

            shotBurstTimer += dt;
            if (isKnife) {
                if (nearestDist <= 2.9 && absDYaw < 28) fire = true;
            } else if (absDYaw < 8.5 && Math.abs(dPitch) < 8.0) {
                fire = Math.sin(shotBurstTimer * 7.5) > -0.65;
            }
        } else {
            // Scan the forest treeline calmly during grace period.
            const sweepYaw = 8 + Math.sin(modeTimer * 0.8) * 26;
            const dYaw = wrapAngle(sweepYaw - player.state.yawDeg);
            yawDelta = dYaw * Math.min(1, dt * 3);
            pitchDelta = (-10 - player.state.pitchDeg) * Math.min(1, dt * 3);
        }

        let moveForward = 0;
        let moveX = 0;
        let goal = null;
        const holdingStairs = !isKnife && stairsShootTimer < STAIRS_HOLD_SECONDS;

        if (!holdingStairs) {
            if (pickups.length > 0 && player.state.hp < 75 && nearestDist > 3.8) {
                goal = { x: pickups[0].x, z: pickups[0].z };
            } else if (isKnife && target) {
                // Close into melee range, then strafe while slashing.
                if (nearestDist > 2.2) {
                    goal = { x: target.x, z: target.z };
                } else {
                    moveForward = -0.15;
                    moveX = strafeSign * 0.72;
                }
            } else if (nearestDist < 5.5 && target) {
                moveForward = -0.8;
                moveX = strafeSign * 0.65;
            } else if (pPos.z > -4.0) {
                goal = { x: -0.1, z: -4.5 };
            } else if (descendBias && nav.spawn.yardWaypoints?.length) {
                goal = nav.spawn.yardWaypoints[waypointIdx];
            }
        }

        if (goal) {
            const dx = goal.x - pPos.x;
            const dz = goal.z - pPos.z;
            const gd = Math.hypot(dx, dz);
            if (gd > 1.4) {
                const yawRad = (player.state.yawDeg * Math.PI) / 180;
                const fwdX = -Math.sin(yawRad), fwdZ = -Math.cos(yawRad);
                const rgtX = Math.cos(yawRad), rgtZ = -Math.sin(yawRad);
                const scale = isKnife ? 0.92 : 0.72;
                moveForward = ((dx / gd) * fwdX + (dz / gd) * fwdZ) * scale;
                moveX = ((dx / gd) * rgtX + (dz / gd) * rgtZ) * scale;
            }
        }

        return { moveX, moveForward, sprint: isKnife ? nearestDist > 3.5 : nearestDist < 4.5, fire, reload: false, yawDelta, pitchDelta };
    };

    return { reset, step };
}
