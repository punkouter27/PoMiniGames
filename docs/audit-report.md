# Cleanup, Security, and Optimization Audit Report (20 Items)

Automated audit tooling lives under `scripts/audit/` and runs on every `pwsh scripts/verify.ps1` and `.github/workflows/deploy.yml` build via `scripts/ci/js-tests/audit-security.test.mjs`.

## A. Safe-Cleanup Guardrails & Pruning (Items 1–6)
- **Dry-run manifest first:** `node scripts/audit/prune-audit.mjs` scans `src/`, `tests/`, and `scripts/` (excluding self-references) and reports candidates without deleting files.
- **Explicit allowlist:** `scripts/audit/allowlist.json` protects `wwwroot/js/worklets/`, `wwwroot/data/`, `wwwroot/audio/`, `wwwroot/models/`, `wwwroot/lib/`, `wwwroot/fonts/`, `App_Data/povoxelstrike/converted/`, `scripts/pofighter/voices-raw/`, `artifacts/boardai/`, and `.ksplat`/`.spz`/`.glb`/`.pvx`/`.onnx`/`.wasm`/`.woff2` files.
- **Archival quarantine:** `node scripts/audit/prune-audit.mjs --quarantine` relocates non-allowlisted dead files into `.quarantine/<timestamp>/` (git-ignored) with a `rollback-manifest.json` before any permanent removal.

### Live Dry-Run Baseline (Post-Quarantine)
- **Quarantined dead files (15 total, ~35.1 KB):**
  - 14 unreferenced static sprites: `src/PoMiniGames.Client/wwwroot/img/poracer/*` (28.6 KB)
  - 1 orphaned generated HTML report: `docs/repoconsistant-v6-report.html` (6.5 KB)
  - (`src/PoMiniGames.Client/wwwroot/js/pocouplequiz/matcher.js` was restored from quarantine and allowlisted after `platform-modules.test.mjs` confirmed it is the runtime consumer of `semantic-matcher`.)
- **Remaining unreferenced candidates:** `0` JS modules, `0` non-allowlisted static assets (`12` allowlisted protected assets skipped), `0` orphaned docs, `0` obsolete build/checkpoint artifacts.
- **NuGet package counts:** `PoMiniGames.Api` (19), `PoMiniGames.Client` (4), `PoMiniGames.Shared` (1).
- **CSS hex-literal ratchet baseline (`css-lint.ps1`):** `545` across stylesheets outside `po-tokens.css` / `app-tokens.css`.

## B. Architecture & Naming Standardization (Items 7–10)
- **Lifecycle cleanup (`dispose`/`stop`) & entrypoints:** 11 / 11 JS game engine directories pass.
- **Naming taxonomy ratchet:** `kebabOutlierCount <= 16` enforced in `architecture-audit.mjs` (`sand-playground/*`, `pocabinet/*`, `pomarblerace/*` legacy files capped so no new `kebab-case` JS modules can enter).
- **3-Fixture Parity:** `TestWebApplicationFactory.cs`, `PoMiniGamesE2EFixture.cs`, and `KestrelServerFixture.cs` all verified to mirror storage overrides and all 5 hermetic external-service overrides.
- **Source-generated JSON & default-view shell:** `src/PoMiniGames.Client/Services/Http/ApiJsonContext.cs` (48 DTOs) and `Home/Index.razor` (`<PageHeader`) verified.

## C. Security Hardening (Items 11–15)
- **Forwarded headers & IP-only rate-limit ceiling:** `Program.cs` configures `UseForwardedHeaders()` (1 proxy hop for Azure App Service); `RateLimitingExtensions.cs` enforces an IP-only `GlobalLimiter` (240 writes/min) on `/api/*` mutations so rotating `X-Player-Id` cannot bypass rate limits.
- **CSP, SRI & browser security headers:** `0` active `'unsafe-eval'` directives; **5 / 5** CDN import-map entries locked with `sha384-*` SRI hashes; wildcard `ws: wss:` removed from Production `connect-src`; `Permissions-Policy` and `Cross-Origin-Opener-Policy: same-origin` added in `AppPipelineExtensions.cs`.
- **Model redirect hardening:** `UsePoMiniGamesModelRedirect` validates paths via `IsSafeModelSubpath` (rejecting `..`, `\`, `//`, `:`) and strips client query strings before redirecting to Blob Storage.
- **Keyless Azure Storage auth:** `scripts/ci/ensure-azure-access.ps1` grants `Storage Blob Data Contributor` to the GitHub OIDC deploy identity; `scripts/pre-deploy.ps1` prefers `--auth-mode login` with graceful fallback until RBAC is applied.
- **SignalR hub abuse protection:** `HubRateLimitFilter` enforces a per-connection 180 req/s ceiling across all 18 SignalR hubs in `HubPaths.cs`.

## D. Build, CI/CD & Runtime Footprint Optimization (Items 16–20)
- **Zero-copy `SendFile` preserved:** `UsePoMiniGamesStaticFiles` only wraps compressible text/WASM extensions in `StreamResponseBodyFeature`, letting `.webp`, `.png`, `.mp4`, `.webm`, `.woff2`, `.glb`, `.ksplat`, `.spz`, `.br`, and `.gz` stream via kernel `SendFile` with `Content-Length` intact.
- **Splat `.spz` & `.gz` cleanup:** `.spz` MIME mapping added to `AppPipelineExtensions.cs` and `scripts/pre-deploy.ps1`; `pre-deploy.ps1` now removes both `.br` and `.gz` sidecars for offloaded PoFighter media; 3 heavy `.ksplat` scans (`house.ksplat` 88.25 MB, `court.ksplat` 9.18 MB, `house-low.ksplat` 7.88 MB) remain tracked for `.spz` compression.
- **CI/CD parity & caching:** `.github/workflows/deploy.yml` caches `scripts/ci/js-lint/node_modules`, runs `node --test scripts/ci/js-tests/*.test.mjs`, and enforces the `35 MB` `_framework` WASM budget after `dotnet publish`.
- **Immutable vendor caching:** `/lib/*`, `/fonts/*`, and `/_content/Radzen.Blazor/*` serve `public, max-age=31536000, immutable` instead of `no-cache`.
- **Zero-cost idle shell & disposal:** `0` eager heavy 3D/ML scripts in `index.html`; `platform/3d/` disposal verified.
