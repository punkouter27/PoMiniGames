// Pure articulated ragdoll collapse, persistent ground-corpse sliding, and walker-push
// physics for PoZombie (zero DOM / PlayCanvas deps so Node tests verify it directly).

export const MAX_CORPSES = 48;

const DEG_TO_RAD = Math.PI / 180;
const GRAVITY_PITCH = 290; // deg/s^2 collapse torque scaled up slightly as body tips past balance point

function makeJoint(rx, ry, rz, limitX = 110, limitY = 55, limitZ = 75) {
    return {
        x: 0,
        y: 0,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        tx: rx,
        ty: ry,
        tz: rz,
        limitX,
        limitY,
        limitZ,
    };
}

function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
}

function stepJoint(j, dt, stiffness, damping) {
    j.vx += ((j.tx - j.x) * stiffness - j.vx * damping) * dt;
    j.vy += ((j.ty - j.y) * stiffness - j.vy * damping) * dt;
    j.vz += ((j.tz - j.z) * stiffness - j.vz * damping) * dt;
    j.x = clamp(j.x + j.vx * dt, -j.limitX, j.limitX);
    j.y = clamp(j.y + j.vy * dt, -j.limitY, j.limitY);
    j.z = clamp(j.z + j.vz * dt, -j.limitZ, j.limitZ);
}

/**
 * Computes sprawled upper-torso world XZ position matching the fallen body pose.
 */
export function updateCorpseBodyCenter(zombie) {
    const r = zombie.ragdoll;
    if (!r) return;
    const s = zombie.arch?.scale ?? 1.0;
    const yawRad = zombie.yawDeg * DEG_TO_RAD;
    const fwdX = Math.sin(yawRad);
    const fwdZ = Math.cos(yawRad);
    const fallFrac = Math.min(1, Math.abs(r.pitchDeg) / 88);
    const dist = 0.78 * s * fallFrac * r.fallSign;
    r.bodyX = zombie.x + fwdX * dist;
    r.bodyZ = zombie.z + fwdZ * dist;
}

/**
 * Initializes an articulated directional ragdoll collapse for a newly killed zombie.
 * hitInfo: { dir?: { x, y, z }, isHeadshot?: boolean }
 */
export function createRagdollState(zombie, hitInfo = null, rng = Math.random) {
    const s = zombie.arch?.scale ?? 1.0;
    const invMass = 1.0 / (s * s);
    const yawRad = zombie.yawDeg * DEG_TO_RAD;
    const fwdX = Math.sin(yawRad);
    const fwdZ = Math.cos(yawRad);

    // Hit direction determines forward face-plant vs backward collapse and knockback vector.
    let dirX = -fwdX;
    let dirZ = -fwdZ;
    if (hitInfo?.dir) {
        const len = Math.hypot(hitInfo.dir.x, hitInfo.dir.z);
        if (len > 1e-4) {
            dirX = hitInfo.dir.x / len;
            dirZ = hitInfo.dir.z / len;
        }
    }

    const frontDot = dirX * fwdX + dirZ * fwdZ;
    // If bullet/slash came mostly from zombie's front (frontDot < 0), fall backward (-1).
    const fallSign = frontDot <= 0.15 ? -1 : 1;
    const isHead = !!hitInfo?.isHeadshot;
    const impulse = (isHead ? 2.8 : 1.9) * invMass;

    // Cross product of hit direction with facing gives natural spin twist.
    const cross = fwdX * dirZ - fwdZ * dirX;
    const yawVel = (cross * 145 + (rng() - 0.5) * 85) * invMass * (isHead ? 1.35 : 1.0);
    const rollTarget = (rng() < 0.5 ? -1 : 1) * (8 + rng() * 14);

    // Unique relaxed sprawled limb pose lying FLAT on the leaf litter (never sticking up into the sky!).
    // Remember in model local space, arms point forward (+Z): when the body lies flat (+88 or -88 pitch),
    // rotating arms down toward hips (+X for back-fall, -X for face-plant) and wide out (±Z) lays them flush on leaves!
    const armOutL = 56 + rng() * 34;
    const armOutR = -(56 + rng() * 34);
    const back = fallSign < 0;

    const r = {
        fallSign,
        pitchDeg: 0,
        pitchVel: fallSign * (isHead ? 135 : 85) * invMass,
        rollDeg: 0,
        rollVel: rollTarget * 1.4,
        rollTarget,
        vx: dirX * impulse,
        vz: dirZ * impulse,
        yawVel,
        bounced: false,
        settled: false,
        age: 0,
        lieLift: 0,
        invMass,
        bodyX: zombie.x,
        bodyZ: zombie.z,
        joints: {
            torso: makeJoint(back ? -4 : 6, (rng() - 0.5) * 14, (rng() - 0.5) * 10, 35, 35, 25),
            head: makeJoint(back ? -12 - rng() * 14 : 12 + rng() * 12, (rng() - 0.5) * 58, (rng() - 0.5) * 32, 65, 70, 45),
            armL: makeJoint(back ? (58 + rng() * 28) : -(58 + rng() * 26), (rng() - 0.5) * 24, armOutL, 110, 60, 105),
            armR: makeJoint(back ? (52 + rng() * 30) : -(52 + rng() * 28), (rng() - 0.5) * 24, armOutR, 110, 60, 105),
            legL: makeJoint(back ? (4 + rng() * 12) : -(4 + rng() * 12), (rng() - 0.5) * 14, 6 + rng() * 18, 45, 25, 35),
            legR: makeJoint(back ? (2 + rng() * 10) : -(2 + rng() * 10), (rng() - 0.5) * 14, -(6 + rng() * 18), 45, 25, 35),
        },
    };

    // Initial whip impulse on head & arms so kill shot feels snappy immediately.
    if (isHead) {
        r.joints.head.vx += fallSign * 380;
        r.joints.head.vy += (rng() - 0.5) * 260;
        r.joints.torso.vx += fallSign * 140;
    } else {
        r.joints.torso.vx += fallSign * 180;
    }
    r.joints.armL.vx += (rng() - 0.5) * 260;
    r.joints.armR.vx += (rng() - 0.5) * 260;
    r.joints.armL.vz += 180;
    r.joints.armR.vz -= 180;

    return r;
}

/**
 * Steps a fallen corpse's gravity collapse, bounce, leaf-litter slide, yaw spin, and limb settle.
 */
export function stepRagdoll(zombie, dt, nav) {
    const r = zombie.ragdoll;
    if (!r) return;
    r.age += dt;
    const s = zombie.arch?.scale ?? 1.0;

    // 1. Gravity collapse onto leaf litter with one damped ground-impact bounce.
    const targetPitch = r.fallSign * 88;
    if (!r.settled) {
        const leanFactor = 0.45 + 0.55 * Math.min(1, Math.abs(r.pitchDeg) / 70);
        r.pitchVel += r.fallSign * GRAVITY_PITCH * leanFactor * dt;
        r.pitchDeg += r.pitchVel * dt;

        if ((r.fallSign < 0 && r.pitchDeg <= targetPitch) || (r.fallSign > 0 && r.pitchDeg >= targetPitch)) {
            r.pitchDeg = targetPitch;
            if (!r.bounced && Math.abs(r.pitchVel) > 65) {
                r.bounced = true;
                r.pitchVel = -r.pitchVel * 0.22;
                // Ground-slap jolt throws limbs & head loose on impact.
                r.joints.armL.vz += 140;
                r.joints.armR.vz -= 140;
                r.joints.armL.vx += r.fallSign * 110;
                r.joints.armR.vx -= r.fallSign * 90;
                r.joints.head.vx += -r.fallSign * 160;
                r.joints.legL.vx += -r.fallSign * 95;
                r.joints.legR.vx += -r.fallSign * 75;
                r.vx *= 0.65;
                r.vz *= 0.65;
            } else {
                r.pitchVel = 0;
                r.settled = true;
            }
        }
    }

    const rollErr = r.rollTarget - r.rollDeg;
    r.rollVel += (rollErr * 16 - r.rollVel * 5.2) * dt;
    r.rollDeg += r.rollVel * dt;

    // 2. Smooth ground sliding + leaf-litter friction (corpses stay movable when pushed!).
    const drag = Math.exp(-(r.settled ? 6.2 : 2.1) * dt);
    const speed = Math.hypot(r.vx, r.vz);
    if (speed > 0.004) {
        const nx = zombie.x + r.vx * dt;
        const nz = zombie.z + r.vz * dt;
        if (nav) {
            const clamped = nav.clampToWalkable(nx, nz, zombie.x, zombie.z);
            zombie.x = clamped.x;
            zombie.z = clamped.z;
        } else {
            zombie.x = nx;
            zombie.z = nz;
        }
        r.vx *= drag;
        r.vz *= drag;
    } else {
        r.vx = 0;
        r.vz = 0;
    }

    if (Math.abs(r.yawVel) > 0.25) {
        zombie.yawDeg += r.yawVel * dt;
        r.yawVel *= Math.exp(-5.0 * dt);
    } else {
        r.yawVel = 0;
    }

    // Track underlying terrain slope smoothly so corpses lie ON the leaves, never floating or buried.
    if (nav) {
        const groundY = nav.sampleGroundSmooth(zombie.x, zombie.z);
        zombie.y += (groundY - zombie.y) * Math.min(1, dt * 12);
    }
    const fallFrac = Math.min(1, Math.abs(r.pitchDeg) / 88);
    r.lieLift = fallFrac * 0.22 * s;

    // 3. Damped articulated joint relaxation.
    stepJoint(r.joints.torso, dt, 14, 5.5);
    stepJoint(r.joints.head, dt, 12, 4.8);
    stepJoint(r.joints.armL, dt, 11, 4.4);
    stepJoint(r.joints.armR, dt, 11, 4.4);
    stepJoint(r.joints.legL, dt, 15, 5.8);
    stepJoint(r.joints.legR, dt, 15, 5.8);

    updateCorpseBodyCenter(zombie);
}

/**
 * Physically pushes a fallen corpse out of the way when a living zombie or the player walks into it.
 * Checks overlap against both pelvis (x, z) and sprawled upper torso (bodyX, bodyZ), adding
 * lateral shove velocity, rotational yaw spin, and secondary limp-limb jiggle.
 */
export function pushCorpseFromBody(corpse, moverX, moverZ, moverRadius, moverVx, moverVz, dt) {
    const r = corpse.ragdoll;
    if (!r) return false;
    const s = corpse.arch?.scale ?? 1.0;
    const corpseRadius = 0.44 * s;
    const minDist = moverRadius + corpseRadius;
    const minDist2 = minDist * minDist;

    let pushed = false;
    const points = [
        [corpse.x, corpse.z, 1.0],
        [r.bodyX, r.bodyZ, -1.0],
    ];

    for (let i = 0; i < points.length; i++) {
        const px = points[i][0];
        const pz = points[i][1];
        const leverSign = points[i][2];
        const dx = px - moverX;
        const dz = pz - moverZ;
        const d2 = dx * dx + dz * dz;
        if (d2 >= minDist2) continue;

        const d = Math.sqrt(d2);
        let nx, nz;
        if (d > 1e-4) {
            nx = dx / d;
            nz = dz / d;
        } else {
            // Exactly centered: shove perpendicular to mover direction so it clears the lane!
            const ml = Math.hypot(moverVx, moverVz);
            nx = ml > 0.1 ? -moverVz / ml : 1;
            nz = ml > 0.1 ? moverVx / ml : 0;
        }

        const overlap = minDist - d;
        const pushStrength = (2.6 + overlap * 4.5) * r.invMass;
        const shoveX = nx * pushStrength + moverVx * 0.45 * r.invMass;
        const shoveZ = nz * pushStrength + moverVz * 0.45 * r.invMass;

        // Direct positional nudge so bodies never tunnel rigidly, plus smooth sliding velocity.
        const posStep = Math.min(0.14, overlap * 0.55) * Math.min(1, r.invMass * 0.9);
        corpse.x += nx * posStep;
        corpse.z += nz * posStep;
        r.vx = clamp(r.vx + shoveX * dt * 5.2, -5.0, 5.0);
        r.vz = clamp(r.vz + shoveZ * dt * 5.2, -5.0, 5.0);

        // Clipping torso or legs pivots the corpse naturally around its center.
        const cx = px - (corpse.x + r.bodyX) * 0.5;
        const cz = pz - (corpse.z + r.bodyZ) * 0.5;
        const torque = (cx * shoveZ - cz * shoveX) * 140 * leverSign * r.invMass;
        r.yawVel = clamp(r.yawVel + torque * dt * 3.0, -180, 180);

        // Secondary limp-limb wobble while being kicked/shoved aside.
        const jolt = Math.min(1, overlap * 3.0) * dt * 190;
        r.joints.armL.vz += jolt * leverSign;
        r.joints.armR.vz -= jolt * leverSign;
        r.joints.head.vy += jolt * 1.1;
        pushed = true;
    }

    if (pushed) updateCorpseBodyCenter(corpse);
    return pushed;
}

/**
 * Soft corpse-to-corpse separation so stacked kills spread naturally side-by-side.
 */
export function separateCorpses(corpses, dt, nav) {
    const n = corpses.length;
    for (let i = 0; i < n; i++) {
        const a = corpses[i];
        const ra = a.ragdoll;
        if (!ra) continue;
        const sa = a.arch?.scale ?? 1.0;
        const acx = (a.x + ra.bodyX) * 0.5;
        const acz = (a.z + ra.bodyZ) * 0.5;

        for (let j = i + 1; j < n; j++) {
            const b = corpses[j];
            const rb = b.ragdoll;
            if (!rb) continue;
            const sb = b.arch?.scale ?? 1.0;
            const bcx = (b.x + rb.bodyX) * 0.5;
            const bcz = (b.z + rb.bodyZ) * 0.5;
            const dx = acx - bcx;
            const dz = acz - bcz;
            const d2 = dx * dx + dz * dz;
            const minD = 0.56 * Math.max(sa, sb);
            if (d2 >= minD * minD) continue;

            const d = Math.sqrt(d2);
            const nx = d > 1e-4 ? dx / d : 1;
            const nz = d > 1e-4 ? dz / d : 0;
            const push = (minD - d) * 0.5 * Math.min(1, dt * 6.5);
            a.x += nx * push;
            a.z += nz * push;
            b.x -= nx * push;
            b.z -= nz * push;
            if (nav) {
                const ca = nav.clampToWalkable(a.x, a.z, a.x, a.z);
                a.x = ca.x;
                a.z = ca.z;
                const cb = nav.clampToWalkable(b.x, b.z, b.x, b.z);
                b.x = cb.x;
                b.z = cb.z;
            }
            updateCorpseBodyCenter(a);
            updateCorpseBodyCenter(b);
        }
    }
}

/**
 * Returns subtle pile-up elevation (0..0.28 m) when a player or living zombie steps over
 * fallen corpses stacked on the leaf litter.
 */
export function sampleCorpseElevation(x, z, corpses) {
    if (!corpses || corpses.length === 0) return 0;
    let lift = 0;
    for (let i = 0; i < corpses.length; i++) {
        const c = corpses[i];
        const r = c.ragdoll;
        if (!r || Math.abs(r.pitchDeg) < 60) continue;
        const s = c.arch?.scale ?? 1.0;
        const rad = 0.62 * s;
        const rad2 = rad * rad;
        const d1 = (x - c.x) * (x - c.x) + (z - c.z) * (z - c.z);
        const d2 = (x - r.bodyX) * (x - r.bodyX) + (z - r.bodyZ) * (z - r.bodyZ);
        const bestD2 = d1 < d2 ? d1 : d2;
        if (bestD2 < rad2) {
            const f = 1 - Math.sqrt(bestD2) / rad;
            lift += f * 0.13 * s;
            if (lift >= 0.28) return 0.28;
        }
    }
    return lift;
}
