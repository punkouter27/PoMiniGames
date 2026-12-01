import test from 'node:test';
import assert from 'node:assert/strict';

import {
    deterministicSeedOrder,
    BrawlBracketScheduler,
    BrawlSimSpeedController,
    BrawlMatchLifecycle,
} from '../../../src/PoMiniGames.Client/wwwroot/js/pobrawl/bracketEngine.js';
import {
    BRAWL_SCHEMA_VERSION,
    BASE_ELO,
    calculateElo,
    migrateBrawlSave,
    BrawlPersistenceStore,
} from '../../../src/PoMiniGames.Client/wwwroot/js/pobrawl/brawlPersistence.js';
import {
    EMPTY_SLOT_STATES,
    validateRosterManifest,
    buildRosterSlots,
} from '../../../src/PoMiniGames.Client/wwwroot/js/pobrawl/rosterManifest.js';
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

test('Deliverables 4-6: Versioned persistence, atomic swap + backup recovery, Elo math, and v1->v2 migration', () => {
    // Elo boundary conditions
    const even = calculateElo(BASE_ELO, BASE_ELO, 1, 32);
    assert.equal(even.deltaA, 16);
    assert.equal(even.deltaB, -16);
    const draw = calculateElo(1200, 1200, 0.5, 32);
    assert.equal(draw.deltaA, 0);
    const floorClamp = calculateElo(100, 2900, 0, 32);
    assert.equal(floorClamp.newA, 100);

    // v1 -> v2 migration
    const migrated = migrateBrawlSave({ version: 1, ratings: { lincoln: 1410, nixon: 1180 } });
    assert.equal(migrated.schema_version, BRAWL_SCHEMA_VERSION);
    assert.equal(migrated.agents.lincoln.elo, 1410);

    // Atomic write-and-swap + backup rotation + corruption recovery
    const backing = new Map();
    const storage = {
        getItem: (k) => (backing.has(k) ? backing.get(k) : null),
        setItem: (k, v) => backing.set(k, v),
        removeItem: (k) => backing.delete(k),
    };
    const store = new BrawlPersistenceStore({ storageKey: 'test-brawl', storage });
    store.recordMatch({ id: 'M1', agentA: 'lincoln', agentB: 'nixon', scoreA: 1, damageA: 100, damageB: 45 });
    store.recordMatch({ id: 'M2', agentA: 'lincoln', agentB: 'nixon', scoreA: 1, damageA: 100, damageB: 30 });
    assert.equal(store.state.agents.lincoln.streak, 2);
    assert.equal(store.state.schema_version, BRAWL_SCHEMA_VERSION);
    assert.ok(backing.has('test-brawl.bak1'));

    // Corrupt primary save -> must automatically recover from bak1
    backing.set('test-brawl', '{corrupted-json!!!');
    const recovered = store.load();
    assert.equal(recovered.recoveredFrom, 'bak1');
    assert.equal(recovered.state.agents.lincoln.wins, 1);
});

test('Deliverables 7-9: Dynamic roster manifest validation, empty-slot states, and live metadata', () => {
    const manifest = {
        agents: [
            { id: 'lincoln', name: 'Lincoln', elo: 1420, archetype: 'counter', status: 'Ready' },
            { id: 'lincoln', name: 'Duplicate' }, // rejected duplicate
            { id: 'roosevelt', name: 'Roosevelt', elo: 1380, archetype: 'pressure', status: 'Ready' },
        ],
    };
    const val = validateRosterManifest(manifest);
    assert.equal(val.valid, false);
    assert.equal(val.agents.length, 2);

    const grid = buildRosterSlots(manifest, {
        totalSlots: 6,
        lockedSlotIndices: [3, 4],
        loadingSlotIndices: [5],
    });
    assert.equal(grid.slots.length, 6);
    assert.equal(grid.slots[0].metadata.eloBadge, '1420 Elo');
    assert.equal(grid.slots[0].metadata.archetype, 'counter');
    assert.equal(grid.slots[2].state, EMPTY_SLOT_STATES.UNASSIGNED);
    assert.equal(grid.slots[3].state, EMPTY_SLOT_STATES.LOCKED);
    assert.equal(grid.slots[5].state, EMPTY_SLOT_STATES.LOADING);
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
