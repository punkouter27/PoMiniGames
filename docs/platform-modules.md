# Platform Engine Modules (20)

All 20 shared platform plugins and engine modules live under `src/PoMiniGames.Client/wwwroot/js/platform/` (plus supporting `AudioWorklet`s in `wwwroot/js/worklets/` and offline CLIs in `scripts/pipeline/`). They are indexed in `wwwroot/js/platform/modulesRegistry.js` and adhere to the repo's constraints: browser-only execution (no server AI), CSP-safe (no `'unsafe-eval'`), and bandwidth-conscious for the Azure F1 tier.

| # | Domain | Module | Path | Primary Games |
|---|---|---|---|---|
| 1 | Rendering | `SparkSplatRenderer` + `RadixSplatSorter` | `platform/3d/sparkSplatRenderer.js` | PoCabinet, PoCapitol, PoMarbleRace |
| 2 | Rendering | `BatchedBvhScene` + `AabbBvh` | `platform/3d/bvhBatchedMesh.js` | PoVoxelStrike, PoCapitol, PoCabinet |
| 3 | Rendering | `createSsrGtaoPass` (WGSL/TSL) | `platform/3d/ssrGtaoPass.js` | PoCabinet, PoFighter, PoBrawl, PoMarbleRace, PoCapitol |
| 4 | Rendering | `MsdfText3D` | `platform/3d/msdfText3d.js` | PoCapitol, PoCabinet, PoBrawl, PoMarbleRace |
| 5 | Compute | `MlsMpmSolver` (WGSL + CPU) | `platform/3d/mlsMpmSolver.js` | SandPlayground, PoCabinet |
| 6 | Compute | `GpuCrowdField` (WGSL + CPU) | `platform/3d/gpuCrowd.js` | PoCapitol, PoEcosystem |
| 7 | Compute | `VoxelGreedyMesher` | `platform/3d/voxelGreedyMesher.js` | PoVoxelStrike, PoCapitol |
| 8 | Compute | `FluidGridV2` (WGSL + CPU) | `platform/3d/fluidGridV2.js` | PoMarbleRace, PoCabinet, PoCapitol, PoEcosystem |
| 9 | Physics | `ActiveRagdollController` | `platform/physics/activeRagdoll.js` | PoBrawl, PoCapitol |
| 10 | Physics | `Box2DSim` | `platform/physics/box2dSim.js` | ConnectFive, PoRacer, PoFighter |
| 11 | Physics | `VehicleDynamics` (Pacejka) | `platform/physics/vehicleDyn.js` | PoCabinet |
| 12 | Audio | `HrtfSpatializer` + `po-hrtf` worklet | `platform/hrtfSpatializer.js`, `worklets/hrtfProcessor.js` | PoCapitol, PoCabinet, PoMarbleRace |
| 13 | Audio | `AcousticZoneMixer` | `platform/acousticZones.js` | PoCabinet, PoCapitol, PoFighter |
| 14 | Audio | `PhysicalModelSynth` + `po-physical-model` worklet | `platform/faustPhysicalDsp.js`, `worklets/physicalModelProcessor.js` | PoMarbleRace, PoCabinet, PoVoxelStrike, PoBrawl |
| 15 | AI / ML | `OnnxPolicyRunner` + `QuantizedMlpPolicy` | `platform/ai/onnxPolicyRunner.js` | PoMarbleRace, PoRacer, PoCabinet, PoMule |
| 16 | AI / ML | `PoseMoveSegmenter` | `platform/ai/poseMoveSegmenter.js` | PoFighter |
| 17 | AI / ML | `SemanticMatcher` | `platform/ai/semanticMatcher.js` | PoCoupleQuiz |
| 18 | Pipeline | `createOptimizedGltfLoader` + CLI | `platform/storage/ktx2MeshoptLoader.js`, `scripts/pipeline/optimize-assets.ps1` | PoCabinet, PoEcosystem, PoBrawl |
| 19 | Pipeline | `SpzSplatDecoder` + CLI | `platform/storage/spzSplatDecoder.js`, `scripts/pipeline/compress-splats.mjs` | PoCabinet, PoCapitol |
| 20 | Pipeline | `OpfsAssetCache` | `platform/storage/opfsCache.js` | PoCabinet, PoCapitol, PoFighter, PoEcosystem, PoMarbleRace |

## Verification

Run the Node unit test suite covering all 20 modules:

```powershell
node --test scripts/ci/js-tests/platform-modules.test.mjs
```
