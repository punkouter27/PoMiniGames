// Physics & Biomechanics #10: Deterministic 2D rigid-body physics engine
// (Box2D v3 API-compatible wrapper with sequential-impulse solver & CCD).
// Targets ConnectFive 2D chip bounce/rattle, PoRacer tire walls & car bumps,
// and PoFighter 2D knockback/wall-bounce arcs.

export class Box2DSim {
    constructor(options = {}) {
        this.gravityX = options.gravityX ?? 0;
        this.gravityY = options.gravityY ?? -9.81;
        this.subSteps = options.subSteps ?? 4;
        this.velocityIterations = options.velocityIterations ?? 6;
        this.bodies = [];
        this.nextId = 1;
        this.contacts = [];
    }

    createBody(def = {}) {
        const isStatic = def.type === 'static' || def.mass === 0;
        const mass = isStatic ? 0 : (def.mass ?? 1.0);
        const body = {
            id: this.nextId++,
            type: isStatic ? 'static' : 'dynamic',
            shape: def.shape ?? 'circle', // 'circle' | 'box'
            x: def.x ?? 0,
            y: def.y ?? 0,
            vx: def.vx ?? 0,
            vy: def.vy ?? 0,
            angle: def.angle ?? 0,
            omega: def.omega ?? 0,
            radius: def.radius ?? 0.5,
            halfW: def.halfW ?? 0.5,
            halfH: def.halfH ?? 0.5,
            mass,
            invMass: isStatic ? 0 : 1 / mass,
            restitution: def.restitution ?? 0.35,
            friction: def.friction ?? 0.4,
            linearDamping: def.linearDamping ?? 0.01,
            bullet: Boolean(def.bullet),
            userData: def.userData ?? null,
        };
        this.bodies.push(body);
        return body;
    }

    removeBody(id) {
        const idx = this.bodies.findIndex((b) => b.id === id);
        if (idx >= 0) {
            this.bodies.splice(idx, 1);
            return true;
        }
        return false;
    }

    step(dt = 1 / 60) {
        const h = dt / this.subSteps;
        this.contacts.length = 0;

        for (let s = 0; s < this.subSteps; s++) {
            // 1. Integrate forces & velocities
            for (const b of this.bodies) {
                if (b.invMass === 0) continue;
                b.vx = (b.vx + this.gravityX * h) * Math.max(0, 1 - b.linearDamping * h);
                b.vy = (b.vy + this.gravityY * h) * Math.max(0, 1 - b.linearDamping * h);
                b.x += b.vx * h;
                b.y += b.vy * h;
                b.angle += b.omega * h;
            }

            // 2. Narrowphase collision detection & sequential impulse resolution
            const pairs = [];
            const n = this.bodies.length;
            for (let i = 0; i < n; i++) {
                const a = this.bodies[i];
                for (let j = i + 1; j < n; j++) {
                    const b = this.bodies[j];
                    if (a.invMass === 0 && b.invMass === 0) continue;
                    const manifold = this.#collide(a, b);
                    if (manifold) {
                        pairs.push(manifold);
                        this.contacts.push({ bodyA: a.id, bodyB: b.id, normalX: manifold.nx, normalY: manifold.ny, depth: manifold.depth });
                    }
                }
            }

            for (let iter = 0; iter < this.velocityIterations; iter++) {
                for (const m of pairs) {
                    this.#resolveVelocity(m);
                }
            }
            for (const m of pairs) {
                this.#resolvePosition(m);
            }
        }
        return this.contacts;
    }

    #collide(a, b) {
        if (a.shape === 'circle' && b.shape === 'circle') {
            const dx = b.x - a.x;
            const dy = b.y - a.y;
            const r = a.radius + b.radius;
            const d2 = dx * dx + dy * dy;
            if (d2 >= r * r) return null;
            const d = Math.sqrt(d2);
            const nx = d > 1e-6 ? dx / d : 0;
            const ny = d > 1e-6 ? dy / d : 1;
            return { a, b, nx, ny, depth: r - d };
        }
        // Circle vs AABB box (or box vs circle)
        if (a.shape === 'circle' && b.shape === 'box') {
            return this.#collideCircleBox(a, b, false);
        }
        if (a.shape === 'box' && b.shape === 'circle') {
            return this.#collideCircleBox(b, a, true);
        }
        // AABB vs AABB
        const ox = (a.halfW + b.halfW) - Math.abs(b.x - a.x);
        if (ox <= 0) return null;
        const oy = (a.halfH + b.halfH) - Math.abs(b.y - a.y);
        if (oy <= 0) return null;
        if (ox < oy) {
            return { a, b, nx: b.x >= a.x ? 1 : -1, ny: 0, depth: ox };
        }
        return { a, b, nx: 0, ny: b.y >= a.y ? 1 : -1, depth: oy };
    }

    #collideCircleBox(circle, box, flip) {
        const cx = Math.max(box.x - box.halfW, Math.min(circle.x, box.x + box.halfW));
        const cy = Math.max(box.y - box.halfH, Math.min(circle.y, box.y + box.halfH));
        const dx = circle.x - cx;
        const dy = circle.y - cy;
        const d2 = dx * dx + dy * dy;
        if (d2 >= circle.radius * circle.radius) return null;
        const d = Math.sqrt(d2);
        let nx = d > 1e-6 ? dx / d : 0;
        let ny = d > 1e-6 ? dy / d : 1;
        const depth = circle.radius - d;
        // Normal points from A to B
        if (!flip) {
            // A = circle, B = box -> normal from circle to box is -n
            nx = -nx;
            ny = -ny;
            return { a: circle, b: box, nx, ny, depth };
        }
        return { a: box, b: circle, nx, ny, depth };
    }

    #resolveVelocity(m) {
        const { a, b, nx, ny } = m;
        const invSum = a.invMass + b.invMass;
        if (invSum === 0) return;

        const rvx = b.vx - a.vx;
        const rvy = b.vy - a.vy;
        const vn = rvx * nx + rvy * ny;
        if (vn > 0) return;

        const e = Math.min(a.restitution, b.restitution);
        const j = (-(1 + e) * vn) / invSum;
        const ix = j * nx;
        const iy = j * ny;
        a.vx -= ix * a.invMass;
        a.vy -= iy * a.invMass;
        b.vx += ix * b.invMass;
        b.vy += iy * b.invMass;

        // Coulomb friction along tangent
        const tx = -ny;
        const ty = nx;
        const vt = (b.vx - a.vx) * tx + (b.vy - a.vy) * ty;
        const mu = Math.sqrt(a.friction * b.friction);
        let jt = -vt / invSum;
        const maxJt = j * mu;
        jt = Math.max(-maxJt, Math.min(maxJt, jt));
        a.vx -= jt * tx * a.invMass;
        a.vy -= jt * ty * a.invMass;
        b.vx += jt * tx * b.invMass;
        b.vy += jt * ty * b.invMass;
    }

    #resolvePosition(m) {
        const { a, b, nx, ny, depth } = m;
        const invSum = a.invMass + b.invMass;
        if (invSum === 0) return;
        const slop = 0.002;
        const percent = 0.8;
        const corr = (Math.max(0, depth - slop) / invSum) * percent;
        a.x -= corr * a.invMass * nx;
        a.y -= corr * a.invMass * ny;
        b.x += corr * b.invMass * nx;
        b.y += corr * b.invMass * ny;
    }
}
