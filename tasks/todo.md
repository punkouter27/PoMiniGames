# PoZombie Task Checklist

## Slice 1 — Asset Bake & Calibration
- [x] Write `docs/pozombie-spec.md`, `tasks/plan.md`, and `tasks/todo.md`
- [x] Add `.sog` MIME mapping to `AppPipelineExtensions.cs` and `scripts/pre-deploy.ps1`
- [x] Install `playcanvas@2.25.0` and `@playcanvas/splat-transform@3.13.1` in `scripts/`
- [x] Vendor `playcanvas.mjs` (+ `LICENSE`, `README.md`) into `src/PoMiniGames.Client/wwwroot/lib/playcanvas/`
- [x] Calibrate `scripts/pozombie/yard-frame.json` (top-of-stairs origin, Y-up, facing yard/forest)
- [x] Create `scripts/pozombie/build-yard.mjs` and `scripts/pozombie/yard-mesh.mjs`
- [x] Bake `yard.sog` (`9.01 MiB`), `yard-low.sog` (`3.01 MiB`), `yard-collision.glb` (`0.83 MiB`), and `yard-nav.json`
- [x] Render and visually inspect `spawn-view.png`, `yard-overview.png`, `collision-overlay.png`, and `nav-overlay.png`

## Slice 2 — PlayCanvas Shell & Walkable Stairs/Yard
- [x] Register `GameKey.PoZombie`, `GameCatalog` entry, and `/pozombie` route
- [x] Build `PoZombiePage.razor`, `.css`, and `wwwroot/js/pozombie/` (`index.js`, `scene.js`, `collision.js`, `player.js`, `input.js`)
- [x] Fix 3DGS layer order so zombies draw opaque before `World (transparent)` gsplat, shadows blend after `World (transparent)`, and depth-cleared `Viewmodel` renders last
- [x] Fix resize clipping by observing `canvas.parentElement` and resetting inline `canvas.style.width/height = '100%'`

## Slice 3 — Zombies, 50-Bullet Pistol → Knife Combat & ~60s Waves
- [x] Generate procedural UV-mapped normal/roughness zombie GLBs (`zombie-shambler.glb`, `zombie-runner.glb`, `zombie-brute.glb`) via headless Blender 5.3 + warm rim light
- [x] Generate sculpted headless Blender 5.3 `weapon-pistol.glb` and `weapon-knife.glb` viewmodels (replacing primitive box gun & carbine/shotgun/SMG)
- [x] Enforce strict **50-bullet Pistol → permanent Knife** survival rule, melee cone + slash animation, medkit-only drops, and metallic unsheathe audio cue
- [x] Reposition `yard-nav.json` `forestSpawns` to 6 front-treeline points directly visible from the top of the stairs

## Slice 4 — Autonomous Demo Mode & Mobile Controls
- [x] Implement `demoAi.js` with 5.0 s top-of-stairs pistol hold, aggressive melee knife pursuit, auto-restart, and non-scoring guarantee
- [x] Wire `Demo` ↔ `1-Player` toggle, responsive mobile touch overlay (`FIRE`/`SLASH`, no reload button), and lift desktop `.pz-hud-bottom` to `56px`

## Slice 5 — Leaderboard API, Storage & Integrity
- [x] Add `PoZombieHighScore`, `PoZombieScore`, `ApiJsonContext` registration
- [x] Add `PoZombieEndpoints`, `IStorageService`/`StorageService` methods, and `UnifiedLeaderboardEndpoints` projection

## Slice 6 — Polish, Tests, Audit, Rebase & Local Commit
- [x] Remove all hex colour literals from `PoZombiePage.razor.css` (using `po-tokens.css` `var(--po-*)`) and sanitize raw `Failed to fetch` error UI
- [x] Run targeted `PoZombie` JS/unit/integration tests, live Playwright visual verification (visible zombies + resize + Pistol viewmodel + HUD clearance)
- [x] Run `pwsh scripts/verify.ps1`, `scripts/audit/security-and-footprint-audit.mjs`, rebase on `origin/master`, commit locally (never push), and restart local server on `http://localhost:5080`
