// Fits the 10-feature chaos-aware Marble Race win-probability weights (winprob.js).
//   node scripts/pomarblerace/winprob-train.mjs collect <fromSeed> <toSeed> > samples.jsonl
//   node scripts/pomarblerace/winprob-train.mjs fit samples.jsonl
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { fitLogisticIrls, splitBySeed, logLoss, brierScore, baseRateLoss } from '../ml/irls.mjs';

const DIM = 10;
const here = path.dirname(new URL(import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1');
const wp = await import(pathToFileURL(path.resolve(here, '../../src/PoMiniGames.Client/wwwroot/js/pomarblerace/sim/winprob.js')).href);
const [cmd, ...args] = process.argv.slice(2);

if (cmd === 'collect') {
  const { bootRace } = await import('./harness.mjs');
  const [from, to] = args.map(Number);
  for (let seed = from; seed <= to; seed++) {
    const g = await bootRace(7, seed);
    const ms = g.marbleSet.marbles;
    const ctx = { spans: g.track.spans, flume: g.track.flume };
    const rows = [];
    let nextT = 2;
    for (let f = 0; f < 150 * 60 && g.phase === 'racing'; f++) {
      g._frame(1 / 60);
      if (g.raceClock < nextT) continue;
      nextT = g.raceClock + 1;
      const order = g.marbleSet.leaderboard();
      if (order.length < 2) continue;
      const alive = ms.filter((m) => !m.eliminated).length;
      const n = Math.min(wp.WIN_FIELD, order.length);
      for (let i = 0; i < n; i++) {
        rows.push({ id: order[i].index, x: Array.from(wp.winFeatures(order, i, g.track.finishS, alive, new Array(DIM), ctx)) });
      }
    }
    const winner = g.marbleSet.leaderboard()[0]?.index ?? -1;
    for (const r of rows) console.log(JSON.stringify({ seed, y: r.id === winner ? 1 : 0, x: r.x }));
    g.dispose();
  }
  process.exit(0);
}

if (cmd === 'fit') {
  const S = args.flatMap((f) => fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)));
  const { seeds, train: tr, test: te } = splitBySeed(S, 4, 3);
  const w = fitLogisticIrls(tr, { dim: DIM, l2: 6, iterations: 40 });
  console.log(`samples ${S.length} (train ${tr.length}, test ${te.length}), races ${seeds.length}`);
  console.log(`log loss train ${logLoss(tr, w).toFixed(4)} test ${logLoss(te, w).toFixed(4)} brier ${brierScore(te, w).toFixed(4)} (base rate ${baseRateLoss(te).toFixed(4)})`);
  console.log(`export const WIN_WEIGHTS = [${w.map((v) => +v.toFixed(3)).join(', ')}];`);
  process.exit(0);
}
