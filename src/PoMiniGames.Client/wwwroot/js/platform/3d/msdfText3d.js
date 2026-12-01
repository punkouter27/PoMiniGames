// Real-Time Rendering #4: Resolution-independent SDF/MSDF 3D text engine
// (troika-three-text compatible layout & glyph atlas pipeline, zero external CDN dependency).
// Ideal for PoCapitol protest signs, PoCabinet braking boards, PoBrawl KO callouts,
// and PoMarbleRace flyover set-piece tags.

export const MSDF_TEXT_FRAGMENT_GLSL = /* glsl */ `
precision highp float;
uniform sampler2D uAtlas;
uniform vec3 uColor;
uniform vec3 uOutlineColor;
uniform float uOutlineWidth;
uniform float uOpacity;
varying vec2 vUv;

float median(float r, float g, float b) {
    return max(min(r, g), min(max(r, g), b));
}

void main() {
    vec3 msdf = texture2D(uAtlas, vUv).rgb;
    float sd = median(msdf.r, msdf.g, msdf.b) - 0.5;
    float pxDist = sd / max(fwidth(sd), 0.001);
    float fillAlpha = clamp(pxDist + 0.5, 0.0, 1.0);
    float outlineAlpha = clamp(pxDist + 0.5 + uOutlineWidth, 0.0, 1.0);
    vec3 col = mix(uOutlineColor, uColor, fillAlpha);
    float alpha = outlineAlpha * uOpacity;
    if (alpha < 0.01) discard;
    gl_FragColor = vec4(col, alpha);
}
`;

const DEFAULT_CHARSET = ' !"#%&\'()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_`abcdefghijklmnopqrstuvwxyz{|}~';

/**
 * Builds a deterministic glyph-metrics atlas map and computes word-wrapped 3D quad geometry
 * (positions, UVs, indices) for crisp SDF/MSDF 3D text rendering.
 */
export class MsdfText3D {
    constructor(options = {}) {
        this.text = options.text ?? '';
        this.fontSize = options.fontSize ?? 0.5;
        this.maxWidth = options.maxWidth ?? Infinity;
        this.lineHeight = options.lineHeight ?? 1.2;
        this.letterSpacing = options.letterSpacing ?? 0.02;
        this.anchorX = options.anchorX ?? 'center'; // 'left' | 'center' | 'right'
        this.anchorY = options.anchorY ?? 'middle'; // 'top' | 'middle' | 'bottom'
        this.color = options.color ?? '#ffffff';
        this.outlineColor = options.outlineColor ?? '#000000';
        this.outlineWidth = options.outlineWidth ?? 0.15;
        this.charset = options.charset ?? DEFAULT_CHARSET;
        this.glyphs = this.#buildGlyphMap(this.charset);
    }

    #buildGlyphMap(charset) {
        const cols = 16;
        const rows = Math.ceil(charset.length / cols);
        const map = new Map();
        for (let i = 0; i < charset.length; i++) {
            const ch = charset[i];
            const col = i % cols;
            const row = Math.floor(i / cols);
            const isNarrow = 'iIl1|!.,:;\''.includes(ch);
            const isWide = 'MWmw@#%&'.includes(ch);
            const advance = isNarrow ? 0.36 : isWide ? 0.78 : ch === ' ' ? 0.34 : 0.58;
            map.set(ch, {
                ch,
                u0: col / cols,
                v0: row / rows,
                u1: (col + 1) / cols,
                v1: (row + 1) / rows,
                advance,
            });
        }
        return map;
    }

    setText(nextText) {
        this.text = String(nextText ?? '');
        return this.buildGeometryData();
    }

    /**
     * Performs word wrapping and emits indexed quad buffers ready for Three.js BufferGeometry.
     */
    buildGeometryData() {
        const lines = this.#wrapLines(this.text);
        const lineH = this.fontSize * this.lineHeight;
        const totalH = lines.length * lineH;

        let glyphCount = 0;
        for (const line of lines) {
            for (const ch of line.text) {
                if (ch !== ' ') glyphCount++;
            }
        }

        const positions = new Float32Array(glyphCount * 4 * 3);
        const uvs = new Float32Array(glyphCount * 4 * 2);
        const indices = new Uint32Array(glyphCount * 6);

        const yOffset = this.anchorY === 'top'
            ? 0
            : this.anchorY === 'bottom'
                ? totalH
                : totalH * 0.5;

        let gIdx = 0;
        let maxLineW = 0;

        for (let l = 0; l < lines.length; l++) {
            const line = lines[l];
            if (line.width > maxLineW) maxLineW = line.width;
            let cursorX = this.anchorX === 'left'
                ? 0
                : this.anchorX === 'right'
                    ? -line.width
                    : -line.width * 0.5;
            const yTop = yOffset - l * lineH;
            const yBot = yTop - this.fontSize;

            for (const ch of line.text) {
                const metric = this.glyphs.get(ch) ?? this.glyphs.get('?');
                const w = metric.advance * this.fontSize;
                if (ch !== ' ') {
                    const vBase = gIdx * 4;
                    const pBase = vBase * 3;
                    const uBase = vBase * 2;
                    const iBase = gIdx * 6;

                    positions[pBase + 0] = cursorX;     positions[pBase + 1] = yBot; positions[pBase + 2] = 0;
                    positions[pBase + 3] = cursorX + w; positions[pBase + 4] = yBot; positions[pBase + 5] = 0;
                    positions[pBase + 6] = cursorX + w; positions[pBase + 7] = yTop; positions[pBase + 8] = 0;
                    positions[pBase + 9] = cursorX;     positions[pBase + 10] = yTop; positions[pBase + 11] = 0;

                    uvs[uBase + 0] = metric.u0; uvs[uBase + 1] = metric.v1;
                    uvs[uBase + 2] = metric.u1; uvs[uBase + 3] = metric.v1;
                    uvs[uBase + 4] = metric.u1; uvs[uBase + 5] = metric.v0;
                    uvs[uBase + 6] = metric.u0; uvs[uBase + 7] = metric.v0;

                    indices[iBase + 0] = vBase + 0;
                    indices[iBase + 1] = vBase + 1;
                    indices[iBase + 2] = vBase + 2;
                    indices[iBase + 3] = vBase + 0;
                    indices[iBase + 4] = vBase + 2;
                    indices[iBase + 5] = vBase + 3;
                    gIdx++;
                }
                cursorX += w + this.letterSpacing * this.fontSize;
            }
        }

        return {
            positions,
            uvs,
            indices,
            glyphCount,
            lineCount: lines.length,
            bounds: { width: maxLineW, height: totalH },
            fragmentShader: MSDF_TEXT_FRAGMENT_GLSL,
        };
    }

    #measureText(str) {
        let w = 0;
        for (let i = 0; i < str.length; i++) {
            const metric = this.glyphs.get(str[i]) ?? this.glyphs.get('?');
            w += metric.advance * this.fontSize;
            if (i < str.length - 1) w += this.letterSpacing * this.fontSize;
        }
        return w;
    }

    #wrapLines(rawText) {
        const paragraphs = rawText.split('\n');
        const out = [];
        for (const para of paragraphs) {
            const words = para.split(' ');
            let current = '';
            for (const word of words) {
                const candidate = current ? `${current} ${word}` : word;
                if (current && this.#measureText(candidate) > this.maxWidth) {
                    out.push({ text: current, width: this.#measureText(current) });
                    current = word;
                } else {
                    current = candidate;
                }
            }
            out.push({ text: current, width: this.#measureText(current) });
        }
        return out;
    }
}
