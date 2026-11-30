# PoMarbleRace node tools

Headless runs of the real Marble Race engine (`src/PoMiniGames.Client/wwwroot/js/pomarblerace/`).
Only the renderer, the audio graph and the window-only effects are swapped for stubs
(`loader.mjs`, `stubs/`, `env.mjs`); maps, physics, marbles and every per-step rule are the
shipped code. Not part of the app build.

```powershell
npm ci --prefix scripts
node scripts/pomarblerace/harness.mjs race all 1       # full 101-marble race per map, JSON per line
node scripts/pomarblerace/harness.mjs tunnel all       # fire every marble at the speed cap into floor and walls
node scripts/pomarblerace/tune-stall.mjs all 1,2       # sweep tuning.js STALL_* and print a table
```

- Physics is Rapier (`@dimforge/rapier3d-compat` 0.21 from `scripts/package.json`, mapped as `rapier` by `loader.mjs`) behind `platform/physics/cannonCompat.js`; `softBody.js` (GPU compute) is stubbed.
- A race is repeatable: `Math.random` and the course seed are pinned per seed argument.
- Playground Run's visual model is Draco-compressed (a browser Worker decodes it); the harness
  loads an empty model in its place. Its physics comes from `playground_colliders.glb` and the
  baked lanes, so nothing physical changes.
- `tune-stall.mjs` runs each candidate in its own process with `PMR_TUNE` (a JSON object of
  tuning.js constants), which `loader.mjs` writes into tuning.js as it loads. It never edits
  tuning.js itself.
- The browser equivalent is the E2EUI `MarbleRaceMapCertificationTests`.

- `census.mjs <mapId|all> <seed[,seed...]>` runs the full field to the end (the race is not cut at the winner) and prints stalls over 8 s, longest stall and finish spread per seed; `PMR_ENGINE=<older engine dir>` compares two revisions.
- `winprob-train.mjs collect <fromSeed> <toSeed>` / `fit <samples...>` fits the standings tower's win-chance weights (`js/pomarblerace/winprob.js`) from headless races.
