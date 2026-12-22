# PoEcosystem tools

Node and headless Blender 5.2 tools for PoEcosystem's assets and checks. None of them is part of the app build: each writes files the client ships or validates simulation/model contracts.

| Script | What it does |
|---|---|
| `blender-creatures.py` | Headless Blender 5.2 generator authoring organic skinned GLBs: `wwwroot/models/poecosystem/{rabbit,deer,wolf,human}.glb`. |
| `blender-flora.py` | Headless Blender 5.2 generator authoring all 14 layered trees/bushes/palms/snags/berries into `flora.glb`. |
| `validate-models.mjs` | Validates every `.glb` header, `COLOR_0`, skinning, clips, extras metadata, and F1 size budget. |
| `voices.mjs` | Voices every creature thought and narrator line locally via Kokoro-82M into `wwwroot/audio/poecosystem/`. |
| `physics-check.mjs` | Runs Rapier physics (`sim/physics/rapierWorld.js`) headlessly and validates terrain grounding and settling. |
| `rl-train-pipeline.mjs` | Headless Evolution Strategies RL trainer emitting INT8 `.qmlp` weights and Azure Monitor metrics JSON. |
| `pcg-balance-audit.mjs` | Fast-forwards candidate seeds to rank biodiversity (`Shannon H'`) and extinction resistance. |
| `stars.mjs` | Packs the Yale Bright Star Catalogue into `wwwroot/models/poecosystem/stars.bin`. |

```powershell
# Headless Blender 5.2 organic assets:
"C:\Program Files\Blender Foundation\Blender 5.2\blender.exe" -b -P scripts/poecosystem/blender-creatures.py
"C:\Program Files\Blender Foundation\Blender 5.2\blender.exe" -b -P scripts/poecosystem/blender-flora.py
node scripts/poecosystem/validate-models.mjs
node scripts/poecosystem/rl-train-pipeline.mjs --quick
node scripts/poecosystem/pcg-balance-audit.mjs --seeds 2 --years 2
node scripts/poecosystem/physics-check.mjs
```
