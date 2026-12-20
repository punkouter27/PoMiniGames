// selfplay-brawl.mjs — CPU-vs-CPU PoBrawl fights, headless, to tune the 16 rungs.
//
//   node scripts/dev/selfplay-brawl.mjs                     adjacent rungs, 120 seeds each
//   node scripts/dev/selfplay-brawl.mjs --seeds 400 --pairs all
//   node scripts/dev/selfplay-brawl.mjs --chars             give both sides a president (signature layers on)
//   node scripts/dev/selfplay-brawl.mjs --masher            also: a button-masher against each rung
//   node scripts/dev/selfplay-brawl.mjs --tune --write      bisect a per-rung dial, write rungTuning.json (a proposal)
//   node scripts/dev/selfplay-brawl.mjs --tuning path.json  fight with a tuning file applied
//
// Goal: each rung beats the one below it ~60-70% of the time, and rung 1 loses to a masher.
//
// HOW IT FIGHTS. game.js needs WebGL and fighterTick.js imports three.js, so neither
// runs in Node. This is a minimal 1-D fight loop built from the same pure rules the game
// uses — ai.js (the real CPU), constants.js (ATTACKS, HITSTUN), energy.js (the bar, the
// coil, the gassed gate) — and the same ctx shape fighterTick.js `_aiContext` builds.
//
// LIMITS (so read the numbers as relative, not as the shipped game):
//   • one dimension: fighters stand on a line, `side` (orbiting) does nothing, ring
//     sense is distance to the two ends;
//   • no knockdown / get-up / count, no supers, no armour or region damage, no perfect
//     guard window, no hitbox polygons (a swing hits inside reach + 0.3 m at its
//     active frames; a held guard stops anything from the front, the attacker eats 0.5 s
//     of block stun);
//   • knockback is a flat 0.3 m, speeds are the engine's 2.4 forward / 1.9 back;
//   • one 60 s round, KO or a decision on health (a tie is half a win);
//   • the human profile is off (`profile: null`) so fights never touch storage.

import { writeFileSync, readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import {
  AiController, applyRungTuning, rungParams, RandomGenerator, fight, makeCpu,
} from '../pobrawl/sim.mjs';

const js = (name) => new URL(`../../src/PoMiniGames.Client/wwwroot/js/pobrawl/${name}`, import.meta.url);
const { PERSONALITIES } = await import(js('personalities.js'));
const CHARS = Object.keys(PERSONALITIES);

// ── a button-masher: walks in, punches on a fixed beat, never guards ──────────
class Masher {
  constructor() { this.t = 0; this.next = 0; }
  update(ctx) {
    this.t += ctx.dt;
    const out = { move: 0, side: 0, punch: false, kick: false, block: false };
    if (ctx.distance > 1.35) out.move = 1;
    else if (ctx.selfState === 'idle' && this.t >= this.next) { out.punch = true; this.next = this.t + 0.2; }
    return out;
  }
  notifyHit() {}
}

// ── matches (reuses sim.mjs fight/makeCpu) ───────────────────────────────────

/** A (rung or 'mash') vs B over `seeds` fights, sides alternating. */
function match(a, b, seeds, chars) {
  let a_pts = 0, kos = 0, secs = 0, n = 0;
  for (let s = 1; s <= seeds; s++) {
    const char = chars ? CHARS[s % CHARS.length] : null;
    const flip = s % 2 === 0;
    const ca = a === 'mash' ? new Masher() : makeCpu(a, s * 2 + 1, char);
    const cb = b === 'mash' ? new Masher() : makeCpu(b, s * 2 + 2, char);
    const r = fight(ca, cb, flip);
    a_pts += r.res; kos += r.ko ? 1 : 0; secs += r.secs; n++;
    ca.dispose?.(); cb.dispose?.();
  }
  return { win: a_pts / n, ko: kos / n, secs: secs / n, preds: 0 };
}

// ── tuning ───────────────────────────────────────────────────────────────────
// One dial per rung: a continuous position `x` along the ladder (rung 1 is x = 1, the
// original table's rung n is x = n). A rung's whole row of columns is the original
// table interpolated at x — extrapolated past rung 16 and clamped — so every column
// moves together and stays a smooth step. Rungs are tuned bottom-up: bisect x so rung
// n beats the (already tuned) rung n-1 about TARGET of the time. x never drops under
// the rung below, so the columns stay monotone by construction. A rung that cannot
// reach the band even at X_MAX has saturated the table; it is reported, not hidden.
const TARGET = 0.65, BAND = [0.60, 0.70], X_MAX = 21;
const COLS = ['reactionMs', 'blockP', 'baitP', 'punishP', 'aggro', 'comboP', 'chargeP', 'punishGas', 'maxCharge'];
const CLAMP = { reactionMs: [60, 700], blockP: [0, 0.99], baitP: [0, 0.5], punishP: [0, 0.99], aggro: [0.2, 1.5],
  comboP: [0, 0.95], chargeP: [0, 0.7], punishGas: [0, 0.99], maxCharge: [0, 1] };

function rowAt(x) {
  applyRungTuning({});
  const i = Math.max(1, Math.min(15, Math.floor(x)));
  const lo = rungParams(i), hi = rungParams(i + 1), f = x - i;   // f > 1 extrapolates
  const row = {};
  for (const c of COLS) {
    const v = lo[c] + (hi[c] - lo[c]) * f;
    row[c] = +Math.max(CLAMP[c][0], Math.min(CLAMP[c][1], v)).toFixed(3);
  }
  row.reactionMs = Math.round(row.reactionMs);
  return row;
}

function tune(seeds, chars) {
  const rungs = {};
  const xs = { 1: 1 };
  for (let n = 2; n <= 16; n++) {
    let lo = xs[n - 1] + 0.05, hi = X_MAX, best = null;
    for (let it = 0; it < 9; it++) {
      const x = it === 0 ? Math.min(hi, Math.max(lo, n)) : (lo + hi) / 2;
      applyRungTuning({ ...rungs, [n]: rowAt(x) });
      const { win } = match(n, n - 1, seeds, chars);
      if (!best || Math.abs(win - TARGET) < Math.abs(best.win - TARGET)) best = { x, win };
      if (win >= BAND[0] && win <= BAND[1]) break;
      if (win < BAND[0]) lo = x; else hi = x;
    }
    xs[n] = best.x;
    rungs[n] = rowAt(best.x);
    const flag = best.win < BAND[0] ? '  (below band: table saturated)' : best.win > BAND[1] ? '  (above band)' : '';
    console.error(`rung ${n}: x=${best.x.toFixed(2)} wins ${(best.win * 100).toFixed(0)}% vs ${n - 1}${flag}`);
  }
  return rungs;
}

// ── main ─────────────────────────────────────────────────────────────────────
const args = process.argv.slice(2);
const flag = (k) => args.includes(`--${k}`);
const opt = (k, d) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : d; };
const seeds = +opt('seeds', 120);
const chars = flag('chars');
const pct = (x) => `${(x * 100).toFixed(0)}%`.padStart(4);

const tuningPath = opt('tuning', null);
if (tuningPath && existsSync(tuningPath)) applyRungTuning(JSON.parse(readFileSync(tuningPath, 'utf8')).rungs);

/** Adjacent (or all) pairs and the masher, printed; returns the numbers. */
function report(label) {
  console.log(`\n${label}: ${seeds} fights per pair, ${chars ? 'with presidents' : 'no signature (BOB)'}, 1-D headless loop\n`);
  console.log('pair        A wins   KO rate   avg secs');
  const pairs = [];
  for (let a = 2; a <= 16; a++) {
    if (opt('pairs', 'adjacent') === 'all') for (let b = 1; b < a; b++) pairs.push([a, b]);
    else pairs.push([a, a - 1]);
  }
  const rows = pairs.map(([a, b]) => {
    const m = match(a, b, seeds, chars);
    console.log(`${String(a).padStart(2)} v ${String(b).padEnd(2)}      ${pct(m.win)}      ${pct(m.ko)}     ${m.secs.toFixed(1)}`);
    return { pair: `${a}v${b}`, a, b, win: +m.win.toFixed(3), ko: +m.ko.toFixed(3) };
  });
  const masher = [];
  if (flag('masher') || flag('write')) {
    console.log('\nmasher (punches every 0.2 s, never guards) vs each rung: masher win %');
    for (const r of [1, 2, 4, 8, 12, 16]) {
      const m = match('mash', r, seeds, chars);
      masher.push({ rung: r, masherWin: +m.win.toFixed(3) });
      console.log(`  rung ${String(r).padStart(2)}   ${pct(m.win)}`);
    }
  }
  return { rows, masher };
}

const base = report(tuningPath ? 'Tuning file applied' : 'Shipped table');
let proposal = null, tunedReport = null;
if (flag('tune')) {
  console.log('\nTuning (bisecting one dial per rung, bottom-up)...');
  proposal = tune(Math.max(100, seeds), chars);
  applyRungTuning(proposal);
  tunedReport = report('Proposed tuning');
  applyRungTuning({});
}

if (flag('write')) {
  const file = fileURLToPath(js('rungTuning.json'));
  const slim = (r) => r.rows.filter((x) => x.a - x.b === 1).map(({ pair, win, ko }) => ({ pair, win, ko }));
  writeFileSync(file, JSON.stringify({
    note: 'Written by scripts/dev/selfplay-brawl.mjs --tune --write. ai.js LEVELS is the shipped table; applyRungTuning(rungs) overrides it. '
      + 'rungs is a PROPOSAL, not baked in: the 1-D sim saturates in the upper table, which compresses the whole ladder into the '
      + 'first few rows (a masher beats the proposed rung 4). See the harness header for the limits.',
    seeds, chars,
    shipped: { adjacent: slim(base), masher: base.masher },
    proposal: proposal ? { adjacent: slim(tunedReport), masher: tunedReport.masher } : null,
    rungs: proposal || {},
  }, null, 2) + '\n');
  console.log(`\nwrote ${file}`);
}
