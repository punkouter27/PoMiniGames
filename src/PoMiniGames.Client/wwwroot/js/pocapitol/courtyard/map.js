// pocapitol/courtyard/map.js — the second PoCapitol map: a scanned courtyard (a 3D Gaussian
// splat plus its mesh, both in game space) with the player at the building entrance and the police
// coming in waves from the far lawn. This file turns the scan's walkable grid into the shapes the
// shared engine already understands (areas, milestones, "lines", an aid post) and world.js's
// useMap() swaps them in; courtyard/sim.js plays the waves.
import { createNav } from './nav.js';

export const NAV_URL = 'models/pocapitol/courtyard/courtyard-nav.json';
export const WAVE_COUNT = 5;
/** Officers per wave. The five add up to MAX_POLICE (64) on standard, which is what the figure pools are sized for. */
export const WAVE_SIZES = { story: [6, 8, 8, 10, 10], standard: [6, 8, 8, 10, 10] };
/** The crowd that starts the attempt round the entrance: the raider's side of the field. */
export const CROWD = 192;

const centre = (b, axis) => (b[axis] + b[axis + 2]) / 2;

/** The nearest walkable point to (x, z): the point itself when it is open. */
export function openPoint(nav, x, z) {
    if (nav.walkable(x, z)) return { x, z };
    const i = nav.nearestOpen(x, z);
    return i < 0 ? { x, z } : nav.centre(i);
}

/** Builds the map definition from a courtyard-nav.json document. Throws if the grid is unusable. */
export function buildCourtyardMap(json) {
    const nav = createNav(json);
    const [minX, minZ, maxX, maxZ] = nav.bounds;
    const [px, pz] = nav.spawn.player ?? [nav.entrance.x, nav.entrance.z];
    const player = openPoint(nav, px, pz);
    const rally = openPoint(nav, nav.entrance.x, nav.entrance.z);
    const zones = (nav.spawn.enemy?.length ? nav.spawn.enemy : [{ x: centre(nav.bounds, 0), z: maxZ - 4, w: (maxX - minX) * 0.6, d: 4 }])
        .map(zone => ({ ...zone, ...openPoint(nav, zone.x, zone.z) }));
    const toward = zones.reduce((sum, zone) => ({ x: sum.x + zone.x / zones.length, z: sum.z + zone.z / zones.length }), { x: 0, z: 0 });
    // The way the raider faces at the start: out across the courtyard at where the police will appear.
    const yaw = Math.atan2(-(toward.x - player.x), -(toward.z - player.z));
    const lineDefs = Array.from({ length: WAVE_COUNT }, (_, k) => {
        const zone = zones[k % zones.length];
        return { z: zone.z, x0: zone.x - zone.w / 2, x1: zone.x + zone.w / 2, officers: WAVE_SIZES.standard[k], barrier: 0, name: `Wave ${k + 1}` };
    });
    return {
        id: 'courtyard', nav, player, rally, zones, yaw,
        areas: [{ x: centre(nav.bounds, 0), z: centre(nav.bounds, 1), w: maxX - minX, d: maxZ - minZ, name: 'Courtyard' }],
        obstacles: [], columns: [], statues: [],
        milestones: lineDefs.map((def, k) => ({ x: def.x0 / 2 + def.x1 / 2, z: def.z, radius: 5, label: `Repel wave ${k + 1}` })),
        interiorRooms: [{ name: 'Courtyard', x: rally.x, z: rally.z }],
        aidStation: { x: rally.x, z: rally.z },
        lineDefs,
        walkable: nav.walkable, groundHeight: nav.height, groundSlope: nav.slope,
    };
}

/** Fetches and parses the nav grid; rejects when the file is missing or unreadable. */
export async function loadCourtyardMap(url = NAV_URL) {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`Courtyard nav grid: HTTP ${response.status}`);
    return buildCourtyardMap(await response.json());
}
