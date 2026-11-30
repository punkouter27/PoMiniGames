// Fits the Marble Race win-probability weights (js/pomarblerace/winprob.js) from headless races.
//   node winprob-train.mjs collect <fromSeed> <toSeed> > samples-a.jsonl   (one line per sample)
//   node winprob-train.mjs fit samples-a.jsonl [more.jsonl ...]            (prints WIN_WEIGHTS + log loss)
// Each sample is a top-WIN_FIELD candidate, once a second of race clock, labelled 1 when that marble
// is the one that wins the race. Full-field races (the race is not cut at the winner).
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const here = path.dirname(new URL(import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1');
const wp = await import(pathToFileURL(path.resolve(here, '../../src/PoMiniGames.Client/wwwroot/js/pomarblerace/winprob.js')).href);
const [cmd, ...args] = process.argv.slice(2);

if (cmd === 'collect') {
  const { bootRace } = await import('./harness.mjs');
  const [from, to] = args.map(Number);
  for (let seed = from; seed <= to; seed++) {
    const g = await bootRace(7, seed);
    const ms = g.marbleSet.marbles;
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
      for (let i = 0; i < n; i++) rows.push({ id: order[i].index, x: Array.from(wp.winFeatures(order, i, g.track.finishS, alive, new Array(6))) });
    }
    // The race ends when the winner crosses, and everyone still running is then forced home, so the
    // winner is the marble ranked first at the end (not the earliest finishTime, which is a tie).
    const winner = g.marbleSet.leaderboard()[0]?.index ?? -1;
    for (const r of rows) console.log(JSON.stringify({ seed, y: r.id === winner ? 1 : 0, x: r.x }));
    g.dispose();
  }
  process.exit(0);
}

if (cmd === 'fit') {
  const S = args.flatMap((f) => fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)));
  // hold out every 4th seed
  const seeds = [...new Set(S.map((s) => s.seed))].sort((a, b) => a - b);
  const test = new Set(seeds.filter((_, i) => i % 4 === 3));
  const tr = S.filter((s) => !test.has(s.seed)), te = S.filter((s) => test.has(s.seed));
  const D = 6, w = new Array(D).fill(0), L2 = 5;
  const sig = (z) => 1 / (1 + Math.exp(-z));
  const loss = (set) => set.reduce((a, s) => { const p = Math.min(1 - 1e-6, Math.max(1e-6, sig(s.x.reduce((t, v, k) => t + v * w[k], 0)))); return a - (s.y ? Math.log(p) : Math.log(1 - p)); }, 0) / set.length;
  // Newton / IRLS
  for (let it = 0; it < 40; it++) {
    const gr = new Array(D).fill(0), H = Array.from({ length: D }, () => new Array(D).fill(0));
    for (const s of tr) {
      const p = sig(s.x.reduce((t, v, k) => t + v * w[k], 0)), r = p * (1 - p);
      for (let a = 0; a < D; a++) { gr[a] += (p - s.y) * s.x[a]; for (let b = 0; b < D; b++) H[a][b] += r * s.x[a] * s.x[b]; }
    }
    for (let a = 1; a < D; a++) { gr[a] += L2 * w[a]; H[a][a] += L2; }
    H.forEach((row, a) => { row[a] += 1e-6; });
    // solve H d = gr (gauss)
    const A = H.map((row, a) => [...row, gr[a]]);
    for (let c = 0; c < D; c++) {
      let p = c; for (let r = c + 1; r < D; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
      [A[c], A[p]] = [A[p], A[c]];
      for (let r = 0; r < D; r++) if (r !== c) { const f = A[r][c] / A[c][c]; for (let k = c; k <= D; k++) A[r][k] -= f * A[c][k]; }
    }
    for (let a = 0; a < D; a++) w[a] -= A[a][D] / A[a][a];
  }
  const base = (set) => { const m = set.reduce((a, s) => a + s.y, 0) / set.length; return -(m * Math.log(m) + (1 - m) * Math.log(1 - m)); };
  console.log(`samples ${S.length} (train ${tr.length}, test ${te.length}), races ${seeds.length}`);
  console.log(`log loss train ${loss(tr).toFixed(4)} test ${loss(te).toFixed(4)} (base rate ${base(te).toFixed(4)})`);
  console.log(`export const WIN_WEIGHTS = [${w.map((v) => +v.toFixed(3)).join(', ')}];`);
  process.exit(0);
}
