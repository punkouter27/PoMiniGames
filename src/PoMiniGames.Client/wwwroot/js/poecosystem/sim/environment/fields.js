// fields.js — Deterministic ecological field solvers for PoEcosystem:
//   #1 Smoke & visibility advection (rule-based occlusion & evacuation trigger)
//   #4 2D shallow-water & storm-surge advection (via FluidGridV2)
//   #5 Multi-channel wind-advected scent/pheromone diffusion (4 channels)
//   #6 Hazard-aware multi-goal Dijkstra flow field
// Zero Math.random() calls; runs cleanly in Node tests, Web Workers, and browsers.
import { FluidGridV2 } from '../../../platform/3d/fluidGridV2.js';
import { isSolidState, isWalkable, isWater, tileIndex, tileX, tileZ, TILE_STATE } from '../terrain/tiles.js';

export const SCENT_CHANNEL = Object.freeze({
  PREY: 0,
  PREDATOR: 1,
  FOOD: 2,
  SMOKE: 3,
});
const CHANNELS = 4;

// Species wading thresholds (metres): rabbit, deer, wolf, human.
const WADING_LIMIT = Object.freeze([0.18, 0.55, 0.42, 0.50]);

/**
 * Create the deterministic ecological field stack for an island terrain.
 */
export function createEcologicalFields(terrain, { grid = 64 } = {}) {
  const G = Math.max(16, grid | 0);
  const N = G * G;
  const worldSize = terrain.size;
  const cellToWorld = worldSize / G;
  const worldToCell = G / worldSize;

  // 4-channel scent buffer: [channel * N + cell]
  const scent = new Float32Array(CHANNELS * N);
  const scentTmp = new Float32Array(CHANNELS * N);
  const channelActive = [false, false, false, false];

  // Shallow-water flood depth (metres above base ground) + ash slick
  const floodDepth = new Float32Array(N);
  const fluid = new FluidGridV2({
    width: G,
    height: G,
    dissipation: 0.94,
    vorticity: 1.4,
    buoyancy: 0.25,
    pressureIterations: 4,
  });

  // Cached terrain base elevation at grid resolution
  const baseH = new Float32Array(N);
  for (let gz = 0; gz < G; gz++) {
    const wz = (gz + 0.5) * cellToWorld;
    for (let gx = 0; gx < G; gx++) {
      const wx = (gx + 0.5) * cellToWorld;
      baseH[gz * G + gx] = terrain.heightAt ? terrain.heightAt(wx, wz) : 0;
    }
  }

  let peakSmoke = 0;
  let peakFlood = 0;
  let peakFlow = 0;
  let activeCorridorGrid = new Float32Array(N);

  const cellOf = (x, z) => {
    const gx = Math.max(0, Math.min(G - 1, Math.floor(x * worldToCell)));
    const gz = Math.max(0, Math.min(G - 1, Math.floor(z * worldToCell)));
    return gz * G + gx;
  };

  function depositScent(x, z, channel, amount) {
    if (channel < 0 || channel >= CHANNELS || !(amount > 0)) return;
    const c = cellOf(x, z);
    const o = channel * N + c;
    scent[o] = Math.min(1.5, scent[o] + amount);
    channelActive[channel] = true;
  }

  function sampleScent(x, z, channel) {
    if (channel < 0 || channel >= CHANNELS) return 0;
    return scent[channel * N + cellOf(x, z)];
  }

  function scentGradient(x, z, channel) {
    if (channel < 0 || channel >= CHANNELS) return { gx: 0, gz: 0, mag: 0 };
    const ix = Math.max(1, Math.min(G - 2, Math.floor(x * worldToCell)));
    const iz = Math.max(1, Math.min(G - 2, Math.floor(z * worldToCell)));
    const base = channel * N;
    const gx = (scent[base + iz * G + (ix + 1)] - scent[base + iz * G + (ix - 1)]) * 0.5;
    const gz = (scent[base + (iz + 1) * G + ix] - scent[base + (iz - 1) * G + ix]) * 0.5;
    return { gx, gz, mag: Math.hypot(gx, gz) };
  }

  /**
   * Advance scent diffusion, smoke advection (#1), and shallow-water/storm surge (#4).
   * Designed to be called every 4 sim ticks with dt = 4 * TICK_SECONDS.
   */
  function step({ dt = 0.2, windX = 0.2, windZ = 0.05, rain = 0, storm = 0, tileState = null } = {}) {
    // 1. Seed smoke & ash slick from active FIRE/LAVA tiles.
    let hasFireOrLava = false;
    if (tileState) {
      const tSize = terrain.size;
      const stride = Math.max(1, Math.round(tSize / G));
      for (let tz = 0; tz < tSize; tz += stride) {
        for (let tx = 0; tx < tSize; tx += stride) {
          const st = tileState[tz * tSize + tx];
          if (st === TILE_STATE.FIRE || st === TILE_STATE.LAVA) {
            hasFireOrLava = true;
            channelActive[SCENT_CHANNEL.SMOKE] = true;
            const gx = Math.min(G - 1, Math.floor(tx * worldToCell));
            const gz = Math.min(G - 1, Math.floor(tz * worldToCell));
            const c = gz * G + gx;
            const src = st === TILE_STATE.LAVA ? 0.55 : 0.42;
            scent[SCENT_CHANNEL.SMOKE * N + c] = Math.min(1.5, scent[SCENT_CHANNEL.SMOKE * N + c] + src);
            fluid.splat(gx, gz, 1.8, windX * 0.6, windZ * 0.6, 0.18);
          }
        }
      }
    }

    // 2. Semi-Lagrangian wind advection + isotropic diffusion for active channels only.
    const advX = windX * dt * 2.4;
    const advZ = windZ * dt * 2.4;
    const decay = [0.91, 0.90, 0.93, 0.87]; // prey, predator, food, smoke
    const diff = 0.18;

    peakSmoke = 0;
    for (let ch = 0; ch < CHANNELS; ch++) {
      if (!channelActive[ch]) continue;
      const off = ch * N;
      const dec = decay[ch];
      let chMax = 0;
      for (let z = 0; z < G; z++) {
        const srcZ = Math.max(0, Math.min(G - 1, Math.round(z - advZ)));
        const zN = Math.max(0, z - 1);
        const zS = Math.min(G - 1, z + 1);
        for (let x = 0; x < G; x++) {
          const srcX = Math.max(0, Math.min(G - 1, Math.round(x - advX)));
          const xW = Math.max(0, x - 1);
          const xE = Math.min(G - 1, x + 1);
          const center = scent[off + srcZ * G + srcX];
          const avg = (scent[off + z * G + xW] + scent[off + z * G + xE] + scent[off + zN * G + x] + scent[off + zS * G + x]) * 0.25;
          const v = Math.min(1.5, (center * (1 - diff) + avg * diff) * dec);
          const out = v > 0.002 ? v : 0;
          scentTmp[off + z * G + x] = out;
          if (out > chMax) chMax = out;
        }
      }
      scent.set(scentTmp.subarray(off, off + N), off);
      channelActive[ch] = chMax > 0;
      if (ch === SCENT_CHANNEL.SMOKE) peakSmoke = chMax;
    }

    // 3. Shallow-water storm surge + rainfall runoff via FluidGridV2 (short-circuit when calm & dry).
    const activeFluid = storm > 0.05 || rain > 0.05 || hasFireOrLava || peakFlood > 0 || peakFlow >= 0.01;
    if (!activeFluid) return;
    if (storm > 0.05 || rain > 0.05) {
      const surgePush = storm * 0.45 + rain * 0.12;
      fluid.splat(G * 0.12, G * 0.5, 4.0, windX + surgePush, windZ, storm * 0.3);
      fluid.splat(G * 0.88, G * 0.5, 4.0, windX - surgePush, windZ, storm * 0.3);
    }
    fluid.step(Math.min(0.05, dt * 0.25));

    peakFlood = 0;
    peakFlow = 0;
    const surgeLevel = storm * 0.85 + rain * 0.22;
    for (let i = 0; i < N; i++) {
      const h = baseH[i];
      const vMag = Math.hypot(fluid.vx[i], fluid.vy[i]);
      if (vMag > peakFlow) peakFlow = vMag;
      let target = 0;
      if (h >= -0.05 && h < 1.8 && surgeLevel > 0.05) {
        // Low-lying beaches and basins accumulate surge & runoff.
        target = Math.max(0, (surgeLevel - Math.max(0, h) * 0.48) + fluid.density[i] * 0.2);
      }
      const next = floodDepth[i] * 0.90 + target * 0.10;
      floodDepth[i] = next > 0.005 ? next : 0;
      if (floodDepth[i] > peakFlood) peakFlood = floodDepth[i];
    }
  }

  /** #1 Smoke visibility factor (0.25 in thick plume .. 1.0 in clear air). */
  function visibilityAt(x, z) {
    const smoke = sampleScent(x, z, SCENT_CHANNEL.SMOKE);
    return Math.max(0.25, 1.0 - Math.min(1.0, smoke) * 0.72);
  }

  /** #1 Rule-based evacuation check when smoke column exceeds safe threshold. */
  function needsSmokeEvacuation(x, z) {
    return sampleScent(x, z, SCENT_CHANNEL.SMOKE) > 0.45;
  }

  /** #4 Shallow-water flow velocity at world position. */
  function flowAt(x, z) {
    const c = cellOf(x, z);
    return { vx: fluid.vx[c], vz: fluid.vy[c] };
  }

  /** #4 Flood water depth (metres) above base ground at world position. */
  function floodDepthAt(x, z) {
    return floodDepth[cellOf(x, z)];
  }

  /** #4 Rule-based species wading threshold check. */
  function isFloodHazard(x, z, speciesId = 0) {
    const limit = WADING_LIMIT[speciesId] ?? 0.40;
    return floodDepth[cellOf(x, z)] > limit;
  }

  /** Return a normalized grid for minimap layers ('scent', 'flow', 'corridors'). */
  function getLayerGrid(name) {
    const out = new Float32Array(N);
    if (name === 'scent') {
      for (let i = 0; i < N; i++) {
        out[i] = Math.min(1,
          scent[SCENT_CHANNEL.PREY * N + i] * 0.7 +
          scent[SCENT_CHANNEL.PREDATOR * N + i] * 1.0 +
          scent[SCENT_CHANNEL.FOOD * N + i] * 0.5 +
          scent[SCENT_CHANNEL.SMOKE * N + i] * 0.8);
      }
      return { side: G, values: out };
    }
    if (name === 'flow') {
      for (let i = 0; i < N; i++) {
        out[i] = Math.min(1, floodDepth[i] * 0.9 + Math.hypot(fluid.vx[i], fluid.vy[i]) * 0.5);
      }
      return { side: G, values: out };
    }
    if (name === 'corridors') {
      return { side: G, values: activeCorridorGrid.slice() };
    }
    return null;
  }

  /** Record a precomputed corridor grid into the minimap overlay. */
  function setCorridorPreview(flowField) {
    if (!flowField?.cost) return;
    const tSize = terrain.size;
    activeCorridorGrid.fill(0);
    for (let gz = 0; gz < G; gz++) {
      const tz = Math.min(tSize - 1, Math.floor((gz + 0.5) * tSize / G));
      for (let gx = 0; gx < G; gx++) {
        const tx = Math.min(tSize - 1, Math.floor((gx + 0.5) * tSize / G));
        const c = flowField.cost[tz * tSize + tx];
        activeCorridorGrid[gz * G + gx] = c >= 0 && c < 1e8 ? Math.max(0, 1 - c / 160) : 0;
      }
    }
  }

  /** Compact telemetry summary for HUD / EcoStats. */
  function summary() {
    return {
      peakSmoke: Math.round(peakSmoke * 100) / 100,
      peakFlood: Math.round(peakFlood * 100) / 100,
      peakFlow: Math.round(peakFlow * 100) / 100,
      visibilityPct: Math.round(Math.max(25, (1 - Math.min(1, peakSmoke) * 0.72) * 100)),
    };
  }

  function snapshot() {
    return {
      grid: G,
      scent: Array.from(scent),
      floodDepth: Array.from(floodDepth),
      channelActive: channelActive.slice(),
      peakSmoke,
      peakFlood,
      peakFlow,
      fluidVx: Array.from(fluid.vx),
      fluidVy: Array.from(fluid.vy),
      fluidDensity: Array.from(fluid.density),
    };
  }

  function restore(data) {
    if (!data || data.grid !== G) return;
    if (Array.isArray(data.scent) && data.scent.length === scent.length) scent.set(data.scent);
    if (Array.isArray(data.floodDepth) && data.floodDepth.length === floodDepth.length) floodDepth.set(data.floodDepth);
    if (Array.isArray(data.fluidVx) && data.fluidVx.length === fluid.vx.length) fluid.vx.set(data.fluidVx);
    if (Array.isArray(data.fluidVy) && data.fluidVy.length === fluid.vy.length) fluid.vy.set(data.fluidVy);
    if (Array.isArray(data.fluidDensity) && data.fluidDensity.length === fluid.density.length) fluid.density.set(data.fluidDensity);
    if (Array.isArray(data.channelActive) && data.channelActive.length === CHANNELS) {
      for (let ch = 0; ch < CHANNELS; ch++) channelActive[ch] = !!data.channelActive[ch];
    } else {
      for (let ch = 0; ch < CHANNELS; ch++) {
        let any = false;
        const off = ch * N;
        for (let i = 0; i < N; i++) if (scent[off + i] > 0) { any = true; break; }
        channelActive[ch] = any;
      }
    }
    peakSmoke = Number.isFinite(data.peakSmoke) ? data.peakSmoke : 0;
    peakFlood = Number.isFinite(data.peakFlood) ? data.peakFlood : 0;
    peakFlow = Number.isFinite(data.peakFlow) ? data.peakFlow : 0;
  }

  return {
    grid: G,
    depositScent,
    sampleScent,
    scentGradient,
    step,
    visibilityAt,
    needsSmokeEvacuation,
    flowAt,
    floodDepthAt,
    isFloodHazard,
    getLayerGrid,
    setCorridorPreview,
    summary,
    snapshot,
    restore,
    get fluid() { return fluid; },
  };
}

/**
 * #6 Hazard-aware multi-goal Dijkstra flow field.
 * Penalizes fire, lava, deep flood, steep slopes, and hostile borders; rewards gentle terrain/roads.
 */
export function buildHazardFlowField(terrain, goals, { tileState = null, floodGrid = null, floodSize = 64, hostileMask = null, roadMask = null, maxCost = 500 } = {}) {
  const size = terrain.size;
  const n = size * size;
  const INF = 1e9;
  const cost = new Float32Array(n).fill(INF);
  const visited = new Uint8Array(n);
  const dirX = new Float32Array(n);
  const dirZ = new Float32Array(n);

  // Compact binary min-heap for deterministic fast Dijkstra.
  const heapNode = [];
  const heapCost = [];
  const push = (node, c) => {
    let i = heapNode.length;
    heapNode.push(node);
    heapCost.push(c);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (heapCost[p] < c || (heapCost[p] === c && heapNode[p] < node)) break;
      heapNode[i] = heapNode[p]; heapCost[i] = heapCost[p];
      i = p;
    }
    heapNode[i] = node; heapCost[i] = c;
  };
  const pop = () => {
    const top = heapNode[0];
    const lastN = heapNode.pop();
    const lastC = heapCost.pop();
    if (heapNode.length > 0) {
      let i = 0;
      const len = heapNode.length;
      while (true) {
        const l = i * 2 + 1;
        const r = l + 1;
        let s = i;
        if (l < len && (heapCost[l] < lastC || (heapCost[l] === lastC && heapNode[l] < lastN))) s = l;
        if (r < len && (heapCost[r] < (s === i ? lastC : heapCost[s]) || (heapCost[r] === (s === i ? lastC : heapCost[s]) && heapNode[r] < (s === i ? lastN : heapNode[s])))) s = r;
        if (s === i) break;
        heapNode[i] = heapNode[s]; heapCost[i] = heapCost[s];
        i = s;
      }
      heapNode[i] = lastN; heapCost[i] = lastC;
    }
    return top;
  };

  for (const g of goals) {
    if (g >= 0 && g < n) {
      cost[g] = 0;
      push(g, 0);
    }
  }

  const dirs = [[-1, 0, 1], [1, 0, 1], [0, -1, 1], [0, 1, 1]];
  while (heapNode.length > 0) {
    const u = pop();
    if (visited[u]) continue;
    visited[u] = 1;
    const cu = cost[u];
    if (cu > maxCost) continue;
    const ux = tileX(u, size);
    const uz = tileZ(u, size);
    const hu = terrain.tileHeight(u);

    for (const [dx, dz, baseStep] of dirs) {
      const nx = ux + dx;
      const nz = uz + dz;
      if (nx < 0 || nz < 0 || nx >= size || nz >= size) continue;
      const v = tileIndex(nx, nz, size);
      if (visited[v]) continue;
      const tType = terrain.type[v];
      if (!isWalkable(tType) || isWater(tType)) continue;
      const st = tileState ? tileState[v] : 0;
      if (isSolidState(st)) continue;

      let stepCost = baseStep;
      const slope = Math.abs(terrain.tileHeight(v) - hu);
      if (slope > 1.8) stepCost += slope * 4.5;
      else stepCost += slope * 0.8;
      if (st === TILE_STATE.FIRE) stepCost += 40;
      else if (st === TILE_STATE.LAVA) stepCost += 120;
      if (hostileMask && hostileMask[v]) stepCost += 12;
      if (roadMask && roadMask[v]) stepCost = Math.max(0.55, stepCost * 0.65);
      if (floodGrid) {
        const fx = Math.min(floodSize - 1, Math.floor(nx * floodSize / size));
        const fz = Math.min(floodSize - 1, Math.floor(nz * floodSize / size));
        const fd = floodGrid[fz * floodSize + fx];
        if (fd > 0.25) stepCost += fd * 14;
      }

      const nc = cu + stepCost;
      if (nc < cost[v]) {
        cost[v] = nc;
        push(v, nc);
      }
    }
  }

  // Derive normalized downhill direction vectors per tile.
  for (let i = 0; i < n; i++) {
    if (cost[i] >= INF || cost[i] === 0) continue;
    const x = tileX(i, size);
    const z = tileZ(i, size);
    let best = i;
    let bestC = cost[i];
    for (const [dx, dz] of dirs) {
      const nx = x + dx;
      const nz = z + dz;
      if (nx < 0 || nz < 0 || nx >= size || nz >= size) continue;
      const j = nz * size + nx;
      if (cost[j] < bestC) { bestC = cost[j]; best = j; }
    }
    if (best !== i) {
      const bx = tileX(best, size) - x;
      const bz = tileZ(best, size) - z;
      const len = Math.hypot(bx, bz) || 1;
      dirX[i] = bx / len;
      dirZ[i] = bz / len;
    }
  }

  return {
    cost,
    dirX,
    dirZ,
    stepFrom(tile) {
      if (tile < 0 || tile >= n || cost[tile] >= INF || cost[tile] === 0) return tile;
      const x = tileX(tile, size);
      const z = tileZ(tile, size);
      let best = tile;
      let bestC = cost[tile];
      for (const [dx, dz] of dirs) {
        const nx = x + dx;
        const nz = z + dz;
        if (nx < 0 || nz < 0 || nx >= size || nz >= size) continue;
        const j = nz * size + nx;
        if (cost[j] < bestC) { bestC = cost[j]; best = j; }
      }
      return best;
    },
  };
}
