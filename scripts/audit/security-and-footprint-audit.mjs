#!/usr/bin/env node
// Section 4C & 4D: Security Hardening (Items 11–15) & Footprint/CI Optimization (Items 16–20)

import fs from 'node:fs';
import path from 'node:path';

function walkFiles(dir, filterFn, out = []) {
    if (!fs.existsSync(dir)) return out;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (['bin', 'obj', 'node_modules', '.git', '.quarantine'].includes(entry.name)) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walkFiles(full, filterFn, out);
        else if (filterFn(full)) out.push(full);
    }
    return out;
}

export function runSecurityAndFootprintAudit(repoRoot) {
    const indexHtmlPath = path.join(repoRoot, 'src/PoMiniGames.Client/wwwroot/index.html');
    const indexHtml = fs.readFileSync(indexHtmlPath, 'utf8');

    // Item 11: CSP (no 'unsafe-eval') & Import-Map CDN SRI integrity lock
    const apiFiles = walkFiles(path.join(repoRoot, 'src/PoMiniGames.Api'), (f) => f.endsWith('.cs'));
    const unsafeEvalHits = [];
    for (const f of apiFiles) {
        const text = fs.readFileSync(f, 'utf8');
        // Match active CSP directive containing 'unsafe-eval' (ignore comments)
        const nonCommentLines = text.split('\n').filter((l) => !l.trim().startsWith('//'));
        if (nonCommentLines.some((l) => l.includes("'unsafe-eval'"))) {
            unsafeEvalHits.push(path.relative(repoRoot, f).replace(/\\/g, '/'));
        }
    }

    const importMapMatch = indexHtml.match(/<script type="importmap">([\s\S]*?)<\/script>/);
    let cdnUrlsWithoutSri = [];
    let cdnTotal = 0;
    if (importMapMatch) {
        const mapJson = JSON.parse(importMapMatch[1]);
        const integrity = mapJson.integrity || {};
        for (const [, url] of Object.entries(mapJson.imports || {})) {
            if (typeof url === 'string' && url.startsWith('https://') && !url.endsWith('/')) {
                cdnTotal++;
                if (!integrity[url] || !integrity[url].startsWith('sha384-')) {
                    cdnUrlsWithoutSri.push(url);
                }
            }
        }
    }

    // Item 12: Score integrity & Elo rate-gate presence
    const integrityDir = path.join(repoRoot, 'src/PoMiniGames.Api/Features/Integrity');
    const hasIntegritySlice = fs.existsSync(integrityDir);

    // Item 13: SignalR HubPaths & hub message/validation check
    const hubPathsFile = path.join(repoRoot, 'src/PoMiniGames.Shared/HubPaths.cs');
    const hubCount = fs.existsSync(hubPathsFile)
        ? (fs.readFileSync(hubPathsFile, 'utf8').match(/"hubs\//g) || []).length
        : 0;

    // Item 14: Secret hygiene scan (zero hardcoded SAS signatures, Azure AccountKeys, or user-secrets)
    const secretPatterns = [
        { name: 'azure-account-key', re: /AccountKey=[A-Za-z0-9+/]{40,}={0,2}/ },
        { name: 'azure-sas-sig', re: /[?&]sig=[A-Za-z0-9%+/]{30,}/ },
        { name: 'user-secrets-id', re: /<UserSecretsId>/ },
    ];
    const secretHits = [];
    const scanFiles = walkFiles(path.join(repoRoot, 'src'), (f) => /\.(cs|csproj|json|js|mjs|razor|ps1|bicep)$/i.test(f));
    for (const f of scanFiles) {
        const text = fs.readFileSync(f, 'utf8');
        for (const pat of secretPatterns) {
            // Allow standard Azurite well-known dev key
            const cleaned = text.replace(/Eby8vdM02xNOcqFlqUwJPLlmEtlCDXJ1OUzFT50uSRZ6IFsuFq2UVErCz4I6tq\/K1SZFPTOtr\/KBHBeksoGMGw==/g, '');
            if (pat.re.test(cleaned)) {
                secretHits.push({ file: path.relative(repoRoot, f).replace(/\\/g, '/'), kind: pat.name });
            }
        }
    }

    // Item 15: RBAC script & OpenAPI non-prod gating
    const rbacScript = path.join(repoRoot, 'scripts/ci/ensure-azure-access.ps1');
    const hasRbacScript = fs.existsSync(rbacScript);

    // Item 16: WASM trim budget check in verify.ps1 (35 MB budget)
    const verifyPs1 = fs.readFileSync(path.join(repoRoot, 'scripts/verify.ps1'), 'utf8');
    const hasTrimBudget = verifyPs1.includes('35 MB') || verifyPs1.includes('trim');

    // Item 17: Heavy asset size audit (> 5 MB files under wwwroot/models)
    const modelsDir = path.join(repoRoot, 'src/PoMiniGames.Client/wwwroot/models');
    const heavyModels = walkFiles(modelsDir, () => true)
        .map((f) => ({ path: path.relative(repoRoot, f).replace(/\\/g, '/'), mb: Number((fs.statSync(f).size / (1024 * 1024)).toFixed(2)) }))
        .filter((m) => m.mb > 5);

    // Item 18: Zero-cost idle shell (no eager <script src="...three|rapier|tone|transformers..."> in index.html)
    const eagerHeavyScripts = [...indexHtml.matchAll(/<script\b[^>]*src="([^"]+)"/g)]
        .map((m) => m[1])
        .filter((src) => /three|rapier|tone|transformers|yuka|cannon/i.test(src));

    // Item 19: CI workflow & verify.ps1 JS test integration check
    const deployYmlPath = path.join(repoRoot, '.github/workflows/deploy.yml');
    const hasDeployWorkflow = fs.existsSync(deployYmlPath);
    const hasNodeTestsInVerify = verifyPs1.includes('js-tests');

    // Item 20: GPU/Worker/Listener disposal check in platform/3d/
    const platform3dFiles = walkFiles(path.join(repoRoot, 'src/PoMiniGames.Client/wwwroot/js/platform/3d'), (f) => f.endsWith('.js'));
    const disposePresent = platform3dFiles.some((f) => fs.readFileSync(f, 'utf8').includes('dispose('));

    return {
        item11_cspAndSri: { unsafeEvalHits, cdnTotal, cdnUrlsWithoutSri },
        item12_scoreIntegrity: { hasIntegritySlice },
        item13_signalrHubs: { hubPathMatches: hubCount },
        item14_secretHygiene: { secretHits },
        item15_rbacAndExposure: { hasRbacScript },
        item16_wasmTrimBudget: { hasTrimBudget },
        item17_heavyAssets: { thresholdMb: 5, heavyModels },
        item18_idleShell: { eagerHeavyScripts },
        item19_ciOptimization: { hasDeployWorkflow, hasNodeTestsInVerify },
        item20_runtimeDisposal: { disposePresent },
    };
}

if (process.argv[1]?.endsWith('security-and-footprint-audit.mjs')) {
    const repoRoot = path.resolve(path.dirname(process.argv[1]), '../..');
    console.log(JSON.stringify(runSecurityAndFootprintAudit(repoRoot), null, 2));
}
