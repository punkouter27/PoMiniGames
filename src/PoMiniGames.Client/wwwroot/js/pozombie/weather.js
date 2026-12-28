// Data-driven PCG Weather & Time-of-Day presets for PoZombie (zero DOM / PlayCanvas deps).
// Modulates lighting, envAtlas stops, mist, god rays, rain/wet-lens intensity, porch lamp,
// and tactical flashlight auto-activation without re-baking yard.sog.

export const WEATHER_ORDER = Object.freeze(['autumn', 'dusk', 'rain', 'bloodmoon']);

export const WEATHER_PRESETS = Object.freeze({
    autumn: Object.freeze({
        id: 'autumn',
        label: 'Crisp Autumn',
        envStops: Object.freeze({
            zenith: '#6a96c4',
            horizon: '#9eb5c8',
            treeline: '#6f6659',
            base: '#473c30',
            bounce: '#2c241c',
            sunCore: 'rgba(255, 240, 206, 0.95)',
            sunHalo: 'rgba(255, 214, 158, 0.38)',
        }),
        ambient: Object.freeze([0.16, 0.16, 0.18]),
        sunColor: Object.freeze([1.0, 0.90, 0.76]),
        sunIntensity: 1.75,
        skyFillColor: Object.freeze([0.60, 0.76, 0.96]),
        skyFillIntensity: 0.45,
        groundColor: Object.freeze([0.50, 0.39, 0.27]),
        groundIntensity: 0.35,
        rimColor: Object.freeze([0.96, 0.80, 0.56]),
        rimIntensity: 0.55,
        clearColor: Object.freeze([0.35, 0.54, 0.74]),
        skyboxIntensity: 0.85,
        mistOpacity: 0.18,
        mistColor: Object.freeze([0.82, 0.78, 0.72]),
        godRayOpacity: 0.14,
        godRayColor: Object.freeze([1.0, 0.88, 0.64]),
        rainIntensity: 0.0,
        wetness: 0.0,
        windSpeed: 1.0,
        flashlightAuto: false,
        porchLampIntensity: 0.55,
    }),
    dusk: Object.freeze({
        id: 'dusk',
        label: 'Foggy Dusk',
        envStops: Object.freeze({
            zenith: '#2a3552',
            horizon: '#5b5668',
            treeline: '#3d3940',
            base: '#252126',
            bounce: '#1a1618',
            sunCore: 'rgba(255, 168, 108, 0.75)',
            sunHalo: 'rgba(220, 128, 92, 0.28)',
        }),
        ambient: Object.freeze([0.10, 0.10, 0.15]),
        sunColor: Object.freeze([0.95, 0.62, 0.44]),
        sunIntensity: 0.95,
        skyFillColor: Object.freeze([0.36, 0.44, 0.68]),
        skyFillIntensity: 0.38,
        groundColor: Object.freeze([0.28, 0.22, 0.20]),
        groundIntensity: 0.22,
        rimColor: Object.freeze([0.62, 0.70, 0.95]),
        rimIntensity: 0.62,
        clearColor: Object.freeze([0.18, 0.21, 0.31]),
        skyboxIntensity: 0.52,
        mistOpacity: 0.36,
        mistColor: Object.freeze([0.56, 0.58, 0.68]),
        godRayOpacity: 0.07,
        godRayColor: Object.freeze([0.95, 0.68, 0.48]),
        rainIntensity: 0.0,
        wetness: 0.15,
        windSpeed: 1.45,
        flashlightAuto: true,
        porchLampIntensity: 2.35,
    }),
    rain: Object.freeze({
        id: 'rain',
        label: 'Cold Rain',
        envStops: Object.freeze({
            zenith: '#3c4854',
            horizon: '#64707c',
            treeline: '#3d4145',
            base: '#26282a',
            bounce: '#1c1f21',
            sunCore: 'rgba(210, 224, 238, 0.48)',
            sunHalo: 'rgba(160, 180, 198, 0.20)',
        }),
        ambient: Object.freeze([0.12, 0.14, 0.17]),
        sunColor: Object.freeze([0.74, 0.82, 0.92]),
        sunIntensity: 1.05,
        skyFillColor: Object.freeze([0.52, 0.64, 0.76]),
        skyFillIntensity: 0.55,
        groundColor: Object.freeze([0.24, 0.26, 0.28]),
        groundIntensity: 0.26,
        rimColor: Object.freeze([0.72, 0.84, 0.98]),
        rimIntensity: 0.58,
        clearColor: Object.freeze([0.24, 0.29, 0.35]),
        skyboxIntensity: 0.64,
        mistOpacity: 0.30,
        mistColor: Object.freeze([0.62, 0.68, 0.74]),
        godRayOpacity: 0.03,
        godRayColor: Object.freeze([0.78, 0.86, 0.96]),
        rainIntensity: 1.0,
        wetness: 0.88,
        windSpeed: 2.35,
        flashlightAuto: false,
        porchLampIntensity: 1.85,
    }),
    bloodmoon: Object.freeze({
        id: 'bloodmoon',
        label: 'Blood Moon',
        envStops: Object.freeze({
            zenith: '#210b12',
            horizon: '#591c22',
            treeline: '#33171b',
            base: '#1e1012',
            bounce: '#140b0c',
            sunCore: 'rgba(255, 72, 60, 0.92)',
            sunHalo: 'rgba(180, 28, 36, 0.36)',
        }),
        ambient: Object.freeze([0.12, 0.06, 0.07]),
        sunColor: Object.freeze([1.0, 0.34, 0.30]),
        sunIntensity: 1.25,
        skyFillColor: Object.freeze([0.52, 0.20, 0.26]),
        skyFillIntensity: 0.34,
        groundColor: Object.freeze([0.26, 0.12, 0.12]),
        groundIntensity: 0.20,
        rimColor: Object.freeze([1.0, 0.42, 0.34]),
        rimIntensity: 0.75,
        clearColor: Object.freeze([0.16, 0.06, 0.08]),
        skyboxIntensity: 0.46,
        mistOpacity: 0.34,
        mistColor: Object.freeze([0.64, 0.26, 0.28]),
        godRayOpacity: 0.12,
        godRayColor: Object.freeze([0.96, 0.30, 0.26]),
        rainIntensity: 0.0,
        wetness: 0.25,
        windSpeed: 1.9,
        flashlightAuto: true,
        porchLampIntensity: 2.65,
    }),
});

function lerp(a, b, t) {
    return a + (b - a) * t;
}

function lerpRgb(a, b, t) {
    return [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
}

export function nextWeatherPreset(currentId) {
    const idx = WEATHER_ORDER.indexOf(currentId);
    return WEATHER_ORDER[(idx + 1) % WEATHER_ORDER.length];
}

/**
 * Computes effective atmosphere state for rendering, VFX, and audio.
 * In 'autumn', wave 3+ smoothly shifts toward late dusk (brightening the flickering porch lamp
 * and thickening ground mist as tension builds).
 */
export function computeAtmosphereState(presetId = 'autumn', wave = 1, elapsed = 0) {
    const base = WEATHER_PRESETS[presetId] ?? WEATHER_PRESETS.autumn;
    const duskT = base.id === 'autumn'
        ? Math.max(0, Math.min(0.62, ((wave - 2) * 0.22) + Math.max(0, elapsed - 34) * 0.008))
        : 0;
    const target = duskT > 0 ? WEATHER_PRESETS.dusk : base;

    return {
        presetKey: base.id,
        label: base.label,
        envStops: base.envStops,
        duskShift: duskT,
        ambient: lerpRgb(base.ambient, target.ambient, duskT),
        sunColor: lerpRgb(base.sunColor, target.sunColor, duskT),
        sunIntensity: lerp(base.sunIntensity, target.sunIntensity, duskT),
        skyFillColor: lerpRgb(base.skyFillColor, target.skyFillColor, duskT),
        skyFillIntensity: lerp(base.skyFillIntensity, target.skyFillIntensity, duskT),
        groundColor: lerpRgb(base.groundColor, target.groundColor, duskT),
        groundIntensity: lerp(base.groundIntensity, target.groundIntensity, duskT),
        rimColor: lerpRgb(base.rimColor, target.rimColor, duskT),
        rimIntensity: lerp(base.rimIntensity, target.rimIntensity, duskT),
        clearColor: lerpRgb(base.clearColor, target.clearColor, duskT),
        skyboxIntensity: lerp(base.skyboxIntensity, target.skyboxIntensity, duskT),
        mistOpacity: lerp(base.mistOpacity, target.mistOpacity, duskT),
        mistColor: lerpRgb(base.mistColor, target.mistColor, duskT),
        godRayOpacity: lerp(base.godRayOpacity, target.godRayOpacity, duskT),
        godRayColor: lerpRgb(base.godRayColor, target.godRayColor, duskT),
        rainIntensity: base.rainIntensity,
        wetness: base.wetness,
        windSpeed: base.windSpeed,
        flashlightAuto: base.flashlightAuto || duskT >= 0.32,
        porchLampIntensity: lerp(base.porchLampIntensity, target.porchLampIntensity, duskT),
    };
}
