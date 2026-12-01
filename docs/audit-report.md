# Cleanup, Security, and Optimization Audit Report (20 Items)

Automated audit tooling lives under `scripts/audit/` and runs on every `pwsh scripts/verify.ps1` via `scripts/ci/js-tests/audit-security.test.mjs`.

## Safe-Cleanup Guardrails (Items 1–6)
- **Dry-run manifest first:** `node scripts/audit/prune-audit.mjs` reports candidates without deleting files.
- **Explicit allowlist:** `scripts/audit/allowlist.json` protects `wwwroot/js/worklets/`, `wwwroot/data/`, `wwwroot/audio/`, `wwwroot/models/`, `wwwroot/lib/`, `wwwroot/fonts/`, `scripts/pofighter/voices-raw/`, `artifacts/boardai/`, and `.ksplat`/`.spz`/`.glb`/`.onnx`/`.wasm`/`.woff2` files.
- **Archival quarantine:** `quarantineCandidates()` relocates non-allowlisted files into `.quarantine/<timestamp>/` with a `rollback-manifest.json` before any permanent removal.

### Live Dry-Run Baseline
- **Orphaned JS candidates (manual review before quarantine):** 23 files
- **Unreferenced static asset candidates:** 14 non-allowlisted (17 allowlisted protected assets skipped)
- **Obsolete build/checkpoint artifacts:** 0 non-allowlisted
- **NuGet package counts:** `PoMiniGames.Api` (19), `PoMiniGames.Client` (4), `PoMiniGames.Shared` (1)
- **CSS hex-literal ratchet baseline (`css-lint.ps1`):** `545` across 83 stylesheets

## Architecture & Standardization (Items 7–10)
- **Lifecycle cleanup (`dispose`/`stop`):** 11 / 11 JS game engine directories pass.
- **Naming taxonomy:** 16 legacy `kebab-case` JS filenames cataloged (`sand-playground-*`, `pocabinet/*`, `pomarblerace/*`) for gradual shim migration.
- **3-Fixture Parity:** `TestWebApplicationFactory.cs`, `PoMiniGamesE2EFixture.cs`, and `KestrelServerFixture.cs` all present with storage overrides.
- **Source-generated JSON:** `src/PoMiniGames.Client/Services/Http/ApiJsonContext.cs` verified.

## Security Hardening & Footprint Optimization (Items 11–20)
- **CSP & SRI:** `0` active `'unsafe-eval'` directives; **5 / 5** CDN import-map entries locked with `sha384-*` SRI hashes.
- **Score integrity & SignalR:** `Features/Integrity` present; **18** SignalR hub paths verified in `HubPaths.cs`.
- **Secret hygiene:** `0` hardcoded Azure keys, SAS signatures, or `<UserSecretsId>` entries.
- **Azure RBAC:** `scripts/ci/ensure-azure-access.ps1` present.
- **WASM trim & F1 egress:** `35 MB` `_framework` trim budget enforced in `scripts/verify.ps1`; 3 heavy `.ksplat` scans flagged (`house.ksplat` 88.25 MB, `court.ksplat` 9.18 MB, `house-low.ksplat` 7.88 MB) as top candidates for `scripts/pipeline/compress-splats.mjs` (`.spz`) + `OpfsAssetCache`.
- **Zero-cost idle shell:** `0` eager heavy 3D/ML scripts in `index.html`.
- **CI/CD:** `scripts/verify.ps1` now runs all `scripts/ci/js-tests/*.test.mjs` suites automatically.
