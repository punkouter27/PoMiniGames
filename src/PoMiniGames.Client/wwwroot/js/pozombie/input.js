// Desktop Pointer-Lock + Keyboard + Mobile Touch input aggregator for PoZombie.

export function createInputController(canvas, callbacks = {}) {
    const keys = new Set();
    let pointerLocked = false;
    let mouseFire = false;
    let touchFire = false;
    let touchMoveX = 0;
    let touchMoveY = 0;
    let yawDelta = 0;
    let pitchDelta = 0;
    let reloadQueued = false;
    let enabled = true;
    const ac = new AbortController();
    const { signal } = ac;

    const onKeyDown = (e) => {
        if (!enabled) return;
        keys.add(e.code);
        if (e.code === 'KeyR') reloadQueued = true;
        if (e.code === 'KeyF' && !e.repeat) callbacks.onFlashlightToggle?.();
        if (e.code === 'KeyV' && !e.repeat) callbacks.onWeatherCycle?.();
        if (e.code === 'Escape' && callbacks.onPauseKey) callbacks.onPauseKey();
        if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) {
            e.preventDefault();
        }
    };

    const onKeyUp = (e) => {
        keys.delete(e.code);
    };

    const onMouseMove = (e) => {
        if (!enabled || !pointerLocked) return;
        const sens = 0.14;
        yawDelta -= (e.movementX || 0) * sens;
        pitchDelta -= (e.movementY || 0) * sens;
    };

    const onMouseDown = (e) => {
        if (!enabled || e.button !== 0) return;
        callbacks.onInteract?.();
        if (document.pointerLockElement !== canvas && !callbacks.isDemo?.()) {
            canvas.requestPointerLock?.();
        }
        mouseFire = true;
    };

    const onMouseUp = (e) => {
        if (e.button === 0) mouseFire = false;
    };

    const onPointerLockChange = () => {
        pointerLocked = document.pointerLockElement === canvas;
        if (!pointerLocked) mouseFire = false;
        callbacks.onPointerLock?.(pointerLocked);
    };

    const onBlur = () => {
        keys.clear();
        mouseFire = false;
        touchFire = false;
    };

    window.addEventListener('keydown', onKeyDown, { signal });
    window.addEventListener('keyup', onKeyUp, { signal });
    window.addEventListener('mousemove', onMouseMove, { signal });
    window.addEventListener('mouseup', onMouseUp, { signal });
    window.addEventListener('blur', onBlur, { signal });
    document.addEventListener('pointerlockchange', onPointerLockChange, { signal });
    canvas.addEventListener('mousedown', onMouseDown, { signal });

    return {
        setEnabled: (v) => { enabled = !!v; if (!v) { keys.clear(); mouseFire = false; touchFire = false; } },
        setTouchMove: (x, y) => {
            touchMoveX = Math.max(-1, Math.min(1, Number(x) || 0));
            touchMoveY = Math.max(-1, Math.min(1, Number(y) || 0));
        },
        addTouchLook: (dx, dy) => {
            const sens = 0.24;
            yawDelta -= (Number(dx) || 0) * sens;
            pitchDelta -= (Number(dy) || 0) * sens;
        },
        setTouchFire: (down) => {
            touchFire = !!down;
            if (down) callbacks.onInteract?.();
        },
        triggerReload: () => { reloadQueued = true; },
        exitPointerLock: () => {
            if (document.pointerLockElement === canvas) document.exitPointerLock?.();
        },
        consume: () => {
            let mx = touchMoveX;
            let mz = touchMoveY;
            if (keys.has('KeyW') || keys.has('ArrowUp')) mz += 1;
            if (keys.has('KeyS') || keys.has('ArrowDown')) mz -= 1;
            if (keys.has('KeyD') || keys.has('ArrowRight')) mx += 1;
            if (keys.has('KeyA') || keys.has('ArrowLeft')) mx -= 1;
            const len = Math.hypot(mx, mz);
            if (len > 1) { mx /= len; mz /= len; }

            const snap = {
                moveX: mx,
                moveForward: mz,
                sprint: keys.has('ShiftLeft') || keys.has('ShiftRight'),
                fire: mouseFire || touchFire || keys.has('Space'),
                reload: reloadQueued,
                yawDelta,
                pitchDelta,
                pointerLocked,
            };
            yawDelta = 0;
            pitchDelta = 0;
            reloadQueued = false;
            return snap;
        },
        dispose: () => {
            if (document.pointerLockElement === canvas) document.exitPointerLock?.();
            ac.abort();
        },
    };
}
