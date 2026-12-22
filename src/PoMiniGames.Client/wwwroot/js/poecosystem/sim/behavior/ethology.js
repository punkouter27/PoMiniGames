// ethology.js — Lifelike animal & human ethology micro-behaviors (#11–#20) for PoEcosystem.
// Pure, deterministic, zero Math.random(), compact typed-array state tracker.
//
//   #11 Gaze tracking & head-look before body commits to a turn
//   #12 Stalk -> Freeze -> Sprint -> Pant predation suspense cycle
//   #13 Species-authentic idle micro-behaviors (groom, upright scan, play chase, sun nap)
//   #14 Parental care & maternal interposition between young and threats
//   #15 Dominance displays, autumn rutting/sparring & territorial scent-marking
//   #16 Scavenging hierarchy (alpha eats first) & carcass weathering stages
//   #17 Human daily rhythm (dawn chores -> midday craft -> dusk campfire gathering)
//   #18 Collaborative building stages (staking -> framing -> thatching) & firefighting
//   #19 Expressive inter-tribe encounters (trade huddle, border standoff, mourning)
//   #20 Weather-seeking & group shelter huddling (canopy, burrow, boulder, indoors)

export const MICRO_STATE = Object.freeze({
  NONE: 0,
  HEAD_SCAN: 1,
  STALK: 2,
  FREEZE: 3,
  SPRINT: 4,
  PANT: 5,
  GROOM: 6,
  UPRIGHT_SCAN: 7,
  PLAY_CHASE: 8,
  SUN_NAP: 9,
  PROTECT_YOUNG: 10,
  NURSE_YOUNG: 11,
  SPAR_DISPLAY: 12,
  SCENT_MARK: 13,
  ALPHA_FEED: 14,
  SCAVENGE_WAIT: 15,
  CAMPFIRE_GATHER: 16,
  TOOL_CRAFT: 17,
  EXTINGUISH_FIRE: 18,
  TRADE_HUDDLE: 19,
  BORDER_STANDOFF: 20,
  MOURN: 21,
  CANOPY_HUDDLE: 22,
  BURROW_SHELTER: 23,
  INDOOR_SHELTER: 24,
});

export const MICRO_STATE_LABELS = Object.freeze([
  '',
  'Scanning',
  'Stalking',
  'Frozen',
  'Burst sprint',
  'Panting',
  'Grooming',
  'Listening upright',
  'Play-chasing',
  'Basking',
  'Shielding young',
  'Nursing young',
  'Sparring',
  'Marking border',
  'Alpha feeding',
  'Waiting turn',
  'Campfire circle',
  'Crafting tools',
  'Fighting fire',
  'Trading goods',
  'Border standoff',
  'Mourning',
  'Canopy shelter',
  'In burrow',
  'Sheltering indoors',
]);

export const labelOfMicroState = (code) => MICRO_STATE_LABELS[code | 0] ?? '';

const shortestAngle = (a, b) => {
  let d = (b - a) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
};

/**
 * #11 Compute head-look gaze offset before the body commits to turning.
 */
export function computeGazeTarget({ x, z, yaw }, target = null, maxRad = 0.85) {
  if (!target || !Number.isFinite(target.x) || !Number.isFinite(target.z)) {
    return { gazeYaw: 0, scanning: false };
  }
  const dx = target.x - x;
  const dz = target.z - z;
  if (dx * dx + dz * dz < 1e-4) return { gazeYaw: 0, scanning: false };
  const desired = Math.atan2(dx, dz);
  const diff = shortestAngle(yaw ?? 0, desired);
  return {
    gazeYaw: Math.max(-maxRad, Math.min(maxRad, diff)),
    scanning: Math.abs(diff) > 0.25,
  };
}

/**
 * #12 Realistic Stalk -> Freeze -> Sprint -> Pant predation cycle.
 * Returns { phase, speedMul, staminaDelta }.
 */
export function stepPredationPhase(phase, preyDist, preyFacingPredator = false, stamina = 1.0) {
  if (preyDist > 34 || !Number.isFinite(preyDist)) {
    return { phase: MICRO_STATE.NONE, speedMul: 1.0, staminaDelta: 0.02 };
  }
  if (phase === MICRO_STATE.PANT) {
    if (stamina >= 0.55) return { phase: MICRO_STATE.STALK, speedMul: 0.45, staminaDelta: 0 };
    return { phase: MICRO_STATE.PANT, speedMul: 0.25, staminaDelta: 0.08 };
  }
  if (preyDist > 12) {
    if (preyFacingPredator) {
      return { phase: MICRO_STATE.FREEZE, speedMul: 0.05, staminaDelta: 0.01 };
    }
    return { phase: MICRO_STATE.STALK, speedMul: 0.45, staminaDelta: -0.005 };
  }
  if (stamina < 0.20) {
    return { phase: MICRO_STATE.PANT, speedMul: 0.25, staminaDelta: 0.08 };
  }
  return { phase: MICRO_STATE.SPRINT, speedMul: 1.35, staminaDelta: -0.055 };
}

/**
 * #13 Species-authentic idle micro-behavior picker (deterministic rngVal in 0..1).
 */
export function selectIdleMicroBehavior(speciesId, lifeStage, hunger, thirst, dayFraction = 0.5, rngVal = 0.5) {
  if (hunger > 0.65 || thirst > 0.65) return MICRO_STATE.HEAD_SCAN;
  if (lifeStage === 0 && rngVal < 0.35) return MICRO_STATE.PLAY_CHASE;
  if (lifeStage === 2 && dayFraction > 0.28 && dayFraction < 0.72 && rngVal < 0.42) return MICRO_STATE.SUN_NAP;
  if (speciesId === 0) return rngVal < 0.55 ? MICRO_STATE.UPRIGHT_SCAN : MICRO_STATE.GROOM; // rabbit
  if (speciesId === 1) return rngVal < 0.5 ? MICRO_STATE.HEAD_SCAN : MICRO_STATE.GROOM;     // deer
  if (speciesId === 2) return rngVal < 0.45 ? MICRO_STATE.GROOM : MICRO_STATE.HEAD_SCAN;    // wolf
  return MICRO_STATE.HEAD_SCAN;
}

/**
 * #14 Parental care & maternal interposition: mother steps between predator and juvenile.
 */
export function evaluateParentalCare(motherPos, childPos, childHunger = 0, threatPos = null) {
  if (threatPos && motherPos && childPos) {
    const tDist = Math.hypot(threatPos.x - childPos.x, threatPos.z - childPos.z);
    if (tDist < 16) {
      const dx = threatPos.x - childPos.x;
      const dz = threatPos.z - childPos.z;
      const len = Math.hypot(dx, dz) || 1;
      return {
        protectInterpose: true,
        nurseChild: false,
        interceptPoint: {
          x: childPos.x + (dx / len) * Math.min(2.2, len * 0.45),
          z: childPos.z + (dz / len) * Math.min(2.2, len * 0.45),
        },
        microState: MICRO_STATE.PROTECT_YOUNG,
      };
    }
  }
  if (childHunger > 0.55 && motherPos && childPos && Math.hypot(motherPos.x - childPos.x, motherPos.z - childPos.z) < 6) {
    return {
      protectInterpose: false,
      nurseChild: true,
      interceptPoint: { x: childPos.x, z: childPos.z },
      microState: MICRO_STATE.NURSE_YOUNG,
    };
  }
  return { protectInterpose: false, nurseChild: false, interceptPoint: null, microState: MICRO_STATE.NONE };
}

/**
 * #15 Dominance displays: autumn deer rutting/antler sparring & wolf territorial marking.
 */
export function evaluateDominanceDisplay(speciesId, season, rivalDist = Infinity, boldness = 0.5) {
  if (speciesId === 1 && season === 2 && rivalDist < 7.5 && boldness > 0.45) {
    return { active: true, microState: MICRO_STATE.SPAR_DISPLAY, lethal: false };
  }
  if (speciesId === 2 && rivalDist < 12 && boldness > 0.55) {
    return { active: true, microState: MICRO_STATE.SCENT_MARK, lethal: false };
  }
  return { active: false, microState: MICRO_STATE.NONE, lethal: false };
}

/**
 * #16 Scavenging hierarchy (alpha eats first, subordinates circle) & carcass weathering stage.
 */
export function evaluateScavengeHierarchy(creatureIdx, packAlphaIdx, carcassAgeRatio = 0) {
  const stage = carcassStage(carcassAgeRatio);
  if (creatureIdx === packAlphaIdx || stage !== 'fresh') {
    return { canEat: true, waitRadius: 0, microState: MICRO_STATE.ALPHA_FEED, stage };
  }
  return { canEat: false, waitRadius: 3.5, microState: MICRO_STATE.SCAVENGE_WAIT, stage };
}

export function carcassStage(ageRatio = 0) {
  if (ageRatio < 0.45) return 'fresh';
  if (ageRatio < 0.80) return 'picked';
  return 'bones';
}

/**
 * #17 Human daily rhythm: dawn chores -> midday tool craft -> evening campfire storytelling ring.
 */
export function evaluateHumanDailyRhythm(dayFraction = 0.5, nearFireDist = Infinity, techTier = 0, isElder = false) {
  const duskOrEvening = (dayFraction >= 0.68 && dayFraction <= 0.86);
  if (duskOrEvening && (techTier >= 1 || nearFireDist < 18)) {
    return { microState: MICRO_STATE.CAMPFIRE_GATHER, gathering: true, storytelling: isElder };
  }
  if (dayFraction >= 0.36 && dayFraction <= 0.62) {
    return { microState: MICRO_STATE.TOOL_CRAFT, gathering: false, storytelling: false };
  }
  return { microState: MICRO_STATE.NONE, gathering: false, storytelling: false };
}

/**
 * #18 Collaborative building stages (staking -> framing -> thatching -> complete) & firefighting.
 */
export function evaluateBuildingStage(progress = 0) {
  if (progress >= 1.0) return 'complete';
  if (progress >= 0.66) return 'thatching';
  if (progress >= 0.30) return 'framing';
  return 'staking';
}

export function needsFirefighting(fireDist = Infinity, isAdult = true) {
  return isAdult && fireDist < 10;
}

/**
 * #19 Expressive inter-tribe encounters (trade haggling, border standoffs, mourning losses).
 */
export function evaluateTribeEncounter(nearCaravanDist = Infinity, borderFriction = 0, culturalGrief = 0) {
  if (culturalGrief > 0.6) return { microState: MICRO_STATE.MOURN, active: true };
  if (nearCaravanDist < 9) return { microState: MICRO_STATE.TRADE_HUDDLE, active: true };
  if (borderFriction > 0.55) return { microState: MICRO_STATE.BORDER_STANDOFF, active: true };
  return { microState: MICRO_STATE.NONE, active: false };
}

/**
 * #20 Weather-seeking & group shelter huddling.
 */
export function evaluateWeatherShelter(speciesId, weatherKind = 0, weatherIntensity = 0, hasHut = false) {
  const severe = (weatherKind === 2 || weatherKind === 4) && weatherIntensity > 0.45;
  if (!severe) return { sheltered: false, microState: MICRO_STATE.NONE };
  if (speciesId === 0) return { sheltered: true, microState: MICRO_STATE.BURROW_SHELTER };
  if (speciesId === 1) return { sheltered: true, microState: MICRO_STATE.CANOPY_HUDDLE };
  if (speciesId === 2) return { sheltered: true, microState: MICRO_STATE.CANOPY_HUDDLE };
  return { sheltered: hasHut, microState: hasHut ? MICRO_STATE.INDOOR_SHELTER : MICRO_STATE.CAMPFIRE_GATHER };
}

/**
 * Compact typed-array tracker attached to world.js for live ethology observation & snapshots.
 */
export function createEthologyTracker(cap) {
  const microState = new Uint8Array(cap);
  const huntPhase = new Uint8Array(cap);
  const gazeYaw = new Float32Array(cap);

  function set(i, state, gaze = 0) {
    microState[i] = state;
    gazeYaw[i] = gaze;
  }

  function snapshot() {
    return {
      microState: Array.from(microState),
      huntPhase: Array.from(huntPhase),
    };
  }

  function restore(data) {
    if (!data) return;
    if (Array.isArray(data.microState) && data.microState.length === microState.length) microState.set(data.microState);
    if (Array.isArray(data.huntPhase) && data.huntPhase.length === huntPhase.length) huntPhase.set(data.huntPhase);
  }

  return {
    microState,
    huntPhase,
    gazeYaw,
    set,
    labelOf: (i) => labelOfMicroState(microState[i]),
    gazeDegOf: (i) => Math.round((gazeYaw[i] * 180) / Math.PI),
    snapshot,
    restore,
  };
}
