# playcanvas (vendored)

PlayCanvas Engine ES module build used exclusively by **PoZombie** (`/pozombie`) for
WebGPU compute-sorted 3D Gaussian Splat (`.sog`) rendering with WebGL2 fallback.
Lazy-loaded only when entering `/pozombie` — zero cost to the rest of `PoMiniGames`.

| | |
|---|---|
| Upstream | https://github.com/playcanvas/engine |
| Licence | MIT — see [LICENSE](./LICENSE) |
| Version | 2.25.0 (`playcanvas.min.mjs`) |
| Build | Published minified ESM bundle, unmodified |

**To upgrade:** update `playcanvas` in `scripts/package.json`, copy
`scripts/node_modules/playcanvas/build/playcanvas.min.mjs` to `playcanvas.mjs`
and `LICENSE` here, then verify `/pozombie` renders cleanly with no CSP errors.
