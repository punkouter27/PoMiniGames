// Combat VFX (tracers, hit bursts) and yard medkit pickups for PoZombie.

import { PICKUP_LIFETIME_SECONDS } from './waves.js';

export function createCombatEffects(pc, parentEntity, entitiesLayerId) {
    const tracers = [];
    const bursts = [];
    const pickups = [];

    const makeEmissive = (r, g, b) => {
        const m = new pc.StandardMaterial();
        m.emissive = new pc.Color(r, g, b);
        m.diffuse = new pc.Color(r, g, b);
        m.update();
        return m;
    };

    const mats = {
        tracer: makeEmissive(1.0, 0.92, 0.55),
        hitBody: makeEmissive(0.75, 0.12, 0.12),
        hitHead: makeEmissive(1.0, 0.85, 0.2),
        medkit: makeEmissive(1.0, 0.22, 0.28),
    };

    const spawnTracer = (from, to) => {
        const dx = to.x - from.x, dy = to.y - from.y, dz = to.z - from.z;
        const len = Math.hypot(dx, dy, dz);
        if (len < 0.2) return;
        const e = new pc.Entity('tracer');
        e.addComponent('render', { type: 'box', material: mats.tracer, layers: [entitiesLayerId] });
        e.setPosition((from.x + to.x) * 0.5, (from.y + to.y) * 0.5, (from.z + to.z) * 0.5);
        e.lookAt(to.x, to.y, to.z);
        e.setLocalScale(0.025, 0.025, Math.min(len, 60));
        parentEntity.addChild(e);
        tracers.push({ e, life: 0.065 });
    };

    const spawnBurst = (pos, isHeadshot) => {
        const mat = isHeadshot ? mats.hitHead : mats.hitBody;
        const count = isHeadshot ? 7 : 4;
        for (let i = 0; i < count; i++) {
            const e = new pc.Entity('spark');
            e.addComponent('render', { type: 'sphere', material: mat, layers: [entitiesLayerId] });
            e.setPosition(pos.x, pos.y, pos.z);
            const s = isHeadshot ? 0.10 : 0.075;
            e.setLocalScale(s, s, s);
            parentEntity.addChild(e);
            bursts.push({
                e,
                vx: (Math.random() - 0.5) * 4.2,
                vy: 1.5 + Math.random() * 2.8,
                vz: (Math.random() - 0.5) * 4.2,
                life: isHeadshot ? 0.36 : 0.24,
            });
        }
    };

    const spawnPickup = (_kind, pos) => {
        const root = new pc.Entity('pickup-medkit');
        root.addComponent('render', { type: 'box', material: mats.medkit, layers: [entitiesLayerId] });
        root.setPosition(pos.x, pos.y + 0.55, pos.z);
        root.setLocalScale(0.45, 0.32, 0.45);
        parentEntity.addChild(root);
        pickups.push({ kind: 'medkit', e: root, x: pos.x, baseY: pos.y + 0.55, z: pos.z, age: 0 });
    };

    const clear = () => {
        for (const t of tracers) t.e.destroy();
        tracers.length = 0;
        for (const b of bursts) b.e.destroy();
        bursts.length = 0;
        for (const p of pickups) p.e.destroy();
        pickups.length = 0;
    };

    const update = (dt, playerPos, player, onPickup) => {
        for (let i = tracers.length - 1; i >= 0; i--) {
            tracers[i].life -= dt;
            if (tracers[i].life <= 0) {
                tracers[i].e.destroy();
                tracers.splice(i, 1);
            }
        }
        for (let i = bursts.length - 1; i >= 0; i--) {
            const b = bursts[i];
            b.life -= dt;
            b.vy -= 9.5 * dt;
            const p = b.e.getPosition();
            b.e.setPosition(p.x + b.vx * dt, p.y + b.vy * dt, p.z + b.vz * dt);
            if (b.life <= 0) {
                b.e.destroy();
                bursts.splice(i, 1);
            }
        }
        for (let i = pickups.length - 1; i >= 0; i--) {
            const p = pickups[i];
            p.age += dt;
            if (p.age >= PICKUP_LIFETIME_SECONDS) {
                p.e.destroy();
                pickups.splice(i, 1);
                continue;
            }
            p.e.setPosition(p.x, p.baseY + Math.sin(p.age * 3.8) * 0.14, p.z);
            p.e.setLocalEulerAngles(0, p.age * 110, 0);

            if (Math.hypot(playerPos.x - p.x, playerPos.z - p.z) <= 1.55 && Math.abs(playerPos.y + 0.5 - p.baseY) <= 1.8) {
                player.heal(35);
                onPickup?.('medkit');
                p.e.destroy();
                pickups.splice(i, 1);
            }
        }
    };

    const dispose = () => {
        clear();
        for (const m of Object.values(mats)) m.destroy();
    };

    return {
        pickups,
        spawnTracer,
        spawnBurst,
        spawnPickup,
        clear,
        update,
        dispose,
    };
}
