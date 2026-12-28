// First-person player state & physics controller for PoZombie.

import { sampleCorpseElevation } from './ragdoll.js';

export const PLAYER_MAX_HP = 100;
const BASE_SPEED = 5.6;
const SPRINT_MULT = 1.3;
const MAX_PITCH = 68;
const MIN_PITCH = -72;

export function createPlayer(nav) {
    const sp = nav.spawn.player;
    const state = {
        pos: { x: sp.x, y: sp.y, z: sp.z },
        eyeHeight: sp.eyeHeight ?? 1.65,
        corpseLift: 0,
        yawDeg: sp.yawDeg ?? 8.0,
        pitchDeg: sp.pitchDeg ?? -10.0,
        hp: PLAYER_MAX_HP,
        maxHp: PLAYER_MAX_HP,
        damageFlash: 0,
        healFlash: 0,
        bobPhase: 0,
        lastStepIdx: 0,
        moving: false,
    };

    const reset = () => {
        state.pos.x = sp.x;
        state.pos.y = sp.y;
        state.pos.z = sp.z;
        state.corpseLift = 0;
        state.yawDeg = sp.yawDeg ?? 8.0;
        state.pitchDeg = sp.pitchDeg ?? -10.0;
        state.hp = PLAYER_MAX_HP;
        state.damageFlash = 0;
        state.healFlash = 0;
        state.bobPhase = 0;
        state.lastStepIdx = 0;
        state.moving = false;
    };

    const applyMove = (moveX, moveForward, sprint, dt, collision, corpses = null) => {
        const yawRad = (state.yawDeg * Math.PI) / 180;
        // PlayCanvas camera looks along -Z at yaw = 0: forward = (-sin(yaw), -cos(yaw)), right = (cos(yaw), -sin(yaw)).
        const fwdX = -Math.sin(yawRad);
        const fwdZ = -Math.cos(yawRad);
        const rightX = Math.cos(yawRad);
        const rightZ = -Math.sin(yawRad);

        const speed = BASE_SPEED * (sprint ? SPRINT_MULT : 1.0);
        const dx = (fwdX * moveForward + rightX * moveX) * speed * dt;
        const dz = (fwdZ * moveForward + rightZ * moveX) * speed * dt;
        state.moving = Math.hypot(moveX, moveForward) > 0.08;
        let stepped = false;
        if (state.moving) {
            state.bobPhase += dt * (sprint ? 12.5 : 9.2);
            const stepIdx = Math.floor(state.bobPhase / Math.PI);
            if (stepIdx !== state.lastStepIdx) {
                state.lastStepIdx = stepIdx;
                stepped = true;
            }
            collision.moveCapsule(state.pos, dx, dz, nav);
        }
        const targetLift = sampleCorpseElevation(state.pos.x, state.pos.z, corpses);
        state.corpseLift += (targetLift - state.corpseLift) * Math.min(1, dt * 10);
        state.damageFlash = Math.max(0, state.damageFlash - dt * 2.4);
        state.healFlash = Math.max(0, state.healFlash - dt * 2.0);
        return { stepped, isPorch: state.pos.z > -3.5 };
    };

    const addLook = (yawDelta, pitchDelta) => {
        state.yawDeg = ((state.yawDeg + yawDelta) % 360 + 360) % 360;
        state.pitchDeg = Math.max(MIN_PITCH, Math.min(MAX_PITCH, state.pitchDeg + pitchDelta));
    };

    const getEyePosition = () => {
        const bob = state.moving ? Math.sin(state.bobPhase) * 0.045 : 0;
        return { x: state.pos.x, y: state.pos.y + state.eyeHeight + state.corpseLift + bob, z: state.pos.z };
    };

    const getLookDirection = () => {
        const yawRad = (state.yawDeg * Math.PI) / 180;
        const pitchRad = (state.pitchDeg * Math.PI) / 180;
        const cp = Math.cos(pitchRad);
        return {
            x: -Math.sin(yawRad) * cp,
            y: Math.sin(pitchRad),
            z: -Math.cos(yawRad) * cp,
        };
    };

    const takeDamage = (amount) => {
        if (state.hp <= 0) return false;
        state.hp = Math.max(0, state.hp - amount);
        state.damageFlash = Math.min(1, state.damageFlash + 0.75);
        return state.hp <= 0;
    };

    const heal = (amount) => {
        state.hp = Math.min(state.maxHp, state.hp + amount);
        state.healFlash = 0.7;
    };

    return {
        state,
        reset,
        applyMove,
        addLook,
        getEyePosition,
        getLookDirection,
        takeDamage,
        heal,
    };
}
