// pocabinet/broadcast.js
//
// The demo's TV coverage (demo mode only). It reads the race and never steps it: render, audio
// focus and DOM only.
//
//   • Director: four times a second it scores the battles in the field (each pair of cars running
//     nose to tail, by the time between them and how far up the order they are) and holds a shot
//     at least MIN_HOLD before cutting to a better fight. A new leader, a wreck near the front or
//     the chequered flag pre-empt that after EVENT_HOLD. Every cut changes the camera (chase, TV,
//     far). In a battle the camera follows the car behind, so both are in frame.
//   • Timing tower: the top ten by name with the gap to the leader, timed the way real timing is: at
//     checkpoints round the lap, the time since the leader crossed the same one. The car on
//     screen gets a row of its own when it is further back.
//   • Caption (lower third): the car on screen, its place, driving style, speed and condition,
//     and in a battle the gap to the car it is fighting.
//   • Callouts: lead changes, a pass in the battle on screen, fastest laps, wrecks near the
//     front, the last lap and the flag.
//
// The page renders the containers (#pocabinetBroadcast) with every text node empty, so Blazor
// owns no text in them; everything inside is written here, a few times a second, never through
// Blazor.

import * as ph from './physics.js';
import { winShares, WinProbTracker } from './winprob.js';

const COUNTDOWN = 3;            // race.js: the race clock runs this long before GO
const CHECKPOINTS = 40;         // timing lines per lap
const EVAL_MS = 250;
const MIN_HOLD = 6000;
const MAX_HOLD = 15000;
const EVENT_HOLD = 2500;        // the shortest look at a shot before an event may take over
const BATTLE_GAP = 1.0;         // seconds between two cars that makes a fight worth cutting to
export const BATTLE_LOST = 1.6; // and that ends one already on screen (acoustics.js: the score's drums fade in under it)
const PASS_HOLD = 1.2;          // sim seconds a pass must stick before it is called
const LEAD_HOLD = 1.5;
const TOWER_ROWS = 10;
const CALLOUT_MS = 3600;
const DOM_MS = 200;
const SHOTS = ['chase', 'tv', 'far'];
const PRIORITY = { flag: 3, incident: 2, leader: 1 };
const SHOT_LABEL = { chase: 'Chase cam', tv: 'Trackside', far: 'Wide' };

/**
 * The director's measure of a fight: the seconds between `ahead` and `behind` on the road, at
 * the speed of the car behind. Also the race score's (acoustics.js): drums come in under it.
 */
export function battleGap(ahead, behind) {
    return (ahead.body.distance - behind.body.distance) / Math.max(30, Math.abs(behind.body.speed));
}

/**
 * P04 — Utility-scored battle priority combining gap closeness, win-probability stakes,
 * damage drama, and final-lap escalation. Pure and deterministic.
 */
export function scoreBattleUtility(ahead, behind, winSharesMap = null, raceProgress = 0, finalLap = false) {
    if (!ahead || !behind || ahead.finished || behind.finished || ahead.body?.wrecked || behind.body?.wrecked) return 0;
    const gap = battleGap(ahead, behind);
    if (!(gap >= 0 && gap <= BATTLE_LOST)) return 0;
    const closeness = Math.max(0, Math.min(1, 1 - gap / BATTLE_LOST));
    const pA = winSharesMap ? (winSharesMap.get(ahead.id) ?? 0) : 1 / Math.max(1, ahead.position || 1);
    const pB = winSharesMap ? (winSharesMap.get(behind.id) ?? 0) : 1 / Math.max(1, behind.position || 2);
    const stakes = Math.min(1, pA + pB) * 0.30 + (1 - Math.abs(pA - pB)) * 0.15;
    const dmgA = Math.max(ahead.body?.damage || 0, ahead.body?.engine || 0);
    const dmgB = Math.max(behind.body?.damage || 0, behind.body?.engine || 0);
    const drama = Math.min(1, (dmgA + dmgB) * 0.5) * 0.10;
    const lateBoost = 1 + Math.max(0, Math.min(1, raceProgress)) * 0.15;
    const finalMul = finalLap ? 1.35 : 1.0;
    return (closeness * 0.40 + stakes + drama) * lateBoost * finalMul;
}

export class Broadcast {
    constructor(race) {
        this.race = race;
        this.L = race.track.lapLength;
        this.step = this.L / CHECKPOINTS;
        this.lead = new Map();       // checkpoint index → race time the first car crossed it
        this.st = new Map();         // car → { k, gap, laps, wrecked }
        this.order = [...race.cars].sort((a, b) => a.position - b.position);
        this.leaderId = null;
        this.leadPending = null;
        this.fastest = -1;
        this.fastestId = null;
        this.flagged = false;
        this.finalLap = false;
        this.shot = null;            // { car, rival, kind, mode, at }; in a battle car is behind, rival ahead
        this.modeIx = 0;
        this.evalAt = 0;
        this.domAt = 0;
        this.pending = null;         // an event's shot, waiting for EVENT_HOLD
        this.pass = null;
        this.callouts = [];
        this.callout = null;
        this.calloutEndAt = 0;
        this.dom = null;
        this.winTracker = new WinProbTracker();
        this.winMap = new Map();
        this.slotPool = new Map();
        this.hotBattleIds = new Set();
    }

    // ── Sim side: called after every solo tick ───────────────────────────

    tick(elapsed) {
        const r = this.race;
        this.order = [...r.cars].sort((a, b) => a.position - b.position);
        if (elapsed < 0) return;
        for (const car of r.cars) {
            let s = this.st.get(car);
            if (!s) {
                s = { k: Math.floor(car.body.distance / this.step), gap: 0, laps: car.lapsDone, wrecked: false };
                this.st.set(car, s);
            }
            if (!car.finished) {
                const k = Math.floor(car.body.distance / this.step);
                while (s.k < k) {
                    s.k++;
                    const t = this.lead.get(s.k);
                    if (t === undefined) { this.lead.set(s.k, elapsed); s.gap = 0; } else s.gap = elapsed - t;
                }
            }
            if (car.body.wrecked && !s.wrecked) { s.wrecked = true; this.onWreck(car); }
            if (car.lapsDone > s.laps) { s.laps = car.lapsDone; this.onLap(car); }
        }

        const leader = this.order[0];
        if (!leader) return;
        if (this.leaderId === null || elapsed < 4) {
            this.leaderId = leader.id;
        } else if (leader.id !== this.leaderId) {
            if (this.leadPending?.id !== leader.id) this.leadPending = { id: leader.id, since: elapsed };
            else if (elapsed - this.leadPending.since >= LEAD_HOLD) this.newLeader(leader);
        } else {
            this.leadPending = null;
        }

        if (!this.finalLap && leader.lapsDone === r.totalLaps - 1 && r.totalLaps > 1) {
            this.finalLap = true;
            this.say('final', 'Final lap', `${nameOf(leader)} leads into the last lap`);
        }
        const winner = !this.flagged && r.cars.find(c => c.finishOrder === 1);
        if (winner) {
            this.flagged = true;
            this.say('flag', 'Chequered flag', `${nameOf(winner)} wins`);
            this.request(winner, 'flag', 'tv');
        }

        // A pass in the battle on screen, once it has stuck.
        const sh = this.shot;
        if (sh?.kind === 'battle' && sh.rival && sh.car.position < sh.rival.position && !sh.car.finished) {
            if (!this.pass) this.pass = { since: elapsed };
            else if (elapsed - this.pass.since >= PASS_HOLD) {
                const by = sh.car, of = sh.rival;
                if (by.position === 1) this.newLeader(by);
                else this.say('overtake', 'Overtake', `${nameOf(by)} takes P${by.position} from ${nameOf(of)}`);
                // Still the same fight: follow whoever is behind now.
                sh.car = of;
                sh.rival = by;
                this.pass = null;
            }
        } else {
            this.pass = null;
        }
    }

    newLeader(car) {
        this.leaderId = car.id;
        this.leadPending = null;
        this.say('lead', 'New leader', `${nameOf(car)} takes the lead`);
        if (!(this.shot?.kind === 'battle' && (this.shot.car === car || this.shot.rival === car))) this.request(car, 'leader', 'tv');
    }

    onLap(car) {
        // Lap one starts from the grid, behind the line: not a flying lap. A lap past track limits never counts.
        if (car.lapsDone < 2 || !(car.lastLap > 0) || car.lastLapValid === false) return;
        if (this.fastest > 0 && car.lastLap >= this.fastest) return;
        this.fastest = car.lastLap;
        this.fastestId = car.id;
        this.say('fastest', 'Fastest lap', `${nameOf(car)} · ${formatLap(car.lastLap)}`);
    }

    onWreck(car) {
        const onScreen = this.shot && (this.shot.car === car || this.shot.rival === car);
        if (car.position > 25 && !onScreen) return;
        this.say('wreck', 'Out', `${nameOf(car)} is wrecked in P${car.position}`);
        if (car.position <= 15 || onScreen) this.request(car, 'incident', 'tv');
    }

    request(car, kind, mode) {
        if (this.pending && PRIORITY[this.pending.kind] > PRIORITY[kind]) return;
        this.pending = { car, kind, mode };
    }

    /** Queue a callout. A newer fastest lap replaces one still waiting. */
    say(kind, title, text) {
        if (kind === 'fastest') this.callouts = this.callouts.filter(c => c.kind !== 'fastest');
        this.callouts.push({ kind, title, text });
        if (this.callouts.length > 3) this.callouts.shift();
        if (typeof window !== 'undefined') window.PoSpeech?.speak?.(`${title}. ${text}`);
    }

    // ── Render side: called every frame before the camera is placed ──────

    /** The shot to show this frame: { car, mode }. */
    view(now) {
        const elapsed = this.race.clock - COUNTDOWN;
        if (!this.shot || now - this.evalAt >= EVAL_MS) {
            this.evalAt = now;
            this.direct(now, elapsed);
        }
        return this.shot;
    }

    /** After the camera: the graphics. */
    draw(now) {
        if (now - this.domAt >= DOM_MS) {
            this.domAt = now;
            try { this.updateDom(now); } catch { /* graphics are decoration */ }
        }
    }

    /** The camera button: cut now, to the next best thing. */
    cutNow() {
        if (!this.shot) return;
        this.shot.at = -Infinity;
        this.shot.forced = true;
        this.evalAt = 0;
    }

    direct(now, elapsed) {
        const order = this.order;
        if (!order.length) return;
        if (elapsed < 0 || !this.shot) {
            if (!this.shot) this.cut({ car: order[0], rival: null, kind: 'grid', mode: 'far' }, now);
            return;
        }
        const cur = this.shot;
        const held = now - cur.at;
        if (this.pending && held >= EVENT_HOLD) {
            const p = this.pending;
            this.pending = null;
            this.cut({ car: p.car, rival: null, kind: p.kind, mode: p.mode }, now);
            return;
        }
        // The grid shot gives way as soon as the lights are out.
        if (held < MIN_HOLD && !(cur.kind === 'grid' && elapsed > 1.5)) return;

        const battles = this.battles();
        let valid, curScore = 0;
        if (cur.kind === 'battle') {
            const b = battles.find(x => x.att === cur.car && x.def === cur.rival);
            valid = !!b;
            curScore = b?.score ?? 0;
        } else if (cur.kind === 'leader') {
            valid = cur.car === order[0] && !cur.car.finished;
        } else if (cur.kind === 'flag') {
            valid = held < 9000;
        } else {
            valid = false;   // grid, incident: one look is enough
        }
        const fresh = battles.filter(b => b.gap < BATTLE_GAP && !(cur.kind === 'battle' && (b.att === cur.car || b.def === cur.car)));
        const better = fresh[0] && fresh[0].score > curScore * 1.6;
        if (valid && held < MAX_HOLD && !better && !cur.forced) return;

        const pick = fresh[0];
        if (pick) {
            this.cut({ car: pick.att, rival: pick.def, kind: 'battle', mode: this.nextMode() }, now);
        } else if (valid && cur.kind === 'battle' && !cur.forced) {
            // Nothing else on track worth a look: stay with this fight, from another angle.
            cur.mode = this.nextMode();
            cur.at = now;
        } else {
            const lead = order.find(c => !c.body.wrecked) || order[0];
            this.cut({ car: lead, rival: null, kind: 'leader', mode: cur.mode === 'tv' ? 'far' : 'tv' }, now);
        }
    }

    /** Pairs of running cars nose to tail, ranked by P04 utility score. */
    battles() {
        const out = [];
        const o = this.order;
        const raceDist = Math.max(1, this.race.totalLaps * this.L);
        const progress = o[0] ? Math.max(0, Math.min(1, o[0].body.distance / raceDist)) : 0;
        for (let i = 0; i + 1 < o.length && i < 60; i++) {
            const a = o[i], b = o[i + 1];
            if (a.finished || b.finished || a.body.wrecked || b.body.wrecked) continue;
            const d = a.body.distance - b.body.distance;
            if (d < 0 || d > this.L * 0.5) continue;
            const gap = battleGap(a, b);
            if (gap > BATTLE_LOST) continue;
            const score = scoreBattleUtility(a, b, this.winMap, progress, this.finalLap);
            out.push({ att: b, def: a, gap, place: i + 1, score });
        }
        return out.sort((x, y) => y.score - x.score);
    }

    nextMode() {
        this.modeIx = (this.modeIx + 1) % SHOTS.length;
        return SHOTS[this.modeIx];
    }

    cut(shot, now) {
        shot.at = now;
        this.shot = shot;
        this.pass = null;
        this.domAt = 0;
    }

    // ── Graphics ─────────────────────────────────────────────────────────

    nodes() {
        if (this.dom?.root.isConnected) return this.dom;
        const root = document.getElementById('pocabinetBroadcast');
        if (!root) { this.dom = null; return null; }
        const q = (s) => root.querySelector(`[data-bc="${s}"]`);
        this.dom = {
            root,
            lap: q('lap'),
            rows: [...root.querySelectorAll('[data-bc-row]')].map(li => ({
                li, pos: li.querySelector('[data-bc="rpos"]'), chip: li.querySelector('[data-bc="rchip"]'),
                code: li.querySelector('[data-bc="rcode"]'), gap: li.querySelector('[data-bc="rgap"]'),
            })),
            callout: q('callout'), ck: q('ck'), ct: q('ct'),
            lower: q('lower'), shot: q('shot'), pos: q('pos'), chip: q('chip'), name: q('name'), style: q('style'), meta: q('meta'),
        };
        return this.dom;
    }

    updateDom(now) {
        const d = this.nodes();
        if (!d) return;
        const r = this.race;
        const elapsed = r.clock - COUNTDOWN;
        const order = this.order;
        const leader = order[0];
        const sh = this.shot;
        const focus = sh?.car;

        // Tower.
        setText(d.lap, elapsed < 0 ? 'Starting grid'
            : this.flagged ? 'Chequered flag'
                : `Lap ${Math.min(r.totalLaps, (leader?.lapsDone ?? 0) + 1)}/${r.totalLaps}`);
        // P07: Off-thread win-probability tracking (Blob Web Worker with sync fallback).
        if (now - (this.winAt ?? -1e9) >= 500) {
            this.winAt = now;
            const live = leader && !leader.finished && elapsed > 0 && !leader.body.wrecked;
            if (live) {
                const alive = order.filter(c => !c.body.wrecked).length;
                const latest = this.winTracker.push(order, r.totalLaps * this.L, alive);
                const shares = latest.shares?.length ? latest.shares : winShares(order, r.totalLaps * this.L, alive);
                this.winMap.clear();
                for (let k = 0; k < shares.length && k < order.length; k++) {
                    this.winMap.set(order[k].id, shares[k]);
                }
                this.winPct = Math.round((shares[0] ?? 0) * 100);
                if (typeof window !== 'undefined') window.__pocabinetWinHistory = latest.history;
            } else {
                this.winPct = -1;
            }
        }
        this.hotBattleIds.clear();
        if (sh?.kind === 'battle' && sh.car && sh.rival) {
            this.hotBattleIds.add(sh.car.id);
            this.hotBattleIds.add(sh.rival.id);
        }
        const shown = order.slice(0, TOWER_ROWS);
        const extra = focus && focus.position > TOWER_ROWS ? focus : null;
        const rows = d.rows;
        const prevPos = this.prevRowPos || (this.prevRowPos = new Map());
        const nextPos = new Map();
        // P02: Stable DOM slot assignment — reuse the same <li> per car when possible and slide via
        // GPU-composited translate3d(0, calc(var(--bc-slot) * 100%), 0). No forced layout reads.
        const wanted = [];
        for (let i = 0; i < shown.length; i++) wanted.push({ car: shown[i], slot: i, sep: false });
        if (extra) {
            wanted.push({ car: null, slot: TOWER_ROWS, sep: true });
            wanted.push({ car: extra, slot: TOWER_ROWS + 1, sep: false });
        }
        const activeRows = new Set();
        const usedIds = new Set(wanted.filter(w => w.car).map(w => w.car.id));
        for (const [cid, rowObj] of this.slotPool.entries()) {
            if (!usedIds.has(cid)) this.slotPool.delete(cid);
            else activeRows.add(rowObj);
        }
        const freeRows = rows.filter(rw => !activeRows.has(rw));
        let freeCursor = 0;
        let floor = 0;
        for (let w = 0; w < wanted.length; w++) {
            const entry = wanted[w];
            const car = entry.car;
            let row = car ? this.slotPool.get(car.id) : null;
            if (!row && freeCursor < freeRows.length) {
                row = freeRows[freeCursor++];
                if (car) this.slotPool.set(car.id, row);
            }
            if (!row) continue;
            activeRows.add(row);
            row.li.style.setProperty('--bc-slot', String(entry.slot));
            setData(row.li, 'state', car ? 'car' : entry.sep ? 'sep' : 'off');
            if (!car) {
                setText(row.pos, ''); setText(row.code, ''); setText(row.gap, '');
                setData(row.li, 'move', 'none');
                setData(row.li, 'battle', 'off');
                setData(row.li, 'focus', 'off');
                setData(row.li, 'out', 'off');
                continue;
            }
            if (entry.slot < TOWER_ROWS) {
                nextPos.set(car.id, entry.slot);
                const oldIdx = prevPos.get(car.id);
                setData(row.li, 'move', oldIdx !== undefined && oldIdx !== entry.slot ? (oldIdx > entry.slot ? 'up' : 'down') : 'none');
            } else {
                setData(row.li, 'move', 'none');
            }
            const gap = this.gapSeconds(car, leader, elapsed);
            if (gap !== null) floor = Math.max(floor, gap);
            let gapText = gap !== null ? '+' + formatGap(floor) : this.gapText(car, leader, elapsed);
            setText(row.pos, String(car.position));
            setText(row.code, nameOf(car));
            if (car === leader && this.winPct >= 0 && gapText === 'Leader') gapText = `Leader ${this.winPct}%`;
            setText(row.gap, gapText);
            if (row.chip.dataset.c !== car.color) { row.chip.dataset.c = car.color; row.chip.style.background = car.color; }
            setData(row.li, 'focus', car === focus || car === sh?.rival ? 'on' : 'off');
            setData(row.li, 'battle', this.hotBattleIds.has(car.id) ? 'hot' : 'off');
            setData(row.li, 'out', car.body.wrecked && !car.finished ? 'on' : 'off');
            const wp = this.winMap.get(car.id);
            setData(row.li, 'winprob', wp !== undefined ? String(Math.round(wp * 100)) : '');
        }
        for (const row of rows) {
            if (activeRows.has(row)) continue;
            setData(row.li, 'state', 'off');
            setData(row.li, 'battle', 'off');
            setData(row.li, 'focus', 'off');
            setData(row.li, 'move', 'none');
            setText(row.pos, ''); setText(row.code, ''); setText(row.gap, '');
        }
        this.prevRowPos = nextPos;

        // Caption: the lower third is gone from the page, so this only runs if a page brings one back.
        if (focus && d.lower) {
            const label = sh.kind === 'battle' && sh.rival ? `Battle for P${Math.min(focus.position, sh.rival.position)}`
                : sh.kind === 'leader' ? 'Race leader'
                    : sh.kind === 'incident' ? 'Incident'
                        : sh.kind === 'flag' ? 'Winner'
                            : 'Pole position';
            setText(d.shot, `${label} · ${SHOT_LABEL[sh.mode] || 'Live'}`);
            setText(d.pos, `P${focus.position}`);
            if (d.chip.dataset.c !== focus.color) { d.chip.dataset.c = focus.color; d.chip.style.background = focus.color; }
            setText(d.name, nameOf(focus));
            setText(d.style, ph.archetype(focus.persona) || '');
            const b = focus.body;
            const parts = [];
            if (b.wrecked) parts.push('Wrecked');
            else {
                parts.push(`${Math.round(Math.abs(focus.render.speed) * ph.KMH_PER_UNIT)} km/h`);
                const worst = Math.max(b.damage || 0, b.engine || 0);
                if (worst > 0.15) parts.push(worst > 0.65 ? 'Heavy damage' : 'Damaged');
            }
            if (sh.kind === 'battle' && sh.rival && !b.wrecked) {
                const gap = (sh.rival.body.distance - b.distance) / Math.max(30, Math.abs(b.speed));
                parts.push(gap >= 0 ? `${gap.toFixed(1)} s behind ${nameOf(sh.rival)}` : `alongside ${nameOf(sh.rival)}`);
            } else if (focus.bestLap > 0) {
                parts.push(`Best ${formatLap(focus.bestLap)}${focus.id === this.fastestId ? ' (fastest)' : ''}`);
            }
            setText(d.meta, parts.join(' · '));
            setData(d.lower, 'show', 'on');
        } else {
            setData(d.lower, 'show', 'off');
        }

        // Callouts: one at a time, each held CALLOUT_MS.
        if (this.callout && now - this.callout.at > CALLOUT_MS) {
            this.callout = null;
            this.calloutEndAt = now;
            setData(d.callout, 'show', 'off');
        }
        // A short gap between two callouts, so the second one slides in rather than swapping text.
        if (!this.callout && this.callouts.length && now - this.calloutEndAt > 400) {
            const c = this.callouts.shift();
            this.callout = { ...c, at: now };
            setText(d.ck, c.title);
            setText(d.ct, c.text);
            setData(d.callout, 'kind', c.kind);
            setData(d.callout, 'show', 'on');
        }

    }

    /** The timed gap to the leader in seconds, or null when the row shows a word instead (OUT, Leader, +N laps). */
    gapSeconds(car, leader, elapsed) {
        if ((car.body.wrecked && !car.finished) || elapsed < 0 || car === leader) return null;
        if (car.finished && leader?.finished) return car.finishTime - leader.finishTime;
        const behind = (leader?.body.distance ?? 0) - car.body.distance;
        if (Math.floor(behind / this.L) >= 1 && !car.finished) return null;
        return this.st.get(car)?.gap ?? 0;
    }

    gapText(car, leader, elapsed) {
        if (car.body.wrecked && !car.finished) return 'OUT';
        if (elapsed < 0) return '';
        if (car === leader) return car.finished ? 'Winner' : 'Leader';
        if (car.finished && leader?.finished) return '+' + formatGap(car.finishTime - leader.finishTime);
        const behind = (leader?.body.distance ?? 0) - car.body.distance;
        const laps = Math.floor(behind / this.L);
        if (laps >= 1 && !car.finished) return `+${laps} lap${laps > 1 ? 's' : ''}`;
        return '+' + formatGap(this.st.get(car)?.gap ?? 0);
    }

    dispose() {
        const d = this.dom;
        if (d?.root.isConnected) {
            setData(d.callout, 'show', 'off');
        }
        this.winTracker?.dispose?.();
        this.slotPool?.clear?.();
        this.dom = null;
    }
}

function nameOf(car) {
    // The demo's own car runs on autopilot under the viewer's name; a guest name is not one.
    if (car.isLocal) return 'Autopilot';
    return car.name || 'Driver';
}

function formatLap(s) {
    if (!(s > 0)) return '—';
    const m = Math.floor(s / 60);
    const rest = s - m * 60;
    return `${m}:${rest.toFixed(3).padStart(6, '0')}`;
}

function formatGap(s) {
    const v = Math.max(0, s);
    return v >= 60 ? formatLap(v) : v.toFixed(3);
}

function setText(el, text) {
    if (el && el.textContent !== text) el.textContent = text;
}

function setData(el, key, value) {
    if (el && el.dataset[key] !== value) el.dataset[key] = value;
}
