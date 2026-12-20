// PoCapitol's interface layer: sound, motion and a glass-and-fluid shader for the menus.
//
// Everything here is applied from outside Blazor, by event delegation on the game's root element,
// so no .razor markup has to know about it:
//
//   sound      Web Audio cues on the platform's 'ui' bus: a tick on hover, a low press and a rising
//              confirm on click, and a swept whoosh when a menu opens or leaves. Each is panned by
//              where on screen the control sits and pitched a little by which control it is.
//   motion     Web Animations: buttons dip on press and spring back with overshoot, lift and brighten
//              on hover, menus rise in out of a blur, and when Blazor removes a menu a ghost of it is
//              kept just long enough to slide out. Animations use the individual `translate` and
//              `scale` properties, so they compose with the CSS transforms the panels already have.
//   shader     (Where WebGPU exists, menuFluid.js replaces the fluid below with a stable-fluids
//              solver and this pass only draws the wipes.) One WebGL2 pass behind the menus: a domain-warped fluid height field, a refracting
//              rim around the panel with chromatic dispersion (red, green and blue bend by slightly
//              different amounts), and shockwave ripples from every press. It runs only while a menu
//              is on screen.
//   wipes      the same canvas draws the cuts between menu, play and result: a front of light
//              that crosses the frame along a noisy diagonal, dissolving a dark veil off the scene
//              as it goes (a start), or just passing over it (a pause, an ending).
//   readouts   the numbers in the heads-up panel belong to Blazor, so they are not rewritten
//              here, only watched: when one changes it rolls up into place like a counter wheel,
//              the clock ticks, a milestone pip springs as it lights, and a caption sweeps in.
//   touch      a highlight follows the cursor across a control, and a press is felt as well as
//              heard: a short rumble on a gamepad, a tap on a phone.
//
// All of it stands down for reduced motion; the shader also for the lowest quality tier.

import { createShaderQuad } from '../platform/2d/shaderQuad.js';
import { HudAutoRecedeController, updateTelemetryCounter } from '../platform/polish/uiPolish.js';

const BUTTON = 'button, a[href], [role="radio"], [role="tab"], .rz-button, .rz-selectbar-item, summary';
const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

const FRAGMENT = `#version 300 es
precision highp float;
uniform vec2 uRes;
uniform float uTime, uOn;
uniform vec4 uPanel;      // x, y, width, height in canvas pixels, origin top-left
uniform vec4 uRip[4];     // x, y, start time, strength
uniform vec3 uWipe;       // progress 0..1 (outside that: none), 1 if it lifts a veil, a seed
out vec4 outColor;

float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p) {
    vec2 i = floor(p), f = fract(p), u = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1, 0)), u.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), u.x), u.y);
}
float fbm(vec2 p) {
    float v = 0.0, a = 0.5;
    for (int i = 0; i < 4; i++) { v += a * noise(p); p = p * 2.03 + 11.7; a *= 0.5; }
    return v;
}
float box(vec2 p, vec2 boxHalf, float r) {
    vec2 q = abs(p) - boxHalf + r;
    return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}

// Height of the fluid at a pixel: slow domain-warped noise plus the ripples spreading from presses.
float height(vec2 px) {
    vec2 uv = px / uRes.y * 2.4;
    float t = uTime * 0.11;
    vec2 warp = vec2(fbm(uv + vec2(0.0, t)), fbm(uv + vec2(5.2, 1.3) - t));
    float h = fbm(uv + 2.2 * warp + t);
    for (int i = 0; i < 4; i++) {
        float age = uTime - uRip[i].z;
        if (age > 0.0 && age < 1.8) {
            float r = length(px - uRip[i].xy), front = age * 560.0;
            h += 0.45 * uRip[i].w * sin((r - front) * 0.07) * exp(-abs(r - front) * 0.028) * exp(-age * 2.0);
        }
    }
    return h;
}

void main() {
    vec2 px = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);
    vec2 centre = uPanel.xy + uPanel.zw * 0.5;
    float d = box(px - centre, uPanel.zw * 0.5, 10.0);
    float h = height(px);
    vec2 slope = vec2(dFdx(h), dFdy(h));
    float inside = smoothstep(1.5, -1.5, d);

    // Chromatic dispersion: three samples of the same caustic bent by slightly different amounts.
    vec3 bend = vec3(1.0, 1.07, 1.14);
    vec3 caustic = smoothstep(0.62, 1.0, 0.5 + 0.5 * sin((h + slope.x * 22.0 * bend) * 19.0 + uTime * 0.9));

    // The refracting rim: a light band hugging the edge, its three colours offset along the normal.
    vec3 rim = vec3(exp(-pow(abs(d) / 5.0, 2.0)), exp(-pow((abs(d) - 2.0) / 5.0, 2.0)), exp(-pow((abs(d) - 4.0) / 5.0, 2.0)));
    float ripple = max(0.0, h - 0.62);

    vec3 gold = vec3(0.86, 0.69, 0.4);
    vec3 rgb = caustic * gold * 0.2 * (0.35 + 0.65 * inside) + rim * vec3(1.0, 0.88, 0.66) * (0.3 + 0.55 * h) + ripple * vec3(0.9, 0.8, 0.6);
    float alpha = 0.04 + 0.09 * inside * dot(caustic, vec3(0.33)) + max(rim.r, max(rim.g, rim.b)) * 0.42 + ripple * 0.3;
    outColor = vec4(rgb * uOn, alpha * uOn);   // premultiplied

    // A cut: a front of light crossing the frame on a noisy diagonal. Ahead of it, on a start,
    // the scene is still under a dark veil; behind it the scene is clear.
    if (uWipe.x > 0.0 && uWipe.x < 1.0) {
        vec2 uv = px / uRes;
        // Two slow sine fields make the front wander without ever having a hard edge in it.
        float grain = 0.5 + 0.3 * sin(uv.x * 5.3 + uWipe.z) * sin(uv.y * 4.1 + uWipe.z * 1.7) + 0.2 * sin(uv.x * 11.0 - uv.y * 7.0 + uWipe.z * 2.3);
        float reach = uv.x * 0.72 + uv.y * 0.28 + (grain - 0.5) * 0.22;
        float ahead = reach - (uWipe.x * 1.5 - 0.25);
        float swell = sin(uWipe.x * 3.14159);
        float front = exp(-ahead * ahead * 1400.0) * swell * 0.5;
        float leak = exp(-ahead * ahead * 60.0) * swell * 0.07;
        float veil = uWipe.y * smoothstep(0.0, 0.05, ahead) * 0.6 * smoothstep(1.0, 0.7, uWipe.x);
        vec3 light = vec3(1.0, 0.84, 0.55) * front + vec3(0.95, 0.6, 0.3) * leak;
        float cover = clamp(veil + front * 0.5 + leak * 0.4, 0.0, 1.0);
        outColor = vec4(vec3(0.03, 0.06, 0.1) * veil + light + outColor.rgb * (1.0 - cover), cover + outColor.a * (1.0 - cover));
    }
}`;

export function createUiFx(root) {
    const quietRoute = /[?&]kiosk=/.test(location.search);
    const bus = window.PoAudioBus;
    let out = null;
    const output = () => {
        if (out || quietRoute) return out;
        try { out = bus?.busSync?.('ui') ?? null; } catch { out = null; }
        return out;
    };
    const live = () => { const o = output(); return o && !bus.isMuted?.() ? o : null; };

    // -------------------------------------------------------------- sound
    function voice(o, { from, to = from, type = 'sine', volume = 0.08, seconds = 0.06, at = 0, pan = 0 }) {
        const ctx = o.context, t = ctx.currentTime + at;
        const osc = ctx.createOscillator(), gain = ctx.createGain(), panner = ctx.createStereoPanner?.();
        osc.type = type;
        osc.frequency.setValueAtTime(from, t);
        if (to !== from) osc.frequency.exponentialRampToValueAtTime(to, t + seconds);
        gain.gain.setValueAtTime(0, t);
        gain.gain.linearRampToValueAtTime(volume, t + 0.004);
        gain.gain.exponentialRampToValueAtTime(0.0001, t + seconds);
        osc.connect(gain);
        if (panner) { panner.pan.value = pan; gain.connect(panner).connect(o); } else gain.connect(o);
        osc.start(t); osc.stop(t + seconds + 0.03);
    }
    function whoosh(o, { rising, volume = 0.05, seconds = 0.3, pan = 0 }) {
        const ctx = o.context, t = ctx.currentTime;
        const buffer = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * seconds), ctx.sampleRate), data = buffer.getChannelData(0);
        for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
        const source = ctx.createBufferSource(), filter = ctx.createBiquadFilter(), gain = ctx.createGain(), panner = ctx.createStereoPanner?.();
        source.buffer = buffer; filter.type = 'bandpass'; filter.Q.value = 1.6;
        filter.frequency.setValueAtTime(rising ? 300 : 2600, t);
        filter.frequency.exponentialRampToValueAtTime(rising ? 2600 : 260, t + seconds);
        gain.gain.setValueAtTime(0, t);
        gain.gain.linearRampToValueAtTime(volume, t + seconds * 0.4);
        gain.gain.exponentialRampToValueAtTime(0.0001, t + seconds);
        source.connect(filter).connect(gain);
        if (panner) { panner.pan.value = pan; gain.connect(panner).connect(o); } else gain.connect(o);
        source.start(t); source.stop(t + seconds + 0.02);
    }
    const panOf = el => {
        const r = el.getBoundingClientRect(), w = root.getBoundingClientRect();
        return Math.max(-0.6, Math.min(0.6, ((r.left + r.width / 2 - w.left) / Math.max(1, w.width) * 2 - 1) * 0.6));
    };
    // Which control it is nudges the pitch, so a row of buttons is a row of slightly different notes.
    const pitchOf = el => {
        let h = 0; for (const ch of (el.textContent || el.id || el.tagName)) h = (h * 31 + ch.charCodeAt(0)) | 0;
        return 1 + ((h >>> 0) % 7) * 0.035;
    };
    const primary = el => el.matches('.rz-primary, [class*="rz-primary"]');
    let hoverAt = 0;
    const cue = {
        hover(el) {
            const o = live(), now = performance.now();
            if (!o || now - hoverAt < 70) return;
            hoverAt = now;
            voice(o, { from: 1500 * pitchOf(el), to: 1850 * pitchOf(el), volume: 0.022, seconds: 0.035, pan: panOf(el) });
        },
        press(el) {
            const o = live(); if (!o) return;
            o.context.resume?.();
            voice(o, { from: 260, to: 150, type: 'triangle', volume: 0.1, seconds: 0.06, pan: panOf(el) });
        },
        confirm(el) {
            const o = live(); if (!o) return;
            const k = pitchOf(el), pan = panOf(el);
            if (primary(el)) {
                voice(o, { from: 523 * k, type: 'triangle', volume: 0.08, seconds: 0.16, pan });
                voice(o, { from: 784 * k, type: 'triangle', volume: 0.08, seconds: 0.26, at: 0.07, pan });
                voice(o, { from: 1568 * k, volume: 0.025, seconds: 0.4, at: 0.07, pan });
            } else voice(o, { from: 660 * k, to: 940 * k, type: 'triangle', volume: 0.07, seconds: 0.09, pan });
        },
        /** A switch, radio or checkbox latches: two short notes falling over each other. */
        toggle(el) {
            const o = live(); if (!o) return;
            const k = pitchOf(el), pan = panOf(el);
            voice(o, { from: 880 * k, to: 660 * k, type: 'triangle', volume: 0.06, seconds: 0.07, pan });
            voice(o, { from: 440 * k, type: 'sine', volume: 0.045, seconds: 0.1, at: 0.04, pan });
        },
        open(pan) {
            const o = live(); if (!o) return;
            whoosh(o, { rising: true, pan });
            voice(o, { from: 988, type: 'triangle', volume: 0.04, seconds: 0.2, at: 0.12, pan });
            voice(o, { from: 1319, type: 'triangle', volume: 0.035, seconds: 0.3, at: 0.18, pan });
        },
        close(pan) {
            const o = live(); if (!o) return;
            whoosh(o, { rising: false, volume: 0.045, seconds: 0.28, pan });
            voice(o, { from: 494, to: 330, type: 'triangle', volume: 0.04, seconds: 0.2, pan });
        },
    };

    // -------------------------------------------------------------- the fluid shader
    let gl = null, quad = null, ripLoc = null, canvas = null, running = 0, on = 0;
    const ripples = [[0, 0, -9, 0], [0, 0, -9, 0], [0, 0, -9, 0], [0, 0, -9, 0]];
    let rippleNext = 0, panelBox = [0, 0, 0, 0], start = performance.now();
    const lowTier = () => window.PoQuality?.tier?.() === 'low';
    function initShader() {
        if (gl || calm() || lowTier()) return;
        canvas = document.createElement('canvas');
        canvas.setAttribute('aria-hidden', 'true');
        Object.assign(canvas.style, { position: 'absolute', inset: '0', width: '100%', height: '100%', pointerEvents: 'none', zIndex: '2' });
        // The shared fullscreen-triangle quad (its vertex stage; this fragment shader reads gl_FragCoord).
        quad = createShaderQuad(canvas, { frag: FRAGMENT, contextOptions: { alpha: true, premultipliedAlpha: true } });
        if (!quad) { canvas = null; return; }
        gl = quad.gl;
        ripLoc = gl.getUniformLocation(quad.program, 'uRip');
        root.prepend(canvas);
        startFluid();
    }
    // Where WebGPU exists, a real fluid solver (menuFluid.js) draws the liquid behind the menu and
    // this WebGL canvas only does the wipes. It loads on demand; until it is ready, and if it ever
    // stops, the shader's own fake fluid is what shows.
    let fluid = null, fluidAsked = false;
    function startFluid() {
        if (fluidAsked || !navigator.gpu) return;
        fluidAsked = true;
        import('./menuFluid.js')
            .then(m => m.createMenuFluid(root, { panel: currentPanel, onLost: () => { fluid = null; wake(); } }))
            .then(made => {
                if (!made) return;
                if (!gl) { made.dispose(); return; }
                fluid = made; wake();
            })
            .catch(error => console.warn('[PoCapitol] menu fluid unavailable:', error));
    }
    function frame() {
        running = 0;
        if (!gl) return;
        const panel = currentPanel();
        on += ((panel ? 1 : 0) - on) * 0.14;
        const time = (performance.now() - start) / 1000;
        const wiped = cut ? (time - cut.start) / cut.seconds : 2;
        if (wiped >= 1) cut = null;
        const solver = fluid?.alive() === true;   // then this canvas only draws the wipes
        const busy = solver ? cut : panel || on > 0.01 || cut || ripples.some(r => time - r[2] < 1.8);
        // Half resolution is plenty for soft light.
        const w = Math.max(2, Math.round(root.clientWidth * 0.5)), h = Math.max(2, Math.round(root.clientHeight * 0.5));
        if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; gl.viewport(0, 0, w, h); }
        if (panel) {
            const r = panel.getBoundingClientRect(), b = root.getBoundingClientRect(), k = w / Math.max(1, b.width);
            panelBox = [(r.left - b.left) * k, (r.top - b.top) * k, r.width * k, r.height * k];
        }
        gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
        if (busy) {
            quad.set('uRes', w, h); quad.set('uTime', time); quad.set('uOn', solver ? 0 : on);
            quad.set('uPanel', ...panelBox);
            gl.uniform4fv(ripLoc, ripples.flat());
            quad.set('uWipe', cut ? Math.max(0.0001, wiped) : 2, cut?.veil ? 1 : 0, cut?.seed ?? 0);
            quad.draw(w, h);
            running = requestAnimationFrame(frame);
        }
    }
    function wake() { fluid?.wake(); if (gl && !running) running = requestAnimationFrame(frame); }
    function ripple(x, y, strength = 1) {
        if (!gl || !canvas) return;
        fluid?.splash(x, y, strength);
        const b = root.getBoundingClientRect(), k = canvas.width / Math.max(1, b.width);
        ripples[rippleNext] = [(x - b.left) * k, (y - b.top) * k, (performance.now() - start) / 1000, strength];
        rippleNext = (rippleNext + 1) % ripples.length;
        wake();
    }
    const currentPanel = () => root.querySelector(':scope > .pc-panel');
    let cut = null;
    /**
     * A cut between states. 'reveal' lifts a dark veil off the scene behind a front of light (a
     * start); 'pass' sends the front across without the veil (a pause, an ending).
     */
    function wipe(kind = 'pass') {
        if (calm()) return;
        initShader();
        if (!gl) return;
        const veil = kind === 'reveal';
        cut = { start: (performance.now() - start) / 1000, seconds: veil ? 1.05 : 0.7, veil, seed: Math.random() * 6 };
        const o = live();
        if (o) whoosh(o, { rising: veil, volume: veil ? 0.06 : 0.035, seconds: veil ? 0.7 : 0.45 });
        wake();
    }
    /** A press you can feel: a short rumble on a gamepad, a tap on a phone. `strength` 0..1. */
    function rumble(strength = 0.3, ms = 40) {
        if (calm()) return;
        try {
            for (const pad of navigator.getGamepads?.() ?? []) {
                pad?.vibrationActuator?.playEffect?.('dual-rumble', { duration: ms, weakMagnitude: Math.min(1, strength), strongMagnitude: Math.min(1, strength * 0.6) })?.catch?.(() => {});
            }
            if (matchMedia('(pointer: coarse)').matches) navigator.vibrate?.(Math.round(ms * 0.3));
        } catch { /* no haptics here */ }
    }

    // -------------------------------------------------------------- motion
    const spring = 'cubic-bezier(0.2, 0.9, 0.3, 1.25)', settle = 'cubic-bezier(0.2, 0.8, 0.2, 1)';
    const held = new WeakMap();
    function dip(el, event) {
        if (calm()) return;
        held.get(el)?.cancel();
        held.set(el, el.animate([{ scale: 1 }, { scale: 0.94 }], { duration: 90, fill: 'forwards', easing: 'ease-out' }));
        // A ring of light spreads from the fingertip, drawn in a layer of its own rather than inside
        // the button, because Blazor owns the button's children.
        const r = el.getBoundingClientRect();
        const ring = document.createElement('i');
        const size = Math.max(r.width, r.height) * 1.8;
        Object.assign(ring.style, {
            position: 'fixed', left: `${event.clientX - size / 2}px`, top: `${event.clientY - size / 2}px`, width: `${size}px`, height: `${size}px`,
            borderRadius: '50%', pointerEvents: 'none', zIndex: '2147483000',
            background: 'radial-gradient(circle, transparent 38%, rgba(240,205,130,0.55) 48%, transparent 62%)',
        });
        document.body.append(ring);
        ring.animate([{ transform: 'scale(0.15)', opacity: 0.95 }, { transform: 'scale(1)', opacity: 0 }], { duration: 520, easing: settle }).finished
            .then(() => ring.remove(), () => ring.remove());
        ripple(event.clientX, event.clientY, 1);
    }
    function release(el) {
        const pressed = held.get(el);
        if (!pressed) return;
        held.delete(el);
        if (calm()) { pressed.cancel(); return; }
        el.animate([{ scale: 0.94 }, { scale: 1.035, offset: 0.55 }, { scale: 1 }], { duration: 360, easing: spring });
        pressed.cancel();
    }
    const lifted = new WeakMap();
    function lift(el, up) {
        if (calm()) return;
        lifted.get(el)?.cancel();
        const to = up ? { translate: '0 -1px', filter: 'brightness(1.14)' } : { translate: '0 0', filter: 'brightness(1)' };
        lifted.set(el, el.animate([up ? { translate: '0 0', filter: 'brightness(1)' } : { translate: '0 -1px', filter: 'brightness(1.14)' }, to], { duration: 160, fill: up ? 'forwards' : 'none', easing: 'ease-out' }));
    }
    function enter(panel) {
        if (calm()) return;
        panel.animate([
            { translate: '0 22px', scale: '0.985', filter: 'blur(12px)', opacity: 0 },
            { translate: '0 0', scale: '1', filter: 'blur(0)', opacity: 1 },
        ], { duration: 460, easing: settle });
        // Whatever is inside rises a beat after its frame: heading first, then the rest.
        [...panel.children].slice(0, 12).forEach((child, i) => child.animate([
            { translate: '0 10px', opacity: 0 }, { translate: '0 0', opacity: 1 },
        ], { duration: 380, delay: 90 + i * 32, easing: settle, fill: 'backwards' }));
    }
    // Blazor removes a menu the moment its state changes. A cloned ghost of it, kept where it stood,
    // slides away; the shader's rim keeps tracing it until the ghost is gone.
    function leave(node, box) {
        if (calm() || !box) return;
        const ghost = node.cloneNode(true);
        ghost.removeAttribute('id');
        ghost.querySelectorAll('[id]').forEach(n => n.removeAttribute('id'));
        const wrap = document.createElement('div');
        wrap.setAttribute('aria-hidden', 'true'); wrap.inert = true;
        Object.assign(wrap.style, { position: 'absolute', zIndex: '3', pointerEvents: 'none', left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px` });
        Object.assign(ghost.style, { position: 'static', transform: 'none', width: '100%', height: '100%', maxHeight: 'none', margin: '0', left: 'auto', top: 'auto' });
        wrap.append(ghost);
        root.append(wrap);
        const toLeft = node.classList.contains('pc-intro');
        wrap.animate([
            { translate: '0 0', scale: '1', filter: 'blur(0)', opacity: 1 },
            { translate: toLeft ? '-70px 0' : '0 14px', scale: toLeft ? '0.99' : '0.96', filter: 'blur(10px)', opacity: 0 },
        ], { duration: 340, easing: 'cubic-bezier(0.5, 0, 0.8, 0.4)', fill: 'forwards' }).finished.then(() => wrap.remove(), () => wrap.remove());
        cue.close(Math.max(-0.5, Math.min(0.5, ((box.left + box.width / 2) / Math.max(1, root.clientWidth) * 2 - 1) * 0.5)));
    }

    // -------------------------------------------------------------- wiring
    const controller = new AbortController();
    const on_ = (type, fn, options) => root.addEventListener(type, fn, { ...options, signal: controller.signal });
    const target = e => e.target.closest?.(BUTTON);
    on_('pointerover', e => {
        const el = target(e);
        if (!el || el.disabled || el.contains(e.relatedTarget)) return;
        lift(el, true); cue.hover(el);
    });
    on_('pointerout', e => {
        const el = target(e);
        if (el && !el.contains(e.relatedTarget)) {
            lift(el, false); release(el); el.style.rotate = '';
            el.style.removeProperty('--pc-shine-x'); el.style.removeProperty('--pc-shine-y');
        }
    });
    on_('pointerdown', e => { const el = target(e); if (el && !el.disabled && el.getAttribute('aria-disabled') !== 'true') { dip(el, e); cue.press(el); rumble(0.3, 35); } });
    on_('pointerup', e => { const el = target(e); if (el) release(el); });
    on_('pointercancel', e => { const el = target(e); if (el) release(el); });
    // A control leans a couple of degrees toward the cursor: enough to feel alive, not enough to
    // move its hit box. Mice only; a finger would drag the control under itself.
    const TILT = 3.2;
    on_('pointermove', e => {
        if (e.pointerType !== 'mouse' || calm()) return;
        const el = target(e);
        if (!el || el.disabled) return;
        const r = el.getBoundingClientRect();
        const lean = ((e.clientX - r.left) / Math.max(1, r.width) - 0.5) * TILT;
        el.style.rotate = `${lean.toFixed(2)}deg`;
        // And a highlight sits under the cursor, as light would on something with a surface.
        el.style.setProperty('--pc-shine-x', `${((e.clientX - r.left) / Math.max(1, r.width) * 100).toFixed(1)}%`);
        el.style.setProperty('--pc-shine-y', `${((e.clientY - r.top) / Math.max(1, r.height) * 100).toFixed(1)}%`);
    });
    on_('click', e => {
        const el = target(e);
        if (!el || el.disabled) return;
        // A control that latches should sound like it latched, not like it navigated.
        if (el.matches('[role="switch"], [role="radio"], [aria-checked], input[type="checkbox"]')) cue.toggle(el);
        else cue.confirm(el);
    });
    // Keyboard users get the same press: Enter or Space dips the control from its own centre,
    // so the microinteraction is not mouse-only.
    on_('keydown', e => {
        if (e.repeat || (e.key !== 'Enter' && e.key !== ' ')) return;
        const el = target(e);
        if (!el || el.disabled) return;
        const r = el.getBoundingClientRect();
        dip(el, { clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 });
        cue.press(el); rumble(0.3, 35);
    }, { capture: true });
    on_('keyup', e => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        const el = target(e);
        if (el) release(el);
    });

    let lastPanel = null, lastBox = null;
    // The last good position of the menu: when it is removed it is already out of the document.
    function track() {
        const panel = currentPanel();
        if (panel) {
            const r = panel.getBoundingClientRect(), b = root.getBoundingClientRect();
            lastBox = { left: r.left - b.left, top: r.top - b.top, width: r.width, height: r.height };
        }
        lastPanel = panel;
    }
    const watcher = new MutationObserver(records => {
        for (const record of records) {
            for (const node of record.addedNodes) {
                if (node.nodeType === 1 && node.classList.contains('pc-panel')) {
                    initShader(); wake(); enter(node);
                    cue.open(panOf(node));
                }
            }
            for (const node of record.removedNodes) {
                if (node.nodeType === 1 && node.classList.contains('pc-panel') && node === lastPanel) { leave(node, lastBox); lastPanel = null; wake(); }
            }
        }
        track();
    });
    watcher.observe(root, { childList: true });
    // ---------------------------------------------------------- readouts
    // Blazor owns every node in the heads-up panel and rewrites text in place, so nothing in it is
    // touched: a change is noticed and the element that holds it is animated from outside.
    const ROLLS = '.pc-hud-clock, .pc-hud-num, .pc-time, .pc-health-header > span:last-child, .pc-line-header > span:last-child, .pc-crowd > span, .pc-crowd > b';
    const rolled = new WeakMap();
    let tock = false;
    function roll(el) {
        const now = performance.now();
        // A readout that changes five times a second would never be still: one roll at a time.
        if (calm() || now - (rolled.get(el) ?? 0) < 240) return;
        rolled.set(el, now);
        if (getComputedStyle(el).display === 'inline') el.style.display = 'inline-block';
        el.animate([
            { translate: '0 0.5em', opacity: 0.15, filter: 'blur(2px)' },
            { translate: '0 -0.06em', opacity: 1, filter: 'blur(0)', offset: 0.7 },
            { translate: '0 0', opacity: 1, filter: 'blur(0)' },
        ], { duration: 300, easing: settle });
    }
    function readoutChanged(node) {
        const el = (node.nodeType === 3 ? node.parentElement : node)?.closest?.(ROLLS);
        if (!el) return;
        roll(el);
        if (el.matches('.pc-time')) {
            // The clock is the one readout that is heard: a tick and a tock, barely there.
            const o = live();
            if (o) voice(o, { from: tock ? 1500 : 1900, to: tock ? 1150 : 1500, type: 'triangle', volume: 0.012, seconds: 0.022, pan: 0.35 });
            tock = !tock;
        }
    }
    const readouts = new MutationObserver(records => {
        for (const record of records) {
            if (record.type === 'attributes') {
                // A milestone pip lighting: it springs, and a ring of light leaves it.
                const pip = record.target;
                if (pip.classList?.contains('pc-done') && pip.parentElement?.classList.contains('pc-progress') && !calm()) {
                    pip.animate([{ scale: 1, filter: 'brightness(1)' }, { scale: 2.1, filter: 'brightness(2.4)', offset: 0.35 }, { scale: 1, filter: 'brightness(1)' }],
                        { duration: 620, easing: spring });
                    const o = live();
                    if (o) { voice(o, { from: 784, type: 'triangle', volume: 0.05, seconds: 0.16 }); voice(o, { from: 1175, type: 'triangle', volume: 0.05, seconds: 0.3, at: 0.09 }); }
                    rumble(0.5, 90);
                }
            } else if (record.type === 'characterData') readoutChanged(record.target);
            else for (const node of record.addedNodes) readoutChanged(node);
        }
    });
    // Two panels carry readouts: the always-on strip over the scene (.pc-hud) and the Tab panel.
    let huds = [];
    function watchHud() {
        const found = [...document.querySelectorAll('.pc-hud, .pc-tab-hud')];
        if (found.length === huds.length && found.every((el, i) => el === huds[i])) return;
        readouts.disconnect();
        huds = found;
        for (const el of huds) readouts.observe(el, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['class'] });
    }

    // ---------------------------------------------------------- menus, for the rest of the game
    // Whether any menu covers the scene: the pause panel, the options sheet or the end card. The
    // audio listens (a spectral freeze of the scene while one is up), so it is announced on change.
    let menuOpen = false;
    function announceMenu() {
        const open = Boolean(currentPanel() || document.querySelector('dialog.gps-modal[open], dialog.game-opts-sheet[open], .gps-modal[data-po-dialog="gameover"], .game-opts-sheet, .game-pause-dialog'));
        if (open === menuOpen) return;
        menuOpen = open;
        try { window.dispatchEvent(new CustomEvent('pocapitol:menu', { detail: { open } })); } catch { /* nobody listening */ }
    }

    // ---------------------------------------------------------- hold to confirm
    // A control marked data-hold (Restart) acts only after it is held for a moment: a ring fills
    // round it, and a plain click does nothing, so one stray press cannot throw an attempt away.
    // The click Blazor listens for is swallowed here, on the way down, until the hold completes.
    const HOLD_MS = 650;
    const holding = new WeakMap();
    const holdTarget = e => e.target.closest?.('[data-hold]');
    function holdStart(el) {
        if (!el || el.disabled || holding.has(el)) return;
        const run = el.animate([{ '--pc-hold': '0%' }, { '--pc-hold': '100%' }], { duration: calm() ? 1 : HOLD_MS, easing: 'linear', fill: 'forwards' });
        holding.set(el, run);
        el.setAttribute('data-holding', '');
        run.finished.then(() => {
            if (holding.get(el) !== run) return;
            holdEnd(el);
            el.dataset.holdOk = '1';
            rumble(0.6, 80);
            el.click();
            delete el.dataset.holdOk;
        }, () => {});
    }
    function holdEnd(el) {
        const run = el && holding.get(el);
        if (!run) return;
        holding.delete(el);
        el.removeAttribute('data-holding');
        run.cancel();
    }
    on_('click', e => {
        const el = holdTarget(e);
        if (el && el.dataset.holdOk !== '1') { e.preventDefault(); e.stopImmediatePropagation(); e.stopPropagation(); }
    }, { capture: true });
    on_('pointerdown', e => { if (e.button === 0) holdStart(holdTarget(e)); });
    on_('pointerup', e => holdEnd(holdTarget(e)));
    on_('pointerout', e => { const el = holdTarget(e); if (el && !el.contains(e.relatedTarget)) holdEnd(el); });
    on_('pointercancel', e => holdEnd(holdTarget(e)));
    on_('keydown', e => { if (!e.repeat && (e.key === 'Enter' || e.key === ' ')) holdStart(holdTarget(e)); });
    on_('keyup', e => { if (e.key === 'Enter' || e.key === ' ') holdEnd(holdTarget(e)); });
    // A caption arriving sweeps in from the left and settles; it is spoken radio, so it should land.
    const captions = new MutationObserver(records => {
        if (calm()) return;
        for (const record of records) {
            const box = (record.target.nodeType === 3 ? record.target.parentElement : record.target)?.closest?.('.pc-caption');
            if (!box || box.classList.contains('pc-caption--idle') || !box.textContent.trim()) continue;
            if (performance.now() - (rolled.get(box) ?? 0) < 300) continue;
            rolled.set(box, performance.now());
            box.animate([
                { translate: '-26px 0', opacity: 0, filter: 'blur(6px)' },
                { translate: '3px 0', opacity: 1, filter: 'blur(0)', offset: 0.6 },
                { translate: '0 0', opacity: 1, filter: 'blur(0)' },
            ], { duration: 420, easing: settle });
        }
    });
    captions.observe(root, { subtree: true, childList: true, characterData: true });

    const hudRailEl = root.querySelector?.('.pc-hud, .pc-bar, [data-hud-rail]');
    const hudAutoRecede = hudRailEl ? new HudAutoRecedeController(hudRailEl, 2500) : null;
    if (hudRailEl) hudRailEl.classList?.add('po-hud-rail');

    // Positions are sampled while a menu is up, so a panel that resizes is still ghosted where it was.
    const sampler = setInterval(() => {
        track(); watchHud(); announceMenu();
        hudAutoRecede?.tick(performance.now());
    }, 120);
    watchHud();
    track();
    if (currentPanel()) { initShader(); wake(); }

    return {
        /** A shockwave through the fluid from a screen position, for events outside the menus. */
        ripple,
        wipe, rumble,
        updateCounter: updateTelemetryCounter,
        wakeHud: () => hudAutoRecede?.noteActivity(performance.now()),
        dispose() {
            if (menuOpen) { menuOpen = false; try { window.dispatchEvent(new CustomEvent('pocapitol:menu', { detail: { open: false } })); } catch { /* gone */ } }
            controller.abort(); watcher.disconnect(); readouts.disconnect(); captions.disconnect(); clearInterval(sampler);
            if (running) cancelAnimationFrame(running);
            canvas?.remove();
            fluid?.dispose(); fluid = null;
            quad?.dispose();
            gl?.getExtension('WEBGL_lose_context')?.loseContext();
            gl = quad = null;
        },
    };
}
