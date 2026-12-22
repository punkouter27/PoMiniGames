#!/usr/bin/env node
// #19 Offline PCG Ecological Balance Surrogate Audit.
// Evaluates candidate island seeds over simulated years and ranks them by biodiversity (Shannon H')
// and extinction resistance before Gallery publication.
// Usage: node scripts/poecosystem/pcg-balance-audit.mjs [--seeds 3] [--years 3]
import { createWorld } from '../../src/PoMiniGames.Client/wwwroot/js/poecosystem/sim/world.js';
import { TICK_SECONDS, YEAR_SECONDS } from '../../src/PoMiniGames.Client/wwwroot/js/poecosystem/sim/core/config.js';

const args = process.argv.slice(2);
const seedIdx = args.indexOf('--seeds');
const yearIdx = args.indexOf('--years');
const seedCount = seedIdx >= 0 ? Math.max(1, Math.min(10, Number(args[seedIdx + 1]) || 3)) : 2;
const years = yearIdx >= 0 ? Math.max(1, Math.min(10, Number(args[yearIdx + 1]) || 2)) : 2;
const ticksPerRun = Math.round((years * YEAR_SECONDS) / TICK_SECONDS);

const results = [];
for (let s = 1; s <= seedCount; s++) {
  const world = createWorld({ seed: s * 137 });
  for (let t = 0; t < ticksPerRun; t++) world.step();
  const st = world.stats();
  const extinctCount = st.extinct.filter(Boolean).length;
  const score = Math.round((st.biodiversity.shannon * 60 + (4 - extinctCount) * 10 + Math.min(40, st.alive * 0.25)) * 10) / 10;
  results.push({
    seed: s * 137,
    year: st.year,
    alive: st.alive,
    counts: st.counts,
    extinctCount,
    shannonH: st.biodiversity.shannon,
    balanceScore: score,
    recommended: extinctCount === 0 && st.alive >= 40,
  });
}

results.sort((a, b) => b.balanceScore - a.balanceScore);
console.log(JSON.stringify({ audit: 'poecosystem-pcg-balance', years, results }, null, 2));
