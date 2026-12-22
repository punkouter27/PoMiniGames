// utility.js — goal selection. Every goal is scored from drives × traits ×
// what the creature perceives (`ctx`, built by world.js each re-score); the best wins
// unless the current goal is within the hysteresis margin, which stops dithering.
import { BEHAVIOR, TICK_SECONDS } from '../core/config.js';
import { NONE, ROLE } from '../core/entities.js';
import { LIFE_STAGE } from '../creatures/lifecycle.js';
import { SPECIES } from '../creatures/species.js';
import { TRAIT, baseTrait } from '../creatures/traits.js';

export const GOAL = Object.freeze({
  WANDER: 0, EAT: 1, DRINK: 2, FLEE: 3, HUNT: 4, MATE: 5, FOLLOW_PARENT: 6, RETURN_HOME: 7, CHOP: 8, BUILD: 9, REST: 10,
  FIGHT_RIVAL: 11, TEND_FIELD: 12, PATROL: 13,
});
export const GOAL_NAMES = Object.freeze([
  'Wandering', 'Eating', 'Drinking', 'Fleeing', 'Hunting', 'Seeking a mate', 'Following a parent',
  'Heading home', 'Chopping wood', 'Building', 'Resting',
  'Fighting rival', 'Tending fields', 'Patrolling',
]);
const GOAL_COUNT = 14;

const near = (d, radius) => (d === Infinity || d === undefined ? 0 : d <= 0 ? 1 : d >= radius ? 0 : 1 - d / radius);

function fitToMate(e, i, tick) {
  if (e.lifeStage[i] === LIFE_STAGE.JUVENILE) return false;
  if (e.hunger[i] >= 0.6 || e.thirst[i] >= 0.6 || e.health[i] <= 0.5) return false;
  if (e.gestationEndTick[i] > tick) return false;
  const cooldown = Math.round(SPECIES[e.species[i]].mateCooldownSeconds / TICK_SECONDS);
  return e.lastMateTick[i] === NONE || tick - e.lastMateTick[i] >= cooldown;
}

/**
 * ctx fields (distances in metres, Infinity when nothing perceived):
 * tick, threatDist, foodDist, carcassDist, preyDist, waterDist, mateDist, parentDist,
 * homeDist, treeDist, night, hasHome, needsHut, logsCarried, fear (0..1 from the tile).
 */
export function scoreGoals(e, i, ctx) {
  const s = new Float32Array(GOAL_COUNT);
  const sp = SPECIES[e.species[i]];
  const tick = ctx.tick ?? 0;
  const h = e.hunger[i]; const t = e.thirst[i];
  const bold = baseTrait(e, i, TRAIT.BOLDNESS);
  const social = baseTrait(e, i, TRAIT.SOCIABILITY);
  const curious = baseTrait(e, i, TRAIT.CURIOSITY);
  const greed = baseTrait(e, i, TRAIT.GREED);
  const diligent = baseTrait(e, i, TRAIT.DILIGENCE);
  const fear = ctx.fear ?? 0;

  s[GOAL.WANDER] = 0.15 + 0.15 * curious;
  // Resting is for the fed: a hungry creature never sleeps through a meal.
  s[GOAL.REST] = (1 - h) * (1 - t) * (0.2 + (ctx.night ? 0.25 : 0));

  // Flee peaks at 0.935 (bold 0.5) with the threat on top of the creature and falls off by
  // 15 m, so a very thirsty animal will still risk the shore (drink can reach 1.0).
  if (ctx.threatDist !== Infinity) s[GOAL.FLEE] = (0.5 + 1.0 * near(ctx.threatDist, 15)) * (1.15 - 0.6 * bold);
  s[GOAL.FLEE] += fear * 0.6;

  const foodDist = Math.min(ctx.foodDist ?? Infinity, sp.carnivore ? (ctx.carcassDist ?? Infinity) : Infinity);
  // Past URGENT a need outranks work and a distant meal however far the food or water is:
  // with water over 30 m off, a parched villager scored drinking 0.45 against building's
  // 1.05 and worked on until it died of thirst.
  // Only with no threat in sight: urgency does not walk a parched deer past a wolf.
  const URGENT = 0.75;
  const urge = (v) => (ctx.threatDist === Infinity ? 2 * Math.max(0, v - URGENT) : 0);
  if (foodDist !== Infinity) s[GOAL.EAT] = h * (0.45 + 0.55 * near(foodDist, 30)) * (1 + 0.1 * greed) + urge(h);
  // Thirst is convex so a half-thirsty animal keeps foraging instead of living on the shore.
  if (ctx.waterDist !== Infinity) s[GOAL.DRINK] = Math.pow(t, 1.5) * (0.45 + 0.55 * near(ctx.waterDist, 30)) + urge(t);
  const huntHungerMin = sp.builds ? 0.42 : 0.28;
  if (sp.carnivore && ctx.preyDist !== Infinity && h >= huntHungerMin) {
    s[GOAL.HUNT] = h * (0.5 + 0.5 * near(ctx.preyDist, 40)) + 0.1 * bold * h;
  }

  if (ctx.mateDist !== Infinity && fitToMate(e, i, tick)) {
    // Reproduction must beat wandering for a comfortably fed adult (≈0.48 at hunger 0.4)
    // and lose to eating once hunger passes ~0.7 — that is what keeps a population going.
    const scarceMul = sp.carnivore && !sp.builds && ctx.preyScarce ? 0.2 : 1.0;
    const crowdMul = !sp.carnivore && !sp.builds && (ctx.herbCrowding ?? 0) > 0
      ? Math.max(0.08, 1 - 0.92 * ctx.herbCrowding)
      : 1.0;
    s[GOAL.MATE] = (0.45 + 0.25 * near(ctx.mateDist, 30) + 0.1 * social) * (1 - 0.8 * Math.max(h, t)) * scarceMul * crowdMul;
  }
  if (e.lifeStage[i] === LIFE_STAGE.JUVENILE && ctx.parentDist !== Infinity) {
    // Low enough that a thirsty or hungry juvenile breaks off to drink or eat.
    s[GOAL.FOLLOW_PARENT] = 0.3 + 0.25 * near(ctx.parentDist, 30) + 0.1 * social;
  }

  if (sp.builds && ctx.hasHome) {
    const role = e.role ? e.role[i] : ROLE.NORMAL;
    // Work gives way to need: full until hunger or thirst passes 0.4, 40% at the edge.
    const toil = 1 - Math.max(0, Math.max(h, t) - 0.4);
    // Home at night, or when chilled by winter snow/storms (#10).
    const chillBoost = (ctx.chill ?? 0) > 0.4 ? 0.35 : 0;
    s[GOAL.RETURN_HOME] = ctx.night || chillBoost > 0
      ? (0.35 + chillBoost + 0.2 * near(ctx.homeDist, 60)) * (1 - 0.6 * Math.max(h, t))
      : 0.05;

    if (ctx.needsHut || ctx.hasTribeProject) {
      const logs = ctx.logsCarried ?? 0;
      const builderBoost = role === ROLE.BUILDER ? 0.25 : 0;
      if (ctx.hasTribeProject || logs >= 3) {
        s[GOAL.BUILD] = (0.58 + builderBoost + 0.22 * near(ctx.projectDist ?? ctx.homeDist, 50)) * toil;
      }
      if (logs < 3 && ctx.treeDist !== Infinity) {
        s[GOAL.CHOP] = (0.32 + 0.3 * near(ctx.treeDist, 50)) * (0.4 + 0.8 * diligent) * toil;
      }
    }

    // Tribal defense & border combat (#5, #8)
    const fightDist = Math.min(ctx.rivalDist ?? Infinity, ctx.hostileBuildingDist ?? Infinity);
    if (fightDist !== Infinity) {
      const warriorBoost = role === ROLE.WARRIOR ? 0.32 : 0;
      s[GOAL.FIGHT_RIVAL] = (0.42 + warriorBoost + 0.45 * near(fightDist, 28)) * (0.7 + 0.6 * bold) * (1 - 0.5 * Math.max(h, t));
    }

    // Cultivated field tending (#8)
    if (ctx.fieldDist !== Infinity && h < 0.75) {
      const foragerBoost = role === ROLE.FORAGER ? 0.18 : 0;
      s[GOAL.TEND_FIELD] = (0.28 + foragerBoost + 0.24 * near(ctx.fieldDist, 30)) * (0.5 + 0.6 * diligent) * toil;
    }

    // Perimeter patrol for warriors (#8, #9)
    if (role === ROLE.WARRIOR && h < 0.65 && t < 0.65) {
      s[GOAL.PATROL] = 0.36 + 0.14 * bold;
    }
  } else if (e.role && e.role[i] === ROLE.TAMED_HOUND && h < 0.7 && t < 0.7) {
    // Tamed hounds patrol around their bonded settlement (#9)
    s[GOAL.PATROL] = 0.42 + 0.15 * near(ctx.homeDist, 40);
  }

  // ── Top-20 ecological augmentations (all optional, default 0/false) ──
  // #1 Smoke occlusion evacuation rule & #4 shallow-water flood hazard rule
  if (ctx.smokeEvac) s[GOAL.FLEE] += 0.65;
  if (ctx.floodHazard) s[GOAL.FLEE] += 0.55;
  // #5 Wind-advected scent gradient priority boosts
  if (ctx.predatorScent > 0) s[GOAL.FLEE] += Math.min(0.45, ctx.predatorScent * 0.42);
  if (sp.carnivore && ctx.preyScent > 0 && h >= huntHungerMin) s[GOAL.HUNT] += Math.min(0.35, ctx.preyScent * 0.35) * (0.4 + h);
  if (ctx.foodScent > 0 && h > 0.25) s[GOAL.EAT] += Math.min(0.28, ctx.foodScent * 0.28) * h;
  // #8 Biomechanical slope fatigue & injury rules
  const stamina = ctx.stamina ?? 1;
  if (ctx.injured || stamina < 0.25) {
    s[GOAL.REST] += ctx.injured ? 0.38 : 0.26;
    s[GOAL.HUNT] *= 0.6;
  }
  if ((ctx.slopeGrade ?? 0) > 0.45 && sp.carnivore) s[GOAL.HUNT] *= 0.85;
  // #9 Wind exposure shelter-seeking boost
  if ((ctx.windExposure ?? 0) > 0.55) {
    const shelter = (ctx.windExposure - 0.5) * 0.5;
    if (sp.builds && ctx.hasHome) s[GOAL.RETURN_HOME] += shelter;
    else s[GOAL.REST] += shelter * 0.7;
  }
  // #11 Acoustic alarm propagation rule
  if (ctx.alarmHeard) {
    if (sp.carnivore || e.role?.[i] === ROLE.WARRIOR) s[GOAL.PATROL] += 0.32;
    else s[GOAL.FLEE] += 0.52 * (1.1 - 0.45 * bold);
  }
  // #12 Acoustic-shadow stalking advantage for predators
  if (sp.carnivore && (ctx.acousticShadow ?? 0) > 0 && ctx.preyDist !== Infinity && h >= huntHungerMin) {
    s[GOAL.HUNT] += Math.min(0.22, ctx.acousticShadow * 0.22);
  }
  // #14 Bounded local neural micro-policy deltas: [FLEE, HUNT, EAT, DRINK, REST, WANDER]
  if (ctx.policyDeltas) {
    s[GOAL.FLEE] += ctx.policyDeltas[0] ?? 0;
    const huntDelta = ctx.policyDeltas[1] ?? 0;
    s[GOAL.HUNT] += h < huntHungerMin && huntDelta > 0 ? 0 : huntDelta;
    s[GOAL.EAT] += ctx.policyDeltas[2] ?? 0;
    s[GOAL.DRINK] += ctx.policyDeltas[3] ?? 0;
    s[GOAL.REST] += ctx.policyDeltas[4] ?? 0;
    s[GOAL.WANDER] += ctx.policyDeltas[5] ?? 0;
  }
  return s;
}

/** #8 Compute biomechanical locomotion telemetry for Inspector & IK posture. */
export function computeBiomechanicalState(speed = 0, slopeGrade = 0, health = 1, hunger = 0, thirst = 0) {
  const injured = health < 0.45;
  const energyDrain = Math.min(0.8, speed * 0.06 + Math.max(0, slopeGrade) * 0.45 + hunger * 0.25 + thirst * 0.25);
  const stamina = Math.max(0.05, Math.min(1, 1 - energyDrain));
  let gait = 'idle';
  if (injured && speed > 0.3) gait = 'limp';
  else if (slopeGrade > 0.35 && speed > 0.5) gait = 'climb';
  else if (speed > 3.6) gait = 'run';
  else if (speed > 0.35) gait = 'walk';
  return { stamina: Math.round(stamina * 100) / 100, gait, injured };
}

/** Pick a goal with hysteresis, record it on the creature, and return it. */
export function chooseGoal(e, i, ctx) {
  const s = scoreGoals(e, i, ctx);
  let best = 0;
  for (let g = 1; g < GOAL_COUNT; g++) if (s[g] > s[best]) best = g;
  const current = e.goal[i];
  if (current !== best && s[current] > 0 && s[best] - s[current] < BEHAVIOR.goalHysteresis) return current;
  if (current !== best) { e.goal[i] = best; e.goalSince[i] = ctx.tick ?? 0; }
  return best;
}
