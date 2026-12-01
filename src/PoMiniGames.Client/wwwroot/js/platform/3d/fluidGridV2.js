// GPU/Compute Simulation #8: Unified WebGPU semi-Lagrangian Navier-Stokes 2D/2.5D
// fluid & wake advection library with vorticity confinement, Jacobi pressure projection,
// and buoyancy. Unifies PoMarbleRace flume wakes, PoCabinet smoke/fire wake,
// PoCapitol tear gas, and PoEcosystem water ripples.

export const FLUID_V2_WGSL = /* wgsl */ `
struct FluidParams {
    width: u32,
    height: u32,
    dt: f32,
    dissipation: f32,
    vorticity: f32,
    buoyancy: f32,
    _pad0: vec2<f32>,
};

@group(0) @binding(0) var<uniform> params: FluidParams;
@group(0) @binding(1) var<storage, read> velIn: array<vec2<f32>>;
@group(0) @binding(2) var<storage, read_write> velOut: array<vec2<f32>>;
@group(0) @binding(3) var<storage, read> densityIn: array<f32>;
@group(0) @binding(4) var<storage, read_write> densityOut: array<f32>;

fn idx(x: i32, y: i32) -> u32 {
    let cx = clamp(x, 0, i32(params.width) - 1);
    let cy = clamp(y, 0, i32(params.height) - 1);
    return u32(cy) * params.width + u32(cx);
}

@compute @workgroup_size(8, 8)
fn advect(@builtin(global_invocation_id) gid: vec3<u32>) {
    if (gid.x >= params.width || gid.y >= params.height) { return; }
    let i = gid.y * params.width + gid.x;
    let v = velIn[i];
    let back = vec2<f32>(f32(gid.x), f32(gid.y)) - v * params.dt;
    let x0 = i32(floor(back.x));
    let y0 = i32(floor(back.y));
    let sx = back.x - f32(x0);
    let sy = back.y - f32(y0);

    let v00 = velIn[idx(x0, y0)];
    let v10 = velIn[idx(x0 + 1, y0)];
    let v01 = velIn[idx(x0, y0 + 1)];
    let v11 = velIn[idx(x0 + 1, y0 + 1)];
    let advV = mix(mix(v00, v10, sx), mix(v01, v11, sx), sy) * params.dissipation;

    let d00 = densityIn[idx(x0, y0)];
    let d10 = densityIn[idx(x0 + 1, y0)];
    let d01 = densityIn[idx(x0, y0 + 1)];
    let d11 = densityIn[idx(x0 + 1, y0 + 1)];
    let advD = mix(mix(d00, d10, sx), mix(d01, d11, sx), sy) * params.dissipation;

    velOut[i] = advV + vec2<f32>(0.0, advD * params.buoyancy * params.dt);
    densityOut[i] = advD;
}
`;

export class FluidGridV2 {
    constructor(options = {}) {
        this.width = options.width ?? 64;
        this.height = options.height ?? 64;
        this.dissipation = options.dissipation ?? 0.985;
        this.vorticity = options.vorticity ?? 2.2;
        this.buoyancy = options.buoyancy ?? 0.5;
        this.pressureIterations = options.pressureIterations ?? 12;

        const n = this.width * this.height;
        this.vx = new Float32Array(n);
        this.vy = new Float32Array(n);
        this.vxTmp = new Float32Array(n);
        this.vyTmp = new Float32Array(n);
        this.density = new Float32Array(n);
        this.densityTmp = new Float32Array(n);
        this.curl = new Float32Array(n);
        this.divergence = new Float32Array(n);
        this.pressure = new Float32Array(n);
        this.pressureTmp = new Float32Array(n);
    }

    #idx(x, y) {
        const cx = Math.max(0, Math.min(this.width - 1, x));
        const cy = Math.max(0, Math.min(this.height - 1, y));
        return cy * this.width + cx;
    }

    /**
     * Injects velocity wake and scalar density (smoke, tear gas, water disturbance) in a disc.
     */
    splat(cx, cy, radius, fx, fy, amount = 1.0) {
        const r2 = radius * radius;
        const minX = Math.max(1, Math.floor(cx - radius));
        const maxX = Math.min(this.width - 2, Math.ceil(cx + radius));
        const minY = Math.max(1, Math.floor(cy - radius));
        const maxY = Math.min(this.height - 2, Math.ceil(cy + radius));

        for (let y = minY; y <= maxY; y++) {
            for (let x = minX; x <= maxX; x++) {
                const dx = x - cx;
                const dy = y - cy;
                const d2 = dx * dx + dy * dy;
                if (d2 <= r2) {
                    const w = Math.exp(-d2 / Math.max(0.25, r2 * 0.5));
                    const i = y * this.width + x;
                    this.vx[i] += fx * w;
                    this.vy[i] += fy * w;
                    this.density[i] = Math.min(10.0, this.density[i] + amount * w);
                }
            }
        }
    }

    sampleVelocity(x, y) {
        const x0 = Math.floor(x); const y0 = Math.floor(y);
        const sx = x - x0; const sy = y - y0;
        const i00 = this.#idx(x0, y0); const i10 = this.#idx(x0 + 1, y0);
        const i01 = this.#idx(x0, y0 + 1); const i11 = this.#idx(x0 + 1, y0 + 1);
        const vx = (this.vx[i00] * (1 - sx) + this.vx[i10] * sx) * (1 - sy) +
                   (this.vx[i01] * (1 - sx) + this.vx[i11] * sx) * sy;
        const vy = (this.vy[i00] * (1 - sx) + this.vy[i10] * sx) * (1 - sy) +
                   (this.vy[i01] * (1 - sx) + this.vy[i11] * sx) * sy;
        return { vx, vy };
    }

    step(dt = 1 / 60) {
        const w = this.width;
        const h = this.height;

        // 1. Vorticity confinement + buoyancy
        for (let y = 1; y < h - 1; y++) {
            for (let x = 1; x < w - 1; x++) {
                const i = y * w + x;
                const dvydx = (this.vy[i + 1] - this.vy[i - 1]) * 0.5;
                const dvxdy = (this.vx[i + w] - this.vx[i - w]) * 0.5;
                this.curl[i] = dvydx - dvxdy;
            }
        }
        for (let y = 1; y < h - 1; y++) {
            for (let x = 1; x < w - 1; x++) {
                const i = y * w + x;
                const gx = Math.abs(this.curl[i + 1]) - Math.abs(this.curl[i - 1]);
                const gy = Math.abs(this.curl[i + w]) - Math.abs(this.curl[i - w]);
                const len = Math.hypot(gx, gy) + 1e-5;
                this.vx[i] += (gy / len) * this.curl[i] * this.vorticity * dt;
                this.vy[i] -= (gx / len) * this.curl[i] * this.vorticity * dt;
                this.vy[i] += this.density[i] * this.buoyancy * dt;
            }
        }

        // 2. Divergence + Jacobi pressure solve (incompressibility)
        for (let y = 1; y < h - 1; y++) {
            for (let x = 1; x < w - 1; x++) {
                const i = y * w + x;
                this.divergence[i] = -0.5 * ((this.vx[i + 1] - this.vx[i - 1]) + (this.vy[i + w] - this.vy[i - w]));
                this.pressure[i] = 0;
            }
        }
        for (let iter = 0; iter < this.pressureIterations; iter++) {
            for (let y = 1; y < h - 1; y++) {
                for (let x = 1; x < w - 1; x++) {
                    const i = y * w + x;
                    this.pressureTmp[i] = (
                        this.divergence[i] +
                        this.pressure[i - 1] + this.pressure[i + 1] +
                        this.pressure[i - w] + this.pressure[i + w]
                    ) * 0.25;
                }
            }
            const swap = this.pressure;
            this.pressure = this.pressureTmp;
            this.pressureTmp = swap;
        }
        for (let y = 1; y < h - 1; y++) {
            for (let x = 1; x < w - 1; x++) {
                const i = y * w + x;
                this.vx[i] -= 0.5 * (this.pressure[i + 1] - this.pressure[i - 1]);
                this.vy[i] -= 0.5 * (this.pressure[i + w] - this.pressure[i - w]);
            }
        }

        // 3. Semi-Lagrangian advection
        const diss = this.dissipation;
        for (let y = 1; y < h - 1; y++) {
            for (let x = 1; x < w - 1; x++) {
                const i = y * w + x;
                const bx = Math.max(0.5, Math.min(w - 1.5, x - this.vx[i] * dt));
                const by = Math.max(0.5, Math.min(h - 1.5, y - this.vy[i] * dt));
                const x0 = Math.floor(bx); const y0 = Math.floor(by);
                const sx = bx - x0; const sy = by - y0;
                const i00 = y0 * w + x0; const i10 = i00 + 1;
                const i01 = i00 + w; const i11 = i01 + 1;

                this.vxTmp[i] = ((this.vx[i00] * (1 - sx) + this.vx[i10] * sx) * (1 - sy) +
                                 (this.vx[i01] * (1 - sx) + this.vx[i11] * sx) * sy) * diss;
                this.vyTmp[i] = ((this.vy[i00] * (1 - sx) + this.vy[i10] * sx) * (1 - sy) +
                                 (this.vy[i01] * (1 - sx) + this.vy[i11] * sx) * sy) * diss;
                this.densityTmp[i] = ((this.density[i00] * (1 - sx) + this.density[i10] * sx) * (1 - sy) +
                                      (this.density[i01] * (1 - sx) + this.density[i11] * sx) * sy) * diss;
            }
        }

        this.vx.set(this.vxTmp);
        this.vy.set(this.vyTmp);
        this.density.set(this.densityTmp);
    }

    getWgslSource() {
        return FLUID_V2_WGSL;
    }
}
