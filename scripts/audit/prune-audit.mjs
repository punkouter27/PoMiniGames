#!/usr/bin/env node
// Section 4A: Safe Dead-Code & Asset Pruning Audit CLI (Items 1–6)
// Guardrails:
//   1. Dry-run manifest generation by default (zero deletions).
//   2. Explicit allowlist protection (scripts/audit/allowlist.json).
//   3. Archival quarantine (--quarantine) prior to any permanent removal, with rollback manifest.

import fs from 'node:fs';
import path from 'node:path';

export function loadAllowlist(repoRoot) {
    const p = path.join(repoRoot, 'scripts/audit/allowlist.json');
    return JSON.parse(fs.readFileSync(p, 'utf8'));
}

export function isAllowlisted(relPath, allowlist) {
    const norm = relPath.replace(/\\/g, '/');
    if (allowlist.protectedFiles.includes(norm)) return true;
    if (allowlist.protectedPaths.some((prefix) => norm.startsWith(prefix))) return true;
    const ext = path.extname(norm).toLowerCase();
    if (allowlist.protectedExtensions.includes(ext)) return true;
    return false;
}

function walkFiles(dir, filterFn = () => true, out = []) {
    if (!fs.existsSync(dir)) return out;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === 'bin' || entry.name === 'obj' || entry.name === 'node_modules' || entry.name === '.git' || entry.name === '.quarantine') continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walkFiles(full, filterFn, out);
        else if (filterFn(full)) out.push(full);
    }
    return out;
}

/**
 * Generates a non-destructive dry-run pruning manifest across items 1–6.
 */
export function generatePruneManifest(repoRoot) {
    const allowlist = loadAllowlist(repoRoot);
    const clientWww = path.join(repoRoot, 'src/PoMiniGames.Client/wwwroot');

    // Collect source, test, and script files (excluding scripts/audit/) for accurate reference scanning
    const codeExt = /\.(cs|razor|js|mjs|css|html|json|ps1)$/i;
    const refFiles = [
        ...walkFiles(path.join(repoRoot, 'src'), (f) => codeExt.test(f)),
        ...walkFiles(path.join(repoRoot, 'tests'), (f) => codeExt.test(f)),
        ...walkFiles(path.join(repoRoot, 'scripts'), (f) => codeExt.test(f) && !f.replace(/\\/g, '/').includes('/scripts/audit/')),
    ].map((f) => ({
        rel: path.relative(repoRoot, f).replace(/\\/g, '/'),
        text: fs.readFileSync(f, 'utf8'),
    }));

    const isReferencedOutsideSelf = (relPath, token) =>
        refFiles.some((rf) => rf.rel !== relPath && rf.text.includes(token));

    // Item 1: Unreferenced JS modules (excluding allowlisted paths & index.js entrypoints)
    const jsFiles = walkFiles(path.join(clientWww, 'js'), (f) => /\.(js|mjs)$/i.test(f));
    const jsCandidates = [];
    for (const f of jsFiles) {
        const rel = path.relative(repoRoot, f).replace(/\\/g, '/');
        const base = path.basename(f);
        if (base === 'index.js' || isAllowlisted(rel, allowlist)) continue;
        if (!isReferencedOutsideSelf(rel, base)) {
            jsCandidates.push({ item: 1, category: 'js-module', path: rel, bytes: fs.statSync(f).size, allowlisted: false });
        }
    }

    // Item 2: Unreferenced static assets (img, audio, data, models)
    const assetDirs = ['img', 'audio', 'data', 'models'];
    const assetCandidates = [];
    const protectedAssets = [];
    for (const sub of assetDirs) {
        for (const f of walkFiles(path.join(clientWww, sub))) {
            const rel = path.relative(repoRoot, f).replace(/\\/g, '/');
            const base = path.basename(f);
            if (!isReferencedOutsideSelf(rel, base)) {
                const entry = { item: 2, category: `asset-${sub}`, path: rel, bytes: fs.statSync(f).size, allowlisted: isAllowlisted(rel, allowlist) };
                if (entry.allowlisted) protectedAssets.push(entry);
                else assetCandidates.push(entry);
            }
        }
    }

    // Item 3: Orphaned generated HTML reports under docs/
    const docHtmlCandidates = [];
    for (const f of walkFiles(path.join(repoRoot, 'docs'), (p) => p.endsWith('.html'))) {
        const rel = path.relative(repoRoot, f).replace(/\\/g, '/');
        if (!isAllowlisted(rel, allowlist)) {
            docHtmlCandidates.push({ item: 3, category: 'orphaned-doc', path: rel, bytes: fs.statSync(f).size, allowlisted: false });
        }
    }

    // Item 4: Obsolete build artifacts / checkpoints check
    const artifactDirs = ['artifacts'].filter((d) => fs.existsSync(path.join(repoRoot, d)));
    const artifactCandidates = [];
    for (const d of artifactDirs) {
        for (const f of walkFiles(path.join(repoRoot, d))) {
            const rel = path.relative(repoRoot, f).replace(/\\/g, '/');
            if (!isAllowlisted(rel, allowlist)) {
                artifactCandidates.push({ item: 4, category: 'artifact', path: rel, bytes: fs.statSync(f).size, allowlisted: false });
            }
        }
    }

    // Item 5: Package references summary
    const csprojFiles = walkFiles(path.join(repoRoot, 'src'), (f) => f.endsWith('.csproj'));
    const packages = [];
    for (const f of csprojFiles) {
        const text = fs.readFileSync(f, 'utf8');
        const matches = [...text.matchAll(/PackageReference\s+Include="([^"]+)"/g)].map((m) => m[1]);
        packages.push({ project: path.basename(f), count: matches.length, packages: matches });
    }

    // Item 6: CSS hex baseline from scripts/ci/css-lint.ps1 & ApiJsonContext.cs DTO count
    const cssLintText = fs.readFileSync(path.join(repoRoot, 'scripts/ci/css-lint.ps1'), 'utf8');
    const hexMatch = cssLintText.match(/\$hexBaseline\s*=\s*(\d+)/);
    const cssHexBaseline = hexMatch ? Number(hexMatch[1]) : null;

    const jsonCtxPath = path.join(repoRoot, 'src/PoMiniGames.Client/Services/Http/ApiJsonContext.cs');
    const dtoCount = fs.existsSync(jsonCtxPath)
        ? (fs.readFileSync(jsonCtxPath, 'utf8').match(/\[JsonSerializable\(/g) || []).length
        : 0;

    return {
        generatedAt: new Date().toISOString(),
        mode: 'dry-run',
        allowlistProtectedCount: protectedAssets.length,
        candidates: [...jsCandidates, ...assetCandidates, ...docHtmlCandidates, ...artifactCandidates],
        summary: {
            jsCandidates: jsCandidates.length,
            assetCandidates: assetCandidates.length,
            orphanedDocCandidates: docHtmlCandidates.length,
            protectedUnreferencedAssets: protectedAssets.length,
            artifactCandidates: artifactCandidates.length,
            csprojPackages: packages,
            cssHexBaseline,
            apiJsonContextDtos: dtoCount,
        },
    };
}

/**
 * Safe archival quarantine: moves ONLY non-allowlisted candidate files into
 * `<quarantineRoot>/<timestamp>/` and writes a rollback manifest.
 */
export function quarantineCandidates(repoRoot, candidates, quarantineRoot = path.join(repoRoot, '.quarantine')) {
    const allowlist = loadAllowlist(repoRoot);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const batchDir = path.join(quarantineRoot, stamp);
    const moved = [];

    for (const c of candidates) {
        if (isAllowlisted(c.path, allowlist)) continue;
        const src = path.join(repoRoot, c.path);
        if (!fs.existsSync(src)) continue;
        const dst = path.join(batchDir, c.path);
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        fs.renameSync(src, dst);
        moved.push({ from: c.path, to: path.relative(repoRoot, dst).replace(/\\/g, '/') });
    }

    if (moved.length > 0) {
        fs.writeFileSync(path.join(batchDir, 'rollback-manifest.json'), JSON.stringify({ moved }, null, 2));
    }
    return { batchDir, movedCount: moved.length, moved };
}

if (process.argv[1]?.endsWith('prune-audit.mjs')) {
    const repoRoot = path.resolve(path.dirname(process.argv[1]), '../..');
    const manifest = generatePruneManifest(repoRoot);
    if (process.argv.includes('--quarantine')) {
        const res = quarantineCandidates(repoRoot, manifest.candidates);
        console.log(JSON.stringify({ mode: 'quarantine', ...res, summary: manifest.summary }, null, 2));
    } else {
        console.log(JSON.stringify(manifest.summary, null, 2));
    }
}
