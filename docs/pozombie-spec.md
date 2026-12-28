# PoZombie Technical Specification (`SPEC.md`)

## 1. Overview
**PoZombie** is a fast-paced, first-person arcade zombie survival shooter integrated into `PoMiniGames` at route `/pozombie`. Every run opens at the top of an elevated staircase overlooking a captured real-world backyard and wooded treeline (`alyard`). Escalating waves of zombies emerge from the visible front forest treeline and surge across the yard and up the stairs toward the player. Runs are tuned for ~60-second average survival in **1-Player** mode, paired with an autonomous **Demo** mode that plays live hands-free without submitting scores.

## 2. 3DGS & Collision Architecture (PlayCanvas v2.25.0)
- **Engine:** PlayCanvas Engine `2.25.0` ES module (`playcanvas.mjs`), vendored locally under `src/PoMiniGames.Client/wwwroot/lib/playcanvas/` with zero new CDN origins and zero `'unsafe-eval'`. Lazy-loaded *only* on `/pozombie` so the rest of `PoMiniGames` pays zero startup cost.
- **Renderer:** PlayCanvas `AppBase` initialized with `deviceTypes: ['webgpu', 'webgl2']`, enabling GPU-native WebGPU compute radix sorting for smooth 180° FPS turns with automatic WebGL2 fallback.
- **3DGS-Safe Layer Pipeline:** `World (opaque)` → `Entities (opaque)` (3D zombies, pickups, tracers write depth *before* gsplat) → `World (transparent)` (`yard.sog` naturally depth-tests against zombies so trees/porch railings occlude them with exact splat edges) → `Entities (transparent)` (feathered contact AO + long afternoon ground shadows blend onto the leaf litter) → `Viewmodel (opaque, clearDepthBuffer: true)` (drawn last so clearing depth never wipes zombie depth).
- **Responsive Viewport Sizing:** Observes the parent container (`canvas.parentElement`) via `ResizeObserver` + `window.resize`, keeps `canvas.style.width/height = '100%'`, and resizes the graphics device buffer directly to avoid narrow-start clipping.
- **Static MIME & Deploy:** `.sog` mapped to `application/octet-stream` in `AppPipelineExtensions.cs` (zero-copy `SendFile`, bypassing dynamic compression) and `scripts/pre-deploy.ps1`.
- **Offline Baked Assets (`src/PoMiniGames.Client/wwwroot/models/pozombie/`):**
  - Raw source files (`C:\Users\punko\Downloads\alyard\free`: `gaussian_pointcloud.ply` 1.24 GB, `splat.splat` 160 MB, `mesh.glb` 18.3 MB, `cameras.json`) remain **outside** the repository.
  - `yard.sog` (`9.01 MiB`, SH1), `yard-low.sog` (`3.01 MiB`, SH0 fast-start), `yard-collision.glb` (`0.83 MiB` plain uncompressed double-sided glTF 2.0), `yard-nav.json` (0.5 m walkable/height grid with 6 front-treeline spawns directly visible from the stairs).

## 3. Collision & First-Person Movement
- **Spatial-Hash Triangle Collision (`collision.js`):** Parses `yard-collision.glb` directly in JS with a 1.5 m XZ spatial hash for capsule stair descent/ascent (`radius: 0.35 m`, `height: 1.72 m`, `eyeHeight: 1.65 m`, `stepHeight: 0.42 m`), wall sliding, and exact Möller–Trumbore bullet raycasts.
- **Controls:**
  - Desktop: Pointer Lock mouse-look, `WASD`/Arrow movement, `LMB`/Space fire or slash, `Esc` pause.
  - Mobile/Touch: Left virtual move stick, right drag-look area, dedicated Fire/Slash button positioned clear of the center reticle.

## 4. Combat & 50-Bullet Pistol → Knife Rule
- **Primary Pistol (`weapon-pistol.glb`):** Single **50-bullet total pool**, no reloads, no ammo refills. Sculpted headless Blender 5.3 viewmodel with parkerized steel slide, rear serrations, tritium iron sights, and muzzle flash/tracer feedback.
- **Permanent Knife Fallback (`weapon-knife.glb`):** Once bullet 50 is fired, the player permanently switches to a sculpted tactical survival knife (`55` dmg, `1.8×` headshot bonus, `2.85 m` melee raycast + forgiving forward cone sweep, diagonal slash arc animation, metallic unsheathe audio cue) for the rest of the run.
- **No Powerups or Pickups:** Pure survival — zombies never drop weapons, ammo, or medkits.
- **Hit Zones & Scoring:** Per-zombie head hitbox sphere vs. torso capsule; 4-second kill-streak multiplier (`×1` to `×5`).

## 5. Zombie Archetypes, Multi-Material PBR Textures, Autumn IBL & ~60s Wave Director
- **Sculpted Photorealistic 3D Entities (Headless Blender 5.3 GLBs):** `scripts/pozombie/blender-zombies.py` uses vectorized `numpy` seamless 512×512/256×256 PBR maps (`EXT_texture_webp`, quality `82`, `~455–465 KB` each) paired with `COLOR_0` anatomical bruising, blood, crevice AO, and mud gradients across 9 distinct materials (`skin`, `jacket`, `shirt`, `pants`, `leather`, `sole`, `hair`, `eyes`, `teeth`, `buckle`). Sculpted ragged hair clumps, deep bruised orbital sockets with glossy wet bloodshot cataract eyes (`roughness 0.06`, no glowing LED bulbs), stained recessed teeth, open collared jackets, leather belts/buckles, grasping hands & thumbs, and matte-sole combat boots preserve the exact animation node hierarchy (`zombie_root -> torso -> (head -> eyes, armL, armR), legL, legR`).
  - **Shambler** (`zombie-shambler.glb`, Wave 1+): Weathered olive canvas field jacket, steady limping crowd pressure.
  - **Runner** (`zombie-runner.glb`, Wave 2+): Faded rust-crimson plaid flannel, fast hunched rusher.
  - **Brute** (`zombie-brute.glb`, Wave 3+): Heavy charcoal oilskin work coat, broad-shouldered tank.
- **Lighting, Ragdolls & Motion:** PlayCanvas `EnvLighting.generateAtlas` autumn forest IBL (`envAtlas`) paired with balanced warm sun, cool sky fill, leaf-litter bounce, subtle warm directional rim light (`entitiesLayer` only), dark grounded contact/directional shadows (`useSkybox = false`), per-zombie asymmetric limping stride, head twitch, and hit flinch recoil. On death, zombies trigger an articulated directional ragdoll collapse ([ragdoll.js](file:///c:/Users/punko/Downloads/_CODEMATT/PoMiniGames/src/PoMiniGames.Client/wwwroot/js/pozombie/ragdoll.js)) that bounces once and **remains permanently on the ground** (up to `MAX_CORPSES = 48`), physically shoved aside and spun when living zombies or the player walk into them.
- **Navigation:** Flow-field BFS pathing on `yard-nav.json` from 6 visible front-treeline `forestSpawns[]` straight toward the player.

## 6. Autonomous Demo Mode
- Starts at the top of the stairs with the 50-bullet Pistol, holding and shooting for `5.0 s` once zombies appear before descending into the yard.
- When ammo hits 0 and the Knife equips, immediately pursues living zombies into melee range (`<= 2.2 m`) and slashes them down.
- Auto-restarts 3 s after defeat; **never** submits scores.

## 7. PoMiniGames Shell, API & Leaderboard Integration
- **Shared:** `GameKey.PoZombie` (`"pozombie"`), `PoZombieHighScore`, `PoZombieScore` bounds validator.
- **Client:** `GameCatalog` entry, `ApiJsonContext` DTO registrations, `PoZombiePage.razor` + `.css` using `po-tokens.css` (`--po-*`, zero new hex literals), desktop `.pz-hud-bottom` lifted to `56px` to clear `Stats Tab` / `v261225`, sanitized connection error messaging, and full PlayCanvas disposal on route leave.
- **API & Storage:** `GET/POST /api/pozombie/highscores` (anonymous identity via `X-Player-Id`/`X-Player-Initials`, guarded by `ScoreIntegrityGuard` + CSRF + `X-Play-Session`), ratcheted best row per player in Azure Table Storage, projected into `/api/leaderboards/pozombie`.
