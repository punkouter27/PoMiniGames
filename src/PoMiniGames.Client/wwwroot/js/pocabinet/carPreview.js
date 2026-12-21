// pocabinet/car-preview.js
//
// Live 3D studio turntable for the Paint Shop: displays the actual coupe model with
// LivingPaint clearcoat, metallic flake, analytical cabin interior glass, and the
// selected procedural livery so players inspect changes in real time before racing.

import * as THREE from './three.js';
import { mountCar, unmountCar } from './cars.js';
import { pulseUiShader } from './uishader.js';
import { uiClick } from './audio.js';
import { createStage } from '../platform/stage/stage.js';
import { attachRenderer, createRendererPending } from '../platform/3d/renderer.js';

/**
 * Mount a 3D car preview turntable inside `canvasId`.
 * @param {string} canvasId
 * @param {string} colorHex
 * @param {number} liveryIndex
 */
function mountFallbackPreview(canvas, colorHex, liveryIndex) {
    const ctx = canvas.getContext?.('2d');
    let state = { color: colorHex || '#3470d8', livery: Number(liveryIndex) || 0 };
    const draw = () => {
        if (!ctx) return;
        const w = canvas.width || 280, h = canvas.height || 136;
        ctx.clearRect(0, 0, w, h);
        const cx = w * 0.5, cy = h * 0.62;
        const glow = ctx.createRadialGradient(cx, cy, 8, cx, cy, 92);
        glow.addColorStop(0, 'rgba(56, 189, 248, 0.35)');
        glow.addColorStop(1, 'rgba(56, 189, 248, 0)');
        ctx.fillStyle = glow;
        ctx.fillRect(0, 0, w, h);
        // Car silhouette
        ctx.save();
        ctx.translate(cx, cy - 12);
        ctx.fillStyle = 'rgba(0,0,0,0.45)';
        ctx.beginPath(); ctx.ellipse(0, 22, 86, 10, 0, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = state.color;
        ctx.beginPath();
        ctx.moveTo(-82, 12); ctx.lineTo(-76, -8); ctx.lineTo(-42, -14);
        ctx.lineTo(-18, -32); ctx.lineTo(30, -32); ctx.lineTo(54, -12);
        ctx.lineTo(82, -6); ctx.lineTo(84, 12); ctx.closePath(); ctx.fill();
        if (state.livery > 0) {
            ctx.fillStyle = 'rgba(244,246,250,0.85)';
            if (state.livery === 1) ctx.fillRect(-10, -31, 14, 42);
            else if (state.livery === 2) { ctx.beginPath(); ctx.moveTo(-64, 8); ctx.lineTo(66, -6); ctx.lineTo(68, 2); ctx.lineTo(-62, 14); ctx.closePath(); ctx.fill(); }
            else if (state.livery === 3) { for (let i = 0; i < 6; i++) ctx.fillRect(-46 + i * 16, i % 2 ? -2 : 4, 8, 6); }
            else { ctx.fillRect(-32, -10, 64, 4); ctx.fillRect(-18, -3, 36, 4); }
        }
        ctx.fillStyle = 'rgba(200,225,255,0.5)';
        ctx.beginPath(); ctx.moveTo(-36, -13); ctx.lineTo(-16, -28); ctx.lineTo(26, -28); ctx.lineTo(44, -13); ctx.closePath(); ctx.fill();
        ctx.fillStyle = '#141820';
        for (const wx of [-48, 48]) { ctx.beginPath(); ctx.arc(wx, 14, 15, 0, Math.PI * 2); ctx.fill(); ctx.fillStyle = '#cbd5e1'; ctx.beginPath(); ctx.arc(wx, 14, 7, 0, Math.PI * 2); ctx.fill(); ctx.fillStyle = '#141820'; }
        ctx.restore();
    };
    draw();
    return {
        setLook(nextHex, nextLivery) {
            if (nextHex) state.color = nextHex;
            if (nextLivery !== undefined && nextLivery !== null) state.livery = Number(nextLivery) || 0;
            draw();
        },
        dispose() {},
    };
}

export function mountCarPreview(canvasId, colorHex = '#3470d8', liveryIndex = 1) {
    const canvas = typeof canvasId === 'string' ? document.getElementById(canvasId) : canvasId;
    if (!canvas) return null;

    let renderer;
    let rendererReady;
    try {
        ({ renderer, ready: rendererReady } = createRendererPending(THREE, {
            canvas, alpha: true, antialias: true, powerPreference: 'low-power', forceWebGL: true,
            tone: 'aces', exposure: 1.18, shadows: false,
        }));
    } catch {
        return mountFallbackPreview(canvas, colorHex, liveryIndex);
    }

    const scene = new THREE.Scene();
    const initW = Math.max(1, canvas.clientWidth || 280);
    const initH = Math.max(1, canvas.clientHeight || 136);
    const camera = new THREE.PerspectiveCamera(32, initW / initH, 0.1, 40);
    camera.position.set(3.55, 1.55, 3.85);
    camera.lookAt(0, 0.42, 0);

    // Three-point studio lighting + cool showroom rim.
    scene.add(new THREE.HemisphereLight(0xdce8ff, 0x161b26, 1.35));
    const key = new THREE.DirectionalLight(0xfff4df, 2.5);
    key.position.set(4.5, 6.0, 3.5);
    scene.add(key);
    const rim = new THREE.DirectionalLight(0x52a8ff, 1.65);
    rim.position.set(-4.8, 3.2, -3.8);
    scene.add(rim);

    // Subtle illuminated turntable plinth under the wheels.
    const plinthGeo = new THREE.RingGeometry(1.75, 2.15, 48);
    const plinthMat = new THREE.MeshBasicMaterial({
        color: 0x38bdf8,
        transparent: true,
        opacity: 0.22,
        side: THREE.DoubleSide,
        depthWrite: false,
    });
    const plinth = new THREE.Mesh(plinthGeo, plinthMat);
    plinth.rotation.x = -Math.PI * 0.5;
    plinth.position.y = 0.01;
    scene.add(plinth);

    const turntable = new THREE.Group();
    scene.add(turntable);

    const car = mountCar(turntable, {
        id: 'player',
        name: 'Player',
        color: colorHex,
        livery: Number.isFinite(Number(liveryIndex)) ? Number(liveryIndex) : 1,
        style: 0,
    });

    // V03: Auto-fit coupe mesh to turntable plinth regardless of world sim units.
    const box = new THREE.Box3().setFromObject(car.group);
    const size = new THREE.Vector3();
    const center = new THREE.Vector3();
    box.getSize(size);
    box.getCenter(center);
    const maxHoriz = Math.max(size.x, size.z, 0.01);
    const fitScale = 3.2 / maxHoriz;
    car.group.scale.setScalar(fitScale);
    car.group.position.set(-center.x * fitScale, -box.min.y * fitScale, -center.z * fitScale);

    const syncSize = () => {
        const w = Math.max(1, canvas.clientWidth || 280);
        const h = Math.max(1, canvas.clientHeight || 136);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        renderer.setSize?.(w, h, false);
    };
    syncSize();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => {
        if (!disposed) {
            syncSize();
            wake();
        }
    }) : null;
    ro?.observe(canvas);

    let yaw = 0.58;
    let yawVel = 0.55;
    let wipeFlash = 0;
    let idleSec = 0;
    let pausedForIdle = false;
    let dragging = false;
    let lastX = 0;
    let disposed = false;

    const wake = () => {
        if (disposed) return;
        idleSec = 0;
        if (pausedForIdle) {
            pausedForIdle = false;
            stage.start();
        }
    };

    const onDown = (e) => {
        wake();
        dragging = true;
        lastX = e.clientX;
        yawVel = 0;
        canvas.setPointerCapture?.(e.pointerId);
    };
    const onMove = (e) => {
        if (!dragging) return;
        wake();
        const dx = (e.clientX - lastX) * 0.012;
        yaw += dx;
        yawVel = Math.max(-6, Math.min(6, dx * 48));
        lastX = e.clientX;
    };
    const onUp = (e) => {
        dragging = false;
        canvas.releasePointerCapture?.(e.pointerId);
    };

    // P08: Render-on-change turntable — pauses rAF after 3.5 s idle to save GPU power.
    const stage = createStage({
        kind: '3d', container: canvas, maxDt: 0.05, exclude: ['shake'],
        onFrame: (dt) => {
            if (!dragging) {
                yaw += yawVel * dt;
                yawVel += (0.55 - yawVel) * (1 - Math.exp(-dt * 2.8));
            }
            if (wipeFlash > 0.002) {
                wipeFlash *= Math.exp(-dt * 5.2);
                rim.intensity = 1.65 + wipeFlash * 2.2;
                plinthMat.opacity = 0.22 + wipeFlash * 0.48;
                const sc = 1 + wipeFlash * 0.08;
                plinth.scale.set(sc, sc, 1);
            } else if (wipeFlash > 0) {
                wipeFlash = 0;
                rim.intensity = 1.65;
                plinthMat.opacity = 0.22;
                plinth.scale.set(1, 1, 1);
            }
            turntable.rotation.y = yaw;
            car.livery?.tick(dt, 0, 0);
            renderer.render(scene, camera);
            if (!dragging && wipeFlash === 0) {
                idleSec += dt;
                if (idleSec >= 3.5) {
                    pausedForIdle = true;
                    stage.stop();
                }
            } else {
                idleSec = 0;
            }
        },
    });
    attachRenderer(stage, renderer, { camera, loseContext: false });
    stage.listen(canvas, 'pointerdown', onDown);
    stage.listen(canvas, 'pointerenter', wake);
    stage.listen(canvas, 'pointermove', onMove);
    stage.listen(window, 'pointerup', onUp);
    rendererReady.then(() => {
        if (disposed) return;
        syncSize();
        turntable.rotation.y = yaw;
        renderer.render(scene, camera);
        stage.start();
    }).catch((e) => console.warn('pocabinet/car-preview: renderer init failed', e));

    return {
        setLook(nextHex, nextLivery) {
            if (disposed) return;
            if (nextHex && car.paint?.color) {
                car.paint.color.set(nextHex);
                car.paintHex = nextHex;
            }
            if (nextLivery !== undefined && nextLivery !== null) {
                car.setLivery(Number(nextLivery) || 0);
            }
            wipeFlash = 1;
            yawVel = Math.max(yawVel, 1.8);
            wake();
            pulseUiShader(0.5, 0.5, 0.9);
            uiClick('spray');
        },
        dispose() {
            if (disposed) return;
            disposed = true;
            ro?.disconnect();
            stage.dispose();
            unmountCar(car);
            plinthGeo.dispose();
            plinthMat.dispose();
        },
    };
}

export function updateCarPreview(handle, colorHex, liveryIndex) {
    handle?.setLook(colorHex, liveryIndex);
}

export function unmountCarPreview(handle) {
    handle?.dispose();
}
