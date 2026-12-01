import { clamp } from '../platform/math.js';
import { ResponseCurveUtilityScorer, FfaTargetUtilityEvaluator } from '../platform/ai/utilitySelection.js';
import { ModularPolicySwitcher } from '../platform/ai/planningAndFsm.js';
import { StagedCurriculumManager } from '../platform/ai/asyncInferenceAndRl.js';

export function createFfaUtilityBrain(initialStage = 1) {
  return {
    scorer: new ResponseCurveUtilityScorer(0.12),
    targetEval: new FfaTargetUtilityEvaluator(),
    switcher: new ModularPolicySwitcher(),
    curriculum: new StagedCurriculumManager(initialStage),
  };
}
export const FFA_AGENT_REVISION = 1;
export const FFA_AGENT_PRESETS = Object.freeze(['native', 'pressure', 'counter', 'opportunist']);
export const FFA_AGENT_EVALUATION_SEEDS = Object.freeze([101, 211, 307, 401, 503, 601, 701, 809]);

const STYLES = Object.freeze({
  trump: { pace: 0.92, guard: 1.12, weak: 0.48, aggression: 1.12, move: 1.02, retarget: 0.92 },
  biden: { pace: 1.08, guard: 0.88, weak: 0.18, aggression: 0.86, move: 1.12, retarget: 1.08 },
  obama: { pace: 0.96, guard: 0.96, weak: 0.38, aggression: 1.02, move: 1.10, retarget: 0.94 },
  bush: { pace: 1.02, guard: 1.08, weak: 0.22, aggression: 1.06, move: 0.96, retarget: 1.04 },
  clinton: { pace: 0.98, guard: 0.94, weak: 0.52, aggression: 0.96, move: 1.08, retarget: 0.90 },
  bushsr: { pace: 1.12, guard: 0.82, weak: 0.28, aggression: 0.90, move: 1.14, retarget: 1.12 },
  reagan: { pace: 1.04, guard: 0.90, weak: 0.32, aggression: 0.98, move: 1.04, retarget: 1.02 },
  carter: { pace: 1.16, guard: 0.78, weak: 0.16, aggression: 0.82, move: 0.98, retarget: 1.16 },
  ford: { pace: 0.94, guard: 1.16, weak: 0.24, aggression: 1.08, move: 0.92, retarget: 1.06 },
  nixon: { pace: 1.06, guard: 1.04, weak: 0.66, aggression: 0.94, move: 0.94, retarget: 0.86 },
  lbj: { pace: 0.88, guard: 1.18, weak: 0.36, aggression: 1.18, move: 0.96, retarget: 0.96 },
  jfk: { pace: 0.90, guard: 0.86, weak: 0.44, aggression: 1.08, move: 1.18, retarget: 0.88 },
  eisenhower: { pace: 1.10, guard: 1.14, weak: 0.30, aggression: 0.92, move: 0.90, retarget: 1.10 },
  truman: { pace: 0.92, guard: 1.02, weak: 0.58, aggression: 1.14, move: 0.98, retarget: 0.92 },
  fdr: { pace: 1.14, guard: 1.00, weak: 0.12, aggression: 0.84, move: 0.88, retarget: 1.14 },
  hoover: { pace: 1.18, guard: 0.84, weak: 0.42, aggression: 0.88, move: 0.92, retarget: 1.06 },
});
export const FFA_AGENT_CHARACTER_IDS = Object.freeze(Object.keys(STYLES));

const PRESET_ADJUSTMENTS = Object.freeze({
  native: Object.freeze({}),
  pressure: Object.freeze({ pace: 0.88, aggression: 1.16, move: 1.08, guard: 1.12, weak: 1.10 }),
  counter: Object.freeze({ pace: 1.10, aggression: 0.88, move: 0.94, guard: 0.78, weak: 0.86 }),
  opportunist: Object.freeze({ pace: 0.96, aggression: 0.96, move: 0.98, guard: 1.04, weak: 1.35, retarget: 0.84 }),
});


export function getFfaAgentStrategy(characterId, preset = 'native') {
  const base = STYLES[characterId];
  const adjustment = PRESET_ADJUSTMENTS[preset];
  if (!base) throw new Error(`Unknown FFA character: ${characterId}`);
  if (!adjustment) throw new Error(`Unknown FFA agent preset: ${preset}`);
  return Object.freeze(Object.fromEntries(Object.keys(base).map((key) => [
    key,
    clamp(base[key] * (adjustment[key] ?? 1), key === 'weak' ? 0 : 0.65, key === 'weak' ? 1 : 1.5),
  ])));
}

export function getFfaAgentPresets(characterId) {
  getFfaAgentStrategy(characterId);
  return FFA_AGENT_PRESETS.map((id) => ({ id, strategy: getFfaAgentStrategy(characterId, id) }));
}

export function createFfaAgentEvaluation(characterId, candidatePreset, incumbentPreset = 'native') {
  getFfaAgentStrategy(characterId, incumbentPreset);
  getFfaAgentStrategy(characterId, candidatePreset);
  if (candidatePreset === incumbentPreset) throw new Error('The candidate must differ from the incumbent.');
  return Object.freeze({
    revision: FFA_AGENT_REVISION,
    characterId,
    candidatePreset,
    incumbentPreset,
    seeds: FFA_AGENT_EVALUATION_SEEDS,
  });
}

export function evaluateFfaAgentPairs(evaluation, pairs) {
  if (evaluation?.revision !== FFA_AGENT_REVISION
      || !STYLES[evaluation.characterId]
      || !PRESET_ADJUSTMENTS[evaluation.candidatePreset]
      || !PRESET_ADJUSTMENTS[evaluation.incumbentPreset]
      || evaluation.candidatePreset === evaluation.incumbentPreset
      || !Array.isArray(pairs)
      || pairs.length !== FFA_AGENT_EVALUATION_SEEDS.length) {
    throw new Error('FFA agent evaluation is incompatible or incomplete.');
  }
  const validResult = (result) => result && Number.isInteger(result.place) && result.place >= 1 && result.place <= 16
    && ['damage', 'knockouts'].every((key) => Number.isSafeInteger(result[key]) && result[key] >= 0)
    && result.knockouts <= 15;
  for (let index = 0; index < pairs.length; index++) {
    const pair = pairs[index];
    if (pair?.seed !== FFA_AGENT_EVALUATION_SEEDS[index]
        || !validResult(pair.candidate) || !validResult(pair.incumbent)) {
      throw new Error('FFA agent results must contain valid paired results for every fixed seed.');
    }
  }
  const total = (side, key) => pairs.reduce((sum, pair) => sum + pair[side][key], 0);
  const count = (side, key, predicate) => pairs.filter((pair) => predicate(pair[side][key])).length;
  const candidatePlace = total('candidate', 'place') / pairs.length;
  const incumbentPlace = total('incumbent', 'place') / pairs.length;
  const candidateWins = count('candidate', 'place', (place) => place === 1);
  const incumbentWins = count('incumbent', 'place', (place) => place === 1);
  const placementGain = incumbentPlace - candidatePlace;
  return {
    revision: FFA_AGENT_REVISION,
    characterId: evaluation.characterId,
    candidatePreset: evaluation.candidatePreset,
    incumbentPreset: evaluation.incumbentPreset,
    rounds: pairs.length,
    averagePlace: { candidate: candidatePlace, incumbent: incumbentPlace },
    averageDamage: {
      candidate: total('candidate', 'damage') / pairs.length,
      incumbent: total('incumbent', 'damage') / pairs.length,
    },
    averageKnockouts: {
      candidate: total('candidate', 'knockouts') / pairs.length,
      incumbent: total('incumbent', 'knockouts') / pairs.length,
    },
    wins: { candidate: candidateWins, incumbent: incumbentWins },
    placementGain,
    promoted: placementGain > 0,
  };
}

export function isValidFfaAgentState(agentState, characterIds) {
  if (!agentState || agentState.version !== FFA_AGENT_REVISION || !agentState.incumbents
      || typeof agentState.incumbents !== 'object' || Array.isArray(agentState.incumbents)) return false;
  const validIds = new Set(characterIds.filter((id) => Object.hasOwn(STYLES, id)));
  return Object.entries(agentState.incumbents).every(([characterId, preset]) =>
    validIds.has(characterId) && Object.hasOwn(PRESET_ADJUSTMENTS, preset))
    && (agentState.report == null || (isValidFfaAgentReport(agentState.report, [...validIds])
      && (agentState.incumbents[agentState.report.characterId] ?? 'native')
        === (agentState.report.promoted ? agentState.report.candidatePreset : agentState.report.incumbentPreset)));
}

export function isValidFfaAgentReport(report, characterIds) {
  const pair = (value, minimum, maximum, integer = false) => value
    && ['candidate', 'incumbent'].every((side) => Number.isFinite(value[side])
      && value[side] >= minimum && value[side] <= maximum
      && (!integer || Number.isSafeInteger(value[side])));
  return report?.revision === FFA_AGENT_REVISION && characterIds.includes(report.characterId)
    && Object.hasOwn(PRESET_ADJUSTMENTS, report.candidatePreset)
    && Object.hasOwn(PRESET_ADJUSTMENTS, report.incumbentPreset)
    && report.candidatePreset !== report.incumbentPreset
    && report.rounds === FFA_AGENT_EVALUATION_SEEDS.length
    && pair(report.averagePlace, 1, 16)
    && pair(report.averageDamage, 0, Number.MAX_SAFE_INTEGER)
    && pair(report.averageKnockouts, 0, 15)
    && pair(report.wins, 0, report.rounds, true)
    && Number.isFinite(report.placementGain)
    && report.placementGain === report.averagePlace.incumbent - report.averagePlace.candidate
    && report.promoted === (report.placementGain > 0);
}

export function createFfaAgentState() {
  return { version: FFA_AGENT_REVISION, incumbents: {}, report: null };
}

// ── Attack tokens ──────────────────────────────────────────────────────────────
// In a crowded ring every CPU would pile onto the same weak fighter and the fight reads as a gang
// beating. A token is the right to swing at one target: at most MAX_ATTACKERS_PER_TARGET agents hold
// a token on the same target. The rest keep their guard up, circle and feint (ffaMode.js strips their
// swing intent) and the target picker counts a full target as expensive, so they drift to someone else.
//
// Leases: granted at 10 Hz to agents that are in striking range, they run for LEASE_SECS and are
// released on the earliest of: the swing resolving (hit, block or whiff: the agent leaves
// punch/kick), the agent being staggered/downed/KO'd, its target dying or changing, or the timer
// running out unused (then a short cooldown lets someone else have a turn).
//
// Deterministic and allocation-free per tick: typed arrays only, no rng (the grant order rotates with
// the decision counter), so a seeded FFA replays identically.
export const FFA_TOKEN_REVISION = 1;
export const MAX_ATTACKERS_PER_TARGET = 2;
const DECISION_SECS = 0.1;      // 10 Hz
const LEASE_SECS = 1.4;
const DENY_COOLDOWN = 0.5;
const STRIKE_RANGE = 2.4;       // metres: within this of its target an agent may ask for a token

export class FfaAttackTokens {
  /** @param {number} size fighters in the ring (indices are positions in game.fighters). */
  constructor(size, maxPerTarget = MAX_ATTACKERS_PER_TARGET) {
    this.size = size;
    this.max = maxPerTarget;
    this.holds = new Int8Array(size).fill(-1);      // target index this agent holds a token on, -1 none
    this.lease = new Float32Array(size);            // seconds of lease left
    this.cooldown = new Float32Array(size);         // seconds before a denied/expired agent may ask again
    this.count = new Uint8Array(size);              // tokens currently out on each target
    this.swung = new Uint8Array(size);              // agent was mid-swing at the last decision
    this.denied = new Uint8Array(size);             // agent asked and was refused at the last decision
    this._acc = 0;
    this._turn = 0;
  }

  reset() {
    this.holds.fill(-1); this.lease.fill(0); this.cooldown.fill(0);
    this.count.fill(0); this.swung.fill(0); this.denied.fill(0);
    this._acc = 0; this._turn = 0;
  }

  /** May agent `i` swing right now? Humans and agents with no target are never gated by the caller. */
  has(i) { return this.holds[i] >= 0; }

  /** Is this target already at its attacker limit? Used to steer target choice. */
  full(target) { return this.count[target] >= this.max; }

  /** Last decision refused agent `i` (it should feint and look elsewhere). */
  wasDenied(i) { return this.denied[i] === 1; }

  release(i) {
    const t = this.holds[i];
    if (t < 0) return;
    this.holds[i] = -1;
    this.lease[i] = 0;
    if (this.count[t] > 0) this.count[t]--;
  }

  /**
   * Advance by `dt` and, every 0.1 s, release/grant. `fighters` are the game's fighters in a fixed
   * order; a fighter is gated only if it is not `human`. Reads: alive, human, state, target,
   * rig.root.position. No allocation.
   */
  step(dt, fighters) {
    for (let i = 0; i < this.size; i++) {
      if (this.lease[i] > 0) this.lease[i] -= dt;
      if (this.cooldown[i] > 0) this.cooldown[i] -= dt;
    }
    this._acc += dt;
    if (this._acc < DECISION_SECS) return;
    this._acc -= DECISION_SECS;
    const n = Math.min(this.size, fighters.length);
    // 1. Releases.
    for (let i = 0; i < n; i++) {
      const f = fighters[i];
      const swinging = f.state === 'punch' || f.state === 'kick' || f.state === 'charge';
      if (this.holds[i] >= 0) {
        const t = this.holds[i];
        const target = fighters[t];
        const gone = !f.alive || !target?.alive || f.target !== target;
        const hurt = f.state === 'hitstun' || f.state === 'down' || f.state === 'ko' || f.state === 'getup';
        const finished = this.swung[i] === 1 && !swinging;            // hit, blocked or whiffed
        if (gone || hurt || finished) { this.release(i); this.cooldown[i] = finished ? 0.25 : 0.1; }
        else if (this.lease[i] <= 0 && !swinging) { this.release(i); this.cooldown[i] = DENY_COOLDOWN; }
      }
      this.swung[i] = swinging ? 1 : 0;
    }
    // 2. Grants. The starting agent rotates so no seat order is favoured; ties in range go in turn.
    this._turn = (this._turn + 1) % n;
    for (let k = 0; k < n; k++) {
      const i = (this._turn + k) % n;
      const f = fighters[i];
      this.denied[i] = 0;
      if (!f.alive || f.human || this.holds[i] >= 0) continue;
      const target = f.target;
      if (!target?.alive || this.cooldown[i] > 0) continue;
      const t = fighters.indexOf(target);
      if (t < 0 || t >= this.size) continue;
      const p = f.rig.root.position, q = target.rig.root.position;
      const dx = q.x - p.x, dz = q.z - p.z;
      if (dx * dx + dz * dz > STRIKE_RANGE * STRIKE_RANGE) continue;
      if (this.count[t] >= this.max) { this.denied[i] = 1; continue; }
      this.holds[i] = t;
      this.lease[i] = LEASE_SECS;
      this.count[t]++;
    }
  }
}
