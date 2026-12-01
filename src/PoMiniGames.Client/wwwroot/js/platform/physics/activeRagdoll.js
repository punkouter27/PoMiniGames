// Physics & Biomechanics #9: Rapier-compatible articulated active ragdoll
// & proportional-derivative (PD) joint motor controller.
// Drives humanoid limbs toward target animation poses while remaining compliant
// to impacts, hit-stumble recovery, and KO limp transitions (PoBrawl, PoCapitol).

export const DEFAULT_HUMANOID_JOINTS = Object.freeze([
    { name: 'pelvis', parent: null, kp: 180, kd: 24, maxTorque: 90, minAngle: -0.6, maxAngle: 0.6 },
    { name: 'spine', parent: 'pelvis', kp: 150, kd: 20, maxTorque: 75, minAngle: -0.7, maxAngle: 0.7 },
    { name: 'head', parent: 'spine', kp: 80, kd: 12, maxTorque: 35, minAngle: -0.8, maxAngle: 0.8 },
    { name: 'leftShoulder', parent: 'spine', kp: 95, kd: 14, maxTorque: 48, minAngle: -2.4, maxAngle: 2.4 },
    { name: 'leftElbow', parent: 'leftShoulder', kp: 70, kd: 10, maxTorque: 36, minAngle: 0.0, maxAngle: 2.5 },
    { name: 'rightShoulder', parent: 'spine', kp: 95, kd: 14, maxTorque: 48, minAngle: -2.4, maxAngle: 2.4 },
    { name: 'rightElbow', parent: 'rightShoulder', kp: 70, kd: 10, maxTorque: 36, minAngle: 0.0, maxAngle: 2.5 },
    { name: 'leftHip', parent: 'pelvis', kp: 140, kd: 18, maxTorque: 80, minAngle: -1.6, maxAngle: 1.4 },
    { name: 'leftKnee', parent: 'leftHip', kp: 120, kd: 16, maxTorque: 65, minAngle: -2.2, maxAngle: 0.05 },
    { name: 'rightHip', parent: 'pelvis', kp: 140, kd: 18, maxTorque: 80, minAngle: -1.6, maxAngle: 1.4 },
    { name: 'rightKnee', parent: 'rightHip', kp: 120, kd: 16, maxTorque: 65, minAngle: -2.2, maxAngle: 0.05 },
]);

/**
 * Active ragdoll controller driving joint angles via PD motors.
 * Can attach to Rapier ImpulseJoint handles or run standalone in deterministic tests.
 */
export class ActiveRagdollController {
    constructor(jointDefs = DEFAULT_HUMANOID_JOINTS) {
        this.muscleTone = 1.0; // 1.0 = full active pose, 0.0 = limp KO ragdoll
        this.stumbleTimer = 0;
        this.joints = new Map();

        for (const def of jointDefs) {
            this.joints.set(def.name, {
                ...def,
                angle: 0,
                angularVelocity: 0,
                targetAngle: 0,
                lastTorque: 0,
                rapierJoint: null,
            });
        }
    }

    attachRapierJoint(name, rapierJoint) {
        const j = this.joints.get(name);
        if (j) j.rapierJoint = rapierJoint;
    }

    setTargetPose(poseMap) {
        for (const [name, angle] of Object.entries(poseMap)) {
            const j = this.joints.get(name);
            if (!j) continue;
            j.targetAngle = Math.max(j.minAngle, Math.min(j.maxAngle, angle));
        }
    }

    /**
     * Applies an external impact impulse to a limb, briefly softening muscle tone
     * so the character visibly stumbles or recoils before recovering.
     */
    applyHitImpulse(jointName, angularImpulse, stunDuration = 0.25) {
        const j = this.joints.get(jointName);
        if (!j) return false;
        j.angularVelocity += angularImpulse;
        this.stumbleTimer = Math.max(this.stumbleTimer, stunDuration);
        return true;
    }

    /**
     * Triggers full KO ragdoll mode (zero muscle tone).
     */
    triggerKnockout() {
        this.muscleTone = 0.0;
        this.stumbleTimer = 0;
    }

    recover(targetTone = 1.0) {
        this.muscleTone = Math.max(0, Math.min(1, targetTone));
    }

    /**
     * Advances PD joint torques and integrates joint states (or drives Rapier motors).
     */
    step(dt = 1 / 60) {
        if (this.stumbleTimer > 0) {
            this.stumbleTimer = Math.max(0, this.stumbleTimer - dt);
        }
        const effectiveTone = this.muscleTone * (this.stumbleTimer > 0 ? 0.35 : 1.0);
        let totalTorqueMag = 0;

        for (const j of this.joints.values()) {
            const err = j.targetAngle - j.angle;
            let torque = (j.kp * err - j.kd * j.angularVelocity) * effectiveTone;
            const limit = j.maxTorque * Math.max(0.05, effectiveTone);
            torque = Math.max(-limit, Math.min(limit, torque));
            j.lastTorque = torque;
            totalTorqueMag += Math.abs(torque);

            if (j.rapierJoint && typeof j.rapierJoint.configureMotorPosition === 'function') {
                j.rapierJoint.configureMotorPosition(
                    j.targetAngle,
                    j.kp * effectiveTone,
                    j.kd * effectiveTone
                );
            } else {
                // Standalone semi-implicit Euler integration with joint stops
                const inertia = 1.0;
                const passiveDamp = 0.98;
                j.angularVelocity = (j.angularVelocity + (torque / inertia) * dt) * passiveDamp;
                j.angle += j.angularVelocity * dt;
                if (j.angle < j.minAngle) {
                    j.angle = j.minAngle;
                    if (j.angularVelocity < 0) j.angularVelocity *= -0.2;
                } else if (j.angle > j.maxAngle) {
                    j.angle = j.maxAngle;
                    if (j.angularVelocity > 0) j.angularVelocity *= -0.2;
                }
            }
        }

        return { effectiveTone, totalTorqueMag };
    }
}
