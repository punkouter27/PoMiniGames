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
    const pipelineCs = fs.readFileSync(path.join(repoRoot, 'src/PoMiniGames.Api/Infrastructure/AppPipelineExtensions.cs'), 'utf8');
    const programCs = fs.readFileSync(path.join(repoRoot, 'src/PoMiniGames.Api/Program.cs'), 'utf8');
    const rateLimitCs = fs.readFileSync(path.join(repoRoot, 'src/PoMiniGames.Api/Infrastructure/RateLimitingExtensions.cs'), 'utf8');
    const preDeployPs1 = fs.readFileSync(path.join(repoRoot, 'scripts/pre-deploy.ps1'), 'utf8');

    // Item 11 & 12: CSP (no 'unsafe-eval', no prod wildcard ws: wss:), Permissions-Policy, COOP, & Import-Map CDN SRI
    const apiFiles = walkFiles(path.join(repoRoot, 'src/PoMiniGames.Api'), (f) => f.endsWith('.cs'));
    const unsafeEvalHits = [];
    for (const f of apiFiles) {
        const text = fs.readFileSync(f, 'utf8');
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

    const hasPermissionsPolicy = pipelineCs.includes('"Permissions-Policy"');
    const hasCoopHeader = pipelineCs.includes('"Cross-Origin-Opener-Policy"');
    const hasWildcardWsInCsp = pipelineCs.includes('blob: ws: wss:');
    const hasForwardedHeaders = programCs.includes('UseForwardedHeaders()');
    const hasGlobalWriteIpCeiling = rateLimitCs.includes('GlobalLimiter');
    const hasModelRedirectSanitizer = pipelineCs.includes('IsSafeModelSubpath');

    // Item 12/13: Score integrity & SignalR HubPaths + per-connection HubRateLimitFilter
    const integrityDir = path.join(repoRoot, 'src/PoMiniGames.Api/Features/Integrity');
    const hasIntegritySlice = fs.existsSync(integrityDir);

    const hubPathsFile = path.join(repoRoot, 'src/PoMiniGames.Shared/HubPaths.cs');
    const hubCount = fs.existsSync(hubPathsFile)
        ? (fs.readFileSync(hubPathsFile, 'utf8').match(/"hubs\//g) || []).length
        : 0;
    const hasHubRateLimitFilter = programCs.includes('HubRateLimitFilter');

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
            const cleaned = text.replace(/Eby8vdM02xNOcqFlqUwJPLlmEtlCDXJ1OUzFT50uSRZ6IFsuFq2UVErCz4I6tq\/K1SZFPTOtr\/KBHBeksoGMGw==/g, '');
            if (pat.re.test(cleaned)) {
                secretHits.push({ file: path.relative(repoRoot, f).replace(/\\/g, '/'), kind: pat.name });
            }
        }
    }

    // Item 15: RBAC script & keyless blob upload preference
    const rbacScript = path.join(repoRoot, 'scripts/ci/ensure-azure-access.ps1');
    const hasRbacScript = fs.existsSync(rbacScript);
    const prefersKeylessBlobAuth = preDeployPs1.includes('--auth-mode login');

    // Item 16: WASM trim budget check in verify.ps1 & SendFile preservation for binary assets
    const verifyPs1 = fs.readFileSync(path.join(repoRoot, 'scripts/verify.ps1'), 'utf8');
    const hasTrimBudget = verifyPs1.includes('35 MB') || verifyPs1.includes('trim');
    const preservesSendFileForBinaries = pipelineCs.includes('CompressibleStaticExtensions');

    // Item 17: Heavy asset size audit (> 5 MB files under wwwroot/models), .spz MIME mapping & .gz cleanup
    const modelsDir = path.join(repoRoot, 'src/PoMiniGames.Client/wwwroot/models');
    const heavyModels = walkFiles(modelsDir, () => true)
        .map((f) => ({ path: path.relative(repoRoot, f).replace(/\\/g, '/'), mb: Number((fs.statSync(f).size / (1024 * 1024)).toFixed(2)) }))
        .filter((m) => m.mb > 5);
    const mapsSpzMime = pipelineCs.includes('".spz"') && preDeployPs1.includes("'.spz'");
    const cleansGzSidecars = preDeployPs1.includes('.gz');

    // Item 18: Zero-cost idle shell & immutable vendor asset caching
    const eagerHeavyScripts = [...indexHtml.matchAll(/<script\b[^>]*src="([^"]+)"/g)]
        .map((m) => m[1])
        .filter((src) => /three|rapier|tone|transformers|yuka|cannon/i.test(src));
    const hasImmutableVendorCache = pipelineCs.includes('max-age=31536000, immutable');

    // Item 19: CI workflow & verify.ps1 JS test integration + _framework budget in deploy.yml
    const deployYmlPath = path.join(repoRoot, '.github/workflows/deploy.yml');
    const hasDeployWorkflow = fs.existsSync(deployYmlPath);
    const deployYml = hasDeployWorkflow ? fs.readFileSync(deployYmlPath, 'utf8') : '';
    const hasNodeTestsInVerify = verifyPs1.includes('js-tests');
    const hasNodeTestsInDeploy = deployYml.includes('js-tests');
    const hasFrameworkBudgetInDeploy = deployYml.includes('_framework') && deployYml.includes('35');

    // Item 20: GPU/Worker/Listener disposal check in platform/3d/
    const platform3dFiles = walkFiles(path.join(repoRoot, 'src/PoMiniGames.Client/wwwroot/js/platform/3d'), (f) => f.endsWith('.js'));
    const disposePresent = platform3dFiles.some((f) => fs.readFileSync(f, 'utf8').includes('dispose('));

    return {
        item11_cspAndSri: {
            unsafeEvalHits,
            cdnTotal,
            cdnUrlsWithoutSri,
            hasPermissionsPolicy,
            hasCoopHeader,
            hasWildcardWsInCsp,
            hasForwardedHeaders,
            hasGlobalWriteIpCeiling,
            hasModelRedirectSanitizer,
        },
        item12_scoreIntegrity: { hasIntegritySlice },
        item13_signalrHubs: { hubPathMatches: hubCount, hasHubRateLimitFilter },
        item14_secretHygiene: { secretHits },
        item15_rbacAndExposure: { hasRbacScript, prefersKeylessBlobAuth },
        item16_wasmTrimBudget: { hasTrimBudget, preservesSendFileForBinaries },
        item17_heavyAssets: { thresholdMb: 5, heavyModels, mapsSpzMime, cleansGzSidecars },
        item18_idleShell: { eagerHeavyScripts, hasImmutableVendorCache },
        item19_ciOptimization: { hasDeployWorkflow, hasNodeTestsInVerify, hasNodeTestsInDeploy, hasFrameworkBudgetInDeploy },
        item20_runtimeDisposal: { disposePresent },
    };
}

if (process.argv[1]?.endsWith('security-and-footprint-audit.mjs')) {
    const repoRoot = path.resolve(path.dirname(process.argv[1]), '../..');
    console.log(JSON.stringify(runSecurityAndFootprintAudit(repoRoot), null, 2));
}
