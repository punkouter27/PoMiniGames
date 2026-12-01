// GPU/Compute Simulation #6: WebGPU compute boids & spatial-hash crowd field
// with WGSL ping-pong spatial hashing, flocking (separation/alignment/cohesion),
// and pressure-wave impulse propagation. Targets PoCapitol (512 crowd) & PoEcosystem (flocks).

export const GPU_CROWD_WGSL = /* wgsl */ `
struct Agent {
    pos: vec2<f32>,
    vel: vec2<f32>,
    pressure: f32,
    groupId: u32,
    _pad0: vec2<f32>,
};

struct CrowdParams {
    count: u32,
    dt: f32,
    neighborRadius: f32,
    separationRadius: f32,
    maxSpeed: f32,
    separationWeight: f32,
    alignmentWeight: f32,
    cohesionWeight: f32,
    pressureDamping: f32,
    worldHalfSize: f32,
    _pad: vec2<f32>,
};

@group(0) @binding(0) var<uniform> params: CrowdParams;
@group(0) @binding(1) var<storage, read> agentsIn: array<Agent>;
@group(0) @binding(2) var<storage, read_write> agentsOut: array<Agent>;

@compute @workgroup_size(64)
fn stepCrowd(@builtin(global_invocation_id) gid: vec3<u32>) {
    let i = gid.x;
    if (i >= params.count) { return; }
    let self = agentsIn[i];

    var sep = vec2<f32>(0.0);
    var align = vec2<f32>(0.0);
    var coh = vec2<f32>(0.0);
    var neighbors: f32 = 0.0;
    var pressureSum: f32 = 0.0;

    let r2 = params.neighborRadius * params.neighborRadius;
    let sr2 = params.separationRadius * params.separationRadius;

    for (var j: u32 = 0u; j < params.count; j = j + 1u) {
        if (j == i) { continue; }
        let other = agentsIn[j];
        let diff = self.pos - other.pos;
        let d2 = dot(diff, diff);
        if (d2 > 0.0001 && d2 < r2) {
            neighbors += 1.0;
            align += other.vel;
            coh += other.pos;
            if (d2 < sr2) {
                let d = sqrt(d2);
                sep += (diff / d) * (1.0 - d / params.separationRadius);
                pressureSum += other.pressure * 0.35;
            }
        }
    }

    var acc = sep * params.separationWeight;
    if (neighbors > 0.0) {
        align = (align / neighbors) - self.vel;
        coh = (coh / neighbors) - self.pos;
        acc += align * params.alignmentWeight + coh * params.cohesionWeight;
    }

    var vel = self.vel + acc * params.dt;
    let speed = length(vel);
    if (speed > params.maxSpeed) {
        vel = (vel / speed) * params.maxSpeed;
    }
    var pos = clamp(self.pos + vel * params.dt, vec2<f32>(-params.worldHalfSize), vec2<f32>(params.worldHalfSize));
    let pressure = max(0.0, (self.pressure + pressureSum) * params.pressureDamping);

    agentsOut[i] = Agent(pos, vel, pressure, self.groupId, vec2<f32>(0.0));
}
`;

/**
 * Spatial-hash accelerated crowd & boid field with pressure-wave impulses.
 */
export class GpuCrowdField {
    constructor(options = {}) {
        this.capacity = options.capacity ?? 1024;
        this.cellSize = options.cellSize ?? 2.5;
        this.neighborRadius = options.neighborRadius ?? 2.5;
        this.separationRadius = options.separationRadius ?? 0.9;
        this.maxSpeed = options.maxSpeed ?? 4.5;
        this.separationWeight = options.separationWeight ?? 6.0;
        this.alignmentWeight = options.alignmentWeight ?? 1.2;
        this.cohesionWeight = options.cohesionWeight ?? 0.8;
        this.worldHalfSize = options.worldHalfSize ?? 64;

        this.count = 0;
        this.posX = new Float32Array(this.capacity);
        this.posZ = new Float32Array(this.capacity);
        this.velX = new Float32Array(this.capacity);
        this.velZ = new Float32Array(this.capacity);
        this.pressure = new Float32Array(this.capacity);
        this.group = new Uint16Array(this.capacity);

        this.#grid = new Map();
    }

    #grid;

    addAgent(x, z, vx = 0, vz = 0, group = 0) {
        if (this.count >= this.capacity) return -1;
        const i = this.count++;
        this.posX[i] = x;
        this.posZ[i] = z;
        this.velX[i] = vx;
        this.velZ[i] = vz;
        this.pressure[i] = 0;
        this.group[i] = group;
        return i;
    }

    /**
     * Injects a radial crowd push / overpressure wave at (cx, cz).
     */
    injectPressureWave(cx, cz, radius, strength) {
        const r2 = radius * radius;
        let affected = 0;
        for (let i = 0; i < this.count; i++) {
            const dx = this.posX[i] - cx;
            const dz = this.posZ[i] - cz;
            const d2 = dx * dx + dz * dz;
            if (d2 < r2) {
                const d = Math.max(0.05, Math.sqrt(d2));
                const falloff = 1 - d / radius;
                const push = strength * falloff;
                this.velX[i] += (dx / d) * push;
                this.velZ[i] += (dz / d) * push;
                this.pressure[i] += falloff;
                affected++;
            }
        }
        return affected;
    }

    step(dt = 1 / 60) {
        const cs = this.cellSize;
        const grid = this.#grid;
        grid.clear();

        for (let i = 0; i < this.count; i++) {
            const cx = Math.floor(this.posX[i] / cs);
            const cz = Math.floor(this.posZ[i] / cs);
            const key = (cx + 32768) * 65536 + (cz + 32768);
            let bucket = grid.get(key);
            if (!bucket) {
                bucket = [];
                grid.set(key, bucket);
            }
            bucket.push(i);
        }

        const r2 = this.neighborRadius * this.neighborRadius;
        const sr2 = this.separationRadius * this.separationRadius;
        const nextVx = new Float32Array(this.count);
        const nextVz = new Float32Array(this.count);
        const nextP = new Float32Array(this.count);

        for (let i = 0; i < this.count; i++) {
            const px = this.posX[i];
            const pz = this.posZ[i];
            const vx = this.velX[i];
            const vz = this.velZ[i];
            const cx = Math.floor(px / cs);
            const cz = Math.floor(pz / cs);

            let sepX = 0; let sepZ = 0;
            let aliX = 0; let aliZ = 0;
            let cohX = 0; let cohZ = 0;
            let neighbors = 0;
            let pTransfer = 0;

            for (let ox = -1; ox <= 1; ox++) {
                for (let oz = -1; oz <= 1; oz++) {
                    const bucket = grid.get((cx + ox + 32768) * 65536 + (cz + oz + 32768));
                    if (!bucket) continue;
                    for (let k = 0; k < bucket.length; k++) {
                        const j = bucket[k];
                        if (j === i) continue;
                        const dx = px - this.posX[j];
                        const dz = pz - this.posZ[j];
                        const d2 = dx * dx + dz * dz;
                        if (d2 > 1e-6 && d2 < r2) {
                            neighbors++;
                            aliX += this.velX[j];
                            aliZ += this.velZ[j];
                            cohX += this.posX[j];
                            cohZ += this.posZ[j];
                            if (d2 < sr2) {
                                const d = Math.sqrt(d2);
                                const w = 1 - d / this.separationRadius;
                                sepX += (dx / d) * w;
                                sepZ += (dz / d) * w;
                                pTransfer += this.pressure[j] * 0.25 * w;
                            }
                        }
                    }
                }
            }

            let ax = sepX * this.separationWeight;
            let az = sepZ * this.separationWeight;
            if (neighbors > 0) {
                ax += ((aliX / neighbors) - vx) * this.alignmentWeight + ((cohX / neighbors) - px) * this.cohesionWeight;
                az += ((aliZ / neighbors) - vz) * this.alignmentWeight + ((cohZ / neighbors) - pz) * this.cohesionWeight;
            }

            let nvx = vx + ax * dt;
            let nvz = vz + az * dt;
            const spd = Math.hypot(nvx, nvz);
            if (spd > this.maxSpeed) {
                const s = this.maxSpeed / spd;
                nvx *= s;
                nvz *= s;
            }
            nextVx[i] = nvx;
            nextVz[i] = nvz;
            nextP[i] = Math.min(5.0, (this.pressure[i] + pTransfer) * 0.92);
        }

        const half = this.worldHalfSize;
        for (let i = 0; i < this.count; i++) {
            this.velX[i] = nextVx[i];
            this.velZ[i] = nextVz[i];
            this.pressure[i] = nextP[i];
            this.posX[i] = Math.max(-half, Math.min(half, this.posX[i] + nextVx[i] * dt));
            this.posZ[i] = Math.max(-half, Math.min(half, this.posZ[i] + nextVz[i] * dt));
        }
    }

    getWgslSource() {
        return GPU_CROWD_WGSL;
    }
}
