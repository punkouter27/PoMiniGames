// Physics & Biomechanics #11: 4-wheel raycast spring-damper suspension &
// Pacejka Magic Formula tyre-model module with weight transfer, banking gravity
// projection, and multi-surface grip blending (PoCabinet Grand Prix & House Party).

export const SURFACE_PROFILES = Object.freeze({
    tarmac: Object.freeze({ grip: 1.0, rollingResistance: 0.015, stiffness: 10.0, peakSlip: 0.14 }),
    rubbered: Object.freeze({ grip: 1.12, rollingResistance: 0.014, stiffness: 11.2, peakSlip: 0.13 }),
    wet: Object.freeze({ grip: 0.72, rollingResistance: 0.022, stiffness: 7.5, peakSlip: 0.11 }),
    gravel: Object.freeze({ grip: 0.56, rollingResistance: 0.065, stiffness: 5.2, peakSlip: 0.22 }),
    sand: Object.freeze({ grip: 0.42, rollingResistance: 0.11, stiffness: 4.0, peakSlip: 0.26 }),
});

/**
 * Simplified Pacejka Magic Formula: F(x) = D * sin(C * atan(B*x - E*(B*x - atan(B*x))))
 */
export function pacejkaForce(slip, normalLoad, B = 10.0, C = 1.65, D = 1.0, E = 0.97) {
    const bx = B * slip;
    return normalLoad * D * Math.sin(C * Math.atan(bx - E * (bx - Math.atan(bx))));
}

export class VehicleDynamics {
    constructor(options = {}) {
        this.mass = options.mass ?? 1200; // kg (or scaled for toy cars)
        this.wheelbase = options.wheelbase ?? 2.6;
        this.trackWidth = options.trackWidth ?? 1.6;
        this.cgHeight = options.cgHeight ?? 0.52;
        this.maxEngineForce = options.maxEngineForce ?? 9500;
        this.maxBrakeForce = options.maxBrakeForce ?? 14000;
        this.maxSteerAngle = options.maxSteerAngle ?? 0.52; // radians
        this.aeroDrag = options.aeroDrag ?? 0.36;
        this.downforce = options.downforce ?? 0.45;
        this.springK = options.springK ?? 32000;
        this.damperC = options.damperC ?? 3600;
        this.restLength = options.restLength ?? 0.32;

        this.x = options.x ?? 0;
        this.z = options.z ?? 0;
        this.heading = options.heading ?? 0;
        this.vx = 0; // local forward speed (m/s)
        this.vz = 0; // local lateral speed (m/s)
        this.yawRate = 0;
        this.pitch = 0;
        this.roll = 0;
        this.wheelCompression = new Float32Array(4); // FL, FR, RL, RR
    }

    /**
     * Steps vehicle dynamics for dt seconds.
     * @param {{throttle:number, brake:number, steer:number, surface?:string, slopeAngle?:number, bankAngle?:number}} input
     */
    step(dt, input = {}) {
        const throttle = Math.max(0, Math.min(1, input.throttle ?? 0));
        const brake = Math.max(0, Math.min(1, input.brake ?? 0));
        const steer = Math.max(-1, Math.min(1, input.steer ?? 0)) * this.maxSteerAngle;
        const surf = SURFACE_PROFILES[input.surface ?? 'tarmac'] ?? SURFACE_PROFILES.tarmac;
        const slope = input.slopeAngle ?? 0;
        const bank = input.bankAngle ?? 0;

        const g = 9.81;
        const speedSq = this.vx * this.vx + this.vz * this.vz;
        const totalDownforce = this.mass * g * Math.cos(slope) * Math.cos(bank) + this.downforce * speedSq;

        // Longitudinal & lateral weight transfer estimates
        const longAccel = (throttle * this.maxEngineForce - brake * this.maxBrakeForce) / this.mass;
        const latAccel = this.vx * this.yawRate;
        const dFrontRear = (this.mass * longAccel * this.cgHeight) / this.wheelbase;
        const dLeftRight = (this.mass * latAccel * this.cgHeight) / this.trackWidth;

        const frontLoad = Math.max(50, totalDownforce * 0.5 - dFrontRear);
        const rearLoad = Math.max(50, totalDownforce * 0.5 + dFrontRear);

        // Suspension spring compression per wheel (FL, FR, RL, RR)
        const wheelLoads = [
            Math.max(25, frontLoad * 0.5 - dLeftRight * 0.5),
            Math.max(25, frontLoad * 0.5 + dLeftRight * 0.5),
            Math.max(25, rearLoad * 0.5 - dLeftRight * 0.5),
            Math.max(25, rearLoad * 0.5 + dLeftRight * 0.5),
        ];
        for (let i = 0; i < 4; i++) {
            const targetComp = Math.min(this.restLength, wheelLoads[i] / this.springK);
            const dampRate = Math.min(1, (this.damperC / this.springK) * dt * 20);
            this.wheelCompression[i] += (targetComp - this.wheelCompression[i]) * dampRate;
        }
        this.pitch = (this.wheelCompression[2] + this.wheelCompression[3] - this.wheelCompression[0] - this.wheelCompression[1]) * 0.35;
        this.roll = (this.wheelCompression[1] + this.wheelCompression[3] - this.wheelCompression[0] - this.wheelCompression[2]) * 0.45;

        // Slip angles (front & rear axles)
        const halfWb = this.wheelbase * 0.5;
        const vxSafe = Math.abs(this.vx) < 0.5 ? (this.vx >= 0 ? 0.5 : -0.5) : this.vx;
        const slipFront = Math.atan2(this.vz + this.yawRate * halfWb, Math.abs(vxSafe)) - steer;
        const slipRear = Math.atan2(this.vz - this.yawRate * halfWb, Math.abs(vxSafe));

        const fyFront = -pacejkaForce(slipFront, frontLoad, surf.stiffness, 1.6, surf.grip);
        const fyRear = -pacejkaForce(slipRear, rearLoad, surf.stiffness, 1.6, surf.grip);

        // Longitudinal traction capped by friction circle
        const driveForce = throttle * this.maxEngineForce;
        const brakeDir = this.vx > 0.05 ? -1 : this.vx < -0.05 ? 1 : 0;
        const brakeForce = brake * this.maxBrakeForce * brakeDir;
        const maxLongForce = totalDownforce * surf.grip * 1.05;
        const netTyreLong = Math.max(-maxLongForce, Math.min(maxLongForce, driveForce + brakeForce));

        const dragForce = -this.aeroDrag * this.vx * Math.abs(this.vx);
        const rollForce = -surf.rollingResistance * totalDownforce * Math.sign(this.vx);
        const slopeForce = -this.mass * g * Math.sin(slope);
        const bankForce = this.mass * g * Math.sin(bank);

        const fxTotal = netTyreLong + dragForce + rollForce + slopeForce - fyFront * Math.sin(steer);
        const fzTotal = fyRear + fyFront * Math.cos(steer) + bankForce;
        const yawTorque = halfWb * (fyFront * Math.cos(steer) - fyRear);
        const inertiaY = this.mass * (this.wheelbase * this.wheelbase + this.trackWidth * this.trackWidth) / 12;

        // Integrate local velocities
        this.vx += (fxTotal / this.mass + this.vz * this.yawRate) * dt;
        this.vz += (fzTotal / this.mass - this.vx * this.yawRate) * dt;
        this.yawRate += (yawTorque / inertiaY) * dt;

        // Stop tiny crawl at standstill
        if (throttle === 0 && Math.abs(this.vx) < 0.08 && brake > 0) {
            this.vx = 0;
            this.vz *= 0.8;
            this.yawRate *= 0.8;
        }

        // World-space integration
        this.heading += this.yawRate * dt;
        const cosH = Math.cos(this.heading);
        const sinH = Math.sin(this.heading);
        this.x += (this.vx * cosH - this.vz * sinH) * dt;
        this.z += (this.vx * sinH + this.vz * cosH) * dt;

        return {
            speed: Math.hypot(this.vx, this.vz),
            slipFront,
            slipRear,
            frontLoad,
            rearLoad,
            pitch: this.pitch,
            roll: this.roll,
        };
    }
}
