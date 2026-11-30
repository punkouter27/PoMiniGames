// Fits js/pocabinet/winprob.js from headless solo races (the harness.mjs loop: physics.js + track.js).
//   node winprob-train.mjs collect <trackId> <fromSeed> <toSeed> > samples.jsonl
//   node winprob-train.mjs fit samples.jsonl [more.jsonl ...]     -> prints WIN_WEIGHTS and log loss
// Needs artifacts/pocabinet-worlds (dotnet run scripts/pocabinet/dump.cs -- artifacts/pocabinet-worlds).
// Each race perturbs every rival's top speed by up to +-3% (a seeded PRNG) and runs a clean autopilot
// player at a perturbed pace, so the field is not one fixed result. Samples: the top WIN_FIELD cars
// once a second, labelled 1 for the car that crosses the line first.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const here = path.dirname(new URL(import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1');
const js = path.resolve(here, '../../src/PoMiniGames.Client/wwwroot/js/pocabinet');
const WORLDS = path.resolve(here, '../../artifacts/pocabinet-worlds');
const { buildTrack, rubberAt } = await import(pathToFileURL(path.join(js, 'track.js')));
const ph = await import(pathToFileURL(path.join(js, 'physics.js')));
const wp = await import(pathToFileURL(path.join(js, 'winprob.js')));
const TICK = ph.TICK_SECONDS, COUNTDOWN = 3;
const mulberry = (a) => () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };

function collect(id, seed) {
    const rnd = mulberry(seed * 2654435761);
    const w = JSON.parse(fs.readFileSync(path.join(WORLDS, id + '.json'), 'utf8'));
    const track = buildTrack(w);
    const totalLaps = Number(w.totalLaps) || 3, L = track.lapLength, raceDist = totalLaps * L;
    const wet = rnd() < 0.3, grip = wet ? 0.85 : 1, cond = { wet, rubber: 0 };
    const mk = (meta) => ({ ...meta, body: ph.createBody(), finished: false, finishOrder: 0 });
    const cars = [];
    const player = mk({ id: 0, persona: ph.AUTOPILOT, maxSpeed: ph.MAX_SPEED * (0.9 + rnd() * 0.12), corneringSkill: 0.7 + rnd() * 0.2 });
    ph.setBodyStyle(player.body, 0);
    ph.gridSlot(track, player.body, ph.PLAYER_SLOT);
    cars.push(player);
    ph.soloField().forEach((o, i) => {
        const c = mk({ id: i + 1, persona: o.persona, maxSpeed: o.maxSpeed * (0.97 + rnd() * 0.06), corneringSkill: o.corneringSkill });
        ph.setBodyStyle(c.body, i + 1);
        ph.gridSlot(track, c.body, i < ph.PLAYER_SLOT ? i : i + 1);
        cars.push(c);
    });
    const bodies = cars.map((c) => c.body);
    const rows = [];
    let clock = 0, finishOrder = 0, nextT = 2, ticks = 0;
    while (finishOrder === 0 && ticks++ < 30 * 60 * 8) {
        clock += TICK;
        const elapsed = clock - COUNTDOWN;
        if (elapsed < 0) continue;
        cond.rubber = rubberAt(elapsed);
        const tickStart = Math.max(0, elapsed - TICK), stepDt = elapsed - tickStart;
        for (const car of cars) {
            const c = ph.aiControls(track, car.body, car.persona, car.finished ? car.maxSpeed * track.coolDownAt(car.body.distance) : car.maxSpeed, car.corneringSkill, bodies, grip);
            ph.step(track, car.body, c, stepDt, grip, cond);
        }
        ph.resolveContacts(track, bodies);
        for (const car of cars) if (!car.finished && !car.body.wrecked && car.body.distance >= raceDist) { car.finished = true; car.finishOrder = ++finishOrder; }
        if (elapsed >= nextT) {
            nextT = elapsed + 1;
            const order = cars.filter((c) => !c.body.wrecked).sort((a, b) => b.body.distance - a.body.distance);
            const alive = order.length;
            for (let i = 0; i < Math.min(wp.WIN_FIELD, order.length); i++) rows.push({ id: order[i].id, x: Array.from(wp.winFeatures(order, i, raceDist, alive, new Array(6))) });
        }
    }
    const winner = cars.find((c) => c.finishOrder === 1)?.id ?? -1;
    return rows.map((r) => ({ y: r.id === winner ? 1 : 0, x: r.x }));
}

const [cmd, ...args] = process.argv.slice(2);
if (cmd === 'collect') {
    const [id, from, to] = [args[0], Number(args[1]), Number(args[2])];
    for (let seed = from; seed <= to; seed++) for (const r of collect(id, seed)) console.log(JSON.stringify({ seed, y: r.y, x: r.x }));
} else if (cmd === 'fit') {
    const S = args.flatMap((f) => fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)));
    const seeds = [...new Set(S.map((s) => s.seed))].sort((a, b) => a - b);
    const test = new Set(seeds.filter((_, i) => i % 4 === 3));
    const tr = S.filter((s) => !test.has(s.seed)), te = S.filter((s) => test.has(s.seed));
    const D = 6, w = new Array(D).fill(0), L2 = 0.02;
    const sig = (z) => 1 / (1 + Math.exp(-z));
    const dot = (x) => x.reduce((t, v, k) => t + v * w[k], 0);
    const loss = (set) => set.reduce((a, s) => { const p = Math.min(1 - 1e-6, Math.max(1e-6, sig(dot(s.x)))); return a - (s.y ? Math.log(p) : Math.log(1 - p)); }, 0) / set.length;
    for (let it = 0; it < 40; it++) {
        const gr = new Array(D).fill(0), H = Array.from({ length: D }, () => new Array(D).fill(0));
        for (const s of tr) {
            const p = sig(dot(s.x)), r = p * (1 - p);
            for (let a = 0; a < D; a++) { gr[a] += (p - s.y) * s.x[a]; for (let b = 0; b < D; b++) H[a][b] += r * s.x[a] * s.x[b]; }
        }
        for (let a = 1; a < D; a++) { gr[a] += L2 * w[a]; H[a][a] += L2; }
        H.forEach((row, a) => { row[a] += 1e-6; });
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
}
