# scripts/

Working scripts only — the one-off debug files that used to live here were removed in
the 2026-08-18 cleanup (they referenced files that no longer exist and had no callers).

## Layout

| Folder | What lives there | Who runs it |
|---|---|---|
| `scripts/` (root) | The workflow hook, the one local verification script, and the shared Node tools package (`package.json`; every Node tool below uses its `scripts/node_modules`). **This path is fixed**: `.github/workflows/deploy.yml` calls `pre-deploy.ps1` by name. | CI, humans |
| `scripts/ci/` | Checks run locally (CI builds and deploys only) | `verify.ps1`, humans |
| `scripts/dev/` | Local setup, test runs, reports, cleanup | humans |
| `scripts/content/` | Author-time asset pipelines that produce committed output | humans, when an asset changes |
| `scripts/blender/`, `pocabinet/`, `pocapitol/`, `poecosystem/`, `pofighter/`, `pomarblerace/`, `screenshots/` | Per-asset authoring kits with their own READMEs | humans |

## Root

| Script | Purpose | Called from |
|---|---|---|
| `verify.ps1` | The one local check. Default: frees port 5080, format, Release build, Unit, Integration (skips without Docker), CSS lint, JS lint. `-Full` adds Bicep, the WASM trim audit (35 MB), E2E API (starts the compose Azurite; skips without Docker) and E2E UI on the trimmed publish (`run-e2eui.ps1`). `-Smoke` only probes a running app (`-BaseUrl`, default http://localhost:5080) | humans (not called by `deploy.yml`) |
| `run-e2eui.ps1` | E2E UI tier against the trimmed Release publish (`-Filter`) | `verify.ps1 -Full`, humans |
| `screenshots.ps1` | Before/after UI captures into `SCREENSHOTS/` (Node tools in `screenshots/`) | humans |
| `package.json` | The Node tools' one package: `npm ci --prefix scripts` once, then e.g. `npm run pomarblerace:race --prefix scripts -- all 1`. `three` matches the version the game loads from the CDN | humans |
| `pre-deploy.ps1` | Clears stale Kudu files and old packages on the App Service, moves `wwwroot/models` to Blob Storage | `deploy.yml` |

## ci/

| Script | Purpose | Notes |
|---|---|---|
| `css-lint.ps1` | Structural check of every stylesheet (unterminated comments, unbalanced braces) plus a ratchet on hard-coded hex colours outside `po-tokens.css` (the baseline can only go down) | Run after any scripted CSS edit |
| `js-lint/` | ESLint with correctness rules only (`no-undef`, duplicate keys, unreachable code) over `wwwroot/js` | `npm ci --prefix scripts/ci/js-lint && npm run lint --prefix scripts/ci/js-lint` |
| `ensure-azure-access.ps1` | Idempotent role assignments for the app identity and the OIDC deploy app | Every permission the app or CI needs must be added here — a role granted by hand is lost on the next re-provision |

## dev/

| Script | Purpose | Notes |
|---|---|---|
| `setup.ps1` | One-time dev-machine setup | E2E fixtures call it |
| `bundle-report.ps1` | Trimmed WASM bundle size report (top DLLs + per-CSS breakdown) | On demand |
| `coverage-matrix.ps1` | Cross-tier route-coverage matrix over the four dotnet test tiers | On demand |
| `bake-voxels.ps1` | Re-bakes PoVoxelStrike's `.pvx` volumes from the authored GLBs | Run when a GLB or `VoxelResolution` changes, then commit `App_Data/povoxelstrike/converted/` |
| `clean.ps1` | Deletes the runtime state a local run leaves in the tree: the Data Protection key ring, the log folder, and the root-level PoVoxelStrike scaffold | Never touches `src/PoMiniGames.Api/App_Data/`, which is source |

## content/

| Script | Purpose | Notes |
|---|---|---|
| `import-trivia.ps1` | Tops up the PoFunQuiz bank from Open Trivia DB, applying the `QuizQuality` rules; appends only questions the bank lacks. Authoring-time only — the app never calls a trivia service | `-WhatIf` reports without writing |
| `pocapitol-figure.mjs` | Writes `wwwroot/models/pocapitol/figure.glb` from `js/pocapitol/rig.js` | Run again after a `rig.js` change |
| `pocapitol-campus.mjs` | Writes `wwwroot/data/pocapitol/campus-osm.json` (OpenStreetMap footprints, ODbL) | Calls the Overpass API |

## Asset pipelines

Each folder builds a file the client ships or a check CI runs. They are run by hand when
the asset changes, except where CI is named.

| Path | Builds | Notes |
|---|---|---|
| `pocabinet/` | PoCabinet's world dump (`dump.cs`), the node race harness (`harness.mjs`), the debris check (`debris-check.mjs`), the splat packer (`ksplat.mjs`), the scanned house (`house-scan.py` builds its splat, `house-route.py` lays and checks its lap, `house-frame.json` is its frame; Python with numpy), the court mesh packer (`court-pack.mjs`, KTX2 and Meshopt) with the build of the texture transcoder it needs (`basis-build.sh`, Docker), and the radio voices (`radio-voices.mjs`, which writes `wwwroot/audio/pocabinet/`) | Run by hand after a track, physics, debris or dialogue change. See its README |
| `pocapitol/` | PoCapitol's Draco props (`props.mjs` writes `wwwroot/models/pocapitol/props.glb`), its loudhailer clips (`voices.mjs` writes `wwwroot/audio/pocapitol/`), and the House map's floor (`house-nav.py` writes `wwwroot/models/pocapitol/house-nav.json`: where a person can stand and how high the walls and furniture reach, from the house scan and its camera poses; Python with numpy, Pillow for `--png`) | Run by hand. `house-nav.py` needs the capture (`gaussian_pointcloud.ply`, `cameras.json`; out of the repo) and `pocabinet/house-frame.json`; it fails if a room is cut off from the rest. Run it again after a new scan or a refit of the frame |
| `poecosystem/` | PoEcosystem's creature models (`creatures.mjs` writes `wwwroot/models/poecosystem/*.glb`), its spoken thoughts and narration (`voices.mjs` writes `wwwroot/audio/poecosystem/`) and the node check of its Rapier physics (`physics-check.mjs`) | Run by hand after a model, a thought or narrator line, or the physics changes. Uses the shared `scripts/node_modules`. See its README |
| `blender/` | The scanned court PoCabinet's circuit crosses and its gaussian splat (`wwwroot/models/court.glb`, `court*.ksplat`) | Blender scripts, fed to `pocabinet/ksplat.mjs` and `pocabinet/court-pack.mjs` |
| `pomarblerace/` | The headless harness: real engine, stubbed renderer, for map health, tunnelling and the stall tuner | Run by hand; not part of CI. See its README |
| `pofighter/` | PoFighter's sprite sheet: `cutout.py` cuts the performer out of video frames (YOLO person mask + BiRefNet), `camera.py` measures the camera's pan and zoom, `pack.py` packs the moves listed in `p1.moves.json`. See its README | Python venv (ultralytics, rembg); intermediates stay under `artifacts/` |

Development is Windows/`pwsh`.
