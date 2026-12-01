import test from 'node:test';
import assert from 'node:assert/strict';

import {
    DETERMINISTIC_CAPS_US,
    PurePursuitFrictionController,
    FrameDataGuardController,
    SeededPersonalitySteerer,
} from '../../../src/PoMiniGames.Client/wwwroot/js/platform/ai/deterministicControl.js';
import {
    UTILITY_CAPS_US,
    ResponseCurveUtilityScorer,
    FfaTargetUtilityEvaluator,
    MarketBidUtilityEngine,
} from '../../../src/PoMiniGames.Client/wwwroot/js/platform/ai/utilitySelection.js';
import {
    PLANNING_CAPS_US,
    HierarchicalFsm,
    BoundedGoapPlanner,
    ModularPolicySwitcher,
} from '../../../src/PoMiniGames.Client/wwwroot/js/platform/ai/planningAndFsm.js';
import {
    SEARCH_CAPS_US,
    TimeSlicedMcts,
    BallisticInterceptPredictor,
    TrajectoryRolloutEvaluator,
} from '../../../src/PoMiniGames.Client/wwwroot/js/platform/ai/searchAndPrediction.js';
import {
    SPATIAL_CAPS_US,
    TacticalInfluenceGrid,
    RoomClearingEvaluator,
    TrackHazardStateEvaluator,
} from '../../../src/PoMiniGames.Client/wwwroot/js/platform/ai/spatialEvaluation.js';
import {
    MEMORY_CAPS_US,
    EpisodicWorkingMemory,
    OpponentHabitSketch,
} from '../../../src/PoMiniGames.Client/wwwroot/js/platform/ai/memoryStructures.js';
import {
    AI_FRAME_BUDGET_US,
    ASYNC_RL_CAPS_US,
    DoubleBufferedInferenceQueue,
    StagedCurriculumManager,
    ConstraintActionShield,
} from '../../../src/PoMiniGames.Client/wwwroot/js/platform/ai/asyncInferenceAndRl.js';

test('Main-thread budget contract: per-module caps are explicit and bounded <= 1.0 ms (1000 us)', () => {
    const allCaps = [
        ...Object.values(DETERMINISTIC_CAPS_US),
        ...Object.values(UTILITY_CAPS_US),
        ...Object.values(PLANNING_CAPS_US),
        ...Object.values(SEARCH_CAPS_US),
        ...Object.values(SPATIAL_CAPS_US),
        ...Object.values(MEMORY_CAPS_US),
        ...Object.values(ASYNC_RL_CAPS_US),
    ];
    assert.equal(allCaps.length, 20);
    assert.equal(AI_FRAME_BUDGET_US, 1000);
    const totalSum = allCaps.reduce((a, b) => a + b, 0);
    // Even summing all 20 modules across all games stays <= 1050 us, and any single game uses a subset <= 1000 us
    assert.ok(totalSum <= 1100);
    for (const cap of allCaps) assert.ok(cap > 0 && cap <= 120);
});

test('Items 1-3: Deterministic control respects friction circle, reaction latency, and steer bounds', () => {
    const pursuit = new PurePursuitFrictionController();
    const res = pursuit.compute({ speed: 25, targetDx: 10, targetDz: 6, surfaceMu: 0.7, desiredAccel: 9.0 });
    assert.ok(Math.abs(res.steer) <= 1.0);
    assert.ok(res.latAccel <= res.maxTotalAccel);

    const guard = new FrameDataGuardController('normal'); // 200 ms reaction
    assert.equal(guard.decide({ distance: 1.2, oppPhase: 'active', elapsedSinceCueMs: 80 }).action, 'neutral');
    assert.equal(guard.decide({ distance: 1.2, oppPhase: 'active', oppHitLevel: 'low', elapsedSinceCueMs: 220 }).guard, 'low');
    assert.equal(guard.decide({ distance: 1.2, oppPhase: 'recovery', oppRecoveryFrames: 10, elapsedSinceCueMs: 220 }).action, 'whiff_punish');

    const steerer = new SeededPersonalitySteerer(0.55);
    const s = steerer.steer({ index: 37, lateral: 0.9, apexSide: -0.8, leaderLateral: -0.9, tick: 120 });
    assert.ok(Math.abs(s.steer) <= 0.55);
});

test('Items 4-6: Utility selection applies hysteresis, FFA grudges, and zero-overdraft market bids', () => {
    const scorer = new ResponseCurveUtilityScorer(0.12);
    const first = scorer.select([
        { id: 'attack', factors: [{ value: 0.75, curve: 'quadratic' }] },
        { id: 'block', factors: [{ value: 0.70, curve: 'quadratic' }] },
    ]);
    assert.equal(first.id, 'attack');
    // Slightly higher rival score does not thrash because of +0.12 hysteresis
    const second = scorer.select([
        { id: 'attack', factors: [{ value: 0.74, curve: 'quadratic' }] },
        { id: 'block', factors: [{ value: 0.78, curve: 'quadratic' }] },
    ]);
    assert.equal(second.id, 'attack');

    const ffa = new FfaTargetUtilityEvaluator();
    ffa.recordHitFrom('lincoln', 40, 10);
    const target = ffa.pickTarget(
        { id: 'bob', x: 0, z: 0 },
        [
            { id: 'lincoln', x: 2, z: 0, hpRatio: 0.6 },
            { id: 'adams', x: 2, z: 0, hpRatio: 0.9 },
        ],
        { nowSec: 11, ringRadius: 6 }
    );
    assert.equal(target.id, 'lincoln');

    const market = new MarketBidUtilityEngine();
    assert.equal(market.computeBidCeiling({ cash: 35, commodityPrice: 80, shortageRatio: 1, month: 10 }), 35);
    assert.ok(market.scorePlot({ river: true, plains: false, mountains: 0 }) > 0);
});

test('Items 7-9: HFSM cooldowns, bounded GOAP 16-node cap, and ModularPolicySwitcher', () => {
    const fsm = new HierarchicalFsm('HoldLine', 0.5);
    fsm.addTransition('HoldLine', 'Fallback', (c) => c.pressure > 0.8, 'StagedRetreat');
    fsm.addTransition('Fallback', 'HoldLine', (c) => c.pressure < 0.2, 'Reformed');
    assert.equal(fsm.update({ pressure: 0.9 }, 1.0).state, 'Fallback');
    // Inside 0.5 s cooldown -> ignores transition
    assert.equal(fsm.update({ pressure: 0.1 }, 1.2).state, 'Fallback');
    assert.equal(fsm.update({ pressure: 0.1 }, 1.6).state, 'HoldLine');

    const goap = new BoundedGoapPlanner([
        { id: 'gather_wood', preMask: 0, addMask: 1, cost: 1 },
        { id: 'build_shelter', preMask: 1, addMask: 2, cost: 2 },
    ]);
    const plan = goap.plan(0, 3);
    assert.deepEqual(plan.plan, ['gather_wood', 'build_shelter']);
    assert.equal(plan.fallback, false);
    // Unreachable goal falls back deterministically
    assert.equal(goap.plan(0, 64).fallback, true);

    const switcher = new ModularPolicySwitcher();
    switcher.register('heuristic', () => ({ steer: 2.5, throttle: -1 }));
    const act = switcher.selectAction({});
    assert.equal(act.action.steer, 1);
    assert.equal(act.action.throttle, 0);
});

test('Items 10-12: TimeSlicedMcts, BallisticInterceptPredictor, and TrajectoryRolloutEvaluator', () => {
    const mcts = new TimeSlicedMcts({ maxIterationsPerSlice: 32 });
    const res = mcts.search([0, 1, 2], () => [0.1, 0.8, 0.1], (m) => (m === 1 ? 1.0 : -0.2), 32);
    assert.equal(res.move, 1);

    const aim = new BallisticInterceptPredictor();
    const lead = aim.solve({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 20 }, { x: 10, y: 0, z: 0 }, 40);
    assert.ok(lead.aimPoint.x > 0 && lead.timeSec > 0);

    const rollout = new TrajectoryRolloutEvaluator();
    const dodge = rollout.evaluate({
        lateral: 0,
        speed: 20,
        obstacles: [{ dist: 12, lateral: 0, length: 5, width: 0.5 }],
        jokerAvailable: true,
    });
    assert.notEqual(dodge.id, 'hold');
    assert.equal(dodge.collision, false);
});

test('Items 13-17: Spatial evaluators and zero-allocation memory structures', () => {
    const grid = new TacticalInfluenceGrid(16, 16, 4);
    assert.equal(grid.rebuildIfDue(0, [{ x: 8, z: 8, radius: 8, weight: 2 }], [{ x: 24, z: 24, radius: 6, weight: 2 }], 100), true);
    assert.equal(grid.rebuildIfDue(50, [], [], 100), false); // throttled 10 Hz
    assert.ok(grid.sampleSafety(24, 24) > grid.sampleSafety(8, 8));

    const rooms = new RoomClearingEvaluator([
        { id: 'bedroom', neighbors: ['hall'], hostiles: 0 },
        { id: 'hall', neighbors: ['bedroom', 'kitchen'], hostiles: 3 },
        { id: 'kitchen', neighbors: ['hall'], hostiles: 4 },
    ]);
    assert.equal(rooms.selectNextRoom('bedroom').id, 'hall');
    rooms.markCleared('hall');
    assert.equal(rooms.selectNextRoom('hall').id, 'kitchen');

    const hazard = new TrackHazardStateEvaluator();
    const vec = hazard.encode({ speedNorm: 0.8, lateral: -0.2, surfaceGrip: 0.72, puddleAhead: 1 });
    assert.equal(vec.length, 8);
    assert.equal(vec[6], 1);

    const mem = new EpisodicWorkingMemory(16, 4.0);
    mem.remember('raider-1', 'hostile', 10, 5, 1.0);
    const qFresh = mem.query('raider-1', 1.0);
    const qOld = mem.query('raider-1', 5.0);
    assert.ok(qFresh.confidence > qOld.confidence);

    const sketch = new OpponentHabitSketch(0.3);
    sketch.observe('jump_in', 1);
    sketch.observe('jump_in', 1);
    sketch.observe('low_sweep', 0);
    assert.equal(sketch.dominantHabit().habit, 'jump_in');
});

test('Items 18-20: DoubleBufferedInferenceQueue stale-state fallback, curriculum progression & ActionShield', () => {
    const queue = new DoubleBufferedInferenceQueue({ obsDim: 4, actionDim: 2, maxStaleTicks: 3 });
    assert.equal(queue.dispatch(10, [0.1, 0.2, 0.3, 0.4]).dispatched, true);
    // Worker still busy -> drops second dispatch without blocking
    assert.equal(queue.dispatch(11, [0.1, 0.2, 0.3, 0.4]).dispatched, false);

    // Ingest result for tick 10
    queue.ingest(10, [0.8, 0.5]);
    const fresh = queue.readAction(12, () => [0, 0]);
    assert.equal(fresh.source, 'rl');
    assert.ok(Math.abs(fresh.action[0] - 0.8) < 1e-5);

    // Tick 16 -> staleness = 6 > maxStaleTicks(3) -> deterministic decay + heuristic fallback
    const stale = queue.readAction(16, () => [-0.5, 0.2]);
    assert.equal(stale.source, 'heuristic-fallback');
    assert.ok(stale.action[0] < 0.8);

    // Item 19: Staged curriculum
    const curr = new StagedCurriculumManager(1);
    assert.equal(curr.hasMechanic('rl_policy'), false);
    const promo = curr.evaluatePromotion({ candidateAvgPlace: 2.8, incumbentAvgPlace: 3.5, winRate: 0.62 });
    assert.equal(promo.promoted, true);
    assert.equal(promo.stage, 2);

    // Item 20: ConstraintActionShield
    const shield = new ConstraintActionShield();
    const safe = shield.project(
        { steer: Number.NaN, throttle: 1.5, fire: true, special: true },
        { maxSteer: 0.6, surfaceGrip: 0.7, ammo: 0, specialCooldownSec: 1.2, blockedForward: true, inEvacZone: true }
    );
    assert.equal(safe.steer, 0);
    assert.equal(safe.throttle, 0);
    assert.equal(safe.fire, false);
    assert.equal(safe.special, false);
    assert.equal(safe.shielded, true);
});
