// pofighter/post.js — the fight's finishing pass: bloom, a colour grade, film grain, and a short
// chromatic split on a heavy blow.
//
// The fight draws on a 2D canvas. On the 'high' quality tier (data-gfx) a WebGL2 canvas laid over
// it takes that frame as a texture and draws it again through one fragment shader
// (platform/2d/shaderQuad.js). Bright pixels (sparks, flashes, the windows) bleed light around
// them; shadows lean cool and highlights warm; a faint grain keeps the gradients from banding.
// Anywhere else (medium/low tier, no WebGL2, a lost context) the overlay is hidden and the 2D
// canvas shows as it always did, so the pass is never load-bearing.
//
// Reduced motion keeps the grade and drops the chromatic split and the grain's flicker;
// reduced flashing (data-reduce-flashing) halves the bloom.

import { createShaderQuad } from '../platform/2d/shaderQuad.js';
import { liveTier, motionReduced } from '../platform/prefs.js';

const FRAG = `#version 300 es
precision mediump float;
in vec2 vUv;
out vec4 outColor;
uniform sampler2D uTex;
uniform vec2 uTexel;
uniform float uTime, uBloom, uSplit, uGrain;

vec3 bright(vec2 uv) {
    vec3 c = texture(uTex, uv).rgb;
    float l = max(c.r, max(c.g, c.b));
    return c * smoothstep(0.6, 1.0, l);
}

vec3 aces(vec3 x) {
    return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}

void main() {
    vec2 d = vUv - 0.5;
    float dist = length(d);
    vec2 uv = vUv;
    vec3 c;
    if (uSplit > 0.0) {
        // Subtle hit-impact shock-ripple + radial chromatic split.
        float wave = sin(dist * 34.0 - uTime * 24.0) * exp(-dist * 4.5) * uSplit * 0.008;
        uv = clamp(vUv + normalize(d + vec2(0.0001)) * wave, 0.001, 0.999);
        vec2 off = d * uSplit * 0.014;
        c = vec3(texture(uTex, clamp(uv + off, 0.001, 0.999)).r,
                 texture(uTex, uv).g,
                 texture(uTex, clamp(uv - off, 0.001, 0.999)).b);
    } else {
        c = texture(uTex, uv).rgb;
    }
    // Dual-layer soft radial bloom halo.
    vec3 b = vec3(0.0);
    for (int i = 0; i < 12; i++) {
        float a = float(i) * 0.5236;
        vec2 dir = vec2(cos(a), sin(a)) * uTexel;
        b += bright(uv + dir * 6.0) * 0.6;
        b += bright(uv + dir * 14.0) * 0.4;
    }
    c += b / 12.0 * uBloom;
    // Anamorphic horizontal neon streak flare (7 weighted symmetric taps).
    vec3 streak = vec3(0.0);
    float wSum = 0.0;
    for (int s = 1; s <= 7; s++) {
        float fs = float(s);
        float w = exp(-fs * 0.36);
        vec2 sx = vec2(uTexel.x * fs * 7.5, 0.0);
        streak += (bright(clamp(uv + sx, 0.001, 0.999)) + bright(clamp(uv - sx, 0.001, 0.999))) * w;
        wSum += 2.0 * w;
    }
    c += (streak / wSum) * vec3(0.65, 0.85, 1.15) * (uBloom * 0.42);
    // Curated split-tone arcade grade + ACES filmic tone curve + subtle edge vignette.
    float l = dot(c, vec3(0.299, 0.587, 0.114));
    c = mix(c * vec3(0.93, 0.97, 1.07), c * vec3(1.06, 1.01, 0.93), smoothstep(0.18, 0.82, l));
    c = aces(c * 1.12);
    c *= 1.0 - dot(d, d) * 0.42;
    float n = fract(sin(dot(vUv * vec2(1733.0, 911.0) + uTime, vec2(12.9898, 78.233))) * 43758.5453);
    c += (n - 0.5) * uGrain;
    outColor = vec4(clamp(c, 0.0, 1.0), 1.0);
}`;

/**
 * Lays the pass over `source` (the fight's 2D canvas). Returns { present(now), kick(amount),
 * dispose() }: present() after each 2D frame, kick() on a heavy blow (0..1).
 */
export function createPostPass(source) {
    const overlay = document.createElement('canvas');
    overlay.className = source.className;
    overlay.setAttribute('aria-hidden', 'true');
    overlay.style.pointerEvents = 'none';
    overlay.hidden = true;
    source.after(overlay);
    let quad = null, tex = null, split = 0, failed = false;

    function init() {
        quad = createShaderQuad(overlay, { frag: FRAG, contextOptions: { alpha: false, powerPreference: 'high-performance' },
            onLost: () => { overlay.hidden = true; }, onRestored: () => { tex = null; } });
        if (!quad) { failed = true; return false; }
        return true;
    }

    function texture(gl) {
        if (tex) return tex;
        tex = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        return tex;
    }

    return {
        /** Draws the post-processed frame, or hides the overlay when the pass is off. */
        present(now) {
            const on = liveTier() === 'high' && !failed && source.width > 0 && (quad || init());
            if (!on || quad.lost) { overlay.hidden = true; return; }
            const gl = quad.gl;
            if (overlay.width !== source.width || overlay.height !== source.height) {
                overlay.width = source.width;
                overlay.height = source.height;
            }
            gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
            quad.texture(0, 'uTex', texture(gl));
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
            const calm = motionReduced();
            const soft = document.documentElement.hasAttribute('data-reduce-flashing');
            quad.set('uTexel', 1 / source.width, 1 / source.height);
            quad.set('uTime', calm ? 0 : (now % 100));
            quad.set('uBloom', soft ? 0.55 : 1.1);
            quad.set('uSplit', calm ? 0 : split);
            quad.set('uGrain', 0.035);
            quad.draw(overlay.width, overlay.height);
            split *= 0.85;
            if (split < 0.02) split = 0;
            overlay.hidden = false;
        },
        /** A heavy blow: a brief colour split (0..1). */
        kick(amount) { split = Math.max(split, Math.min(1, amount)); },
        dispose() {
            if (tex && quad && !quad.lost) quad.gl.deleteTexture(tex);
            quad?.dispose();
            overlay.remove();
        },
    };
}
