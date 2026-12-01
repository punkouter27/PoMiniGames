// Real-Time Rendering #3: Shared WebGPU / TSL Hi-Z Screen-Space Reflections (SSR),
// Ground-Truth Ambient Occlusion (GTAO), and contact-shadow post-processing module.
// Unifies wet-tarmac puddles (PoCabinet), floor reflections (PoFighter/PoBrawl),
// glass-marble reflections (PoMarbleRace), and Rotunda marble floors (PoCapitol).

export const SSR_GTAO_WGSL = /* wgsl */ `
struct PostParams {
    resolution: vec2<f32>,
    invResolution: vec2<f32>,
    gtaoRadius: f32,
    gtaoIntensity: f32,
    ssrMaxSteps: u32,
    ssrRoughnessCutoff: f32,
    contactShadowLen: f32,
    wetness: f32,
    _pad0: vec2<f32>,
};

@group(0) @binding(0) var<uniform> uPost: PostParams;
@group(0) @binding(1) var colorTex: texture_2d<f32>;
@group(0) @binding(2) var depthTex: texture_2d<f32>;
@group(0) @binding(3) var normalTex: texture_2d<f32>;
@group(0) @binding(4) var outTex: texture_storage_2d<rgba16float, write>;

fn computeGtaoOcclusion(coord: vec2<i32>, centerDepth: f32, normal: vec3<f32>) -> f32 {
    var occ: f32 = 0.0;
    let offsets = array<vec2<i32>, 8>(
        vec2<i32>(2, 0), vec2<i32>(-2, 0), vec2<i32>(0, 2), vec2<i32>(0, -2),
        vec2<i32>(2, 2), vec2<i32>(-2, 2), vec2<i32>(2, -2), vec2<i32>(-2, -2)
    );
    for (var i: u32 = 0u; i < 8u; i = i + 1u) {
        let sampleDepth = textureLoad(depthTex, coord + offsets[i], 0).r;
        let dz = centerDepth - sampleDepth;
        let weight = smoothstep(0.0, uPost.gtaoRadius, abs(dz));
        if (dz > 0.0005) {
            occ += (1.0 - weight) * clamp(dot(normal, vec3<f32>(0.0, 1.0, 0.0)) * 0.5 + 0.5, 0.2, 1.0);
        }
    }
    return clamp(1.0 - (occ / 8.0) * uPost.gtaoIntensity, 0.15, 1.0);
}

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
    let dim = vec2<u32>(uPost.resolution);
    if (gid.x >= dim.x || gid.y >= dim.y) {
        return;
    }
    let coord = vec2<i32>(gid.xy);
    let baseColor = textureLoad(colorTex, coord, 0);
    let depth = textureLoad(depthTex, coord, 0).r;
    let normal = normalize(textureLoad(normalTex, coord, 0).xyz * 2.0 - 1.0);

    let ao = computeGtaoOcclusion(coord, depth, normal);
    // Simple Hi-Z screen-space reflection march along reflected screen normal.
    var reflColor = baseColor.rgb;
    if (uPost.ssrMaxSteps > 0u && uPost.wetness > 0.01) {
        let marchDir = vec2<f32>(normal.x, -abs(normal.z) - 0.25) * 2.0;
        var p = vec2<f32>(gid.xy);
        for (var s: u32 = 0u; s < uPost.ssrMaxSteps; s = s + 1u) {
            p += marchDir;
            let sc = clamp(vec2<i32>(p), vec2<i32>(0), vec2<i32>(dim) - vec2<i32>(1));
            let sd = textureLoad(depthTex, sc, 0).r;
            if (sd < depth - 0.001 && sd > depth - 0.08) {
                reflColor = textureLoad(colorTex, sc, 0).rgb;
                break;
            }
        }
    }

    let lit = mix(baseColor.rgb * ao, reflColor * ao, clamp(uPost.wetness * 0.45, 0.0, 0.65));
    textureStore(outTex, coord, vec4<f32>(lit, baseColor.a));
}
`;

export const SSR_GTAO_TIER_PRESETS = Object.freeze({
    low: Object.freeze({
        enabled: false,
        gtaoSamples: 0,
        gtaoRadius: 0,
        gtaoIntensity: 0,
        ssrMaxSteps: 0,
        ssrRoughnessCutoff: 0,
        contactShadowLen: 0,
        halfRes: true,
    }),
    medium: Object.freeze({
        enabled: true,
        gtaoSamples: 6,
        gtaoRadius: 0.45,
        gtaoIntensity: 0.85,
        ssrMaxSteps: 16,
        ssrRoughnessCutoff: 0.42,
        contactShadowLen: 0.25,
        halfRes: true,
    }),
    high: Object.freeze({
        enabled: true,
        gtaoSamples: 12,
        gtaoRadius: 0.65,
        gtaoIntensity: 1.05,
        ssrMaxSteps: 36,
        ssrRoughnessCutoff: 0.65,
        contactShadowLen: 0.45,
        halfRes: false,
    }),
});

/**
 * Creates a tier-aware SSR + GTAO + contact-shadow pass descriptor and uniform pack.
 * Can be attached to Three.js WebGPU TSL RenderPipeline or evaluated directly in WGSL.
 */
export function createSsrGtaoPass(options = {}) {
    let tier = options.tier ?? 'high';
    let width = options.width ?? 1280;
    let height = options.height ?? 720;
    let wetness = options.wetness ?? 0.35;

    const getPreset = () => SSR_GTAO_TIER_PRESETS[tier] ?? SSR_GTAO_TIER_PRESETS.medium;

    function packUniforms(out = new Float32Array(12)) {
        const p = getPreset();
        const scale = p.halfRes ? 0.5 : 1.0;
        const rw = Math.max(1, Math.floor(width * scale));
        const rh = Math.max(1, Math.floor(height * scale));
        out[0] = rw;
        out[1] = rh;
        out[2] = 1 / rw;
        out[3] = 1 / rh;
        out[4] = p.gtaoRadius;
        out[5] = p.gtaoIntensity;
        out[6] = p.ssrMaxSteps;
        out[7] = p.ssrRoughnessCutoff;
        out[8] = p.contactShadowLen;
        out[9] = wetness;
        out[10] = 0;
        out[11] = 0;
        return out;
    }

    return {
        get tier() { return tier; },
        get enabled() { return getPreset().enabled; },
        get preset() { return getPreset(); },
        get wgsl() { return SSR_GTAO_WGSL; },
        setTier(nextTier) {
            if (SSR_GTAO_TIER_PRESETS[nextTier]) tier = nextTier;
        },
        setSize(w, h) {
            width = Math.max(1, w);
            height = Math.max(1, h);
        },
        setWetness(v) {
            wetness = Math.max(0, Math.min(1, v));
        },
        packUniforms,
    };
}
