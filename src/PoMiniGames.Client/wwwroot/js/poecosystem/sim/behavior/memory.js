// memory.js — where a creature last found food or water, forgotten after a while.
import { MEMORY, TICK_SECONDS } from '../core/config.js';
import { NONE } from '../core/entities.js';

export const MEMORY_KIND = Object.freeze({ FOOD: 0, WATER: 1 });

const FOOD_TICKS = Math.round(MEMORY.foodSeconds / TICK_SECONDS);
const WATER_TICKS = Math.round(MEMORY.waterSeconds / TICK_SECONDS);

export function remember(e, i, kind, tile, tick) {
  if (kind === MEMORY_KIND.FOOD) { e.memFoodTile[i] = tile; e.memFoodTick[i] = tick; }
  else { e.memWaterTile[i] = tile; e.memWaterTick[i] = tick; }
}

/** The remembered tile, or NONE when nothing is remembered or it has decayed. */
export function recall(e, i, kind, tick) {
  const tile = kind === MEMORY_KIND.FOOD ? e.memFoodTile[i] : e.memWaterTile[i];
  if (tile === NONE) return NONE;
  const since = tick - (kind === MEMORY_KIND.FOOD ? e.memFoodTick[i] : e.memWaterTick[i]);
  return since > (kind === MEMORY_KIND.FOOD ? FOOD_TICKS : WATER_TICKS) ? NONE : tile;
}

export function forget(e, i, kind) {
  if (kind === MEMORY_KIND.FOOD) e.memFoodTile[i] = NONE; else e.memWaterTile[i] = NONE;
}

// #3 Microclimate shade/sun refuge, danger sites & #18 geospatial landmarks.
export const EXTRA_MEMORY_KIND = Object.freeze({ SHADE_REFUGE: 2, DANGER_SITE: 3, LANDMARK: 4 });
const EXTRA_TTL_TICKS = Object.freeze({
  [EXTRA_MEMORY_KIND.SHADE_REFUGE]: 2400,
  [EXTRA_MEMORY_KIND.DANGER_SITE]: 1200,
  [EXTRA_MEMORY_KIND.LANDMARK]: 12000,
});

/** Sparse decaying spatial memory slots per creature (zero overhead when unused). */
export function createExtendedMemory() {
  const slots = new Map(); // creatureIdx -> { [kind]: { tile, tick, label } }

  function rememberExtra(i, kind, tile, tick, label = '') {
    let row = slots.get(i);
    if (!row) { row = {}; slots.set(i, row); }
    row[kind] = { tile, tick, label };
  }

  function recallExtra(i, kind, tick) {
    const entry = slots.get(i)?.[kind];
    if (!entry) return NONE;
    const ttl = EXTRA_TTL_TICKS[kind] ?? 1800;
    return tick - entry.tick > ttl ? NONE : entry.tile;
  }

  function summarizeFor(i, tick) {
    const row = slots.get(i);
    if (!row) return [];
    const out = [];
    for (const [kStr, entry] of Object.entries(row)) {
      const k = Number(kStr);
      const ttl = EXTRA_TTL_TICKS[k] ?? 1800;
      if (tick - entry.tick > ttl) continue;
      const name = k === EXTRA_MEMORY_KIND.SHADE_REFUGE ? 'Shade refuge'
        : k === EXTRA_MEMORY_KIND.DANGER_SITE ? 'Danger site' : 'Landmark';
      out.push(entry.label ? `${name}: ${entry.label}` : name);
    }
    return out;
  }

  function clearFor(i) { slots.delete(i); }

  function snapshot() {
    const out = [];
    for (const [i, row] of slots.entries()) out.push([i, row]);
    return out;
  }

  function restore(data) {
    slots.clear();
    if (!Array.isArray(data)) return;
    for (const [i, row] of data) slots.set(i, { ...row });
  }

  return { rememberExtra, recallExtra, summarizeFor, clearFor, snapshot, restore };
}

/**
 * #13 Decaying tribal cultural memory driving both diplomacy weighting and adaptive leitmotifs.
 */
export function createTribeCulturalMemory() {
  const tribes = new Map();

  function ensure(id) {
    let row = tribes.get(id);
    if (!row) {
      row = { grief: 0, triumph: 0, disasterCount: 0, trust: {}, grudge: {} };
      tribes.set(id, row);
    }
    return row;
  }

  function recordEvent(tribeId, kind, otherTribeId = -1, weight = 0.25) {
    const row = ensure(tribeId);
    const w = Math.max(0, Math.min(1, weight));
    if (kind === 'famine' || kind === 'casualty' || kind === 'disaster') {
      row.grief = Math.min(1, row.grief + w);
      if (kind === 'disaster') row.disasterCount++;
    } else if (kind === 'tech' || kind === 'alliance' || kind === 'harvest') {
      row.triumph = Math.min(1, row.triumph + w);
    } else if (kind === 'war' || kind === 'ambush') {
      row.grief = Math.min(1, row.grief + w * 0.5);
      if (otherTribeId >= 0) row.grudge[otherTribeId] = Math.min(1, (row.grudge[otherTribeId] ?? 0) + w);
    } else if (kind === 'peace' || kind === 'trade') {
      row.triumph = Math.min(1, row.triumph + w * 0.4);
      if (otherTribeId >= 0) {
        row.trust[otherTribeId] = Math.min(1, (row.trust[otherTribeId] ?? 0) + w);
        row.grudge[otherTribeId] = Math.max(0, (row.grudge[otherTribeId] ?? 0) - w * 0.5);
      }
    }
  }

  function decay(rate = 0.008) {
    for (const row of tribes.values()) {
      row.grief = Math.max(0, row.grief - rate);
      row.triumph = Math.max(0, row.triumph - rate * 0.8);
      for (const k of Object.keys(row.trust)) row.trust[k] = Math.max(0, row.trust[k] - rate * 0.5);
      for (const k of Object.keys(row.grudge)) row.grudge[k] = Math.max(0, row.grudge[k] - rate * 0.4);
    }
  }

  function moodOf(tribeId) {
    const row = tribes.get(tribeId);
    if (!row) return { mood: 'calm', grief: 0, triumph: 0, valence: 0 };
    const valence = row.triumph - row.grief;
    const mood = row.grief > 0.55 ? 'grief' : row.triumph > 0.55 ? 'triumph' : valence < -0.2 ? 'tense' : 'calm';
    return { mood, grief: Math.round(row.grief * 100) / 100, triumph: Math.round(row.triumph * 100) / 100, valence: Math.round(valence * 100) / 100 };
  }

  function relationMemory(tribeA, tribeB) {
    const row = tribes.get(tribeA);
    return { trust: row?.trust?.[tribeB] ?? 0, grudge: row?.grudge?.[tribeB] ?? 0 };
  }

  function snapshot() {
    const out = {};
    for (const [id, row] of tribes.entries()) out[id] = JSON.parse(JSON.stringify(row));
    return out;
  }

  function restore(data) {
    tribes.clear();
    if (!data || typeof data !== 'object') return;
    for (const [id, row] of Object.entries(data)) tribes.set(Number(id), JSON.parse(JSON.stringify(row)));
  }

  return { recordEvent, decay, moodOf, relationMemory, snapshot, restore };
}
