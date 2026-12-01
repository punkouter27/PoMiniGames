#!/usr/bin/env node
// Section 4B: Architecture & Naming Standardization Audit (Items 7–10)
// Covers:
//   7. Engine entrypoint lifecycle contract (dispose/stop cleanup presence)
//   8. Naming & folder taxonomy scan across JS engines & C# Features/
//   9. 3-Fixture Parity verification (Integration, E2EAPI, E2EUI)
//  10. ApiJsonContext.cs source-generated DTO registration presence

import fs from 'node:fs';
import path from 'node:path';

export function runArchitectureAudit(repoRoot) {
    const jsRoot = path.join(repoRoot, 'src/PoMiniGames.Client/wwwroot/js');
    const gameDirs = fs.readdirSync(jsRoot, { withFileTypes: true })
        .filter((d) => d.isDirectory() && !['platform', 'worklets', 'boardai', 'pocouplequiz'].includes(d.name))
        .map((d) => d.name);

    // Item 7: Engine entrypoint lifecycle contract check
    const lifecycleReport = gameDirs.map((game) => {
        const dir = path.join(jsRoot, game);
        const files = fs.readdirSync(dir).filter((f) => f.endsWith('.js'));
        const combined = files.map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n');
        const hasDispose = /\b(dispose|stop|destroy|unmount)\s*\(/.test(combined);
        return { game, files: files.length, hasDispose };
    });

    // Item 8: Naming & folder taxonomy check
    const kebabOutliers = [];
    for (const game of gameDirs) {
        const files = fs.readdirSync(path.join(jsRoot, game)).filter((f) => f.endsWith('.js'));
        for (const f of files) {
            if (f.includes('-')) kebabOutliers.push(`${game}/${f}`);
        }
    }

    // Item 9: 3-Fixture Parity check (AGENTS.md rule)
    const fixtures = [
        'tests/PoMiniGames.Integration/TestWebApplicationFactory.cs',
        'tests/PoMiniGames.E2EAPI/PoMiniGamesE2EFixture.cs',
        'tests/PoMiniGames.E2EUI/KestrelServerFixture.cs',
    ];
    const fixtureParity = fixtures.map((rel) => {
        const full = path.join(repoRoot, rel);
        const exists = fs.existsSync(full);
        const text = exists ? fs.readFileSync(full, 'utf8') : '';
        return {
            path: rel,
            exists,
            hasStorageOverride: /TableServiceClient|Azurite|Storage|InMemory/i.test(text),
        };
    });

    // Item 10: ApiJsonContext.cs source-generated JSON context check
    const apiJsonPath = path.join(repoRoot, 'src/PoMiniGames.Client/Services/Http/ApiJsonContext.cs');
    const apiJsonExists = fs.existsSync(apiJsonPath);
    const apiJsonText = apiJsonExists ? fs.readFileSync(apiJsonPath, 'utf8') : '';
    const registeredDtos = [...apiJsonText.matchAll(/\[JsonSerializable\(typeof\(([^)]+)\)\)\]/g)].map((m) => m[1]);

    return {
        item7_lifecycle: {
            gamesChecked: lifecycleReport.length,
            allHaveDispose: lifecycleReport.every((r) => r.hasDispose),
            details: lifecycleReport,
        },
        item8_naming: {
            kebabOutlierCount: kebabOutliers.length,
            kebabOutliers,
        },
        item9_fixtureParity: {
            allThreeExist: fixtureParity.every((f) => f.exists),
            details: fixtureParity,
        },
        item10_apiJsonContext: {
            exists: apiJsonExists,
            registeredDtoCount: registeredDtos.length,
        },
    };
}

if (process.argv[1]?.endsWith('architecture-audit.mjs')) {
    const repoRoot = path.resolve(path.dirname(process.argv[1]), '../..');
    console.log(JSON.stringify(runArchitectureAudit(repoRoot), null, 2));
}
