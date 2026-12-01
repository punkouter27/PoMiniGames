// GPU/Compute Simulation #5: WebGPU MLS-MPM (Moving Least Squares Material Point Method)
// continuum solver with WGSL compute shaders + deterministic CPU fallback.
// Supports granular sand, viscous mud, snow, and elastic/plastic materials
// for SandPlayground and PoCabinet deformable gravel traps.

export const MLS_MPM_MATERIALS = Object.freeze({
    SAND: 0,
    MUD: 1,
    SNOW: 2,
    ELASTIC: 3,
});

export const MLS_MPM_WGSL = /* wgsl */ `
struct Particle {
    pos: vec2<f32>,
    vel: vec2<f32>,
    c0: vec2<f32>,
    c1: vec2<f32>,
    mass: f32,
    material: u32,
    vol0: f32,
    jp: f32,
};

struct GridCell {
    vx: atomic<i32>,
    vy: atomic<i32>,
    mass: atomic<i32>,
    _pad: u32,
};

struct SimParams {
    gridW: u32,
    gridH: u32,
    particleCount: u32,
    dt: f32,
    gravityX: f32,
    gravityY: f32,
    fixedScale: f32,
    damping: f32,
};

@group(0) @binding(0) var<uniform> sim: SimParams;
@group(0) @binding(1) var<storage, read_write> particles: array<Particle>;
@group(0) @binding(2) var<storage, read_write> grid: array<GridCell>;

@compute @workgroup_size(64)
fn p2g(@builtin(global_invocation_id) gid: vec3<u32>) {
    let i = gid.x;
    if (i >= sim.particleCount) { return; }
    let p = particles[i];
    let base = vec2<i32>(floor(p.pos - vec2<f32>(0.5)));
    let fx = p.pos - vec2<f32>(base);
    let w = array<vec2<f32>, 3>(
        0.5 * (1.5 - fx) * (1.5 - fx),
        0.75 - (fx - 1.0) * (fx - 1.0),
        0.5 * (fx - 0.5) * (fx - 0.5)
    );
    let pressure = select(-12.0, -4.0, p.material == 1u) * (p.jp - 1.0);
    for (var gx: i32 = 0; gx < 3; gx = gx + 1) {
        for (var gy: i32 = 0; gy < 3; gy = gy + 1) {
            let cell = base + vec2<i32>(gx, gy);
            if (cell.x < 0 || cell.y < 0 || u32(cell.x) >= sim.gridW || u32(cell.y) >= sim.gridH) {
                continue;
            }
            let weight = w[gx].x * w[gy].y;
            let dpos = vec2<f32>(f32(gx), f32(gy)) - fx;
            let affine = vec2<f32>(dot(p.c0, dpos), dot(p.c1, dpos));
            let mv = weight * (p.mass * (p.vel + affine) + vec2<f32>(pressure * sim.dt) * dpos);
            let idx = u32(cell.y) * sim.gridW + u32(cell.x);
            atomicAdd(&grid[idx].vx, i32(mv.x * sim.fixedScale));
            atomicAdd(&grid[idx].vy, i32(mv.y * sim.fixedScale));
            atomicAdd(&grid[idx].mass, i32(weight * p.mass * sim.fixedScale));
        }
    }
}
`;

export class MlsMpmSolver {
    constructor(options = {}) {
        this.gridW = options.gridW ?? 64;
        this.gridH = options.gridH ?? 64;
        this.maxParticles = options.maxParticles ?? 16384;
        this.gravityX = options.gravityX ?? 0;
        this.gravityY = options.gravityY ?? -9.81;
        this.count = 0;

        this.posX = new Float32Array(this.maxParticles);
        this.posY = new Float32Array(this.maxParticles);
        this.velX = new Float32Array(this.maxParticles);
        this.velY = new Float32Array(this.maxParticles);
        this.mass = new Float32Array(this.maxParticles);
        this.material = new Uint8Array(this.maxParticles);
        this.c00 = new Float32Array(this.maxParticles);
        this.c01 = new Float32Array(this.maxParticles);
        this.c10 = new Float32Array(this.maxParticles);
        this.c11 = new Float32Array(this.maxParticles);

        const cells = this.gridW * this.gridH;
        this.gridMass = new Float32Array(cells);
        this.gridVx = new Float32Array(cells);
        this.gridVy = new Float32Array(cells);
    }

    addParticle(x, y, vx = 0, vy = 0, material = MLS_MPM_MATERIALS.SAND, mass = 1.0) {
        if (this.count >= this.maxParticles) return -1;
        const i = this.count++;
        this.posX[i] = Math.max(1.5, Math.min(this.gridW - 2.5, x));
        this.posY[i] = Math.max(1.5, Math.min(this.gridH - 2.5, y));
        this.velX[i] = vx;
        this.velY[i] = vy;
        this.mass[i] = mass;
        this.material[i] = material;
        this.c00[i] = 0; this.c01[i] = 0; this.c10[i] = 0; this.c11[i] = 0;
        return i;
    }

    step(dt = 1 / 60) {
        const gw = this.gridW;
        const gh = this.gridH;
        const gMass = this.gridMass;
        const gVx = this.gridVx;
        const gVy = this.gridVy;
        gMass.fill(0);
        gVx.fill(0);
        gVy.fill(0);

        const wx = [0, 0, 0];
        const wy = [0, 0, 0];

        // 1. P2G (Particle to Grid)
        for (let i = 0; i < this.count; i++) {
            const px = this.posX[i];
            const py = this.posY[i];
            const bx = Math.floor(px - 0.5);
            const by = Math.floor(py - 0.5);
            const fx = px - bx;
            const fy = py - by;

            wx[0] = 0.5 * (1.5 - fx) * (1.5 - fx);
            wx[1] = 0.75 - (fx - 1.0) * (fx - 1.0);
            wx[2] = 0.5 * (fx - 0.5) * (fx - 0.5);
            wy[0] = 0.5 * (1.5 - fy) * (1.5 - fy);
            wy[1] = 0.75 - (fy - 1.0) * (fy - 1.0);
            wy[2] = 0.5 * (fy - 0.5) * (fy - 0.5);

            const m = this.mass[i];
            const vx = this.velX[i];
            const vy = this.velY[i];
            const mat = this.material[i];
            const stiffness = mat === MLS_MPM_MATERIALS.MUD ? 2.5 : mat === MLS_MPM_MATERIALS.SNOW ? 6.0 : 10.0;

            for (let ox = 0; ox < 3; ox++) {
                const gx = bx + ox;
                if (gx < 0 || gx >= gw) continue;
                for (let oy = 0; oy < 3; oy++) {
                    const gy = by + oy;
                    if (gy < 0 || gy >= gh) continue;
                    const w = wx[ox] * wy[oy];
                    const dpx = ox - fx;
                    const dpy = oy - fy;
                    const idx = gy * gw + gx;
                    const qx = this.c00[i] * dpx + this.c01[i] * dpy;
                    const qy = this.c10[i] * dpx + this.c11[i] * dpy;
                    gMass[idx] += w * m;
                    gVx[idx] += w * (m * (vx + qx) - stiffness * dt * dpx);
                    gVy[idx] += w * (m * (vy + qy) - stiffness * dt * dpy);
                }
            }
        }

        // 2. Grid velocity update + boundary conditions
        for (let gy = 0; gy < gh; gy++) {
            for (let gx = 0; gx < gw; gx++) {
                const idx = gy * gw + gx;
                const m = gMass[idx];
                if (m <= 1e-8) continue;
                let nvx = gVx[idx] / m + this.gravityX * dt;
                let nvy = gVy[idx] / m + this.gravityY * dt;
                if (gx < 2 && nvx < 0) nvx = 0;
                if (gx > gw - 3 && nvx > 0) nvx = 0;
                if (gy < 2 && nvy < 0) { nvy = 0; nvx *= 0.85; } // Floor friction
                if (gy > gh - 3 && nvy > 0) nvy = 0;
                gVx[idx] = nvx;
                gVy[idx] = nvy;
            }
        }

        // 3. G2P (Grid to Particle) + Advection
        for (let i = 0; i < this.count; i++) {
            const px = this.posX[i];
            const py = this.posY[i];
            const bx = Math.floor(px - 0.5);
            const by = Math.floor(py - 0.5);
            const fx = px - bx;
            const fy = py - by;

            wx[0] = 0.5 * (1.5 - fx) * (1.5 - fx);
            wx[1] = 0.75 - (fx - 1.0) * (fx - 1.0);
            wx[2] = 0.5 * (fx - 0.5) * (fx - 0.5);
            wy[0] = 0.5 * (1.5 - fy) * (1.5 - fy);
            wy[1] = 0.75 - (fy - 1.0) * (fy - 1.0);
            wy[2] = 0.5 * (fy - 0.5) * (fy - 0.5);

            let nvx = 0; let nvy = 0;
            let b00 = 0; let b01 = 0; let b10 = 0; let b11 = 0;

            for (let ox = 0; ox < 3; ox++) {
                const gx = bx + ox;
                if (gx < 0 || gx >= gw) continue;
                for (let oy = 0; oy < 3; oy++) {
                    const gy = by + oy;
                    if (gy < 0 || gy >= gh) continue;
                    const w = wx[ox] * wy[oy];
                    const idx = gy * gw + gx;
                    const vx = gVx[idx];
                    const vy = gVy[idx];
                    const dpx = ox - fx;
                    const dpy = oy - fy;
                    nvx += w * vx;
                    nvy += w * vy;
                    b00 += w * vx * dpx; b01 += w * vx * dpy;
                    b10 += w * vy * dpx; b11 += w * vy * dpy;
                }
            }

            const damp = this.material[i] === MLS_MPM_MATERIALS.MUD ? 0.96 : 0.995;
            this.velX[i] = nvx * damp;
            this.velY[i] = nvy * damp;
            this.c00[i] = 4 * b00; this.c01[i] = 4 * b01;
            this.c10[i] = 4 * b10; this.c11[i] = 4 * b11;
            this.posX[i] = Math.max(1.5, Math.min(gw - 2.5, px + this.velX[i] * dt));
            this.posY[i] = Math.max(1.5, Math.min(gh - 2.5, py + this.velY[i] * dt));
        }
    }

    getWgslSource() {
        return MLS_MPM_WGSL;
    }
}
