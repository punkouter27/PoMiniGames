// rlLab.js — #17 Browser-local Evolution Strategies (ES) RL sandbox for PoEcosystem.
// Evaluates candidate INT8 policy perturbations in fast deterministic micro-rollouts
// with zero server training, returning hot-swappable .qmlp weights + survival curve diff.
import { createNeuralPolicyController, DEFAULT_POLICY_SPEC } from '../sim/behavior/neuralPolicy.js';
import { mulberry32 } from '../../platform/rng.js';

function cloneSpec(spec) {
  return {
    id: spec.id,
    layers: spec.layers.map((l) => ({
      inDim: l.inDim,
      outDim: l.outDim,
      scale: l.scale,
      activation: l.activation,
      weights: new Int8Array(l.weights),
      bias: new Float32Array(l.bias),
    })),
  };
}

/** Deterministic surrogate ecological rollout: measures survival, energy efficiency & threat avoidance. */
function evaluatePolicyFitness(spec, seed = 101, episodes = 6) {
  const ctrl = createNeuralPolicyController({ mode: 'neural', spec });
  const rng = mulberry32(seed);
  let totalReward = 0;

  for (let ep = 0; ep < episodes; ep++) {
    let health = 1.0;
    let hunger = 0.2;
    let thirst = 0.2;
    let stamina = 1.0;
    let survived = 0;

    for (let t = 0; t < 48; t++) {
      const threatNear = rng() < 0.22 ? 0.5 + rng() * 0.5 : 0;
      const smoke = rng() < 0.12 ? 0.4 + rng() * 0.6 : 0;
      const flood = rng() < 0.10 ? 0.3 + rng() * 0.5 : 0;
      const foodNear = rng();
      const waterNear = rng();
      const { probs } = ctrl.evaluate({
        hunger, thirst, health, threatNear, preyNear: rng() * 0.5,
        foodNear, waterNear, smoke, flood, stamina,
      });
      // Probs: [Flee, Hunt, Eat, Drink, Rest, Wander]
      const flee = probs[0]; const eat = probs[2]; const drink = probs[3]; const rest = probs[4];
      const hazard = Math.max(threatNear, smoke * 0.85, flood * 0.75);
      if (hazard > 0.4) health -= Math.max(0, (hazard - flee * 0.9) * 0.18);
      if (hunger > 0.35) hunger = Math.max(0, hunger - eat * foodNear * 0.35);
      if (thirst > 0.35) thirst = Math.max(0, thirst - drink * waterNear * 0.38);
      hunger = Math.min(1, hunger + 0.045);
      thirst = Math.min(1, thirst + 0.05);
      stamina = Math.max(0.05, Math.min(1, stamina + rest * 0.18 - 0.04));
      if (hunger >= 0.98 || thirst >= 0.98) health -= 0.14;
      if (health <= 0) break;
      survived++;
      totalReward += 0.2 + health * 0.1 - hunger * 0.05 - thirst * 0.05;
    }
    totalReward += survived * 0.05;
  }
  return Math.round((totalReward / episodes) * 100) / 100;
}

export function createBrowserRlLab(initialSpec = DEFAULT_POLICY_SPEC) {
  let generation = 0;
  let bestSpec = cloneSpec(initialSpec);
  const baselineReward = evaluatePolicyFitness(initialSpec, 101);
  let bestReward = baselineReward;
  const survivalCurve = [baselineReward];

  function evolveGeneration({ candidates = 6, sigma = 6, seed = 101 + generation * 31 } = {}) {
    generation++;
    const rng = mulberry32(seed);
    let improved = false;

    for (let c = 0; c < candidates; c++) {
      const cand = cloneSpec(bestSpec);
      cand.id = `eco-es-g${generation}-c${c}`;
      for (const layer of cand.layers) {
        for (let i = 0; i < layer.weights.length; i++) {
          if (rng() < 0.28) {
            const step = Math.round((rng() * 2 - 1) * sigma);
            layer.weights[i] = Math.max(-127, Math.min(127, layer.weights[i] + step));
          }
        }
      }
      const fit = evaluatePolicyFitness(cand, 101);
      if (fit > bestReward) {
        bestReward = fit;
        bestSpec = cand;
        improved = true;
      }
    }
    survivalCurve.push(bestReward);
    if (survivalCurve.length > 24) survivalCurve.shift();

    const ctrl = createNeuralPolicyController({ mode: 'neural', spec: bestSpec });
    return {
      generation,
      improved,
      policyId: bestSpec.id,
      baselineReward,
      bestReward,
      deltaPct: baselineReward > 0 ? Math.round(((bestReward - baselineReward) / baselineReward) * 1000) / 10 : 0,
      survivalCurve: survivalCurve.slice(),
      bytes: ctrl.exportBytes(),
      candidateSpec: cloneSpec(bestSpec),
    };
  }

  return {
    get generation() { return generation; },
    get bestReward() { return bestReward; },
    get baselineReward() { return baselineReward; },
    evolveGeneration,
  };
}
