// Unified registry of the 20 PoMiniGames platform plugins & engine modules
// across six domains: rendering (4), compute (4), physics (3), audio (3),
// local AI/ML (3), and data/asset pipelines (3).

export const PLATFORM_MODULES = Object.freeze([
    // Real-Time Rendering (4)
    { id: 'spark-splat-renderer', domain: 'rendering', path: './3d/sparkSplatRenderer.js', games: ['PoCabinet', 'PoCapitol', 'PoMarbleRace'] },
    { id: 'bvh-batched-mesh', domain: 'rendering', path: './3d/bvhBatchedMesh.js', games: ['PoVoxelStrike', 'PoCapitol', 'PoCabinet'] },
    { id: 'ssr-gtao-pass', domain: 'rendering', path: './3d/ssrGtaoPass.js', games: ['PoCabinet', 'PoFighter', 'PoBrawl', 'PoMarbleRace', 'PoCapitol'] },
    { id: 'msdf-text-3d', domain: 'rendering', path: './3d/msdfText3d.js', games: ['PoCapitol', 'PoCabinet', 'PoBrawl', 'PoMarbleRace'] },

    // GPU / Compute Simulation (4)
    { id: 'mls-mpm-solver', domain: 'compute', path: './3d/mlsMpmSolver.js', games: ['SandPlayground', 'PoCabinet'] },
    { id: 'gpu-crowd-field', domain: 'compute', path: './3d/gpuCrowd.js', games: ['PoCapitol', 'PoEcosystem'] },
    { id: 'voxel-greedy-mesher', domain: 'compute', path: './3d/voxelGreedyMesher.js', games: ['PoVoxelStrike', 'PoCapitol'] },
    { id: 'fluid-grid-v2', domain: 'compute', path: './3d/fluidGridV2.js', games: ['PoMarbleRace', 'PoCabinet', 'PoCapitol', 'PoEcosystem'] },

    // Physics & Biomechanics (3)
    { id: 'active-ragdoll', domain: 'physics', path: './physics/activeRagdoll.js', games: ['PoBrawl', 'PoCapitol'] },
    { id: 'box2d-sim', domain: 'physics', path: './physics/box2dSim.js', games: ['ConnectFive', 'PoRacer', 'PoFighter'] },
    { id: 'vehicle-dynamics', domain: 'physics', path: './physics/vehicleDyn.js', games: ['PoCabinet'] },

    // Spatial & Procedural Audio (3)
    { id: 'hrtf-spatializer', domain: 'audio', path: './hrtfSpatializer.js', games: ['PoCapitol', 'PoCabinet', 'PoMarbleRace'] },
    { id: 'acoustic-zones', domain: 'audio', path: './acousticZones.js', games: ['PoCabinet', 'PoCapitol', 'PoFighter'] },
    { id: 'faust-physical-dsp', domain: 'audio', path: './faustPhysicalDsp.js', games: ['PoMarbleRace', 'PoCabinet', 'PoVoxelStrike', 'PoBrawl'] },

    // Local AI / ML Inference (3)
    { id: 'onnx-policy-runner', domain: 'ai', path: './ai/onnxPolicyRunner.js', games: ['PoMarbleRace', 'PoRacer', 'PoCabinet', 'PoMule'] },
    { id: 'pose-move-segmenter', domain: 'ai', path: './ai/poseMoveSegmenter.js', games: ['PoFighter'] },
    { id: 'semantic-matcher', domain: 'ai', path: './ai/semanticMatcher.js', games: ['PoCoupleQuiz'] },

    // Data & Asset Pipelines (3)
    { id: 'ktx2-meshopt-loader', domain: 'pipeline', path: './storage/ktx2MeshoptLoader.js', games: ['PoCabinet', 'PoEcosystem', 'PoBrawl'] },
    { id: 'spz-splat-decoder', domain: 'pipeline', path: './storage/spzSplatDecoder.js', games: ['PoCabinet', 'PoCapitol'] },
    { id: 'opfs-asset-cache', domain: 'pipeline', path: './storage/opfsCache.js', games: ['PoCabinet', 'PoCapitol', 'PoFighter', 'PoEcosystem', 'PoMarbleRace'] },
]);

export function getModulesByDomain(domain) {
    return PLATFORM_MODULES.filter((m) => m.domain === domain);
}

export function getModulesForGame(gameName) {
    return PLATFORM_MODULES.filter((m) => m.games.includes(gameName));
}

// Extended modules added in the Top-20 / Bio-Acoustic / Autonomy pass (kept separate so PLATFORM_MODULES stays at 20).
export const PLATFORM_EXTENDED_MODULES = Object.freeze([
    { id: 'clustered-lights', domain: 'rendering', path: './3d/clusteredLights.js', games: ['PoCapitol', 'PoCabinet', 'PoMarbleRace', 'PoBrawl', 'PoVoxelStrike'] },
    { id: 'pcg-biome-scatter', domain: 'compute', path: './3d/pcgScatter.js', games: ['PoEcosystem', 'PoMarbleRace', 'PoCabinet'] },
    { id: 'bio-acoustic-synth', domain: 'audio', path: './animalAudio.js', games: ['PoEcosystem', 'PoMule'] },
    { id: 'hud-polish-bridge', domain: 'ui', path: './polish/hudPolishBridge.js', games: ['All'] },
    { id: 'autonomy-parity-registry', domain: 'ai', path: './ai/autonomyRegistry.js', games: ['All'] },
    { id: 'tsl-effects', domain: 'rendering', path: './3d/tslEffects.js', games: ['All'] },
    { id: 'visual-showcase', domain: 'rendering', path: './3d/visualShowcase.js', games: ['All'] },
]);
