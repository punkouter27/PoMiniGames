// goapPlanner.js — #16 Hierarchical GOAP planner for tribal expeditions & infrastructure,
// plus #10 pack-flanking & debris-detour waypoint planners.
// Reuses BoundedGoapPlanner from platform/ai/planningAndFsm.js.
import { BoundedGoapPlanner } from '../../../platform/ai/planningAndFsm.js';

export const GOAP_BITS = Object.freeze({
  SCOUTED: 1 << 0,
  TIMBER: 1 << 1,
  BRIDGE: 1 << 2,
  OUTPOST: 1 << 3,
  CARAVAN: 1 << 4,
  FOOD_SURPLUS: 1 << 5,
  DEFENDED: 1 << 6,
});

const TRIBAL_ACTIONS = Object.freeze([
  { id: 'scout_valley', preMask: 0, addMask: GOAP_BITS.SCOUTED, delMask: 0, cost: 1 },
  { id: 'tend_fields', preMask: 0, addMask: GOAP_BITS.FOOD_SURPLUS, delMask: 0, cost: 1 },
  { id: 'fell_timber', preMask: GOAP_BITS.SCOUTED, addMask: GOAP_BITS.TIMBER, delMask: 0, cost: 2 },
  { id: 'build_bridge', preMask: GOAP_BITS.TIMBER, addMask: GOAP_BITS.BRIDGE, delMask: 0, cost: 2 },
  { id: 'raise_outpost', preMask: GOAP_BITS.BRIDGE | GOAP_BITS.FOOD_SURPLUS, addMask: GOAP_BITS.OUTPOST, delMask: 0, cost: 3 },
  { id: 'fortify_border', preMask: GOAP_BITS.TIMBER, addMask: GOAP_BITS.DEFENDED, delMask: 0, cost: 2 },
  { id: 'launch_caravan', preMask: GOAP_BITS.OUTPOST | GOAP_BITS.FOOD_SURPLUS, addMask: GOAP_BITS.CARAVAN, delMask: 0, cost: 2 },
]);

const ACTION_LABELS = Object.freeze({
  scout_valley: 'Scout fertile valley',
  tend_fields: 'Expand berry fields',
  fell_timber: 'Fell expedition timber',
  build_bridge: 'Build river bridge',
  raise_outpost: 'Found forward outpost',
  fortify_border: 'Fortify palisade border',
  launch_caravan: 'Dispatch trade caravan',
  harvest_default: 'Gather essentials',
});

export function createTribeGoapPlanner() {
  const planner = new BoundedGoapPlanner(TRIBAL_ACTIONS, {
    maxDepth: 5,
    maxExpansions: 24,
    defaultAction: 'tend_fields',
  });

  function deriveStateMask(tribe, ctx = {}) {
    let mask = 0;
    if ((tribe.tech ?? 0) >= 1 || (tribe.population ?? 0) >= 4 || ctx.scouted) mask |= GOAP_BITS.SCOUTED;
    if ((tribe.wood ?? 0) >= 30) mask |= GOAP_BITS.TIMBER;
    if ((tribe.wood ?? 0) >= 60 && (tribe.stone ?? 0) >= 15) mask |= GOAP_BITS.BRIDGE;
    if ((tribe.food ?? 0) >= 65) mask |= GOAP_BITS.FOOD_SURPLUS;
    if ((tribe.warriors ?? 0) >= 2 || (tribe.tech ?? 0) >= 2) mask |= GOAP_BITS.DEFENDED;
    if ((ctx.buildingCount ?? 0) >= 3) mask |= GOAP_BITS.OUTPOST;
    if ((ctx.activeCaravans ?? 0) >= 1) mask |= GOAP_BITS.CARAVAN;
    return mask;
  }

  function pickGoalMask(tribe, ctx = {}) {
    if (ctx.atWar) return GOAP_BITS.DEFENDED;
    if ((tribe.food ?? 0) < 40) return GOAP_BITS.FOOD_SURPLUS;
    if ((tribe.wood ?? 0) < 30) return GOAP_BITS.TIMBER;
    if ((ctx.buildingCount ?? 0) < 3) return GOAP_BITS.OUTPOST;
    return GOAP_BITS.CARAVAN | GOAP_BITS.DEFENDED;
  }

  function detectBottleneck(tribe) {
    if ((tribe.food ?? 0) < 35) return { resource: 'food', ratio: Math.min(1, (tribe.food ?? 0) / 65) };
    if ((tribe.wood ?? 0) < 30) return { resource: 'wood', ratio: Math.min(1, (tribe.wood ?? 0) / 60) };
    if ((tribe.stone ?? 0) < 15) return { resource: 'stone', ratio: Math.min(1, (tribe.stone ?? 0) / 30) };
    return { resource: 'builders', ratio: Math.min(1, (tribe.population ?? 0) / 10) };
  }

  function planForTribe(tribe, ctx = {}) {
    const startMask = deriveStateMask(tribe, ctx);
    const goalMask = pickGoalMask(tribe, ctx);
    const res = planner.plan(startMask, goalMask);
    const steps = res.plan.length > 0 ? res.plan.map(id => ACTION_LABELS[id] ?? id) : ['Maintain settlement'];
    const bn = detectBottleneck(tribe);
    return {
      tribeId: tribe.id,
      stepIds: res.plan,
      steps,
      activeStep: steps[0],
      bottleneck: bn.resource,
      progress: Math.round(bn.ratio * 100) / 100,
      cost: res.cost,
    };
  }

  return { planForTribe, deriveStateMask, pickGoalMask };
}

/**
 * #10 Coordinated pack-flanking trajectory planner.
 * Assigns role 0 as direct chaser and wings as left/right flankers intercepting ahead of prey.
 */
export function planPackFlank(packPositions, preyPos, preyVel = { x: 0, z: 0 }, flankRadius = 6.5) {
  if (!Array.isArray(packPositions) || packPositions.length === 0 || !preyPos) return [];
  const vx = preyVel.x ?? 0;
  const vz = preyVel.z ?? 0;
  const speed = Math.hypot(vx, vz);
  const fx = speed > 0.05 ? vx / speed : 1;
  const fz = speed > 0.05 ? vz / speed : 0;
  const lx = -fz;
  const lz = fx;
  const lead = Math.min(8, speed * 1.6);

  return packPositions.map((pos, idx) => {
    if (idx === 0) {
      return { role: 'chaser', x: preyPos.x + fx * lead * 0.25, z: preyPos.z + fz * lead * 0.25 };
    }
    const side = idx % 2 === 1 ? 1 : -1;
    const ring = Math.ceil(idx / 2);
    return {
      role: side > 0 ? 'flank-left' : 'flank-right',
      x: preyPos.x + fx * (lead + ring * 1.2) + lx * side * flankRadius,
      z: preyPos.z + fz * (lead + ring * 1.2) + lz * side * flankRadius,
    };
  });
}

/**
 * #10 Debris-avoiding waypoint detour for builders/log-haulers encountering collapsed huts or boulders.
 */
export function planDebrisDetour(fromTile, toTile, blockedSet, size) {
  if (!blockedSet || blockedSet.size === 0) return [toTile];
  const fx = fromTile % size; const fz = Math.floor(fromTile / size);
  const tx = toTile % size; const tz = Math.floor(toTile / size);
  const mx = Math.round((fx + tx) * 0.5); const mz = Math.round((fz + tz) * 0.5);
  const mid = mz * size + mx;
  if (!blockedSet.has(mid)) return [toTile];

  // Perpendicular detour step around blocked midpoint.
  const dx = tx - fx; const dz = tz - fz;
  const len = Math.hypot(dx, dz) || 1;
  const px = -dz / len; const pz = dx / len;
  for (const dist of [2, 3, 4]) {
    for (const sign of [1, -1]) {
      const cx = Math.max(0, Math.min(size - 1, Math.round(mx + px * dist * sign)));
      const cz = Math.max(0, Math.min(size - 1, Math.round(mz + pz * dist * sign)));
      const cand = cz * size + cx;
      if (!blockedSet.has(cand)) return [cand, toTile];
    }
  }
  return [fromTile];
}
