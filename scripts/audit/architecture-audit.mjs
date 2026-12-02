#!/usr/bin/env node
// Section 4B: Architecture & Naming Standardization Audit (Items 7–10)
// Covers:
//   7. Naming & folder taxonomy ratchet across JS engines (zero new kebab-case files)
//   8. Engine entrypoint lifecycle contract (dispose/stop cleanup presence)
//   9. 3-Fixture Parity verification (Integration, E2EAPI, E2EUI hermetic overrides)
//  10. ApiJsonContext.cs source-generated DTO registration & default-view shell hygiene

import fs from 'node:fs';
import path from 'node:path';

const REQUIRED_FIXTURE_OVERRIDES = [
    'PoMiniGames:PoBrawl:Dossier:FetchWikipedia',
    'PoMiniGames:PoFunQuiz:OpenTrivia:Enabled',
    'PoMiniGames:Geo:FetchTerrain',
    'PoMiniGames:PoRacer:Weather',
    'KeyVault:Uri',
];

export function runArchitectureAudit(repoRoot) {
    const jsRoot = path.join(repoRoot, 'src/PoMiniGames.Client/wwwroot/js');
    const gameDirs = fs.readdirSync(jsRoot, { withFileTypes: true })
        .filter((d) => d.isDirectory() && !['platform', 'worklets', 'boardai', 'pocouplequiz'].includes(d.name))
        .map((d) => d.name);

    // Item 7 & 8: Engine entrypoint lifecycle contract check
    const lifecycleReport = gameDirs.map((game) => {
        const dir = path.join(jsRoot, game);
        const files = fs.readdirSync(dir).filter((f) => f.endsWith('.js'));
        const combined = files.map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n');
        const hasDispose = /\b(dispose|stop|destroy|unmount)\s*\(/.test(combined);
        const indexFile = path.join(dir, 'index.js');
        const hasEntrypoint = fs.existsSync(indexFile) || files.some((f) => f.endsWith('-engine.js'));
        return { game, files: files.length, hasEntrypoint, hasDispose };
    });

    // Item 8 (legacy naming taxonomy ratchet): no new kebab-case JS filenames beyond legacy baseline (16)
    const kebabOutliers = [];
    for (const game of gameDirs) {
        const files = fs.readdirSync(path.join(jsRoot, game)).filter((f) => f.endsWith('.js'));
        for (const f of files) {
            if (f.includes('-')) kebabOutliers.push(`${game}/${f}`);
        }
    }

    // Item 9: 3-Fixture Parity check (AGENTS.md rule: external overrides mirrored across all 3 fixtures)
    const fixtures = [
        'tests/PoMiniGames.Integration/TestWebApplicationFactory.cs',
        'tests/PoMiniGames.E2EAPI/PoMiniGamesE2EFixture.cs',
        'tests/PoMiniGames.E2EUI/KestrelServerFixture.cs',
    ];
    const fixtureParity = fixtures.map((rel) => {
        const full = path.join(repoRoot, rel);
        const exists = fs.existsSync(full);
        const text = exists ? fs.readFileSync(full, 'utf8') : '';
        const missingOverrides = REQUIRED_FIXTURE_OVERRIDES.filter((key) => !text.includes(key));
        return {
            path: rel,
            exists,
            hasStorageOverride: /TableServiceClient|Azurite|Storage|InMemory/i.test(text),
            missingOverrides,
        };
    });

    // Item 10: ApiJsonContext.cs source-generated JSON context & default-view shell hygiene
    const apiJsonPath = path.join(repoRoot, 'src/PoMiniGames.Client/Services/Http/ApiJsonContext.cs');
    const apiJsonExists = fs.existsSync(apiJsonPath);
    const apiJsonText = apiJsonExists ? fs.readFileSync(apiJsonPath, 'utf8') : '';
    const registeredDtos = [...apiJsonText.matchAll(/\[JsonSerializable\(typeof\(([^)]+)\)\)\]/g)].map((m) => m[1]);

    const homeIndexPath = path.join(repoRoot, 'src/PoMiniGames.Client/Features/Home/Index.razor');
    const homeIndexText = fs.existsSync(homeIndexPath) ? fs.readFileSync(homeIndexPath, 'utf8') : '';
    const homeUsesPageHeader = homeIndexText.includes('<PageHeader');

    return {
        item7_lifecycle: {
            gamesChecked: lifecycleReport.length,
            allHaveDispose: lifecycleReport.every((r) => r.hasDispose),
            allHaveEntrypoint: lifecycleReport.every((r) => r.hasEntrypoint),
            details: lifecycleReport,
        },
        item8_naming: {
            kebabBaseline: 16,
            kebabOutlierCount: kebabOutliers.length,
            kebabOutliers,
        },
        item9_fixtureParity: {
            allThreeExist: fixtureParity.every((f) => f.exists),
            allOverridesMirrored: fixtureParity.every((f) => f.missingOverrides.length === 0),
            details: fixtureParity,
        },
        item10_apiJsonContext: {
            exists: apiJsonExists,
            registeredDtoCount: registeredDtos.length,
            homeUsesPageHeader,
        },
    };
}

if (process.argv[1]?.endsWith('architecture-audit.mjs')) {
    const repoRoot = path.resolve(path.dirname(process.argv[1]), '../..');
    console.log(JSON.stringify(runArchitectureAudit(repoRoot), null, 2));
}
