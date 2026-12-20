// autonomyRegistry.js — Atomic AI / Autonomy / RL Parity Registry (A1–E2).
// Maps 10 atomic ideas evenly (2 per pillar) between Unreal Engine 5.8 (C++ / MuJoCo / local ONNX)
// and .NET 10 Blazor WASM (C# / Web Workers / local browser AI).
// Note: UNITE stays strictly owned by PoPunkouterSoftware (Unreal apps & PoRobotTrain only); never in this web app.

import { FrameDataGuardController, PurePursuitFrictionController } from './deterministicControl.js';
import { ResponseCurveUtilityScorer, FfaTargetUtilityEvaluator } from './utilitySelection.js';
import { BoundedGoapPlanner } from './planningAndFsm.js';
import { EpisodicWorkingMemory, OpponentHabitSketch } from './memoryStructures.js';
import { AI_FRAME_BUDGET_US, ConstraintActionShield, DoubleBufferedInferenceQueue, StagedCurriculumManager } from './asyncInferenceAndRl.js';

export const AI_PILLARS = Object.freeze([
    'rule_based',
    'priority_scoring',
    'path_goal_planning',
    'lightweight_memory',
    'background_ml_rl',
]);

export const AUTONOMY_MODULES = Object.freeze([
    {
        id: 'A1',
        pillar: 'rule_based',
        name: 'Frame-Exact Whiff-Punish & Guard-Level Arbiter',
        targetGames: ['PoFighter', 'PoBrawl'],
        budgetUs: 45,
        unreal58: { runtime: 'C++ / StateTree', module: 'UStateTree / FFightRuleArbiter', notes: 'Fixed-step physics callback' },
        dotnet10Wasm: { csharpPath: 'src/PoMiniGames.Shared/Games/PoBrawlRollbackSim.cs', jsPath: 'js/platform/ai/deterministicControl.js', workerMode: 'main-thread' },
        factory: (tier) => new FrameDataGuardController(tier ?? 'normal'),
    },
    {
        id: 'A2',
        pillar: 'rule_based',
        name: 'Constraint-Enforcing Safety Action Shield',
        targetGames: ['PoCabinet', 'PoMarbleRace', 'PoCapitol'],
        budgetUs: 25,
        unreal58: { runtime: 'C++ / MuJoCo', module: 'UActionShieldComponent', notes: 'Clamps continuous torque & joint-limit manifolds' },
        dotnet10Wasm: { csharpPath: 'src/PoMiniGames.Api/Features/PoCabinet/PoCabinetPhysics.cs', jsPath: 'js/platform/ai/asyncInferenceAndRl.js', workerMode: 'main-thread' },
        factory: () => new ConstraintActionShield(),
    },
    {
        id: 'B1',
        pillar: 'priority_scoring',
        name: 'Need-Curved Ecosystem & Market Utility Scorer',
        targetGames: ['PoEcosystem', 'PoMule'],
        budgetUs: 55,
        unreal58: { runtime: 'C++ / Mass AI', module: 'FUtilityConsideration (UCurveFloat)', notes: 'Evaluates entity fragments with hysteresis' },
        dotnet10Wasm: { csharpPath: 'src/PoMiniGames.Shared/Games/PoMule/PoMuleAi.cs', jsPath: 'js/platform/ai/utilitySelection.js', workerMode: 'main-thread-or-worker' },
        factory: (hysteresis) => new ResponseCurveUtilityScorer(hysteresis ?? 0.1),
    },
    {
        id: 'B2',
        pillar: 'priority_scoring',
        name: 'FFA Grudge & Finish-Threat Target Scorer',
        targetGames: ['PoBrawl', 'PoVoxelStrike'],
        budgetUs: 40,
        unreal58: { runtime: 'C++ / EQS', module: 'UEnvQueryTest', notes: 'Weighted proximity, HP finish & flank multiplier' },
        dotnet10Wasm: { csharpPath: 'src/PoMiniGames.Shared/Games/PoBrawlShared.cs', jsPath: 'js/platform/ai/utilitySelection.js', workerMode: 'main-thread' },
        factory: () => new FfaTargetUtilityEvaluator(),
    },
    {
        id: 'C1',
        pillar: 'path_goal_planning',
        name: 'Budgeted GOAP Colony & Crowd Breach Planner',
        targetGames: ['PoMule', 'PoCapitol'],
        budgetUs: 90,
        unreal58: { runtime: 'C++ / UE::Tasks', module: 'FGoapPlanner / UHTNComponent', notes: 'Async forward A* over compact bitmask states' },
        dotnet10Wasm: { csharpPath: 'src/PoMiniGames.Shared/Games/PoMule/PoMuleGoapPlanner.cs', jsPath: 'js/platform/ai/planningAndFsm.js', workerMode: 'worker-preferred' },
        factory: () => new BoundedGoapPlanner(),
    },
    {
        id: 'C2',
        pillar: 'path_goal_planning',
        name: 'Flow-Field & Racing-Line Spline Lookahead',
        targetGames: ['PoCabinet', 'PoRacer', 'PoMarbleRace'],
        budgetUs: 60,
        unreal58: { runtime: 'C++ / Mass Avoidance', module: 'NavFlowField / MPC Spline Follower', notes: 'Curvature braking & dynamic grip offset' },
        dotnet10Wasm: { csharpPath: 'src/PoMiniGames.Api/Features/PoCabinet/PoCabinetAiDriver.cs', jsPath: 'js/platform/ai/deterministicControl.js', workerMode: 'worker-or-main' },
        factory: () => new PurePursuitFrictionController(),
    },
    {
        id: 'D1',
        pillar: 'lightweight_memory',
        name: 'Exponential-Decay Player Habit Ring Buffer',
        targetGames: ['PoFighter', 'PoBrawl', 'ConnectFive'],
        budgetUs: 30,
        unreal58: { runtime: 'C++', module: 'TRingBuffer<FHabitSample, 32>', notes: 'Fixed-capacity habit table with exponential decay' },
        dotnet10Wasm: { csharpPath: 'src/PoMiniGames.Shared/Games/ConnectFiveShared.cs', jsPath: 'js/platform/ai/memoryStructures.js', workerMode: 'main-thread' },
        factory: () => new OpponentHabitSketch(),
    },
    {
        id: 'D2',
        pillar: 'lightweight_memory',
        name: 'Spatial Episodic Landmarks & Danger Memory',
        targetGames: ['PoEcosystem', 'PoVoxelStrike'],
        budgetUs: 35,
        unreal58: { runtime: 'C++ / AIPerception', module: 'TStaticArray Spatial Stimulus Store', notes: 'Time-decaying food/water/ambush coordinates' },
        dotnet10Wasm: { csharpPath: 'src/PoMiniGames.Shared/Games/PoEcosystemShared.cs', jsPath: 'js/platform/ai/memoryStructures.js', workerMode: 'worker-or-main' },
        factory: () => new EpisodicWorkingMemory(),
    },
    {
        id: 'E1',
        pillar: 'background_ml_rl',
        name: 'Double-Buffered Async ONNX/INT8 Policy Worker',
        targetGames: ['ConnectFive', 'PoBrawl', 'PoMarbleRace'],
        budgetUs: 60,
        unreal58: { runtime: 'Local ONNX / NNE', module: 'UNNEModelInstance (AsyncTask)', notes: 'DirectML/CPU inference; offline MuJoCo rollout' },
        dotnet10Wasm: { csharpPath: 'src/PoMiniGames.Shared/Games/PoMarbleRaceShared.cs', jsPath: 'js/platform/ai/policyWorker.js', workerMode: 'dedicated-web-worker' },
        factory: (opts) => new DoubleBufferedInferenceQueue(opts),
    },
    {
        id: 'E2',
        pillar: 'background_ml_rl',
        name: 'Paired-Seed Curriculum & PID Difficulty Director',
        targetGames: ['PoBrawl', 'PoFighter', 'PoRacer'],
        budgetUs: 20,
        unreal58: { runtime: 'C++ / MuJoCo', module: 'FPidDifficultyDirector', notes: '5-rung Elo curriculum gate (>55% paired win rate)' },
        dotnet10Wasm: { csharpPath: 'src/PoMiniGames.Shared/Games/PidDifficultyDirector.cs', jsPath: 'js/platform/ai/asyncInferenceAndRl.js', workerMode: 'main-thread' },
        factory: (stage) => new StagedCurriculumManager(stage ?? 1),
    },
]);

export function getAutonomyByPillar(pillar) {
    return AUTONOMY_MODULES.filter((m) => m.pillar === pillar);
}

export function assertAiFrameBudget(selectedIds = AUTONOMY_MODULES.map((m) => m.id)) {
    const selected = AUTONOMY_MODULES.filter((m) => selectedIds.includes(m.id));
    const totalUs = selected.reduce((sum, m) => sum + m.budgetUs, 0);
    return {
        totalUs,
        limitUs: AI_FRAME_BUDGET_US,
        withinBudget: totalUs <= AI_FRAME_BUDGET_US,
        count: selected.length,
    };
}
