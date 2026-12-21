import test from 'node:test';
import assert from 'node:assert/strict';

import {
    deterministicSeedOrder,
    BrawlBracketScheduler,
    BrawlSimSpeedController,
    BrawlMatchLifecycle,
} from '../../../src/PoMiniGames.Client/wwwroot/js/pobrawl/bracketEngine.js';
import {
    VOICE_EMOTIONS,
    VOICE_INTENSITIES,
    magnitudeToIntensityTier,
    formatVoiceAssetKey,
    validateVoiceAssetKey,
    validateAudioIngestMetadata,
    synthesizeEmotionFallback,
    BrawlVoiceMatrix,
} from '../../../src/PoMiniGames.Client/wwwroot/js/pobrawl/voiceMatrix.js';
import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { AiController } from '../../../src/PoMiniGames.Client/wwwroot/js/pobrawl/ai.js';
import {
    COUNT, riseOdds, planDramaticCount, createGetUpStruggle, stepGetUpEffort, groggyDuration,
} from '../../../src/PoMiniGames.Client/wwwroot/js/pobrawl/knockdown.js';

test('Deliverables 1-3: Single/double/FFA brackets with BYEs, fixed-step speed controller, and decoupled lifecycle hooks', () => {
    assert.deepEqual(deterministicSeedOrder(8), [1, 8, 4, 5, 2, 7, 3, 6]);

    // Single-elimination with 6 entrants -> 2 BYEs in R1
    const entrants = [
        { id: 'lincoln', elo: 1400 },
        { id: 'washington', elo: 1350 },
        { id: 'roosevelt', elo: 1300 },
        { id: 'jefferson', elo: 1250 },
        { id: 'kennedy', elo: 1220 },
        { id: 'reagan', elo: 1200 },
    ];
    const single = new BrawlBracketScheduler(entrants, 'single-elimination');
    assert.equal(single.matches.filter((m) => m.isBye).length, 2);
    while (!single.champion) {
        const pending = single.getPendingMatches();
        assert.ok(pending.length > 0);
        single.reportResult(pending[0].id, pending[0].p1);
    }
    assert.equal(single.champion, 'lincoln');

    // Double-elimination spawns losers bracket & grand final
    const dbl = new BrawlBracketScheduler(entrants.slice(0, 4), 'double-elimination');
    while (!dbl.champion) {
        const pending = dbl.getPendingMatches();
        assert.ok(pending.length > 0);
        dbl.reportResult(pending[0].id, pending[0].p1);
    }
    assert.ok(dbl.losersMatches.length > 0);
    assert.ok(dbl.grandFinal !== null);

    // FFA format
    const ffa = new BrawlBracketScheduler(entrants, 'free-for-all');
    ffa.reportResult('FFA-R1', 'roosevelt', ['roosevelt', 'lincoln']);
    assert.equal(ffa.champion, 'roosevelt');

    // Speed controller: 0.5x, 1x, 2x, 4x, headless produce identical fixedDt ticks
    const slowCtrl = new BrawlSimSpeedController(1 / 60);
    slowCtrl.setSpeed(0.5);
    const fastCtrl = new BrawlSimSpeedController(1 / 60);
    fastCtrl.setSpeed(4);
    let slowTicks = 0; let fastTicks = 0;
    for (let i = 0; i < 8; i++) slowCtrl.advance(1 / 60, () => { slowTicks++; });
    fastCtrl.advance(1 / 60, () => { fastTicks++; });
    assert.equal(slowTicks, 4);
    assert.equal(fastTicks, 4);

    const headlessCtrl = new BrawlSimSpeedController(1 / 60);
    headlessCtrl.setSpeed('headless');
    let headlessSteps = 0;
    headlessCtrl.fastForward(100, () => { headlessSteps++; }, (t) => t >= 25);
    assert.equal(headlessSteps, 25);

    // Lifecycle hooks
    const hooks = new BrawlMatchLifecycle();
    const events = [];
    hooks.on('onMatchStart', (p) => events.push(`start:${p.id}`));
    hooks.on('onRoundEnd', (p) => events.push(`round:${p.round}`));
    hooks.on('onMatchComplete', (p) => events.push(`done:${p.winner}`));
    hooks.emitMatchStart({ id: 'M1' });
    hooks.emitRoundEnd({ round: 1 });
    hooks.emitMatchComplete({ winner: 'lincoln' });
    assert.deepEqual(events, ['start:M1', 'round:1', 'done:lincoln']);
});

test('Deliverables 10-15: 5x5 voice/SFX matrix naming, ingestion spec, O(1) lookup, synth fallback & priority preemption', () => {
    assert.equal(VOICE_EMOTIONS.length, 5);
    assert.equal(VOICE_INTENSITIES.length, 5);
    assert.equal(magnitudeToIntensityTier(0.05), '01');
    assert.equal(magnitudeToIntensityTier(0.95), '05');

    // Deterministic naming contract
    const key = formatVoiceAssetKey('VOX', 'abraham_lincoln', 'Celebrate', 5);
    assert.equal(key, 'VOX_AbrahamLincoln_Celebrate_05');
    assert.equal(validateVoiceAssetKey(key), true);
    assert.equal(validateVoiceAssetKey('BAD_lincoln_Happy_6'), false);

    // Ingestion validation (.ogg/.wav, 48 kHz, -16 LUFS, -1.0 dBTP)
    assert.equal(validateAudioIngestMetadata({
        extension: '.ogg', sampleRateHz: 48000, integratedLufs: -16.0, truePeakDbtp: -1.2,
    }).valid, true);
    assert.equal(validateAudioIngestMetadata({
        extension: '.mp3', sampleRateHz: 44100, integratedLufs: -9.0, truePeakDbtp: 0.0,
    }).valid, false);

    // O(1) boot manifest lookup + procedural fallback + concurrency/cooldown/priority preemption
    const matrix = new BrawlVoiceMatrix({ maxConcurrent: 2, cooldownMs: 500 });
    matrix.loadManifest([
        { key: 'VOX_Lincoln_Celebrate_05', url: '/audio/pobrawl/VOX_Lincoln_Celebrate_05.ogg', exists: true },
    ]);

    // Low-intensity chatter from two entities fills maxConcurrent = 2
    const c1 = matrix.trigger({ entityId: 'nixon', emotion: 'Insult', magnitude: 0.2, nowMs: 100 });
    const c2 = matrix.trigger({ entityId: 'adams', emotion: 'Angry', magnitude: 0.3, nowMs: 120 });
    assert.equal(c1.played, true);
    assert.equal(c1.mode, 'procedural-fallback');
    assert.ok(c1.synth.pcm.length > 1000);
    assert.equal(c2.played, true);

    // Same entity within 500 ms cooldown -> rejected for low-intensity chatter
    const spam = matrix.trigger({ entityId: 'nixon', emotion: 'Insult', magnitude: 0.2, nowMs: 200 });
    assert.equal(spam.played, false);
    assert.equal(spam.reason, 'cooldown');

    // Low-intensity third entity blocked by concurrency cap
    const blocked = matrix.trigger({ entityId: 'carter', emotion: 'Happy', magnitude: 0.2, nowMs: 220 });
    assert.equal(blocked.played, false);
    assert.equal(blocked.reason, 'concurrency-limit');

    // High-intensity (05) cue preempts lower-intensity chatter and hits O(1) manifest asset
    const ko = matrix.trigger({ entityId: 'lincoln', emotion: 'Celebrate', magnitude: 0.98, nowMs: 250 });
    assert.equal(ko.played, true);
    assert.equal(ko.mode, 'asset');
    assert.equal(ko.tier, '05');
    assert.equal(ko.preemptedKey, 'VOX_Nixon_Insult_01');

    // Direct synth check
    const synth = synthesizeEmotionFallback('Hurt', '04', 48000);
    assert.equal(synth.sampleRate, 48000);
    assert.ok(synth.pcm.length > 4800);
});

test('PB10b: AiController deterministic fallback, Wave 2 helpers wired, tick latency < 1 ms, and FFA grudge/brain active', () => {
    const baseCtx = (i) => ({
        dt: 1 / 60,
        distance: 1.4 + (i % 5) * 0.25,
        kickRange: 1.85,
        grabReach: 1.15,
        backRoom: i % 40 < 10 ? 0.6 : 3.0,
        sideRoomPos: 2.5,
        sideRoomNeg: 1.2,
        ropeDist: i % 40 < 10 ? 0.6 : 3.0,
        selfState: 'idle',
        selfHp: 0.85,
        opponentHp: 0.72,
        selfExhausted: false,
        opponentExhausted: false,
        opponentFloored: i % 50 === 0,
        opponentRiseIn: i % 50 === 0 ? 0.45 : 0,
        opponentState: i % 7 === 0 ? 'block' : 'idle',
        opponentWindup: i % 13 === 0,
        opponentActive: i % 17 === 0,
        opponentRecover: i % 19 === 0,
        opponentBlockStun: i % 23 === 0 ? 0.22 : 0,
        opponentCharging: false,
        canSuper: true,
        superMeterFull: i % 37 === 0,
        ownAttacks: { punch: { windup: 0.08, cancelInto: { kick: 0.12 } }, kick: { windup: 0.14 } },
    });

    // Deterministic fallback when rng argument is omitted
    const a1 = new AiController(10, null, 'lincoln');
    const a2 = new AiController(10, null, 'lincoln');
    for (let i = 0; i < 120; i++) {
        const ctx = baseCtx(i);
        assert.deepEqual(a1.update(ctx), a2.update(ctx));
    }

    // Ring-control bias avoids corner self-trapping when backed near ropes
    const cornerAi = new AiController(8, null, 'washington');
    const cornerIntent = cornerAi.update({
        ...baseCtx(1),
        distance: 2.6,
        backRoom: 0.5,
        ropeDist: 0.5,
        sideRoomPos: 3.0,
        sideRoomNeg: 0.4,
        opponentState: 'block',
    });
    assert.equal(cornerIntent.side, 1);

    // Defensive super fires on incoming charge when meter is full
    const supAi = new AiController(10, null, 'trump');
    const supIntent = supAi.update({
        ...baseCtx(1),
        canSuper: true,
        superMeterFull: true,
        opponentCharging: true,
    });
    assert.equal(supIntent.super, true);

    // Oki guard suppresses wasted attacks over floored opponent
    const okiAi = new AiController(12, null, 'lincoln');
    const okiIntent = okiAi.update({
        ...baseCtx(1),
        opponentFloored: true,
        opponentRiseIn: 0.4,
    });
    assert.equal(!!okiIntent.punch, false);
    assert.equal(!!okiIntent.kick, false);

    // Bounded tick latency across rungs 1, 8, 16 (p99 < 1.0 ms)
    const times = [];
    for (const rung of [1, 8, 16]) {
        const bot = new AiController(rung, null, 'lincoln');
        for (let i = 0; i < 670; i++) {
            const ctx = baseCtx(i);
            const t0 = performance.now();
            bot.update(ctx);
            times.push(performance.now() - t0);
        }
    }
    times.sort((x, y) => x - y);
    const p99 = times[Math.floor(times.length * 0.99)];
    assert.ok(p99 < 1.0, `Expected AI p99 < 1.0 ms, got ${p99.toFixed(4)} ms`);

    // Static wiring check: FFA grudge writer/decay & utility brain + PoBrawl Wave 2 helpers active
    const ffaSrc = readFileSync(new URL('../../../src/PoMiniGames.Client/wwwroot/js/pobrawl/ffaMode.js', import.meta.url), 'utf8');
    assert.match(ffaSrc, /defender\.ffaGrudge\[attacker\.ffaIdx\]\s*=/);
    assert.match(ffaSrc, /f\.ffaGrudge\[j\]\s*=\s*Math\.max\(0,/);
    assert.match(ffaSrc, /createFfaUtilityBrain/);
    assert.match(ffaSrc, /targetEval\?\.pickTarget/);

    // Downed-fighter full-body capsule clearance: floored fighters stay planted while standing fighters step around legs
    const gameSrc = readFileSync(new URL('../../../src/PoMiniGames.Client/wwwroot/js/pobrawl/game.js', import.meta.url), 'utf8');
    assert.match(gameSrc, /export function pushAroundDowned\(/);
    assert.match(gameSrc, /const DOWN_CAPSULE_HALF = 0\.72;/);
    assert.match(gameSrc, /const DOWN_CAPSULE_RADIUS = 0\.55;/);
    assert.match(gameSrc, /if \(aDown && !bDown\)\s*\{\s*pushAroundDowned\(fA, pb\);/);
    assert.match(gameSrc, /fA\.state !== 'down' && fB\.state !== 'down'/);

    // Behavioral check on the extracted pure pushAroundDowned helper
    const fnMatch = gameSrc.match(/export function pushAroundDowned\(downFighter, standPos\) \{[\s\S]*?\n\}/);
    assert.ok(fnMatch, 'pushAroundDowned helper found');
    const pushFn = new Function(
        'DOWN_CAPSULE_HALF', 'DOWN_CAPSULE_RADIUS',
        `${fnMatch[0].replace('export ', '')} return pushAroundDowned;`,
    )(0.72, 0.55);
    const downed = { rigBody: { position: { x: 0, z: 0 } }, rig: { root: { rotation: { y: 0 }, scale: { x: 1 } } } };
    // Approaching outstretched feet (+1.0 m along facing axis)
    const feetPos = { x: 0, z: 1.0 };
    assert.equal(pushFn(downed, feetPos), true);
    assert.equal(downed.rigBody.position.x, 0);
    assert.equal(downed.rigBody.position.z, 0);
    assert.ok(feetPos.z >= 0.72 + 0.55 - 1e-6, `Expected feet clearance >= 1.27, got ${feetPos.z}`);
    // Approaching torso side (0.35 m perpendicular)
    const sidePos = { x: 0.35, z: 0 };
    assert.equal(pushFn(downed, sidePos), true);
    assert.equal(downed.rigBody.position.x, 0);
    assert.equal(downed.rigBody.position.z, 0);
    assert.ok(Math.abs(sidePos.x) >= 0.55 - 1e-6, `Expected side clearance >= 0.55, got ${sidePos.x}`);
});

test('Knockdown realism 1-10: cumulative fatigue, false starts, interactive struggle, groggy window, and live hooks', () => {
    assert.equal(COUNT.tkoKnockdowns, 3);

    // #4 Cumulative fatigue lowers riseOdds monotonically
    const fresh = riseOdds(20, { roundKnockdowns: 0, hpRatio: 1.0, headDmg: 0, legDmg: 0 });
    const tired = riseOdds(20, { roundKnockdowns: 1, hpRatio: 0.4, headDmg: 50, legDmg: 40 });
    assert.ok(tired < fresh, `Expected tired odds (${tired}) < fresh (${fresh})`);

    // #3 Dramatic false-start collapse scheduled on heavy / repeat knockdowns
    const seq = [0.02, 0.8, 0.1];
    let idx = 0;
    const plan = planDramaticCount(28, () => seq[idx++ % seq.length], { roundKnockdowns: 1, hpRatio: 0.5 });
    assert.ok(plan.riseAt !== null);
    assert.ok(plan.stumbleAt !== null && plan.stumbleAt < plan.riseAt);

    // #1 Interactive get-up meter: sweet spot boosts effort, miss slips, fills to ready
    const s = createGetUpStruggle(25, { roundKnockdowns: 0, hpRatio: 0.8 });
    s.cursor = 0.5;
    s.phase = 0;
    stepGetUpEffort(s, 0.001, true);
    assert.equal(s.lastHit, 'good');
    const afterGood = s.effort;
    s.cooldown = 0;
    s.phase = Math.PI / 2; // cursor = 1.0 (far miss)
    stepGetUpEffort(s, 0.0001, true);
    assert.equal(s.lastHit, 'slip');
    assert.ok(s.effort < afterGood);
    s.effort = 0.85;
    s.cooldown = 0;
    s.phase = 0;
    stepGetUpEffort(s, 0.0001, true);
    assert.equal(s.ready, true);

    // #5 Post-rise groggy duration scales with late counts
    assert.equal(groggyDuration(3), 0);
    assert.ok(groggyDuration(8) > 1.5);
    assert.ok(groggyDuration(10) <= 2.5);

    // Static live-wiring verification for #2, #4, #6, #8, #9, #10
    const tickSrc = readFileSync(new URL('../../../src/PoMiniGames.Client/wwwroot/js/pobrawl/fighterTick.js', import.meta.url), 'utf8');
    const gameSrc = readFileSync(new URL('../../../src/PoMiniGames.Client/wwwroot/js/pobrawl/game.js', import.meta.url), 'utf8');
    const audioSrc = readFileSync(new URL('../../../src/PoMiniGames.Client/wwwroot/js/pobrawl/audio.js', import.meta.url), 'utf8');
    assert.match(tickSrc, /COUNT\.tkoKnockdowns/);
    assert.match(tickSrc, /DOUBLE KNOCKDOWN!/);
    assert.match(tickSrc, /setDownProgress/);
    assert.match(gameSrc, /SAVED BY THE BELL!/);
    assert.match(audioSrc, /refCount\(/);
    assert.match(audioSrc, /heartbeatPulse\(/);
});
