# Notes

Identity, deployment, the F1 budget and other operating notes. Moved out of README.md on 2026-11-29.


- Identity: no sign-in, no OAuth. First-time visitors on the main page are prompted for
  3-letter initials (`A–Z`, persisted in `localStorage`) or can skip to 3 blank spaces
  (`"   "`), paired with a persistent browser `playerId` sent via `X-Player-Id` /
  `X-Player-Initials` headers (and SignalR query params) and resolved by `UsePlayerIdentity()`
  (`Infrastructure/PlayerIdentityExtensions.cs`) on the server.
- Controls are Radzen components: Radzen's theme is linked once, first, in `index.html`, and the
  app's own wrappers in `Features/Shared/Shell/` keep each game's look (`PoButton`, `PoTextBox`
  carry only the plain class `po-rz-plain`; `PoSelect` is a `RadzenDropDown` over (value, text)
  pairs). Switches, checkboxes, select bars, sliders, grids, tabs and charts are Radzen's own.
  The start, pause and end cards are still native `<dialog>`s (open item, AGENTS.md). In-game
  HUDs and in-canvas UI stay custom CSS / JS.
- **Each game is a Razor page plus a JavaScript engine, except PoMule**, whose rules are C# in
  `PoMiniGames.Shared/Games/PoMule` (unit-tested, seeded, deterministic) with JavaScript only
  drawing and moving the avatars. The server replays a submitted match from its seed and
  action log (`PoMuleRunVerifier`).
- **Two three.js versions.** Every 3D engine renders with three r186 `WebGPURenderer` and node materials (TSL): PoEcosystem,
  PoBrawl, PoMarbleRace, and (ported 2026-11-21) PoCabinet, PoVoxelStrike and PoCapitol. The r165 `three` build is
  left only for `platform/postFx.js` and `platform/3d/paperField.js`, which no engine imports any more. PoEcosystem's details: it uses the r186 build, imported as `three-eco/webgpu` / `three-eco/tsl` / `three-eco/addons/`; it
  falls back to three's WebGL2 backend by itself, and `?ecoBackend=webgl2` forces that.
  On WebGPU it also runs a bird flock and the water's ripples as compute passes
  (`render/flock.js`, `render/ripples.js`; the WebGL2 backend keeps the CPU birds and flat
  water), and its high tier adds a second, sharper shadow map and ambient occlusion
  (`render/shadows.js`, `render/postProcess.js`; `?ecoCsm=off`, `?ecoAo=off`). Its creatures
  are animated glTF models (`wwwroot/models/poecosystem/*.glb`, baked to a bone texture by
  `render/creatureModels.js`; a species whose file does not load keeps its box rig, and
  `?ecoCreatures=boxes` forces that).
  PoBrawl uses the same r186 build (`?brawlBackend=webgl2` forces its fallback; its GPU blood,
  crowd and confetti simulations need WebGPU and switch off without it). PoCabinet's post chain
  (`pocabinet/postfx.js`) is a r186 `RenderPipeline` on top of `postStack.js`, with SSR on the wet road in the rain.
  `three` (r165, no engine left on it), `rapier` (`@dimforge/rapier3d-compat` `0.21.0`, the engine behind
  `platform/physics/`; PoMarbleRace's node harness in `scripts/pomarblerace` loads the same version) and the r186 files are pinned with SRI in the import map in `wwwroot/index.html`, while `cannon-es` (`0.20.0`, now only PoEcosystem's fallback)
  and `yuka` (`0.7.8`) resolve to their local copies under `wwwroot/lib/` so browsers, Web
  Workers, and Node tests load the same artifact. `wwwroot/lib/basis/` is Basis Universal's
  KTX2 texture transcoder (`v1_60`, Apache 2.0), built here without string-made functions
  (`scripts/pocabinet/basis-build.sh`) because the CDN build cannot run under the site's CSP;
  PoCabinet's court mesh is the one thing that uses it. PoEcosystem's sim worker also steps its
  ragdolls, logs and rocks with Rapier (`sim/physics/rapierWorld.js`), imported by the same CDN
  URL (`RAPIER_CDN_URL` in `sim/core/config.js`; workers have no import map); if it does not
  arrive within four seconds the island runs on the local `cannon-es` instead. See the
  [visual architecture dashboard](docs/2026-11-12/VISUAL_ARCHITECTURE_DASHBOARD.html).
- Offline-friendly PWA: finished scores park locally and sync on reconnect.
- Deploy: push to `master` (App Service `app-5ln5hfdrvof5u-f1win2` (the repo variable `AZURE_WEBAPP_NAME`), F1, resource group `PoMiniGames`).

PoRacer ranks **best completed laps**, separately from final race times. Its legacy JSON
field and Azure Table column `totalTimeSeconds` / `TotalTimeSeconds` retain their names
for stored-score compatibility; existing rows are preserved without inferred conversion.
Solo races have 63 AI rivals and spectator demos have 64 AI cars (the grid is two staggered
columns that follow the road from the start line); online rooms remain
capped at 8 cars. The minimap is removed. Add `?perf=1` to a PoRacer URL and inspect
`window.PoRacer.getPerformanceProfile()` for frame rates and render-stage timings.
Track bitmaps respect the canvas pixel budget, including backing-store ratios below 1,
without rebuilding on every frame.
Join/rejoin snapshot numbers use Blazor's direct byte-array interop transfer rather than
JSON-formatting 1,400 floating-point values on the browser's WASM main thread.
Streaming snapshots retain the existing SignalR wire format but are decoded in native
JavaScript; only the four visible standings rows return to Blazor. All cars still feed
interpolation, rendering, and audio, and the HUD's field size comes from the complete roster.
PoRacer's weather is one draw per track and UTC day (`PoRacerWeather` in `PoMiniGames.Shared`,
the same hash `js/platform/weather.js` uses for its overlay): 58% clear, 25% rain, 11% snow, 6% fog. The
server races in it (grip 0.90 in rain, 0.80 in snow: less traction, longer braking, understeer
that grows with speed, earlier slides; fog changes nothing but the view) and sends it in
`PoRacerStaticWorld.Weather`, so the overlay draws what the sim ran. Laps set in the wet go on
the same boards as dry ones and are slower; the medal times are dry-track times.
`.github/workflows/deploy.yml` is the only workflow: on a push to `master` (or a manual run) it
checks formatting, builds, runs the Unit and Integration tiers,
publishes the API, prepares the live
site (`scripts/pre-deploy.ps1`), deploys to `vars.AZURE_WEBAPP_NAME` (`app-5ln5hfdrvof5u-f1win2`), and waits until `/health/live`
answers with this commit's `X-Commit`. E2E tiers, Bicep, CSS and JS lint run locally
(`pwsh scripts/verify.ps1`, `-Full` for the E2E tiers). Provision or update Azure resources locally with
`az deployment sub create -l westus2 -f infra/main.bicep -p infra/main.bicepparam`.

**F1 budget (2026-11-22).** The Windows F1 plan allows 331 MB/day of data out and 1 GB of disk; going over
stops the site (`QuotaExceeded`, deploys get a 403). So:
- The deploy has no rollback step and never pulls a zip of the live site from Kudu.
- `scripts/pre-deploy.ps1` deletes old run-from-package zips in `data/SitePackages`, and, when the
  app has `PoMiniGames__Models__BaseUrl`, uploads changed `wwwroot/models` and large `wwwroot/data/pofighter`
  media (`.webp`, `.mp4`, `.webm`) to the public `models` blob container and strips them from the package.
  The app then redirects `/models/*` and `/data/pofighter/*` media there (`UsePoMiniGamesModelRedirect`,
  also added to CSP `connect-src`, `img-src`, and `media-src`). Unset (dev, tests), they are served from wwwroot.
- Release publishes Brotli copies only (`Directory.Build.props`), not gzip as well.
- Pushes that touch only root `*.md` files or `SCREENSHOTS/` do not build or deploy.

**Local verification.**
- Quick gates (warnings are errors): `dotnet format PoMiniGames.slnx --verify-no-changes`, `dotnet build PoMiniGames.slnx -c Release`, `pwsh scripts/ci/css-lint.ps1`, `npm run lint --prefix scripts/ci/js-lint`.
- Test tiers in `tests/`: `.Unit`, `.Integration`, `.E2EAPI`, `.E2EUI` (run trimmed E2E UI via `pwsh scripts/run-e2eui.ps1`, or run everything with `pwsh scripts/verify.ps1 -Full`).
- UNITE is not used in this repo: it comes from PoPunkouterSoftware, where all UNITE training is done; only the Unreal apps and PoRobotTrain use it; Unity apps and this web app do not (AGENTS.md).
