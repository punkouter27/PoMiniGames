import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
    HudAutoRecedeController,
    updateTelemetryCounter,
    StandingsTowerAnimator,
    GridFocusGlider,
    setGpuProgressBar,
    TelemetrySparklineRenderer,
} from '../../../src/PoMiniGames.Client/wwwroot/js/platform/polish/uiPolish.js';
import {
    SHADER_BUDGETS,
    createGlassRefractionShader,
    createFluidSurfaceShader,
    createVolumetricSmokeShader,
    createWetnessRipplePass,
    InstancedSparkPool,
    createHitFlashMotionPass,
} from '../../../src/PoMiniGames.Client/wwwroot/js/platform/polish/shaderVfxSuite.js';
import {
    SurfaceContactSynth,
    EnergyModalImpactBank,
    AdaptiveTensionDirector,
    SpatialZoneMorpher,
} from '../../../src/PoMiniGames.Client/wwwroot/js/platform/polish/reactiveAudioSuite.js';

function makeMockEl() {
    const attrs = new Map();
    const vars = new Map();
    return {
        textContent: '',
        setAttribute(k, v) { attrs.set(k, v); },
        getAttribute(k) { return attrs.get(k); },
        style: {
            setProperty(k, v) { vars.set(k, v); },
            getPropertyValue(k) { return vars.get(k); },
        },
    };
}

test('CSS Contract (Items 1-10): po-polish.css uses GPU-composited transitions, zero hex literals, and reduced-motion override', () => {
    const css = fs.readFileSync(path.resolve('src/PoMiniGames.Client/wwwroot/css/po-polish.css'), 'utf8');
    // No hex colour literals (uses var(--po-*) tokens only)
    assert.equal(/#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3})\b/.test(css), false);
    // Reduced motion contract
    assert.ok(css.includes(':root[data-motion="reduce"]'));
    // Must not transition layout-thrashing properties
    const transitions = css.match(/transition\s*:[^;]+;/g) || [];
    assert.ok(transitions.length >= 10);
    for (const rule of transitions) {
        assert.equal(/\b(width|height|top|left|right|bottom|margin|padding|max-height)\b/.test(rule), false, `Layout-thrashing transition found: ${rule}`);
    }
});

test('Items 1-2: HudAutoRecedeController and tabular telemetry pulse', () => {
    const rail = makeMockEl();
    const hud = new HudAutoRecedeController(rail, 2500);
    hud.noteActivity(1000);
    assert.equal(hud.tick(2000), false);
    assert.equal(hud.tick(3600), true);
    assert.equal(rail.getAttribute('data-hud-receded'), 'true');
    hud.noteActivity(3700);
    assert.equal(rail.getAttribute('data-hud-receded'), 'false');

    const numEl = makeMockEl();
    const res = updateTelemetryCounter(numEl, '01:24.8', true);
    assert.equal(res.pulsed, true);
    assert.equal(numEl.textContent, '01:24.8');
    assert.equal(numEl.getAttribute('data-pulse'), 'true');
});

test('Items 4, 8, 9, 10: StandingsTowerAnimator, GridFocusGlider, GPU progress bar & sparkline throttle', () => {
    const rA = { id: 'p1', element: makeMockEl(), deltaElement: makeMockEl() };
    const rB = { id: 'p2', element: makeMockEl(), deltaElement: makeMockEl() };
    const tower = new StandingsTowerAnimator(32);
    tower.update([rA, rB]);
    const deltas = tower.update([rB, rA]);
    assert.equal(deltas[0].id, 'p2');
    assert.equal(deltas[0].delta, 1);
    assert.equal(rB.element.style.getPropertyValue('--po-rank'), '0');
    assert.equal(rB.deltaElement.textContent, '+1');

    const gliderEl = makeMockEl();
    const glider = new GridFocusGlider({ cols: 4, cellWidth: 80, cellHeight: 80, gap: 10, element: gliderEl });
    const pos = glider.moveToIndex(5);
    assert.deepEqual({ x: pos.x, y: pos.y }, { x: 90, y: 90 });
    assert.equal(gliderEl.style.getPropertyValue('--po-gx'), '90px');

    const bar = makeMockEl();
    assert.equal(setGpuProgressBar(bar, 0.75), 0.75);
    assert.equal(bar.style.getPropertyValue('--po-progress'), '0.7500');

    const spark = new TelemetrySparklineRenderer(30, 100);
    assert.equal(spark.push(14.2, 0), true);
    assert.equal(spark.push(15.1, 40), false); // throttled under 100 ms
    assert.equal(spark.push(16.0, 110), true);
    const fillEl = makeMockEl();
    assert.ok(spark.setBudgetBarFill(fillEl, 8.335, 16.67) >= 0.49);
});

test('Items 11-16: Real-time shaders enforce bounded ALU, tap, step, and reduced-motion budgets', () => {
    const glassHigh = createGlassRefractionShader('high');
    const glassLow = createGlassRefractionShader('low');
    assert.ok(glassHigh.budget.maxAlu <= 48 && glassHigh.budget.textureTaps === 3);
    assert.equal(glassLow.budget.textureTaps, 0);

    const fluid = createFluidSurfaceShader('high');
    assert.ok(fluid.budget.maxAlu <= 36 && fluid.budget.jacobiIters <= 8);

    const smokeHigh = createVolumetricSmokeShader('high');
    const smokeMed = createVolumetricSmokeShader('medium');
    assert.equal(smokeHigh.budget.maxSteps, 12);
    assert.equal(smokeMed.budget.maxSteps, 6);
    assert.ok(smokeHigh.phase(0.8) > smokeHigh.phase(-0.8)); // forward scattering

    const wet = createWetnessRipplePass('high');
    assert.equal(wet.budget.extraTargets, 0);
    assert.ok(wet.budget.maxAlu <= 32);

    const pool = new InstancedSparkPool('medium');
    assert.equal(pool.capacity, SHADER_BUDGETS.instancedSparks.medium.maxParticles);
    pool.emit(0, 1, 0, 2, 5, 0, 0.2);
    assert.equal(pool.step(0.05), 1);
    assert.equal(pool.step(0.25), 0);

    const hitReduced = createHitFlashMotionPass('high', true);
    assert.equal(hitReduced.budget.blurTaps, 0);
    hitReduced.triggerHitFlash(1.0);
    assert.ok(hitReduced.step(0.04) < 1.0);
});

test('Items 17-20: Procedural & reactive audio scales by velocity, kinetic energy, tension, and Doppler', () => {
    // Item 17: SurfaceContactSynth
    const contact = new SurfaceContactSynth(0.075);
    const slow = contact.evaluate({ speed: 2, slipRatio: 0.05, surface: 'tarmac' });
    const fastSlip = contact.evaluate({ speed: 20, slipRatio: 0.65, surface: 'tarmac' });
    assert.ok(fastSlip.rollModHz > slow.rollModHz);
    assert.ok(fastSlip.squealGain > slow.squealGain);

    // Item 18: EnergyModalImpactBank + voice stealing
    const bank = new EnergyModalImpactBank(2);
    const soft = bank.trigger({ mass: 0.2, impactSpeed: 1, material: 'glass', nowMs: 10 });
    const med = bank.trigger({ mass: 1.0, impactSpeed: 4, material: 'metal', nowMs: 20 });
    const heavy = bank.trigger({ mass: 2.5, impactSpeed: 10, material: 'stone', nowMs: 30 });
    assert.equal(soft.played, true);
    assert.equal(med.played, true);
    assert.equal(heavy.played, true);
    assert.equal(heavy.stolen, true);
    assert.ok(heavy.energyJ > med.energyJ);

    // Item 19: AdaptiveTensionDirector + -8 dB transient duck
    const dir = new AdaptiveTensionDirector(120); // barSec = 2.0
    const highTension = dir.evaluateTension({ rankRatio: 0.05, clockUrgency: 0.9, healthDeficit: 0.8, comboCount: 5 });
    assert.ok(highTension.tension > 0.75);
    dir.triggerTransientDuck();
    const midBar = dir.step(0.016, 1.0);
    assert.ok(midBar.bedDuckGain < 0.45); // ~0.398 (-8 dB)
    const onBar = dir.step(0.016, 2.01);
    assert.ok(onBar.stems.lead > 0);

    // Item 20: SpatialZoneMorpher (HRTF + Doppler + zone crossfade)
    const morpher = new SpatialZoneMorpher();
    morpher.updateListener({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: -1 }, 'rotunda', 0.45);
    const approaching = morpher.evaluateSource('car-1', { x: 3, y: 0, z: -5 }, -25);
    const receding = morpher.evaluateSource('car-1', { x: 3, y: 0, z: -5 }, 25);
    assert.ok(approaching.dopplerRatio > 1.0);
    assert.ok(receding.dopplerRatio < 1.0);
    assert.ok(approaching.wetMix > 0.35);
});
