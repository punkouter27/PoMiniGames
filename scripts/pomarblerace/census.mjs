// Full-field census: like harness.mjs race, but the race does NOT end at the winner, so jams behind
// the leaders show. Usage: node census.mjs <mapId|all> <seed> ; PMR_ENGINE=<old engine dir> for A/B.
import { bootRace, MAP_IDS } from './harness.mjs';
const DT = 1 / 60;
const [which = 'all', seedArg = '1'] = process.argv.slice(2);
const ids = which === 'all' ? MAP_IDS : which.split(',').map(Number);
for (const id of ids) for (const seed of seedArg.split(',').map(Number)) {
  const g = await bootRace(id, seed);
  g._resolve = () => {};
  g.marbleSet.forceFinishRemaining = () => {};
  const ms = g.marbleSet.marbles;
  const w = ms.map((m) => ({ s: m.s, t: 0, longest: 0, over8: 0, on: false }));
  for (let f = 0; f < 200 * 60 && ms.some((m) => !m.finished && !m.eliminated); f++) {
    g._frame(DT);
    const c = g.raceClock;
    for (let i = 0; i < ms.length; i++) {
      const m = ms[i], x = w[i];
      if (m.finished || m.eliminated) { x.on = false; continue; }
      if (m.s > x.s + 0.5) { x.s = m.s; x.t = c; x.on = false; continue; }
      const still = c - x.t;
      if (still > x.longest) x.longest = still;
      if (still >= 8 && !x.on) { x.on = true; x.over8++; }
    }
  }
  const fin = ms.filter((m) => m.finished && !m.eliminated).map((m) => m.finishTime).sort((a, b) => a - b);
  const r = (v) => Math.round(v * 10) / 10;
  console.log(JSON.stringify({
    map: id, seed, finished: fin.length, elim: ms.filter((m) => m.eliminated).length, unfinished: ms.length - fin.length - ms.filter((m) => m.eliminated).length,
    stalls8: w.reduce((a, x) => a + x.over8, 0), maxStall: r(Math.max(...w.map((x) => x.longest))),
    winner: r(fin[0] ?? 0), p90: r(fin[Math.floor(fin.length * 0.9)] ?? 0), last: r(fin[fin.length - 1] ?? 0), spread: r((fin[fin.length - 1] ?? 0) - (fin[0] ?? 0)),
  }));
  g.dispose();
}
process.exit(0);
