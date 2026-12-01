import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { loadAllowlist, isAllowlisted, generatePruneManifest, quarantineCandidates } from '../../audit/prune-audit.mjs';
import { runArchitectureAudit } from '../../audit/architecture-audit.mjs';
import { runSecurityAndFootprintAudit } from '../../audit/security-and-footprint-audit.mjs';

const REPO_ROOT = path.resolve('.');

test('Items 1-6: Dry-run prune manifest runs safely and enforces explicit allowlist', () => {
    const allowlist = loadAllowlist(REPO_ROOT);
    assert.equal(isAllowlisted('src/PoMiniGames.Client/wwwroot/models/house.ksplat', allowlist), true);
    assert.equal(isAllowlisted('artifacts/boardai/cf-selfplay.bin', allowlist), true);
    assert.equal(isAllowlisted('scripts/pofighter/voices-raw/nick.wav', allowlist), true);
    assert.equal(isAllowlisted('src/PoMiniGames.Client/wwwroot/js/tmp-unused.js', allowlist), false);

    const manifest = generatePruneManifest(REPO_ROOT);
    assert.equal(manifest.mode, 'dry-run');
    assert.ok(manifest.summary.cssHexBaseline > 0);
    assert.ok(manifest.summary.apiJsonContextDtos > 0);
    assert.ok(manifest.summary.csprojPackages.length >= 3);
});

test('Safe-cleanup quarantine guardrail: moves non-allowlisted candidate and skips protected files', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pomini-quarantine-'));
    try {
        // Copy allowlist into tmpRoot
        fs.mkdirSync(path.join(tmpRoot, 'scripts/audit'), { recursive: true });
        fs.copyFileSync(path.join(REPO_ROOT, 'scripts/audit/allowlist.json'), path.join(tmpRoot, 'scripts/audit/allowlist.json'));

        // Create one obsolete temp file and one allowlisted model file
        const obsPath = path.join(tmpRoot, 'tmp/obsolete.txt');
        const safePath = path.join(tmpRoot, 'src/PoMiniGames.Client/wwwroot/models/house.ksplat');
        fs.mkdirSync(path.dirname(obsPath), { recursive: true });
        fs.mkdirSync(path.dirname(safePath), { recursive: true });
        fs.writeFileSync(obsPath, 'obsolete');
        fs.writeFileSync(safePath, 'protected');

        const res = quarantineCandidates(tmpRoot, [
            { path: 'tmp/obsolete.txt' },
            { path: 'src/PoMiniGames.Client/wwwroot/models/house.ksplat' },
        ]);
        assert.equal(res.movedCount, 1);
        assert.equal(fs.existsSync(obsPath), false);
        assert.equal(fs.existsSync(safePath), true);
        assert.equal(fs.existsSync(path.join(res.batchDir, 'rollback-manifest.json')), true);
    } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
});

test('Items 7-10: Architecture, lifecycle disposal, 3-fixture parity, and ApiJsonContext gates', () => {
    const arch = runArchitectureAudit(REPO_ROOT);
    assert.ok(arch.item7_lifecycle.gamesChecked >= 10);
    assert.equal(arch.item7_lifecycle.allHaveDispose, true);
    assert.equal(arch.item9_fixtureParity.allThreeExist, true);
    assert.equal(arch.item10_apiJsonContext.exists, true);
    assert.ok(arch.item10_apiJsonContext.registeredDtoCount > 10);
});

test('Items 11-20: Security hardening (CSP/SRI/secrets/RBAC) and footprint/CI optimization gates', () => {
    const sec = runSecurityAndFootprintAudit(REPO_ROOT);
    // Item 11: No 'unsafe-eval' and every CDN import-map entry has sha384 SRI
    assert.deepEqual(sec.item11_cspAndSri.unsafeEvalHits, []);
    assert.ok(sec.item11_cspAndSri.cdnTotal >= 4);
    assert.deepEqual(sec.item11_cspAndSri.cdnUrlsWithoutSri, []);
    // Item 12-13: Integrity slice and SignalR hubs present
    assert.equal(sec.item12_scoreIntegrity.hasIntegritySlice, true);
    assert.ok(sec.item13_signalrHubs.hubPathMatches >= 10);
    // Item 14: Zero leaked secrets or dotnet user-secrets
    assert.deepEqual(sec.item14_secretHygiene.secretHits, []);
    // Item 15: RBAC script present
    assert.equal(sec.item15_rbacAndExposure.hasRbacScript, true);
    // Item 16-20: Trim budget, zero-cost idle shell, CI workflow + JS tests in verify.ps1, GPU disposal
    assert.equal(sec.item16_wasmTrimBudget.hasTrimBudget, true);
    assert.deepEqual(sec.item18_idleShell.eagerHeavyScripts, []);
    assert.equal(sec.item19_ciOptimization.hasDeployWorkflow, true);
    assert.equal(sec.item19_ciOptimization.hasNodeTestsInVerify, true);
    assert.equal(sec.item20_runtimeDisposal.disposePresent, true);
});
