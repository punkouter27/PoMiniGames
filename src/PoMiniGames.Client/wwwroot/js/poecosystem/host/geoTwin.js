// geoTwin.js — #18 Real-world geospatial digital-twin region importer.
// Combines /api/geo/terrain (Open-Elevation / Azure Maps when configured),
// Open-Meteo climate metadata, and deterministic offline synthetic DEM fallback.
// Cached in localStorage; zero credentials leaked.
import { fetchGeoHeightmap } from '../geoTerrain.js';

export const GEO_PRESETS = Object.freeze([
  Object.freeze({
    id: 'yellowstone',
    name: 'Yellowstone Caldera',
    lat: 44.428,
    lon: -110.5885,
    aridity: 0.25,
    speciesRatios: [0.35, 0.35, 0.15, 0.15],
    landmarks: ['Grand Basin', 'Obsidian Ridge', 'Firehole River'],
  }),
  Object.freeze({
    id: 'galapagos',
    name: 'Galapagos Archipelago',
    lat: -0.9538,
    lon: -90.9656,
    aridity: 0.55,
    speciesRatios: [0.45, 0.25, 0.1, 0.2],
    landmarks: ['Sierra Negra Rim', 'Lava Flats', 'Turtle Cove'],
  }),
  Object.freeze({
    id: 'jeju',
    name: 'Jeju Volcanic Isle',
    lat: 33.3617,
    lon: 126.5292,
    aridity: 0.2,
    speciesRatios: [0.38, 0.3, 0.12, 0.2],
    landmarks: ['Hallasan Summit', 'Cedar Belt', 'Basalt Coast'],
  }),
  Object.freeze({
    id: 'serengeti',
    name: 'Serengeti Plains',
    lat: -2.3333,
    lon: 34.8333,
    aridity: 0.68,
    speciesRatios: [0.32, 0.42, 0.16, 0.1],
    landmarks: ['Kopje Outcrop', 'Acacia Meadow', 'Seasonal Ford'],
  }),
  Object.freeze({
    id: 'iceland',
    name: 'Icelandic Highlands',
    lat: 64.9631,
    lon: -19.0208,
    aridity: 0.72,
    speciesRatios: [0.4, 0.28, 0.17, 0.15],
    landmarks: ['Ash Plateau', 'Glacial Meltwater', 'Rift Valley'],
  }),
]);

const CACHE_KEY = 'poeco:geotwin:v1';
const CACHE_MS = 24 * 3600 * 1000;

/** Deterministic offline DEM synthesis when network/API is unavailable. */
export function synthesizeGeoDem(lat, lon, targetSize = 32) {
  const heights = new Float32Array(targetSize * targetSize);
  const pA = Math.sin(lat * 0.13) * 2.1 + 1.2;
  const pB = Math.cos(lon * 0.09) * 2.4 - 0.7;
  let minH = Infinity;
  let maxH = -Infinity;
  for (let z = 0; z < targetSize; z++) {
    const nz = (z / Math.max(1, targetSize - 1)) * 2 - 1;
    for (let x = 0; x < targetSize; x++) {
      const nx = (x / Math.max(1, targetSize - 1)) * 2 - 1;
      const radial = Math.max(0, 1 - Math.hypot(nx, nz));
      const ridge = 0.5 + 0.5 * Math.sin(nx * 3.8 + pA) * Math.cos(nz * 3.4 + pB);
      const detail = 0.5 + 0.5 * Math.sin((nx + nz) * 7.5 + pA * 0.5);
      const h = radial * (0.55 * ridge + 0.25 * detail + 0.2);
      heights[z * targetSize + x] = h;
      if (h < minH) minH = h;
      if (h > maxH) maxH = h;
    }
  }
  const span = Math.max(1e-4, maxH - minH);
  for (let i = 0; i < heights.length; i++) heights[i] = (heights[i] - minH) / span;
  return { size: targetSize, source: 'synthetic-dem', heights };
}

/**
 * Fetch a real-world digital-twin terrain profile with cache & clean offline fallback.
 */
export async function fetchGeoTwinProfile({ presetId = 'yellowstone', lat = null, lon = null, targetSize = 32, storage = globalThis.localStorage, fetchImpl = globalThis.fetch } = {}) {
  const preset = GEO_PRESETS.find((p) => p.id === presetId) ?? GEO_PRESETS[0];
  const useLat = Number.isFinite(Number(lat)) && lat !== null ? Number(lat) : preset.lat;
  const useLon = Number.isFinite(Number(lon)) && lon !== null ? Number(lon) : preset.lon;
  const key = `${preset.id}:${useLat.toFixed(2)},${useLon.toFixed(2)}`;

  try {
    const raw = storage?.getItem?.(CACHE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      const hit = parsed?.[key];
      if (hit && Date.now() - hit.at < CACHE_MS && Array.isArray(hit.heights)) {
        return { ...hit.profile, heights: Float32Array.from(hit.heights) };
      }
    }
  } catch { /* ignore cache corruption */ }

  let dem = null;
  if (typeof fetchImpl === 'function') {
    try {
      dem = await fetchGeoHeightmap(useLat, useLon, targetSize);
    } catch { /* fall through to synthetic DEM */ }
  }
  if (!dem) dem = synthesizeGeoDem(useLat, useLon, targetSize);

  const profile = {
    id: preset.id,
    name: preset.id === presetId && lat === null ? preset.name : `Coords (${useLat.toFixed(2)}, ${useLon.toFixed(2)})`,
    lat: useLat,
    lon: useLon,
    size: dem.size,
    source: dem.source,
    aridity: preset.aridity,
    speciesRatios: preset.speciesRatios,
    landmarks: preset.landmarks,
    heights: dem.heights,
  };

  try {
    const existing = JSON.parse(storage?.getItem?.(CACHE_KEY) ?? '{}');
    existing[key] = { at: Date.now(), profile: { ...profile, heights: undefined }, heights: Array.from(dem.heights) };
    storage?.setItem?.(CACHE_KEY, JSON.stringify(existing));
  } catch { /* quota or node env */ }

  return profile;
}
