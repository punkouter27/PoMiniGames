// Pure weapon & ammo state machine for PoZombie (zero DOM / PlayCanvas deps).
// Players start with a single Pistol loaded with 50 total rounds. Once all 50 rounds
// are spent, they permanently switch to a tactical Combat Knife for the rest of the run.

export const PISTOL_TOTAL_BULLETS = 50;

export const WEAPONS = Object.freeze({
    pistol: {
        id: 'pistol',
        name: 'Pistol',
        magSize: PISTOL_TOTAL_BULLETS,
        isMelee: false,
        infiniteReserve: false,
        fireInterval: 0.20,
        reloadTime: 0,
        damage: 38,
        headshotMult: 2.5,
        pellets: 1,
        spreadDeg: 0.65,
        range: 65,
        recoilPitch: 1.0,
        color: '#8bd3ff',
    },
    knife: {
        id: 'knife',
        name: 'Knife',
        magSize: 0,
        isMelee: true,
        infiniteReserve: true,
        fireInterval: 0.36,
        reloadTime: 0,
        damage: 55,
        headshotMult: 1.8,
        pellets: 1,
        spreadDeg: 0,
        range: 2.85,
        recoilPitch: 0,
        color: '#e2e8f0',
    },
});

export function createWeaponState() {
    return {
        weaponId: 'pistol',
        ammo: PISTOL_TOTAL_BULLETS,
        maxAmmo: PISTOL_TOTAL_BULLETS,
        cooldown: 0,
        reloadRemaining: 0,
        recoil: 0,
        slashAnim: 0,
        shotsFired: 0,
    };
}

export function getActiveWeapon(state) {
    return WEAPONS[state.weaponId] ?? WEAPONS.knife;
}

export function triggerReload() {
    // No reloads or ammo refills — 50 total pistol rounds, then knife only.
    return false;
}

export function stepWeapon(state, dt) {
    state.cooldown = Math.max(0, state.cooldown - dt);
    state.recoil = Math.max(0, state.recoil - dt * 6.5);
    state.slashAnim = Math.max(0, state.slashAnim - dt * 3.8);
    return null;
}

/**
 * Attempts to fire the pistol or slash with the knife.
 * Returns { fired, weapon, switchedToKnife } or null if on cooldown.
 */
export function tryFire(state) {
    if (state.cooldown > 0) return null;
    const def = getActiveWeapon(state);

    if (def.isMelee) {
        state.cooldown = def.fireInterval;
        state.slashAnim = 1.0;
        state.shotsFired += 1;
        return { fired: true, weapon: WEAPONS.knife, switchedToKnife: false };
    }

    if (state.ammo <= 0) {
        state.weaponId = 'knife';
        state.ammo = 0;
        state.maxAmmo = 0;
        return null;
    }

    state.ammo -= 1;
    state.cooldown = def.fireInterval;
    state.recoil = Math.min(1, state.recoil + 0.55);
    state.shotsFired += 1;

    let switchedToKnife = false;
    if (state.ammo <= 0) {
        state.weaponId = 'knife';
        state.ammo = 0;
        state.maxAmmo = 0;
        switchedToKnife = true;
    }

    return { fired: true, weapon: WEAPONS.pistol, switchedToKnife };
}
