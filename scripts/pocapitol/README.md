# PoCapitol scripts

`props.mjs` writes the Draco props (`wwwroot/models/pocapitol/props.glb`); `voices.mjs` writes the loudhailer
clips (`wwwroot/audio/pocapitol/`). The rest of this file is the **Courtyard** map's scan assets.

## The courtyard scan

A walk-through video of a high-rise courtyard (a red-brick tower along one long side, pavers and planters, two
pergolas, a lawn at the far end), reconstructed by FreeGaussian into a gaussian splat
(`gaussian_pointcloud.ply`, 4.998M gaussians with degree-3 colour, 1.2 GB) and a textured mesh (`mesh.glb`,
579k triangles, 8 WebP atlases). Both are kept out of the repo (default folder
`G:/My Drive/VAULT/_3DGFX/REFS/myoutdoor/freegaussian`) and are in **one** frame.

`courtyard-frame.json` maps that frame into the game's: right-handed, Y up, metres, the **origin on the floor
under the entrance canopy** (where the player starts), **+Z along the facade** toward the lawn end and **+X out
from the facade across the courtyard** (the facade stands at x of about -1, the lawn at x 17 to 34, z 6 to 19).
Scale is metres per scan unit, **1.0**: the entrance doors are 2.4 units tall and the tower's window rows repeat
every 2.7, which is 2.4 m and 2.7 m to 3 m for a residential building (about +-10%; nothing in the scan is a
surveyed length).

**The map is only where the video was shot.** The capture's camera path (`cameras.json`, 8210 cameras, already in
the scan frame) is taken through the same frame, dilated by `margin_m` (3.5 m, so the player can reach the edge
of what the camera saw), gaps up to `close_m` (3 m) closed, enclosed holes filled, plus a 3.5 m disc round the
spawn. That region is about 1780 m2: game x -3.5 to 36.5, z -43 to 25 (40 m by 68 m). The nav grid is the tight
rectangle round it with everything outside blocked; the splat keeps it plus a `ring_m` (14 m) so the view to the
edge is not empty (the second tower's wall stands about 10 m past the north end), and the mesh keeps it plus 6 m.
The sky, what lies beyond `background_dist_m` (30 m) of the region or above `background_y_m` (25 m) and the
shell outside the first crop box are kept; the blurry, unscanned content in between is dropped. The rule's numbers
are in the `region` block of `courtyard-frame.json` and are overridden by `--cameras --margin --close --ring
--mesh-ring` (every step takes them; `courtyard-build.py region <cameras.json> <out.json>` writes the mesh's mask).

```powershell
npm ci --prefix scripts                       # once
python scripts/pocapitol/courtyard-build.py all [--src <folder with the two files>] [--tmp <scratch dir>]
```

`all` does the three steps below and writes `src/PoMiniGames.Client/wwwroot/models/pocapitol/courtyard/`; every
file is built under `--tmp` and renamed into place, so a reader never sees half a file:

| File | Size | What |
|---|---|---|
| `courtyard.ksplat` | 28.9 MB | 1.2M splats, base colour, level 1 (24 bytes a splat) |
| `courtyard-low.ksplat` | 6.3 MB | its first 260k rows, shown first and for the low tier; spread evenly over the scene, the sky first |
| `courtyard.glb` | 5.3 MB, 201k triangles | the same scan as a mesh in the game frame (KTX2 atlases, Meshopt geometry), the low tier and fallback |
| `courtyard-nav.json` | 32 KB | the walk and collision grid, below |

1. **Splat** (`courtyard-build.py splat <ply> <out.ply> [--budget N] [--head N]`, then
   `scripts/pocabinet/ksplat.mjs <ply> <out> 1 0`): maps every gaussian into the game frame (centres,
   rotations, log-scales), crops to the region and its ring (above), drops what is near-invisible,
   huge or alone in its half-metre cell, keeps the `--budget` most important (opacity x footprint, weighed up on
   the ground the player walks) and orders the rows so any leading share is that share of every part of the
   scene. The sky is a shell of about 40k gaussians beyond the crop, a few hundred of them 30 to 60 m across,
   opaque and light blue or white: all of them are kept (without the big ones the sky renders black).
   Colour is the base colour only (degree 0): the far shell's view-dependent terms are small.
2. **Nav** (`courtyard-build.py nav <ply> <out.json> [--png out.png]`): from the same gaussians, inside the region
   (everything outside it is blocked). The floor of a
   0.5 m cell is the 20th percentile of the solid gaussians under 1.6 m (median-filtered 3 x 3); a cell is a
   wall when 4 or more solid gaussians sit between 0.45 and 1.9 m over its floor, or its floor is more than
   0.38 m from a neighbour's, or it has no floor; blocked components of 2 cells or fewer are noise and opened;
   only the cells the spawn can reach stay open. The enemy zones are 12 x 10 m on open ground, picked as the farthest
   by walking from the spawn (and a second one 14 m or more from it), each checked for a route. `--png` draws it over the scan with the features, the enemy zones
   and the widest route; **look at it** after any change.
3. **Mesh** (`node scripts/pocapitol/courtyard-mesh.mjs <mesh.glb> <tmp.glb> --region <region.json>`, then
   `node scripts/pocabinet/court-pack.mjs <tmp.glb> <wwwroot>/models/pocapitol/courtyard/courtyard.glb --quality 128 --effort 2`, both from
   `scripts/`): decodes the quantized positions (the export is normalized int16 under one node with a scale of
   94.57), bakes the node and the frame into them, crops by triangle centroid (inside the region + 6 m), drops islands under 60
   triangles, simplifies with the borders locked (to about 200k triangles, not the 120k asked for: the 8 atlas charts' seams
   are borders, and letting them collapse opened holes in the floor), halves the atlases to 1024 x 2048 and writes the materials double-sided (the scan's winding is not
   consistent); `court-pack.mjs` then makes the atlases KTX2 (ETC1S) and the geometry Meshopt, which the page's
   glTF loader (`pocabinet/gltfLoader.js`) decodes.

### `courtyard-nav.json` (version 1)

```text
cell 0.5, origin [minX, minZ], cols, rows        grid: cell (col, row) covers x = origin[0] + col * cell .. +cell, z = origin[1] + row * cell ..
blocked   base64, bit-packed row-major, bit 1 = blocked, LSB first in each byte, row = z index, col = x index
ground    base64, int16 little-endian centimetres of floor height (game Y) per cell, row-major; the spawn floor is 0
bounds    [minX, minZ, maxX, maxZ]
spawn     { player: [x, z, heading], enemy: [{ x, z, w, d }, ...] }     x, z are the centre of a zone
entrance  { x, z, r }                                                   the door and canopy
features  [{ kind: lawn | planter | bench | pergola | facade, x, z, w, d }]   hints, found from the scan
stats     walkable fraction, route clearances, filled floor cells
```

**Heading** is radians from +Z toward +X: the player faces `(sin h, cos h)` in `(x, z)`. 0 faces along the
facade, pi/2 straight out across the courtyard. The player starts facing the enemy zones (1.88 rad, out across the courtyard and a little toward -Z).

The courtyard has two levels: the terrace along the tower (x 0 to 18, floor about 0 to -0.15) and the plaza and
lawn (x 19 and out, about -0.5), joined by steps of about 0.4 m. The grid's `ground` carries that; steps are not
flagged as a feature, as the detector found noise. `enemy[0]` is the far (south) end, about x 15 to 27, z -36 to
-26, 47 m from the spawn by walking; `enemy[1]` is the lawn's north-east corner (x 25 to 37, z 10 to 20). The
widest route from the spawn to them keeps 1.0 to 1.2 m from walls and benches. The player starts under the
canopy at the west edge, so the whole region is out across the courtyard from them.

### Validating

```powershell
node -e "const j=JSON.parse(require('fs').readFileSync('src/PoMiniGames.Client/wwwroot/models/pocapitol/courtyard/courtyard-nav.json'));console.log(j.cols,j.rows,j.spawn)"
```

The ksplat header is parsed by `wwwroot/js/platform/3d/splats.js` (`parseKSplat`); `ksplat.mjs` prints the splat
count it wrote. To look at a splat headless, render the PLY (`courtyard.ply` in `--tmp`) from the spawn,
`(0.4, 1.7, 0)`, toward `(20, 2, -6)`, and from an enemy zone, `(20.7, 1.7, -31)`, toward `(6, 2.5, -6)`.
