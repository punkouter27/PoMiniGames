# PoEcosystem — UE 5.8 Architecture Blueprint (Top 20)

This companion document maps all 20 PoEcosystem enhancements implemented in the `.NET 10 Blazor WASM` web client to their equivalent **Unreal Engine 5.8** (`C++` / `MuJoCo` / local `ONNX` / `PCG` / `MetaSounds` / `Lumen Lite` / `MegaLights`) architecture.

> **Repo Boundary:** Per `AGENTS.md`, UNITE is owned by `PoPunkouterSoftware` and applies exclusively to Unreal apps and `PoRobotTrain`. The web app (`PoMiniGames`) remains observation-only with zero server AI and zero UNITE contracts.

| # | Enhancement | Engine Domain | AI Paradigm | UE 5.8 Implementation | Cloud / Telemetry (Azure Default) |
|---|---|---|---|---|---|
| 1 | Volumetric wildfire smoke & valley mist | Real-Time Rendering | Rule-based logic | Heterogeneous Volumes + Volumetric Fog + Niagara fire plumes + Lumen Lite bounce | — |
| 2 | Refractive glass water, caustics & frosted HUD | Real-Time Rendering | Priority scoring | SingleLayerWater + Substrate refraction, Lumen Lite reflections, CommonUI GPU-transformed panels | — |
| 3 | Real-time irradiance probes & canopy SSS | Real-Time Rendering | Lightweight memory | Lumen Lite surface cache + Foliage Subsurface Profile + MegaLights village hearths | — |
| 4 | 2D shallow-water & storm-surge fluid sim | GPU/Compute Simulation | Rule-based logic | Niagara Grid2D / HLSL compute solver writing Runtime Virtual Texture (RVT) wetness/flow maps | — |
| 5 | Multi-channel scent/pheromone diffusion grid | GPU/Compute Simulation | Priority scoring | Niagara 2D Grid advection shader synced asynchronously into MassEntity perception traits | — |
| 6 | Hazard-aware multi-goal flow field | GPU/Compute Simulation | Path/goal planning | Compute-shader Eikonal/Jump-Flooding flow fields over ZoneGraph / MassNavigation | — |
| 7 | GPU compute boids & disturbance memory | GPU/Compute Simulation | Lightweight memory | Niagara GPU Simulation Stages with Grid3D neighbor hash + Vertex Animation Textures (VAT) | — |
| 8 | Biomechanical IK, foot-planting & limp gait | Physics/Biomechanics | Rule-based logic | Control Rig Full-Body IK + Motion Warping validated against MuJoCo locomotion harnesses | — |
| 9 | XPBD softbody flora & wind-cloth banners | Physics/Biomechanics | Priority scoring | Chaos Cloth + Chaos Flesh (XPBD tetrahedral softbodies) coupled to global wind field | — |
| 10 | Muscle-driven drag, flanking & hut collapse | Physics/Biomechanics | Path/goal planning | MuJoCo / Chaos Physical Animation motor joints + Chaos Destruction for huts/palisades | — |
| 11 | Granular bio-acoustic animal vocalizations | Spatial/Procedural Audio | Rule-based logic | MetaSounds Grain Player + Formant Filter DSP + Quartz pack-chorus sync | — |
| 12 | Terrain diffraction, Doppler & hydrophone | Spatial/Procedural Audio | Path/goal planning | Project Acoustics / Steam Audio edge diffraction & convolution reverb + underwater filter | — |
| 13 | Adaptive tribal leitmotifs & cultural memory | Spatial/Procedural Audio | Lightweight memory | MetaSounds adaptive stem mixer + Quartz clock + formant choir pads | — |
| 14 | Local on-device ONNX micro-policies | Local/External AI/ML | Background ML/RL | Unreal NNE (Neural Network Engine) running INT8 ONNX Runtime (DirectML/CPU) | — |
| 15 | Multi-factor diplomacy & Naturalist Chronicler | Local/External AI/ML | Priority scoring | C++ Diplomacy Utility subsystem + async Azure OpenAI / Speech (local Piper TTS fallback) | **Azure OpenAI** (`gpt-4o-mini`) + Speech; Google Gemini Flash fallback only for multimodal cost tier |
| 16 | Hierarchical GOAP tribal expeditions | Local/External AI/ML | Path/goal planning | C++ MassStateTree + bounded GOAP task planner feeding ZoneGraph waypoints | — |
| 17 | Streamlined background RL pipeline | Local/External AI/ML | Background ML/RL | Headless C++ / MuJoCo vectorized env (`LearningAgents`) exporting INT8 ONNX to NNE | **Azure ML / Azure Monitor** metrics |
| 18 | Geospatial digital-twin importer | Data/Asset Pipelines | Lightweight memory | PCG graph ingesting GeoTIFF DEM + land-cover masks for Nanite foliage & MegaLights towns | **Azure Maps** DEM (Google Elevation fallback if tier lacks coverage) |
| 19 | Procedural PCG biome & village asset pipeline | Data/Asset Pipelines | Background ML/RL | UE 5.8 PCG Framework + Nanite Foliage/Assemblies + Virtual Texturing + balance bandit | — |
| 20 | Delta-compressed replay, anomalies & video export | Data/Asset Pipelines | Background ML/RL | Movie Render Queue (MRQ) batch render + OpenTelemetry + local ONNX highlight scorer | **Azure Monitor** / optional Azure AI anomaly tagging |
