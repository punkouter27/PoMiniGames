# PoZombie Vertical-Slice Plan

## Slice 1 — Asset Bake & Calibration *(current)*
- **Deliverables:**
  - `docs/pozombie-spec.md`, `tasks/plan.md`, `tasks/todo.md`
  - `.sog` MIME mapping in `src/PoMiniGames.Api/Infrastructure/AppPipelineExtensions.cs` and `scripts/pre-deploy.ps1`
  - Vendored PlayCanvas `2.25.0` runtime in `src/PoMiniGames.Client/wwwroot/lib/playcanvas/`
  - `scripts/pozombie/yard-frame.json`, `build-yard.py`, `yard-mesh.mjs`, `render-preview.mjs`
  - Baked lighter assets under `src/PoMiniGames.Client/wwwroot/models/pozombie/`: `yard.sog` (<= 18 MB), `yard-low.sog` (<= 6 MB), `yard-collision.glb` (<= 3 MB), `yard-nav.json` (< 100 KB)
  - Calibration PNG previews (`spawn-view.png`, `yard-overview.png`, `collision-overlay.png`, `nav-overlay.png`)
- **Acceptance Criteria:**
  - `yard.sog` and `yard-collision.glb` share the exact `(R, origin_scan, scale)` transform with zero visible offset in `collision-overlay.png`.
  - Every `forestSpawn` and `yardWaypoint` in `yard-nav.json` has a continuous BFS walkable route to `spawn.player` up the stairs.
  - `spawn-view.png` shows the player at the top of the stairs looking down across the yard toward the forest treeline.
- **Verification:** `dotnet build src/PoMiniGames.Api/PoMiniGames.Api.csproj`, security/footprint audit script, file size checks, visual inspection of rendered PNGs.
- **Approval Gate:** Pause after Slice 1 for user confirmation of spawn point and facing angle before starting Slices 2–6.
- **Blast Radius:** Isolated (`scripts/pozombie/`, `wwwroot/lib/playcanvas/`, `wwwroot/models/pozombie/`, 2 lines in `AppPipelineExtensions.cs` and `scripts/pre-deploy.ps1`).

## Slice 2 — PlayCanvas Shell & Walkable Stairs/Yard
- **Deliverables:** Register `GameKey.PoZombie` + `GameCatalog` + route `/pozombie` (`PoZombiePage.razor`, `.css`), `wwwroot/js/pozombie/` (`index.js`, `scene.js`, `collision.js`, `player.js`, `input.js`).
- **Acceptance Criteria:** `/pozombie` loads `yard-low.sog` then `yard.sog` via PlayCanvas WebGPU/WebGL2 with zero console errors; player moves smoothly down/up stairs and stops at walls/bounds; clean resource teardown on leave.
- **Test Assertions:** Navigation/dispose leaves zero dangling listeners or WebGL/WebGPU contexts; BVH capsule stays grounded on stairs (`stepHeight: 0.42m`).
- **Blast Radius:** Low (`GameKey.cs`, `GameCatalog.cs`, `PoZombie` client feature, `wwwroot/js/pozombie/`).

## Slice 3 — Zombies, Combat, Pickups & ~60s Waves
- **Deliverables:** `zombies.js` (Shambler/Runner/Brute), `waves.js`, `weapons.js`, `combat.js`, `audio.js`, headless sim tests in `scripts/ci/js-tests/`.
- **Acceptance Criteria:** Zombies spawn at `forestSpawns[]`, path across yard and up stairs, occlude cleanly behind `yard-collision.glb`; headshots deal 2.5× damage with distinct feedback; pickups spawn and expire back to primary weapon; average wave pressure overwhelms around 45–75 s.
- **Test Assertions:** `kills >= headshots >= 0`, `score >= 0`, `wave >= 1`, weapon fallback invariant on ammo depletion.
- **Blast Radius:** Isolated (`wwwroot/js/pozombie/`, `scripts/ci/js-tests/`).

## Slice 4 — Autonomous Demo Mode & Mobile Controls
- **Deliverables:** `demoAi.js`, `Demo` ↔ `1-Player` mode toggle in `PoZombiePage.razor`, responsive mobile touch controls.
- **Acceptance Criteria:** Demo mode plays autonomously (aim/fire/reload/kite/auto-restart after 3 s) and never calls score submission API; switching to 1-Player resets cleanly; mobile controls keep center sightline clear.
- **Test Assertions:** Demo mode produces zero `POST /api/pozombie/highscores` requests; touch controls visible at mobile viewport.
- **Blast Radius:** Isolated (`PoZombiePage.razor`, `PoZombiePage.razor.css`, `wwwroot/js/pozombie/`).

## Slice 5 — Leaderboard API, Storage & Integrity
- **Deliverables:** `PoZombieHighScore.cs`, `PoZombieScore.cs`, `ApiJsonContext.cs`, `PoZombieEndpoints.cs`, `IStorageService`/`StorageService`, `UnifiedLeaderboardEndpoints.cs`, test fixture parity if needed.
- **Acceptance Criteria:** `POST /api/pozombie/highscores` validates bounds, checks integrity, and ratchets best score per player; `GET /api/leaderboards/pozombie` returns normalized ranked entries; invalid payloads return 400.
- **Test Assertions:** Score range validation, Demo exclusion, ratcheting high-score overwrite only when higher, weekly board support.
- **Blast Radius:** Medium (Shared DTOs, StorageService, UnifiedLeaderboardEndpoints, API endpoints).

## Slice 6 — Targeted Tests, Audit & Screenshots
- **Deliverables:** Targeted Unit tests (`PoZombie*`), Integration tests (`PoZombie*`), Playwright UI test (`PoZombieUiTests.cs`), `scripts/ci/js-tests/`, security/footprint audit, `pwsh scripts/screenshots.ps1 -Feature pozombie`.
- **Acceptance Criteria:** All targeted `PoZombie` unit/integration/JS/UI tests pass; zero CSP/SRI regressions; desktop + mobile screenshots visually inspected.
- **Blast Radius:** Verification only (`tests/*PoZombie*`, `SCREENSHOTS/`).
