// pocabinet/race.js
//
// The per-frame race driver. Runs on the scene's frame loop for every mode:
//
//   solo      — the whole race simulates here (physics.js, the same model the
//               server runs), fixed 30 Hz ticks, rendered interpolated at the
//               display rate. A HUD snapshot goes to Blazor every tick. The field
//               is 64 cars: the player in grid slot 32 and the 63
//               rivals of physics.soloField(). Everything per-car below is sized
//               for that: only the nearest cars are drawn in full (the rest are one
//               instanced mesh, cars.js CarCrowd) or heard, and the HUD snapshot
//               carries the whole field only when it has to.
//   demo      — as solo, with the local car on autopilot, covered like a TV race
//               (broadcast.js): a director follows the best battle in the field, with a
//               timing tower, a caption and callouts.
//
// The camera is third person at all times: 'chase', 'far' (the
// camera button toggles them) and, in the demo and replays, 'tv'.
//   net       — the server is authoritative. The local car is PREDICTED here:
//               each tick samples input, steps the car, sends the numbered
//               input (via Blazor → SignalR) and remembers it. Each server
//               snapshot resets the car to the server's state and replays the
//               inputs the server has not acknowledged yet; the visible
//               difference is folded into a render offset that decays over
//               ~100 ms instead of snapping. Remote cars are drawn 100 ms in
//               the past, interpolated between snapshots.
//
// Every mode records the race (all car poses + the local car's pedals) for the
// post-race telemetry chart (telemetry.js) and the replay / clip export below.
//
// Input comes from input.js (keyboard ramp, gamepad, touch, tilt); driver aids
// (physics.assistControls) are applied to the input before it is stepped or
// sent, so online they need no server support and change nobody else's physics.
//
// Feel layer (render + audio only — never the sim): each frame feeds fx.js
// (smoke, sparks, skid marks) and scene.fx (speed blur, FOV kick, shake), places
// the audio listener and every rival's engine, and runs the moments — the start
// gantry, launch smoke at GO, kerb buzz/rumble, barrier slapback, flashbulbs on a
// personal-best lap, and in solo races a photo-finish slow motion. Slow motion
// scales how much sim time each frame feeds the fixed-tick accumulator, so lap
// times (sim clock) are unaffected; online the server owns time and it never runs.
//
// More of the same rule (render + audio only): every exhaust pop audio.js
// reports becomes a flame on that car; every hit the sim reports dents that car where it
// landed, tears hanging parts off it and throws debris (online: the fx layer's contacts);
// a damaged engine smokes and a wreck burns; the grandstand crowd murmurs, cheers a pass-by, an
// overtake, a PB and the finish (confetti on a podium); wall hits, contacts, overtakes
// and the finish also fire the platform's 'pocabinet' cues (gameCues.js: impact, hitstop,
// haptics — the sound stays audio.js's); on the low tier, wet-road reflections
// (reflections.js) track every tail light; and the glass gauge (#pocabinetGauge, the
// page's markup) gets speed, gear and RPM written straight to the DOM each frame —
// never through Blazor, so it costs no re-render. acoustics.js turns where the car heard up
// close is into sound: the reverb zone, the tyre surface, the slipstream (scene.fx.draft) and
// the adaptive score (music.js: grid bed, drums in a battle, final-lap lift, overtake stinger).

import { Vector3 } from './three.js';
import { buildTrack, wrapAngle, rubberAt } from './track.js';
import * as ph from './physics.js';
import { attachInput } from './input.js';
import { mountCar, unmountCar, CarCrowd } from './cars.js';
import { updateDebris, clearDebris, standProps } from './debris.js';
import * as audio from './audio.js';
import { currentEnvironment } from './environment.js';
import { lapTraces, bestTrace, loadPbTrace, savePbTrace, renderTelemetry, renderWinProbSparkline, debriefFacts, traceTimeAt } from './telemetry.js';
import { createFx } from './fx.js';
import { getRecords } from './records.js';
import { WetReflections } from './reflections.js';
import { Broadcast } from './broadcast.js';
import { Acoustics } from './acoustics.js';
import { Slipstream } from './slipstream.js';
import { computeBrakeAndLaneCue, RivalMemoryRing } from './aiAdvisors.js';
import { paintScene } from './paint.js';
import { WORLD_SCALE as WS } from './util.js';

const TICK = ph.TICK_SECONDS;
const COUNTDOWN = 3;
const FINISH_GRACE = 15;
const MAX_RECORD_FRAMES = 30 * 60 * 8;
const INTERP_DELAY_MS = 100;
const SNAP_DISTANCE = 40;
const FULL_CARS = 6;              // rivals drawn in full (the nearest); the rest are the instanced crowd
const RIVAL_VOICES = 6;          // engines heard at once (each is an oscillator through an HRTF panner)
const SLOW_MO_SCALE = 0.28;
const GANTRY_PODS = 5;
const STAND_PASS = 24;           // world units from the grandstand that count as a pass-by
const AXLE = 14;                 // sim units from a car's centre to each axle (height sampling)
const WRECK_HOLD = 3.5;          // seconds the player watches their own wreck before the results
// A hit dents from DENT_FLOOR u/s of closing speed (a race has ~130 contacts a car, most of them
// rubs under 8) and as hard as a dent goes at DENT_FLOOR + DENT_SPEED.
const DENT_FLOOR = 10;
const DENT_SPEED = 55;

let race = null;

// ──────────────────────────────────────────────────────────────────────────
//  Public API (re-exported on window.PoCabinet by index.js)
// ──────────────────────────────────────────────────────────────────────────

/**
 * @param dotnetRef  DotNetObjectReference to the page
 * @param sceneHandle / minimapHandle  mounted by the page
 * @param opts { mode: 'solo'|'demo'|'net', world, playerName, color,
 *               localCarId (net), initialSnapshot (net), settings }
 */
export function startRace(dotnetRef, sceneHandle, minimapHandle, opts) {
    stopRace();
    race = new Race(dotnetRef, sceneHandle, minimapHandle, opts || {});
    // Checks drive the running race through this (as PoBrawl's __pobrawl): `?debug` in the
    // address, or localStorage 'pominigames:pocabinet-debug'. Nothing in the game reads it.
    if (debugOn()) window.__pocabinet = () => race;
    return true;
}

function debugOn() {
    try {
        return /[?&]debug(=|&|$)/.test(location.search) || !!localStorage.getItem('pominigames:pocabinet-debug');
    } catch {
        return false;
    }
}

export function stopRace() {
    if (race) race.dispose();
    race = null;
}

export function pauseRace() { race?.setPaused(true); }
export function resumeRace() { race?.setPaused(false); }
export function pushServerSnapshot(snap) { race?.onServerSnapshot(snap); }
export function updateRaceSettings(settings) { race?.applySettings(settings); }
export function cycleCamera() { race?.cycleCamera(); }

/** Draw the post-race chart into a canvas; returns the text summary. */
export function showTelemetry(canvasId) {
    return race ? race.telemetry(canvasId) : { summary: 'No race recorded.', hasReference: false };
}

export function startReplay() { return race ? race.startReplay() : false; }
export function replayCommand(cmd, value) { race?.replayCommand(cmd, value); }
export function stopReplay() { race?.stopReplay(); }
/** The officials' scripted line pool (PoCabinetTalk.Banter, handed over by the page right after the start). */
export function setBanter(lines) { race?.setBanter(lines); }
/** Solo lap proof for the score submit: { inputs: base64 | null, wet }. */
export function lapProof() { return race ? race.lapProof() : { inputs: null, wet: false }; }

// ──────────────────────────────────────────────────────────────────────────

class Race {
    constructor(dotnet, scene, minimap, opts) {
        this.dotnet = dotnet;
        this.scene = scene;
        this.minimap = minimap;
        this.opts = opts || {};
        this.mode = opts.mode || 'solo';
        this.world = opts.world;
        this.track = buildTrack(opts.world);
        this.totalLaps = Number(opts.world?.totalLaps) || 3;
        // Race conditions for the physics: the rain, and the rubber the racing line gathers over
        // the race (set each tick). Rain grip is a solo/demo effect: online the server races dry
        // on a green track, and prediction must run the server's numbers. The weather follows
        // the environment live until the lights go out, then holds for the race: the lap proof
        // carries one wet flag, and the server's replay runs the whole race at that grip.
        this.grip = 1;
        this.cond = { wet: false, rubber: 0 };
        this.weatherHeld = this.mode === 'net';
        this.fx = null;
        this.syncWeather();
        this.settings = {};
        this.cameraMode = 'chase';   // third person only: 'chase' | 'far'
        this.viewCar = null;         // the car the camera is on this frame
        this.paused = false;
        this.disposed = false;
        this.clock = 0;
        this.acc = 0;
        this.lastFrame = null;
        this.finishOrder = 0;
        this.firstFinishAt = -1;
        this.simDone = false;
        this.hudFinishedSent = false;
        this.lastControls = { throttle: 0, brake: 0, steer: 0 };
        this.minimapAt = 0;
        this.replay = null;
        this.rec = null;
        // Lap proof: the player's quantized controls, one [thr, brk, str] triple
        // per race tick, for PoCabinetLapVerifier to re-run server-side. Solo only — online
        // laps are timed by the server's own sim.
        this.proof = this.mode === 'solo' ? [] : null;
        // Sector splits (thirds of the lap) for the page's HUD: next boundary index, last crossing time.
        this.sectors = { next: 1, lastT: 0 };
        // Officials' radio (solo/demo; online the server's sim speaks): the pool arrives
        // asynchronously (setBanter), lines are rate-limited and ride the HUD snapshot.
        this.banter = null;
        this.line = null;
        this.lineSeq = 0;
        this.lastLineAt = 0;
        this.saidPreRace = false;
        this.saidFinish = false;
        this.prevLeader = null;
        this.prevLocalPos = 0;
        this.wallHits = 0;
        this.lastWallAt = 0;
        // Damage is sim state now (physics.js hurt(): every car, both mirrors, the lap proof).
        // Where it is simulated here, the sim reports every hit into this list and each one
        // becomes a dent where it landed, the way it pushed (applyHits()); online the fx layer's
        // contacts dent the cars instead (damage()).
        this.hits = [];
        if (this.mode !== 'net') ph.reportHits(this.hits);
        this.wreckAt = -1;           // sim clock the local car was wrecked at
        this.damageHud = null;
        // Live delta (updateDelta): the lap to beat is the stored personal-best trace, or a
        // quicker lap of this race once there is one (adoptDeltaRef).
        this.deltaRef = this.mode === 'demo' ? null : loadPbTrace(this.track.id);
        this.winProbHistory = [];
        this.winSampleAt = 0;
        this.ghostCar = null;
        this.camToastTimer = 0;
        this._sunBase = this.scene?.sun?.intensity ?? 2.4;
        if (this.mode === 'solo' && this.deltaRef && this.scene?.scene) {
            try {
                const g = mountCar(this.scene.scene, { id: 'pb-ghost', name: 'PB Ghost', color: '#38bdf8', livery: 0, style: 0 });
                g.group.traverse((o) => {
                    if (o.isMesh && o.material) {
                        o.castShadow = false;
                        o.receiveShadow = false;
                        const m = o.material.clone?.();
                        if (m) { m.transparent = true; m.opacity = 0.32; m.depthWrite = false; o.material = m; }
                    }
                });
                g.group.visible = false;
                this.ghostCar = g;
            } catch { this.ghostCar = null; }
        }
        this.recT = 0;               // the race time of the last recorded frame
        this.dragPoints = [];
        // P06: Lightweight episodic rival memory ring (client-only localStorage).
        this.rivalMemory = new RivalMemoryRing(this.mode !== 'demo');
        this.advisorAt = 0;
        // P10: Progressive splat-stream & warmup ring listener.
        this.onLoadProgress = (ev) => {
            const el = this._loadRingEl ?? (this._loadRingEl = document.getElementById('pocabinetLoadRing'));
            if (!el) return;
            const d = ev?.detail || {};
            const active = d.stage !== 'done' && (Number(d.progress) || 0) < 0.995;
            el.dataset.active = active ? '1' : '0';
            el.style.setProperty('--load-p', String(Math.max(0, Math.min(1, Number(d.progress) || 0)).toFixed(3)));
            const lbl = el.querySelector('[data-load="label"]');
            if (lbl && lbl.textContent !== (d.label || '')) lbl.textContent = d.label || '';
        };
        if (typeof window !== 'undefined') window.addEventListener('pocabinet:load-progress', this.onLoadProgress);

        // A solo race pauses when the tab is hidden (the frame loop stops with it anyway, and the
        // player comes back to the pause card rather than mid-corner). The page owns the pause.
        // Online the race cannot pause: the car is told to coast instead (the server also coasts
        // a car whose inputs stop, after half a second).
        this.onVisibility = () => {
            if (document.hidden && this.mode === 'net' && this.local) {
                try { this.dotnet.invokeMethodAsync('OnNetHiddenAsync'); } catch { /* disposed */ }
                return;
            }
            if (!document.hidden || this.mode !== 'solo' || this.paused || this.replay || this.simDone || this.local?.finished) return;
            try { this.dotnet.invokeMethodAsync('OnTogglePause'); } catch { /* disposed */ }
        };
        document.addEventListener('visibilitychange', this.onVisibility);

        this.input = attachInput({
            touchRoot: 'pocabinetTouch',
            onPause: () => { try { this.dotnet.invokeMethodAsync('OnTogglePause'); } catch { /* disposed */ } },
            onCamera: () => this.cycleCamera(),
        });

        this.cars = this.mode === 'net' ? this.buildNetCars(opts) : this.buildSoloCars(opts);
        this.local = this.cars.find(c => c.isLocal) || null;
        this.crowd = null;
        if (this.cars.length > FULL_CARS + 1) {
            try { this.crowd = new CarCrowd(this.scene.scene, this.cars.length); } catch { this.crowd = null; }
        }
        this.byRange = [];
        this.director = this.mode === 'demo' ? new Broadcast(this) : null;
        // What the ear hears from where it is: reverb zone, tyre surface, slipstream, the score.
        try { this.acoustics = new Acoustics(this); } catch { this.acoustics = null; }
        try { this.slip = new Slipstream(scene); } catch { this.slip = null; }
        if (this.mode === 'net' && opts.initialSnapshot) this.onServerSnapshot(opts.initialSnapshot);
        this.startRecording();
        this.applySettings(opts.settings || {});

        // Feel layer.
        try {
            this.fx = createFx(this.scene, this.track, {
                grip: this.grip,
                groundHex: this.world?.atmosphere?.groundHex,
                persistWear: this.mode === 'solo',
            });
        } catch { this.fx = null; }
        // The trackside props (tyre stacks, cones): stood afresh for every race.
        try { standProps(this.scene.scene, this.track); } catch (e) { console.warn('[pocabinet] no trackside props:', e); }
        const pb = getRecords(this.track.id).bestLap;
        this.pbLap = pb > 0 ? pb : -1;
        this.timeScale = 1;
        this.photo = { state: 'idle', endAt: 0, startedAt: 0 };
        this.lights = { lit: -1, go: false };
        this.cam = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, init: false };
        this.camFwd = new Vector3();
        if (this.scene.scenery) {
            this.scene.scenery.onFlash = (pos) => audio.shutter(pos, 0.8);
        }

        // Wet-road light streaks (they show only in the rain, on the low tier); each streak is
        // drawn at its car's road height.
        this.reflections = null;
        try { this.reflections = new WetReflections(this.scene); } catch { this.reflections = null; }
        this.moments = { lastPos: this.local?.position ?? 0, overtakeAt: 0, standAt: 0, finished: false, raceStart: 0 };
        this.gauge = null;

        this.frameCb = (now, dt) => this.frame(now, dt);
        this.scene.onFrame(this.frameCb);
    }

    // ── Setup ────────────────────────────────────────────────────────────

    buildSoloCars(opts) {
        const cars = [];
        const player = this.makeCar({
            id: 0, name: opts.playerName || 'Player', officialId: 'player',
            color: opts.color || '#3a7d44', livery: opts.livery, isPlayer: true, isLocal: true,
        });
        if (this.mode === 'demo') {
            player.persona = ph.AUTOPILOT;
            player.maxSpeed = ph.MAX_SPEED * 0.97;
            player.corneringSkill = 0.8;
        }
        ph.gridSlot(this.track, player.body, ph.PLAYER_SLOT);
        cars.push(player);
        // MIRRORED by PoCabinetLapVerifier.Replay: the rivals in soloField order, each in its
        // own index's slot (one further back from the player's slot on), in this car order.
        ph.soloField().forEach((o, i) => {
            const car = this.makeCar({ id: i + 1, name: o.name, officialId: o.id, color: o.color, isPlayer: false, isLocal: false });
            car.persona = o.persona;
            car.maxSpeed = o.maxSpeed;
            car.corneringSkill = o.corneringSkill;
            ph.gridSlot(this.track, car.body, i < ph.PLAYER_SLOT ? i : i + 1);
            cars.push(car);
        });
        for (const c of cars) this.savePrev(c);
        // Grid order is race order until the lights go out.
        [...cars].sort((a, b) => b.body.distance - a.body.distance).forEach((c, i) => { c.position = i + 1; });
        return cars;
    }

    buildNetCars(opts) {
        this.net = {
            localId: Number.isInteger(opts.localCarId) ? opts.localCarId : null,
            seq: 0,
            history: [],
            snaps: [],
            offsets: [],
            offset: null,
            started: false,
            finished: false,
            renderOffset: { x: 0, y: 0, h: 0 },
        };
        const snap = opts.initialSnapshot || { cars: [] };
        const cars = (snap.cars || []).map(s => {
            const isLocal = s.id === this.net.localId;
            const car = this.makeCar({
                id: s.id, name: s.name, officialId: s.officialId, color: s.color,
                livery: isLocal ? opts.livery : undefined,
                isPlayer: !!s.isPlayer, isLocal,
            });
            this.setBodyFromState(car.body, s);
            this.savePrev(car);
            return car;
        });
        return cars;
    }

    makeCar(meta) {
        const body = ph.setBodyStyle(ph.createBody(), meta.id);
        body.color = meta.color || null;
        const car = {
            ...meta,
            body,
            prev: { x: 0, y: 0, heading: 0, along: 0, z: 0, speed: 0, susp: 0 },
            visOff: { x: 0, y: 0, h: 0 },
            render: { x: 0, y: 0, heading: 0, speed: 0, along: 0, h: 0, pitch: 0, roll: 0 },
            persona: null, maxSpeed: ph.MAX_SPEED, corneringSkill: 0.7,
            lapsDone: 0, lapStart: 0, lastLap: 0, bestLap: 0, lapInvalid: false, lastLapValid: true,
            finished: false, finishTime: 0, finishOrder: 0, position: meta.id + 1,
            prevDistance: 0,
            mesh: null,
        };
        try {
            // Body style by car id: the player's (0) is the coupe, the field takes the styles in turn.
            car.mesh = mountCar(this.scene.scene, {
                id: meta.officialId === 'player' ? undefined : meta.officialId,
                name: meta.name, color: meta.color, livery: meta.livery, style: meta.id,
            });
            car.mesh.group.visible = !meta.isLocal;
        } catch (err) {
            console.warn('[pocabinet] mountCar failed:', err);
            car.mesh = null;
        }
        return car;
    }

    setBodyFromState(body, s) {
        body.x = Number(s.x) || 0;
        body.y = Number(s.y) || 0;
        body.heading = Number(s.heading) || 0;
        body.speed = (Number(s.speedKmh) || 0) / ph.KMH_PER_UNIT;
        // A body with no hint yet takes the server's lap fraction as one: where a course
        // crosses over itself a blind nearest-point search can land on the wrong level.
        if (body.segHint < 0) body.segHint = this.track.indexAt((Number(s.lapProgress) || 0) * this.track.length);
        const proj = this.track.project(body.x, body.y, body.segHint);
        body.segHint = proj.index;
        body.along = proj.along;
        body.lateral = proj.lateral;
        body.onGrass = Math.abs(proj.lateral) > this.track.hwAt(proj.index);
        body.surface = ph.surfaceAt(this.track, proj.index, proj.lateral);
        body.damage = Number(s.damage) || 0;
        body.engine = Number(s.engine) || 0;
        body.pull = Number(s.pull) || 0;
        body.wrecked = !!s.wrecked;
    }

    savePrev(car) {
        car.prev.x = car.body.x;
        car.prev.y = car.body.y;
        car.prev.heading = car.body.heading;
        car.prev.along = car.body.along;
        car.prev.z = car.body.z || 0;
        car.prev.speed = car.body.speed || 0;
        car.prev.susp = car.body.susp || 0;
    }

    /**
     * Road height, pitch and roll under a pose whose `along` is set (render-only; flat
     * tracks read 0). Sampled under both axles, so the car bridges a crest instead of
     * sinking into it. A banked road tilts about its centerline: a car off-centre sits
     * higher or lower, and how far it points along or across the road splits the slope
     * and the bank between its pitch and roll.
     */
    place(r) {
        const t = this.track;
        if (!t.z) { r.h = 0; r.pitch = 0; r.roll = 0; return; }
        const p = t.pointAt(r.along);
        const c = Math.cos(r.heading) * p.tx + Math.sin(r.heading) * p.ty;      // along the road
        const s = Math.sin(r.heading) * p.tx - Math.cos(r.heading) * p.ty;      // across it
        const front = t.heightAt(r.along + AXLE * c), rear = t.heightAt(r.along - AXLE * c);
        const slope = (front - rear) / (AXLE * 2 * (Math.abs(c) > 0.2 ? c : 1));
        const bank = t.bankAt(r.along);
        const lateral = (r.x - p.x) * -p.ty + (r.y - p.y) * p.tx;
        r.h = ((front + rear) / 2 + lateral * bank) / WS;
        r.pitch = Math.atan(slope * c + bank * s);
        r.roll = Math.atan(bank * c - slope * s);
    }

    applySettings(settings) {
        this.settings = { ...this.settings, ...(settings || {}) };
        this.input.setOptions(this.settings);
    }

    setPaused(p) {
        // Only solo races pause; the server owns multiplayer time.
        if (this.mode === 'net') return;
        this.paused = !!p;
        if (!this.paused) this.lastFrame = null;
    }

    cycleCamera() {
        if (this.replay) {
            const order = ['chase', 'far', 'tv'];
            this.replay.camera = order[(order.indexOf(this.replay.camera) + 1) % order.length];
            this.pushReplayState(true);
            return;
        }
        // The demo's director owns its camera: the button asks it for the next shot.
        if (this.director) { this.director.cutNow(); return; }
        const order = ['chase', 'cockpit', 'hood', 'bumper', 'far'];
        this.cameraMode = order[(order.indexOf(this.cameraMode) + 1) % order.length];
        const labels = { chase: 'Chase', cockpit: 'Cockpit', hood: 'Hood', bumper: 'Bumper', far: 'Far Chase' };
        const el = typeof document !== 'undefined' ? document.getElementById('pocabinetCamToast') : null;
        if (el) {
            el.textContent = labels[this.cameraMode] || this.cameraMode;
            el.dataset.active = '1';
            clearTimeout(this.camToastTimer);
            this.camToastTimer = setTimeout(() => { if (el) el.dataset.active = '0'; }, 1200);
        }
    }

    /** Rain grip from the mounted environment, until it is held for the race (see the constructor). */
    syncWeather() {
        if (this.weatherHeld) return;
        const wet = currentEnvironment().raining && !this.scene?.indoor;   // the house is always dry
        this.grip = wet ? 0.85 : 1;
        this.cond.wet = wet;
        if (this.fx) this.fx.grip = this.grip;
    }

    // ── Frame loop ───────────────────────────────────────────────────────

    frame(now, frameDt) {
        if (this.disposed) return;
        this.syncWeather();
        const dt = Number.isFinite(frameDt)
            ? Math.min(0.05, Math.max(0, frameDt))
            : (this.lastFrame === null ? 0 : Math.min(0.05, Math.max(0, (now - this.lastFrame) / 1000)));
        this.lastFrame = now;

        if (this.replay) {
            this.updateReplay(dt, now);
            return;
        }
        if (!this.paused) {
            this.acc += dt * this.timeScale * this.hitstopScale();
            let steps = 0;
            while (this.acc >= TICK && steps < 3) {
                this.tick();
                this.acc -= TICK;
                steps++;
            }
            if (steps === 3) this.acc = Math.min(this.acc, TICK * 0.5);
        }
        this.render(dt, now);
    }

    tick() {
        const raw = this.input.read(TICK);
        let controls = raw;
        if (this.local && this.mode !== 'demo') {
            controls = ph.assistControls(this.track, this.local.body, raw,
                { steering: this.settings.steeringAssist, autoBrake: !!this.settings.autoBrake }, this.grip);
        }
        if (this.proof) {
            // Quantize BEFORE stepping, so what is recorded is exactly what was simulated:
            // n / 1000 is the same double here and in PoCabinetLapVerifier.Decode.
            const t = Math.round(controls.throttle * 1000), b = Math.round(controls.brake * 1000), s = Math.round(controls.steer * 1000);
            controls = { throttle: t / 1000, brake: b / 1000, steer: s / 1000, q: [t, b, s] };
        }
        this.lastControls = controls;
        if (this.mode === 'net') this.netTick(controls);
        else this.soloTick(controls);
    }

    soloTick(controls) {
        this.clock += TICK;
        const elapsed = this.clock - COUNTDOWN;
        if (!this.saidPreRace && this.clock > 0.8 && this.banter) {
            this.saidPreRace = this.say(ph.OFFICIALS[Math.floor(Math.random() * ph.OFFICIALS.length)].id, 'preRace', true);
        }
        if (elapsed < 0) {
            this.director?.tick(elapsed);
            this.pushHud(elapsed);
            return;
        }
        if (!this.weatherHeld) { this.syncWeather(); this.weatherHeld = true; }
        const tickStart = Math.max(0, elapsed - TICK);
        const stepDt = elapsed - tickStart;
        const bodies = this._bodies || (this._bodies = []);
        bodies.length = this.cars.length;
        for (let i = 0; i < this.cars.length; i++) bodies[i] = this.cars[i].body;
        // MIRRORED by PoCabinetLapVerifier.Replay: the rubber at this tick's race time.
        this.cond.rubber = rubberAt(elapsed);
        // A wrecked player is out: the log ends there, and the car is driven off the line
        // (MIRRORED by PoCabinetLapVerifier.Replay, which stops at the wreck).
        const driving = this.local && !this.local.finished && !this.local.body.wrecked;
        if (this.proof && driving && this.proof.length < MAX_RECORD_FRAMES) {
            this.proof.push(controls.q);
        }
        for (const car of this.cars) {
            this.savePrev(car);
            car.prevDistance = car.body.distance;
            let c;
            if (car.isLocal && driving && this.mode !== 'demo') c = controls;
            else {
                const persona = car.persona || ph.AUTOPILOT;
                c = ph.aiControls(this.track, car.body, persona, car.finished ? car.maxSpeed * this.track.coolDownAt(car.body.distance) : car.maxSpeed,
                    car.corneringSkill, bodies, this.grip);
                if (car.isLocal) this.lastControls = c;
                car.throttle = c.throttle;   // the demo's engine note follows the car on screen
                car.lastBrake = c.brake;
                car.lastSteer = c.steer;
            }
            ph.step(this.track, car.body, c, stepDt, this.grip, this.cond);
        }
        ph.resolveContacts(this.track, bodies);
        for (const car of this.cars) {
            const b = car.body, p = car.prev;
            const dx = b.x - p.x, dy = b.y - p.y;
            const d = Math.hypot(dx, dy);
            const maxStep = Math.max(7.0, ((Math.abs(p.speed) + Math.abs(b.speed)) * 0.5 + Math.abs(b.slip || 0)) * stepDt * 1.45);
            if (d > maxStep && d < 80) {
                const excess = (d - maxStep) / d;
                car.visOff.x = Math.max(-18, Math.min(18, car.visOff.x - dx * excess));
                car.visOff.y = Math.max(-18, Math.min(18, car.visOff.y - dy * excess));
            }
            const dH = wrapAngle(b.heading - p.heading);
            if (Math.abs(dH) > 0.22 && Math.abs(dH) < 1.5) {
                const excessH = dH - Math.sign(dH) * 0.22;
                car.visOff.h = Math.max(-0.45, Math.min(0.45, car.visOff.h - excessH));
            }
        }
        this.applyHits();
        this.lapBookkeeping(tickStart, stepDt, elapsed);
        this.director?.tick(elapsed);
        this.checkPhotoFinish();
        this.feedback();
        this.record(elapsed);
        this.pushHud(elapsed);
    }

    lapBookkeeping(tickStart, stepDt, elapsed) {
        const L = this.track.lapLength;
        for (const car of this.cars) {
            // A wreck counts no more laps (MIRRORED by PoCabinetLapVerifier and PoCabinetSim).
            if (car.finished || car.body.wrecked) continue;
            if (car.isLocal) this.checkSectors(car.prevDistance, car.body.distance, tickStart, stepDt);
            while (car.body.distance >= (car.lapsDone + 1) * L) {
                const boundary = (car.lapsDone + 1) * L;
                const span = car.body.distance - car.prevDistance;
                const frac = span > 1e-9 ? Math.min(1, Math.max(0, (boundary - car.prevDistance) / span)) : 1;
                const crossedAt = tickStart + frac * stepDt;
                const lapTime = crossedAt - car.lapStart;
                // A lap that broke track limits does not count for anything (MIRRORED by
                // PoCabinetLapVerifier and PoCabinetSim): not the best, not the PB, not the trace.
                const valid = !car.lapInvalid;
                if (car.isLocal && this.rec) {
                    this.rec.laps.push({ lap: car.lapsDone + 1, startT: car.lapStart, endT: crossedAt, time: lapTime, valid });
                    this.adoptDeltaRef();
                }
                car.lapStart = crossedAt;
                car.lastLap = lapTime;
                car.lastLapValid = valid;
                car.lapInvalid = false;
                const raceBest = valid && (car.bestLap <= 0 || lapTime < car.bestLap);
                if (raceBest) car.bestLap = lapTime;
                car.lapsDone++;
                if (car.isLocal && this.mode !== 'demo' && valid) this.onLocalLap(lapTime, raceBest && car.lapsDone > 1);
                if (car.lapsDone >= this.totalLaps) {
                    car.finished = true;
                    car.finishTime = crossedAt;
                    car.finishOrder = ++this.finishOrder;
                    if (this.firstFinishAt < 0) this.firstFinishAt = elapsed;
                    break;
                }
            }
            if (car.body.wide && !car.lapInvalid) {
                car.lapInvalid = true;
                if (car.isLocal && this.mode !== 'demo') {
                    this.cue('wall', 0.15);
                    window.PoHudHint?.show('LAP INVALID — 4 wheels off track', 2600, 'warn');
                }
            }
            // Dynamic corner-approach braking cue for the local human car.
            if (car.isLocal && this.mode !== 'demo' && !car.finished && !car.body.wrecked && this.track?.sample) {
                const nowMs = performance.now();
                if (!this._lastBrakeHintAt || nowMs - this._lastBrakeHintAt > 2800) {
                    const here = this.track.sample(car.body.distance);
                    const ahead = this.track.sample(car.body.distance + 48);
                    if (here && ahead) {
                        const dAng = Math.abs(Math.atan2(Math.sin(ahead.heading - here.heading), Math.cos(ahead.heading - here.heading)));
                        const spd = Math.hypot(car.body.vx || 0, car.body.vy || 0);
                        if (dAng > 0.55 && spd > (ph.MAX_SPEED || 80) * 0.68 && (this.lastControls?.brake || 0) < 0.15) {
                            this._lastBrakeHintAt = nowMs;
                            const dir = Math.sin(ahead.heading - here.heading) > 0 ? 'RIGHT' : 'LEFT';
                            window.PoHudHint?.show(`BRAKE — SHARP ${dir} AHEAD`, 1300, 'warn');
                        }
                    }
                }
            }
        }
        const order = [...this.cars].sort((a, b) => {
            if (a.finished !== b.finished) return a.finished ? -1 : 1;
            if (a.finished) return a.finishOrder - b.finishOrder;
            // A wreck is a DNF: classified behind every car still running, by how far it got.
            if (!!a.body.wrecked !== !!b.body.wrecked) return a.body.wrecked ? 1 : -1;
            return b.body.distance - a.body.distance;
        });
        order.forEach((c, i) => { c.position = i + 1; });
        this.banterEvents(order, elapsed);
        const everyone = this.cars.every(c => c.finished || c.body.wrecked);
        const grace = this.firstFinishAt >= 0 && elapsed - this.firstFinishAt > FINISH_GRACE;
        // The demo's autopilot car wrecking ends nothing: the broadcast follows the race, not it.
        const wreckedOut = this.mode !== 'demo' && this.wreckAt >= 0 && this.clock - this.wreckAt > WRECK_HOLD + 3;
        if (!this.simDone && (everyone || grace || wreckedOut || (this.local?.finished && elapsed - this.local.finishTime > 6))) {
            this.simDone = true;
        }
    }

    /**
     * Every hit the sim reported this tick becomes a dent on that car where it landed, crushed
     * the way it pushed; a hard one throws chunks and paint off it. The local car's own wreck
     * is a moment of its own (onLocalWreck()).
     */
    applyHits() {
        const hits = this.hits;
        if (hits.length) {
            if (!this.byBody) this.byBody = new Map(this.cars.map(c => [c.body, c]));
            for (const h of hits) {
                const car = this.byBody.get(h.body);
                if (!car?.mesh) continue;
                const s = Math.min(1, (h.closing - DENT_FLOOR) / DENT_SPEED);
                if (!car.mesh.addHit(h.fwd, h.side, h.nx, h.ny, s) || s < 0.3) continue;
                const b = car.body, ch = Math.cos(b.heading), sh = Math.sin(b.heading);
                const x = (b.x + ch * h.fwd - sh * h.side) / WS, z = (b.y + sh * h.fwd + ch * h.side) / WS;
                this.fx?.debris(x, z, car.mesh.paintHex, s, car.render.h, car.render);
                if (h.kind !== 'car' && s > 0.25) {
                    const wnx = -(ch * h.nx - sh * h.ny), wnz = -(sh * h.nx + ch * h.ny);
                    this.fx?.paintTransfer(x, car.render.h || 0, z, wnx, wnz, car.mesh.paintHex, s);
                }
                if (car === this.viewCar && h.closing > 18) {
                    audio.impact(Math.min(1, s * 0.9), h.kind || 'wall', null, {
                        style: h.otherStyle ?? 0, graze: h.graze ?? 0, tag: car.isLocal ? 'local' : `car-${car.id}`,
                    });
                }
            }
            hits.length = 0;
        }
        const me = this.local;
        if (me && me.body.wrecked && this.wreckAt < 0) this.onLocalWreck();
    }

    /** The player's car is gone: the engine dies with a bang, and the race ends for them. */
    onLocalWreck() {
        this.wreckAt = this.clock;
        if (this.mode === 'demo') return;
        audio.impact(1, 'wall');
        this.cue('wall', 1);
        this.input.rumble(1);
        this.scene.fx.shake = Math.max(this.scene.fx.shake, 1);
        this.scene.fx.flash = Math.max(this.scene.fx.flash, this.scene.fx.reduced ? 0.1 : 0.35);
    }

    netTick(controls) {
        const n = this.net;
        if (!this.local) {
            // Spectating: no car, no inputs — just keep the recording for the replay.
            if (!n.finished) this.record(this.estServerMs() / 1000 - COUNTDOWN);
            return;
        }
        n.seq++;
        const moving = n.started || this.estServerMs() >= COUNTDOWN * 1000;
        const entry = { seq: n.seq, c: controls, moving };
        n.history.push(entry);
        if (n.history.length > 120) n.history.shift();
        try {
            this.dotnet.invokeMethodAsync('OnNetInputAsync', n.seq,
                round3(controls.throttle), round3(controls.brake), round3(controls.steer));
        } catch { /* disposed */ }
        if (moving && !this.local.finished) {
            this.savePrev(this.local);
            const before = this.local.body.distance;
            // The server drives a wrecked car off the line itself (PoCabinetSim); predict that.
            const body = this.local.body;
            ph.step(this.track, body, body.wrecked ? ph.wreckControls(this.track, body) : controls, TICK, 1);
            const raceT = this.estServerMs() / 1000 - COUNTDOWN;
            this.checkSectors(before, this.local.body.distance, raceT - TICK, TICK);
            this.feedback();
        }
        if (!n.finished) this.record(this.estServerMs() / 1000 - COUNTDOWN);
    }

    /**
     * The local car crossed one or more sector boundaries (every third of the lap) this tick:
     * report each with its crossing instant interpolated inside the tick, like the lap line.
     * Online the distance is the predicted car's, so a split can be off by a snapshot
     * correction — the HUD's splits are guidance; the server's lap times are the record.
     */
    checkSectors(prev, dist, tickStart, stepDt) {
        const s = this.sectors;
        const third = this.track.lapLength / 3;
        while (dist >= s.next * third) {
            const boundary = s.next * third;
            const span = dist - prev;
            const frac = span > 1e-9 ? Math.min(1, Math.max(0, (boundary - prev) / span)) : 1;
            const t = tickStart + frac * stepDt;
            const sector = (s.next - 1) % 3;
            const seconds = t - s.lastT;
            s.lastT = t;
            s.next++;
            // Live green/red PB sector delta callout for the human driver.
            if (this.mode !== 'demo' && seconds > 1 && this.local && !this.local.lapInvalid) {
                const key = `pominigames:pocabinet:pb-s${sector}:${this.track?.id || 'gp'}`;
                let prevPb = 0;
                try { prevPb = parseFloat(localStorage.getItem(key) || '0') || 0; } catch { /* private */ }
                if (prevPb > 0) {
                    const delta = seconds - prevPb;
                    const sign = delta <= 0 ? '' : '+';
                    window.PoHudHint?.show(`S${sector + 1} ${seconds.toFixed(2)}s (${sign}${delta.toFixed(2)}s)`, 2200, delta <= 0 ? 'good' : 'info');
                }
                if (prevPb <= 0 || seconds < prevPb) {
                    try { localStorage.setItem(key, seconds.toFixed(3)); } catch { /* private */ }
                }
            }
            try { this.dotnet.invokeMethodAsync('OnSectorAsync', sector, seconds, t); } catch { /* disposed */ }
        }
    }

    setBanter(lines) {
        this.banter = lines && typeof lines === 'object' ? lines : null;
    }

    /** One radio line from `officialId`; false when there is no line or it is too soon after the last. */
    say(officialId, kind, force = false) {
        const pool = this.banter?.[officialId]?.[kind];
        if (!Array.isArray(pool) || !pool.length) return false;
        const now = performance.now();
        if (!force && now - this.lastLineAt < 6000) return false;
        this.lastLineAt = now;
        this.line = { officialId, kind, text: pool[Math.floor(Math.random() * pool.length)], raceTick: ++this.lineSeq };
        return true;
    }

    /** Race moments that make an official key the radio: being passed, taking the lead, the finish. */
    banterEvents(order, elapsed) {
        if (!this.banter || !this.local || this.mode === 'net') return;
        const me = this.local;
        const leader = order[0];
        if (elapsed > 2) {
            if (me.position < this.prevLocalPos) {
                const passed = order[me.position];   // the car now directly behind
                if (passed && !passed.isLocal) this.say(passed.officialId, 'passed');
            }
            if (this.prevLeader && leader !== this.prevLeader && !leader.isLocal) this.say(leader.officialId, 'lead');
        }
        if (me.finished && !this.saidFinish) {
            this.saidFinish = true;
            // The best-placed official: the field racers have no radio.
            const winner = order.find(c => !c.isLocal && this.banter[c.officialId]) || order[0];
            this.say(winner.officialId, 'finish', true);
        }
        this.prevLocalPos = me.position;
        this.prevLeader = leader;
    }

    feedback() {
        // The demo's slaps are the car on screen's (input.rumble is a no-op there: no pad in hand).
        const car = this.director ? this.viewCar : this.local;
        if (!car) return;
        if (car.body.wallImpact > 6 && performance.now() - this.lastWallAt > 500) {
            this.wallHits++;
            this.lastWallAt = performance.now();
            this.cue('wall', Math.min(1, car.body.wallImpact / 60));
        }
        if (car.body.wallImpact > 6) {
            const s = Math.min(1, car.body.wallImpact / 60);
            this.input.rumble(s);
            audio.impact(s, 'wall');
            this.scene.fx.shake = Math.max(this.scene.fx.shake, 0.35 + s * 0.65);
        }
    }

    // ── Moments ──────────────────────────────────────────────────────────

    /**
     * A lap by the player. A personal best (against the stored record, then against
     * this session's own laps) sets the whole press pen off; a race-best lap that is
     * not a PB gets a smaller volley.
     */
    onLocalLap(lapTime, raceBest) {
        if (!(lapTime > 0)) return;
        const scenery = this.scene.scenery;
        if (this.pbLap < 0 || lapTime < this.pbLap) {
            this.pbLap = lapTime;
            scenery?.flashBurst(1);
            scenery?.exciteCrowd(1);
            audio.cheer(0.8);
            this.scene.fx.flash = Math.max(this.scene.fx.flash, this.scene.fx.reduced ? 0.12 : 0.3);
        } else if (raceBest) {
            scenery?.flashBurst(0.35);
        }
    }

    /**
     * Solo only: on the final lap, when the player is about a second from the line
     * with a rival alongside, slow time until just after they cross it.
     */
    checkPhotoFinish() {
        const p = this.photo, me = this.local;
        // Solo only: the demo's autopilot car is nobody's, so its finish slows nothing.
        if (!me || this.mode !== 'solo' || p.state === 'done') return;
        const L = this.track.lapLength;
        if (p.state === 'idle') {
            if (me.finished || me.lapsDone !== this.totalLaps - 1) return;
            const toGo = this.totalLaps * L - me.body.distance;
            if (toGo <= 0 || toGo > Math.max(45, me.body.speed * 1.05)) return;
            const close = this.cars.some(c => c !== me && Math.abs(c.body.distance - me.body.distance) < 30
                && (c.finished ? c.finishTime > this.clock - COUNTDOWN - 0.25 : c.lapsDone === this.totalLaps - 1));
            if (!close) return;
            p.state = 'slow';
            p.endAt = Infinity;
            p.startedAt = this.clock;
            return;
        }
        if (me.finished && p.endAt === Infinity) {
            p.endAt = this.clock + 0.4;
            this.scene.fx.flash = Math.max(this.scene.fx.flash, this.scene.fx.reduced ? 0.15 : 0.55);
            this.scene.scenery?.flashBurst(1);
            audio.shutter(null, 1);
        }
        if (this.clock >= p.endAt || this.clock - p.startedAt > 3) p.state = 'done';
    }

    // ── Multiplayer ──────────────────────────────────────────────────────

    estServerMs() {
        const n = this.net;
        if (!n || n.offset === null) return 0;
        return performance.now() - n.offset;
    }

    onServerSnapshot(snap) {
        const n = this.net;
        if (!n || !snap) return;
        const now = performance.now();
        // Clock mapping: the smallest (receive − server) gap seen recently is the
        // least-delayed packet — the best estimate of the one-way offset.
        n.offsets.push(now - Number(snap.serverTimeMs || 0));
        if (n.offsets.length > 40) n.offsets.shift();
        n.offset = Math.min(...n.offsets);
        n.started = !!snap.started;
        n.snaps.push({ t: Number(snap.serverTimeMs || 0), cars: snap.cars || [] });
        if (n.snaps.length > 60) n.snaps.shift();

        for (const s of snap.cars || []) {
            const car = this.cars.find(c => c.id === s.id);
            if (!car) continue;
            car.position = s.position;
            car.finished = !!s.finished;
            // A remote car is never simulated here: its body only carries what the server says
            // the hits did, for the smoke, the scorch and the HUD.
            if (!car.isLocal) {
                car.body.damage = Number(s.damage) || 0;
                car.body.engine = Number(s.engine) || 0;
                car.body.wrecked = !!s.wrecked;
            }
            car.lapsDone = Math.max(0, (s.lap || 1) - 1);
        }
        if (snap.finished) n.finished = true;
        if (this.local) this.reconcile(snap);
    }

    reconcile(snap) {
        const n = this.net;
        const s = (snap.cars || []).find(c => c.id === n.localId);
        if (!s) return;
        const ack = Number(s.ackSeq) || 0;
        while (n.history.length && n.history[0].seq <= ack) n.history.shift();

        const server = ph.createBody();
        server.segHint = this.local.body.segHint;
        this.setBodyFromState(server, s);
        // Race distance at the SERVER's position: the predicted car's distance minus how far
        // along it is ahead of the server's. Copying the predicted distance straight across
        // double-counted that gap on every snapshot, and online telemetry "laps" came out
        // four seconds long.
        let ahead = this.local.body.along - server.along;
        const half = this.track.length / 2;
        if (ahead > half) ahead -= this.track.length;
        else if (ahead < -half) ahead += this.track.length;
        server.distance = this.local.body.distance - ahead;
        if (snap.started && !s.finished) {
            for (const h of n.history) {
                if (h.moving) ph.step(this.track, server, server.wrecked ? ph.wreckControls(this.track, server) : h.c, TICK, 1);
            }
        }

        const cur = this.local.body;
        const dx = cur.x - server.x, dy = cur.y - server.y;
        if (Math.hypot(dx, dy) > SNAP_DISTANCE) {
            n.renderOffset.x = 0; n.renderOffset.y = 0; n.renderOffset.h = 0;
        } else {
            n.renderOffset.x += dx;
            n.renderOffset.y += dy;
            n.renderOffset.h += wrapAngle(cur.heading - server.heading);
        }
        ph.copyBody(server, cur);
        this.savePrev(this.local);
    }

    /** Remote pose at render time: 100 ms behind the server, interpolated. */
    remotePose(car, renderMs) {
        const snaps = this.net.snaps;
        if (!snaps.length) return null;
        // AI cars ride every third snapshot (10 Hz) and the humans every one, so each car is
        // interpolated between the two snapshots that carry IT, a further 100 ms behind for the AI.
        if (!car.isPlayer) renderMs -= INTERP_DELAY_MS;
        let ia = -1;
        for (let i = snaps.length - 1; i >= 0; i--) {
            if (snaps[i].t <= renderMs && snaps[i].cars.some(c => c.id === car.id)) { ia = i; break; }
        }
        if (ia < 0) ia = snaps.findIndex(s => s.cars.some(c => c.id === car.id));
        if (ia < 0) return null;
        const a = snaps[ia];
        let b = null, sb = null;
        for (let i = ia + 1; i < snaps.length; i++) {
            sb = snaps[i].cars.find(c => c.id === car.id) || null;
            if (sb) { b = snaps[i]; break; }
        }
        const sa = a.cars.find(c => c.id === car.id);
        // Where along the loop (for the road height): the server's lap fraction, not a projection.
        const L = this.track.length;
        const alongA = (Number(sa.lapProgress) || 0) * L;
        if (!sb) {
            // Past the newest snapshot: extrapolate briefly along the heading.
            const ahead = Math.min(0.1, Math.max(0, (renderMs - a.t) / 1000));
            const v = (Number(sa.speedKmh) || 0) / ph.KMH_PER_UNIT;
            return { x: sa.x + Math.cos(sa.heading) * v * ahead, y: sa.y + Math.sin(sa.heading) * v * ahead, heading: sa.heading, speed: v, along: alongA + v * ahead };
        }
        const f = b.t > a.t ? Math.min(1, Math.max(0, (renderMs - a.t) / (b.t - a.t))) : 1;
        return {
            along: alongA + wrapHalf((Number(sb.lapProgress) || 0) * L - alongA, L) * f,
            x: sa.x + (sb.x - sa.x) * f,
            y: sa.y + (sb.y - sa.y) * f,
            heading: sa.heading + wrapAngle(sb.heading - sa.heading) * f,
            speed: ((Number(sa.speedKmh) || 0) + ((Number(sb.speedKmh) || 0) - (Number(sa.speedKmh) || 0)) * f) / ph.KMH_PER_UNIT,
        };
    }

    // ── Rendering ────────────────────────────────────────────────────────

    render(dt, now) {
        const alpha = Math.min(1, this.acc / TICK);
        const isNet = this.mode === 'net';
        const renderMs = isNet ? this.estServerMs() - INTERP_DELAY_MS : 0;
        if (isNet) {
            const k = Math.exp(-dt / 0.1);
            const o = this.net.renderOffset;
            o.x *= k; o.y *= k; o.h *= k;
        }
        const visDecay = dt > 0 ? Math.exp(-dt * 18) : 1;
        paintScene(this.scene, this.track);

        for (const car of this.cars) {
            let pose;
            let susp = car.body.susp || 0;
            if (isNet && !car.isLocal) {
                pose = this.remotePose(car, renderMs);
                if (!pose) continue;
            } else {
                const b = car.body;
                const speed = car.prev.speed + (b.speed - car.prev.speed) * alpha;
                const z = car.prev.z + ((b.z || 0) - car.prev.z) * alpha;
                susp = car.prev.susp + ((b.susp || 0) - car.prev.susp) * alpha;
                pose = {
                    x: car.prev.x + (b.x - car.prev.x) * alpha,
                    y: car.prev.y + (b.y - car.prev.y) * alpha,
                    heading: car.prev.heading + wrapAngle(b.heading - car.prev.heading) * alpha,
                    speed,
                    z,
                    along: car.prev.along + wrapHalf(b.along - car.prev.along, this.track.length) * alpha,
                };
                if (isNet && car.isLocal) {
                    pose.x += this.net.renderOffset.x;
                    pose.y += this.net.renderOffset.y;
                    pose.heading += this.net.renderOffset.h;
                } else {
                    if (car.visOff.x !== 0 || car.visOff.y !== 0) {
                        car.visOff.x *= visDecay;
                        car.visOff.y *= visDecay;
                        if (Math.abs(car.visOff.x) < 0.02) car.visOff.x = 0;
                        if (Math.abs(car.visOff.y) < 0.02) car.visOff.y = 0;
                        pose.x += car.visOff.x;
                        pose.y += car.visOff.y;
                    }
                    if (car.visOff.h !== 0) {
                        car.visOff.h *= visDecay;
                        if (Math.abs(car.visOff.h) < 0.002) car.visOff.h = 0;
                        pose.heading += car.visOff.h;
                    }
                }
            }
            car.render.x = pose.x;
            car.render.y = pose.y;
            car.render.heading = pose.heading;
            car.render.speed = pose.speed;
            car.render.along = pose.along;
            this.place(car.render);
            if (!isNet || car.isLocal) {
                const groundZ = this.track.z ? this.track.heightAt(pose.along) : 0;
                const air = Math.max(0, pose.z - groundZ - 0.35);
                if (air > 0) car.render.h += air / WS;
            }
            car.mesh?.update({
                x: pose.x, y: pose.y, heading: pose.heading, speedKmh: pose.speed * ph.KMH_PER_UNIT,
                h: car.render.h, pitch: car.render.pitch, roll: car.render.roll, susp,
                dt: this.paused ? 0 : dt,
                surface: car.body.surface || 0,
                steer: car.isLocal ? this.lastControls.steer : (car.lastSteer || 0),
                brake: car.isLocal ? this.lastControls.brake : (car.lastBrake || 0),
            });
            car.mesh?.setCondition(!!car.body.wrecked);
            car.mesh?.weather(this.paused ? 0 : dt, car.body.surface);   // dirt and rain on the paint
        }
        // Camera: the director's shot in the demo, else the local car, or the race leader
        // when spectating.
        let mode = this.cameraMode;
        let focus;
        const shot = this.director?.view(now);
        if (shot) {
            focus = shot.car;
            mode = shot.mode;
        } else {
            focus = this.local || [...this.cars].sort((a, b) => a.position - b.position)[0];
            if (!this.local) mode = 'chase';
        }
        this.viewCar = focus || null;
        this.cull();
        updateDebris(this.paused ? 0 : dt * this.timeScale, this);
        if (focus) {
            const steer = focus.isLocal ? this.lastControls.steer : 0;
            const brake = focus.isLocal ? this.lastControls.brake : 0;
            const vb = this._viewBag || (this._viewBag = {});
            const fr = focus.render;
            vb.x = fr.x; vb.y = fr.y; vb.heading = fr.heading; vb.speed = fr.speed;
            vb.along = fr.along; vb.h = fr.h; vb.pitch = fr.pitch; vb.roll = fr.roll;
            vb.mode = mode; vb.dt = dt; vb.steer = steer; vb.brake = brake;
            vb.susp = focus.prev.susp + ((focus.body.susp || 0) - focus.prev.susp) * alpha;
            vb.carId = focus.id;
            this.scene.setView(vb);
            if (focus.mesh) focus.mesh.group.visible = mode !== 'bumper';
            if (this.scene.fx) {
                this.scene.fx.brakeDive = brake;
                this.scene.fx.tvDof = mode === 'tv' ? 0.7 : 0;
            }
        }
        this.drawMirror(mode, focus);
        this.director?.draw(now);
        // The rubber going down on the racing line (and the line drying first in the rain).
        if (now - (this.rubberDrawnAt || 0) > 500) {
            this.rubberDrawnAt = now;
            this.scene.setRubber?.(this.cond.rubber, this.scene.raining);
        }
        this.effects(dt, mode, focus);

        if (this.minimap && now - this.minimapAt > 66) {
            this.minimapAt = now;
            try {
                const items = this._minimapItems || (this._minimapItems = []);
                items.length = this.cars.length;
                for (let i = 0; i < this.cars.length; i++) {
                    const c = this.cars[i];
                    let m = items[i];
                    if (!m) m = items[i] = {};
                    m.x = c.render.x; m.y = c.render.y; m.color = c.color; m.officialId = c.officialId;
                    m.isPlayer = c.isLocal; m.finished = c.finished;
                    m.wrecked = !!c.body?.wrecked; m.position = c.position || 0;
                }
                this.minimap.update(items);
            } catch { /* decorative */ }
        }
    }

    /** Virtual rear-view mirror (hood & bumper cams): draws approaching rivals behind focus. */
    drawMirror(mode, focus) {
        const el = this._mirrorEl ?? (this._mirrorEl = document.getElementById('pocabinetMirror'));
        if (!el) return;
        const active = !!(focus && (mode === 'cockpit' || mode === 'hood' || mode === 'bumper'));
        if (el.dataset.active !== (active ? 'true' : 'false')) el.dataset.active = active ? 'true' : 'false';
        if (!active) return;
        const ctx = this._mirrorCtx ?? (this._mirrorCtx = el.getContext('2d'));
        if (!ctx) return;
        const w = el.width, h = el.height;
        ctx.clearRect(0, 0, w, h);
        // Road horizon + lane guides
        ctx.fillStyle = 'rgba(12, 16, 28, 0.82)';
        ctx.fillRect(0, 0, w, h);
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(0, h * 0.34); ctx.lineTo(w, h * 0.34);
        ctx.moveTo(w * 0.5, h * 0.34); ctx.lineTo(w * 0.5, h);
        ctx.stroke();

        const hx = Math.cos(focus.render.heading), hy = Math.sin(focus.render.heading);
        let danger = false;
        for (const car of this.cars) {
            if (car === focus || car.body.wrecked) continue;
            const dx = car.render.x - focus.render.x, dy = car.render.y - focus.render.y;
            const fwd = dx * hx + dy * hy;
            if (fwd > 12 || fwd < -220) continue;
            const side = dy * hx - dx * hy;
            if (Math.abs(side) > 85) continue;
            const dist = Math.max(10, -fwd);
            const t = Math.min(1, 1 - dist / 220);
            // Mirror flips left/right naturally: car on your left appears on left of mirror.
            const mx = w * 0.5 + (side / 75) * (w * 0.44);
            const my = h * 0.34 + t * (h * 0.56);
            const rw = 8 + t * 18, rh = 4 + t * 9;
            if (dist < 42 && Math.abs(side) < 28) danger = true;
            ctx.fillStyle = car.color || '#60a5fa';
            ctx.fillRect(mx - rw * 0.5, my - rh * 0.5, rw, rh);
            // Headlight pips
            ctx.fillStyle = 'rgba(255, 248, 220, 0.9)';
            ctx.fillRect(mx - rw * 0.36, my - rh * 0.15, 2.2, 2.2);
            ctx.fillRect(mx + rw * 0.36 - 2.2, my - rh * 0.15, 2.2, 2.2);
        }
        el.dataset.danger = danger ? 'true' : 'false';
    }

    /**
     * A hundred cars at fourteen draw calls each, all casting shadows, is more than the
     * frame has: only the rivals nearest the camera's car are drawn in full, the rest go
     * into the instanced crowd. A rival that has parked in a point-to-point run-out is not
     * drawn at all (the physics stops colliding it there, so they stack). A field small
     * enough to draw whole (online) has no crowd and is left alone.
     */
    cull() {
        const crowd = this.crowd;
        const focus = this.viewCar || this.local || this.cars[0];
        if (!crowd || !focus) return;
        const live = this.mode !== 'net' && !this.replay;
        const order = this.byRange;
        order.length = 0;
        for (const car of this.cars) {
            if (!car.mesh || car === focus) continue;
            if (live && this.track.parked(car.body.distance) && Math.abs(car.body.speed) < 1) {
                car.mesh.group.visible = false;
                continue;
            }
            const dx = car.render.x - focus.render.x, dy = car.render.y - focus.render.y;
            car.range = (dx * dx + dy * dy) * (car.mesh.group.visible ? 0.85 : 1);
            order.push(car);
        }
        order.sort((a, b) => a.range - b.range);
        crowd.begin();
        order.forEach((car, i) => {
            const full = i < FULL_CARS;
            car.mesh.group.visible = full;
            if (!full) crowd.add(car.mesh);
        });
        crowd.end();
    }

    // ── Feel layer: particles, post inputs, audio, gantry ────────────────

    effects(dt, mode, focus) {
        const fx = this.scene.fx;
        const isNet = this.mode === 'net';

        // Slow motion eases in and out on real time.
        const target = this.photo.state === 'slow' ? SLOW_MO_SCALE : 1;
        if (dt > 0) this.timeScale += (target - this.timeScale) * (1 - Math.exp(-dt * 6));
        if (Math.abs(this.timeScale - target) < 0.005) this.timeScale = target;
        const slow = (1 - this.timeScale) / (1 - SLOW_MO_SCALE);
        fx.slow = slow;
        audio.setSlowMo(slow);

        const serverS = isNet ? this.estServerMs() / 1000 : this.clock;
        const preStart = isNet ? !this.net.started && serverS < COUNTDOWN : this.clock < COUNTDOWN;
        const racing = isNet ? (this.net.started && !this.net.finished) : (this.clock > COUNTDOWN && !this.simDone);
        this.updateLights(serverS);

        const speed01 = focus ? Math.min(1, Math.abs(focus.render.speed) / ph.MAX_SPEED) : 0;
        // Speed blur belongs to a camera that moves with the car, not a trackside one.
        fx.speed = racing && mode !== 'tv' ? speed01 : 0;
        fx.focus = focus ? { x: focus.render.x / WS, y: focus.render.h, z: focus.render.y / WS, speed01 } : null;
        // The cars drawn in full, for the post pass's motion blur and exhaust haze.
        const movers = fx.movers || (fx.movers = []);
        movers.length = 0;
        for (const car of this.cars) if (car.mesh?.group.visible) movers.push(car.mesh.group);
        if (this.crowd?.meshes) {
            for (const m of this.crowd.meshes) if (m.count > 0) movers.push(m);
        }
        if (focus && racing) {
            let dh = focus.render.heading - (this.lastFocusHeading ?? focus.render.heading);
            dh = Math.atan2(Math.sin(dh), Math.cos(dh));
            const yawRate = dt > 0.0005 ? dh / dt : 0;
            this.lastFocusHeading = focus.render.heading;
            const rawLat = Math.max(-1.5, Math.min(1.5, (yawRate * Math.abs(focus.render.speed)) / 180));
            fx.latG += (rawLat - (fx.latG || 0)) * (1 - Math.exp(-Math.max(0, dt) * 10));
            fx.susp = focus.body.susp || 0;
        } else {
            fx.latG = (fx.latG || 0) * Math.exp(-Math.max(0, dt) * 8);
            fx.susp = 0;
            this.lastFocusHeading = focus?.render.heading ?? 0;
        }
        // The tow (fx.draft, read by acoustics.js below): the haze and the gauge's arc.
        try { this.slip?.update(dt, focus, this.cars, this.gauge); } catch { /* decoration */ }

        const fxCarList = this.fxCars();
        const events = this.fx?.update(this.paused ? 0 : dt * this.timeScale, fxCarList, { skids: true });
        fx.lights = this.fx ? this.fx.collectLights(fxCarList, this.fxLights || (this.fxLights = []), this.scene.camera?.position, 12) : null;

        // Whose engine, tyres and kerbs are heard up close: the player's, or in the demo the car on
        // screen's (the director's shot; every other car is a spatial rival voice).
        const ear = this.director ? focus : this.local;
        if (ear) {
            const b = ear.body;
            const kmh = Math.abs(ear.render.speed) * ph.KMH_PER_UNIT;
            const throttle = this.mode === 'demo' ? (preStart ? 0 : ear.throttle ?? 0) : this.lastControls.throttle;
            // A wrecked engine is dead: the note stops with the bang.
            const dead = !!b.wrecked;
            audio.setPlayerStyle(ear.mesh?.style ?? 0);
            audio.updateEngine(racing && !dead ? kmh : 0, dead ? 0 : throttle, dead ? 'off' : racing ? 'race' : preStart ? 'grid' : 'off');
            const es = audio.engineState();
            const slipMag = Math.abs(b.slip || 0);
            const slipRatio = b.sliding
                ? Math.min(1, 0.35 + slipMag / 30)
                : (slipMag > 4 ? Math.min(0.65, slipMag / 24) : 0);
            audio.setSqueal(racing && b.sliding ? 1 : 0, kmh, racing ? slipRatio : 0);

            const kerb = racing && Math.abs(b.speed) > 15 && b.segHint >= 0 ? ph.surfaceAt(this.track, b.segHint, b.lateral) : -1;
            const kerbOn = kerb === ph.SURF_KERB || kerb === ph.SURF_SAUSAGE;
            audio.setKerb(kerbOn, kmh, kerb === ph.SURF_SAUSAGE);
            fx.rumble = kerbOn ? 0.3 + 0.7 * Math.min(1, Math.abs(b.speed) / ph.MAX_SPEED) : 0;
            if (kerbOn && this.mode !== 'demo') this.input.rumble(0.2 + 0.3 * fx.rumble);

            const gap = ph.wallLateral(this.track) - Math.abs(b.lateral);
            const near = racing ? Math.max(0, 1 - gap / 45) * Math.min(1, Math.abs(b.speed) / 60) : 0;
            const segW = b.segHint >= 0 ? ph.wallAt(this.track, b.segHint, -1) + ph.wallAt(this.track, b.segHint, 1) : 200;
            const canyon = racing ? Math.max(0, Math.min(1, (140 - segW) / 70)) * Math.min(1, Math.abs(b.speed) / 60) : 0;
            audio.setWallProximity(near, b.lateral > 0 ? 1 : -1, canyon);
            audio.setScrape(racing ? (events?.scraping.get(ear.id) || 0) : 0);

            if (racing && !dead && this.scene.camera) {
                const fwd = this.camForward || (this.camForward = new Vector3());
                this.scene.camera.getWorldDirection(fwd);
                const ch = Math.cos(ear.render.heading), sh = Math.sin(ear.render.heading);
                const rearDot = fwd.x * ch + fwd.z * sh;
                const gradeNow = b.segHint >= 0 ? this.track.grade(b.segHint) : 0;
                const crest = Math.max(0, ((this.lastEarGrade ?? gradeNow) - gradeNow) * 18) * Math.min(1, Math.abs(b.speed) / 100);
                this.lastEarGrade = gradeNow;
                audio.setEnginePerspective(rearDot, crest);
            }
        } else {
            fx.rumble = 0;
        }

        for (const c of events?.contacts || []) {
            const firstCar = this.cars.find(x => x.id === c.ids[0]);
            const secondCar = this.cars.find(x => x.id === c.ids[1]);
            const style = secondCar?.mesh?.style ?? firstCar?.mesh?.style ?? 0;
            if (ear && c.ids.includes(ear.id)) {
                audio.impact(c.strength, 'car', null, { style, tag: 'local' });
                // P06: Record car-to-car bumps with named rivals into the episodic memory ring.
                if (this.local && c.ids.includes(this.local.id)) {
                    const other = firstCar === this.local ? secondCar : firstCar;
                    if (other?.officialId && other.officialId !== 'field') {
                        const bin = Math.floor(((this.local.body?.along || 0) / Math.max(1, this.track.length)) * 16) & 15;
                        this.rivalMemory?.record(other.officialId, 'bump', bin, 0);
                    }
                }
                // Once per shunt, not per frame of a grinding side-by-side: the hitstop would chain.
                if (performance.now() - (this.lastContactCueAt || 0) > 450) {
                    this.lastContactCueAt = performance.now();
                    this.cue('contact', c.strength);
                }
                if (this.mode !== 'demo') this.input.rumble(c.strength);
                fx.shake = Math.max(fx.shake, 0.3 + 0.5 * c.strength);
            } else {
                audio.impact(c.strength * 0.8, 'car', { x: c.x, y: 0.5, z: c.z }, { style, tag: `net-${c.ids[0]}-${c.ids[1]}` });
            }
            for (const id of c.ids) this.damage(id, c.x, c.z, c.strength * 0.8);
        }
        for (const w of events?.walls || []) this.damage(w.id, w.x, w.z, w.strength);

        // Exhaust pops → flames (the 'player' voice is the car heard up close).
        for (const pop of audio.takePops()) {
            const id = pop.id === 'player' ? ear?.id : pop.id;
            if (id !== undefined && id !== null) this.fx?.backfire(id, pop.strength);
        }

        this.crowdAndMoments(focus, racing, preStart, speed01);
        try { this.acoustics?.update(ear, racing, preStart); } catch { /* sound is never fatal */ }
        this.updateGauge(racing || preStart);
        this.updateDelta(racing);
        this.updateDamageHud(focus);
        this.updateAdvisors(racing);
        // #2: Sample win-probability history for the Results sparkline.
        if (racing && this.local) {
            const nowSec = performance.now() * 0.001;
            if (nowSec >= this.winSampleAt) {
                this.winSampleAt = nowSec + 1.0;
                const total = Math.max(2, this.cars.length);
                const est = 1 - ((this.local.position || total) - 1) / (total - 1);
                this.winProbHistory.push(Math.max(0, Math.min(1, est)));
                if (this.winProbHistory.length > 120) this.winProbHistory.shift();
            }
        }
        // #4: Update 1P holographic Personal-Best ghost coupe along the stored PB trace.
        if (this.ghostCar && this.deltaRef && this.local) {
            const lapElapsed = (this.recT || 0) - (this.local.lapStart || 0);
            if (racing && lapElapsed >= 0 && lapElapsed <= this.deltaRef.time) {
                const bins = this.deltaRef.t;
                let lo = 0, hi = bins.length - 1;
                while (lo < hi) { const mid = (lo + hi) >> 1; if (bins[mid] < lapElapsed) lo = mid + 1; else hi = mid; }
                const frac = lo / bins.length;
                const along = frac * this.track.lapLength;
                const p = this.track.pointAt(along);
                const seg = this.track.indexAt(along);
                const lat = this.deltaRef.lat ? (this.deltaRef.lat[lo] || 0) : (this.track.line[seg] || 0);
                const gx = p.x - p.ty * lat, gy = p.y + p.tx * lat;
                const gz = this.track.heightAt(along);
                this.ghostCar.group.position.set(gx / WS, gz / WS, gy / WS);
                this.ghostCar.group.rotation.y = -Math.atan2(p.ty, p.tx);
                this.ghostCar.group.visible = true;
            } else {
                this.ghostCar.group.visible = false;
            }
        }
        // #6: Subtle sun-dimming under concrete viaduct decks (matches acoustics.covered).
        if (this.scene?.sun && ear?.body && this.acoustics?.covered) {
            const seg = ear.body.segHint;
            const cov = seg >= 0 ? (this.acoustics.covered[seg] || 0) : 0;
            this.scene.sun.intensity = this._sunBase * (1 - 0.36 * cov);
        }
        if (dt > 0 && !this.paused) this.dragSparks(dt);
        if (this.reflections) {
            const reflOn = !!this.scene.raining && (this.scene.quality === 'low' || !this.scene.post || !this.scene.post.stack?.features?.ssr);
            if (reflOn) {
                const meshes = this._carMeshes || (this._carMeshes = []);
                meshes.length = 0;
                for (let i = 0; i < this.cars.length; i++) meshes.push(this.cars[i].mesh);
                this.reflections.update(performance.now() / 1000, meshes);
            } else if (this.reflections.mesh?.visible) {
                this.reflections.mesh.visible = false;
            }
        }
        this.updateAudioScene(dt, racing || preStart);
    }

    /**
     * Online only: a hit the fx layer saw on car `id` at world (x, z) dents it and throws
     * debris off a real one. Where the race is simulated here the sim's own hits do that
     * (applyHits()), with the direction they pushed and without counting a scrape twice.
     */
    damage(id, x, z, strength) {
        if (this.mode !== 'net') return;
        const car = this.cars.find(c => c.id === id);
        if (!car || !(strength > 0.12)) return;
        if (car.mesh?.addDamage(x, z, strength) && strength > 0.3) this.fx?.debris(x, z, car.mesh.paintHex, strength, car.render.h, car.render);
    }

    /** Grandstand, overtakes and the finish. */
    crowdAndMoments(focus, racing, preStart, speed01) {
        const scenery = this.scene.scenery;
        const stand = scenery?.crowd;
        const now = performance.now();
        const m = this.moments;
        const me = this.local;

        if (stand) {
            if (racing && focus) {
                const d = Math.hypot(focus.render.x / WS - stand.center.x, focus.render.y / WS - stand.center.z);
                if (d < STAND_PASS && speed01 > 0.35 && now - m.standAt > 8000) {
                    m.standAt = now;
                    scenery.exciteCrowd(0.6 + speed01 * 0.4);
                    audio.cheer(0.45 + speed01 * 0.35, { x: stand.center.x, y: 2, z: stand.center.z });
                }
            }
            audio.setCrowd(racing || preStart ? 0.2 + stand.level * 0.8 : 0, stand.center);
        }

        if (me && racing) {
            if (!m.raceStart) m.raceStart = now;
            // Places gained, once the start has shaken out; rate-limited so a side-by-side
            // tussle flipping positions every tick does not become a cheer machine.
            if (me.position < m.lastPos && now - m.raceStart > 2500 && now - m.overtakeAt > 3000) {
                m.overtakeAt = now;
                audio.cheer(0.5);
                this.cue('overtake');
                scenery?.exciteCrowd(0.8);
                scenery?.flashBurst(0.25);
            }
            m.lastPos = me.position;
        }
        if (me && me.finished && !m.finished) {
            m.finished = true;
            scenery?.exciteCrowd(1);
            // The podium (online: 16 cars at most), or the top six of the 64-car solo field
            // (PoCabinetCatalog.SoloFrontRunners).
            const front = me.position <= (this.cars.length > 16 ? 6 : 3);
            audio.cheer(front ? 1 : 0.5);
            this.cue('finish', front ? 1 : 0.5);
            if (front && !this.scene.fx.reduced) this.fx?.confetti(me.render.x / WS, me.render.y / WS, 160, me.render.h);
        }
    }

    /**
     * The platform feel for a race moment (gameCues.js 'pocabinet': impact, hitstop and
     * haptics; the sound is audio.js's own). Player races only: the demo is an attract
     * loop, and online the hitstop would bend a clock the server owns.
     */
    cue(name, scale = 1) {
        if (this.mode !== 'solo' || this.replay) return;
        try { window.PoCue?.fire('pocabinet', name, { scale, fx: false }); } catch { /* feel is never fatal */ }
    }

    /** impactBus's hitstop as a multiplier on the solo sim clock (1 when nothing is frozen). */
    hitstopScale() {
        return this.mode === 'solo' ? (window.PoImpact?.getTimeScale?.() ?? 1) : 1;
    }

    /** Sparks off every bumper that is hanging off a car in view and dragging on the road. */
    dragSparks(dt) {
        const out = this.dragPoints;
        for (const car of this.cars) {
            const v = car.render.speed;
            if (!car.mesh?.group.visible || Math.abs(v) < 12) continue;
            out.length = 0;
            car.mesh.dragging(out);
            const back = Math.cos(car.render.heading) * v * -0.03, side = Math.sin(car.render.heading) * v * -0.03;
            for (const p of out) {
                for (let i = 0; i < 3; i++) {
                    if (Math.random() > dt * 25) continue;
                    this.fx?.spark(p.x, p.y, p.z, back + (Math.random() - 0.5) * 2, 0.8 + Math.random() * 2, side + (Math.random() - 0.5) * 2);
                }
            }
        }
    }

    /**
     * The damage panel (#pocabinetDamage, the page's markup), written straight to the DOM like
     * the gauge: a car outline lit by zone (how bent the body is there, from the dents), and
     * the engine and structure the sim says are left. data-state: ok | hurt | critical | wrecked.
     */
    updateDamageHud(focus) {
        const now = performance.now();
        if (now - (this.damageHudAt || 0) < 100) return;
        this.damageHudAt = now;
        if (!this.damageHud?.isConnected) this.damageHud = document.getElementById('pocabinetDamage');
        const el = this.damageHud, car = this.local || focus;
        if (!el || !car) return;
        const z = car.mesh?.zones || { front: 0, rear: 0, left: 0, right: 0 };
        const b = car.body;
        const worst = Math.max(b.damage || 0, b.engine || 0);
        const state = b.wrecked ? 'wrecked' : worst > 0.65 ? 'critical' : worst > 0.15 ? 'hurt' : 'ok';
        const set = (k, v) => el.style.setProperty(k, Math.min(1, Math.max(0, v)).toFixed(2));
        set('--dmg-front', z.front * 0.8);
        set('--dmg-rear', z.rear * 0.8);
        set('--dmg-left', z.left * 0.8);
        set('--dmg-right', z.right * 0.8);
        set('--dmg-engine', b.engine || 0);
        set('--dmg-body', b.damage || 0);
        if (el.dataset.state !== state) el.dataset.state = state;
    }

    /**
     * The lap just finished becomes the lap to beat when it is the quickest so far (and
     * counted: a lap deleted for track limits is no reference).
     */
    adoptDeltaRef() {
        const lap = this.rec?.laps[this.rec.laps.length - 1];
        if (!lap || lap.valid === false || this.mode === 'demo') return;
        if (this.deltaRef && this.deltaRef.time <= lap.time) return;
        const trace = lapTraces({ ...this.rec, laps: [lap] })[0];
        if (trace) this.deltaRef = trace;
    }

    /**
     * Seconds the local car is up (negative) or down on the lap to beat, at this point of the
     * lap; null when there is nothing to compare. The first lap of a circuit race is a standing
     * start from the grid against a flying lap, so it shows nothing; a point-to-point run
     * compares from the start, run against run.
     */
    liveDelta() {
        const car = this.local, ref = this.deltaRef, rec = this.rec;
        if (!car || !ref || !rec || car.finished || car.body.wrecked || this.replay) return null;
        // Laps and their start times as the recording has them (online they come from the
        // local car's own distance), so the delta is cut the way the reference trace was.
        const done = rec.laps.length;
        if (done === 0 && this.totalLaps > 1) return null;
        const L = this.track.lapLength;
        const frac = (car.body.distance - done * L) / L;
        if (!(frac >= 0 && frac < 1)) return null;
        const lapT = this.recT - (done ? rec.laps[done - 1].endT : 0);
        return lapT - traceTimeAt(ref, frac);
    }

    /**
     * The HUD's live delta (#pocabinetDelta in the lap strip), written straight to the DOM like
     * the gauge, ten times a second: "−0.42" (green, up on the lap to beat) or "+0.42" (red).
     */
    updateDelta(racing) {
        const now = performance.now();
        if (now - (this.deltaAt || 0) < 100) return;
        this.deltaAt = now;
        if (!this.deltaEl?.isConnected) {
            this.deltaEl = document.getElementById('pocabinetDelta');
            this.deltaValue = this.deltaEl?.querySelector('[data-delta="value"]') || null;
        }
        const el = this.deltaEl;
        if (!el || !this.deltaValue) return;
        const d = racing ? this.liveDelta() : null;
        const state = d === null ? 'none' : d <= 0 ? 'gain' : 'loss';
        const text = d === null ? '—' : `${d <= 0 ? '−' : '+'}${Math.abs(d).toFixed(2)}`;
        if (el.dataset.state !== state) el.dataset.state = state;
        if (this.deltaValue.textContent !== text) this.deltaValue.textContent = text;
    }

    /** The glass gauge: speed, gear and RPM written straight into the page's markup. */
    updateGauge(live) {
        // Blazor renders the gauge with the racing phase, which can land after startRace,
        // and drops it for the results — so look it up whenever the cached one is gone.
        if (!this.gauge?.isConnected) {
            this.gauge = document.getElementById('pocabinetGauge');
            this.gaugeSpeed = this.gauge?.querySelector('[data-gauge="speed"]') || null;
            this.gaugeGear = this.gauge?.querySelector('[data-gauge="gear"]') || null;
        }
        const g = this.gauge;
        if (!g) return;
        const car = this.local;
        const es = audio.engineState();
        const kmh = live && car ? Math.abs(car.render.speed) * ph.KMH_PER_UNIT : 0;
        const r01 = Math.max(0, Math.min(1, (es.rpm - es.idle) / (es.redline - es.idle)));
        g.style.setProperty('--rpm', r01.toFixed(3));
        g.dataset.redline = r01 > 0.9 ? 'on' : 'off';
        g.dataset.highspeed = kmh > 200 ? '1' : '0';
        const shiftStage = r01 >= 0.94 ? 5 : r01 >= 0.87 ? 4 : r01 >= 0.78 ? 3 : r01 >= 0.68 ? 2 : r01 >= 0.56 ? 1 : 0;
        g.dataset.shift = String(shiftStage);
        const fx = this.scene?.fx;
        g.style.setProperty('--g-lat', Math.max(-1, Math.min(1, (fx?.latG || 0) * 0.85)).toFixed(3));
        const ctrl = this.lastControls;
        const thr = live ? Math.max(0, Math.min(1, this.mode === 'demo' ? (car?.throttle ?? 0) : ctrl.throttle)) : 0;
        const brk = live ? Math.max(0, Math.min(1, this.mode === 'demo' ? (car?.mesh?.braking ? 1 : 0) : ctrl.brake)) : 0;
        const slip = live && car ? Math.max(0, Math.min(1, (car.body.sliding ? 0.5 : 0) + Math.abs(car.body.slip || 0) / 30)) : 0;
        g.style.setProperty('--throttle', thr.toFixed(2));
        g.style.setProperty('--brake', brk.toFixed(2));
        g.style.setProperty('--slip', slip.toFixed(2));
        const speed = String(Math.round(kmh));
        if (this.gaugeSpeed && this.gaugeSpeed.textContent !== speed) this.gaugeSpeed.textContent = speed;
        const gear = kmh < 1 && !live ? 'N' : String(es.gear);
        if (this.gaugeGear && this.gaugeGear.textContent !== gear) this.gaugeGear.textContent = gear;
    }

    /** P05 & P06: 10 Hz predictive braking/lane mirror cues and episodic rival chip (GPU-composited only). */
    updateAdvisors(racing) {
        const now = performance.now();
        if (now - this.advisorAt < 100) return;
        this.advisorAt = now;
        const me = this.local;
        const cueEl = this._cueEl?.isConnected ? this._cueEl : (this._cueEl = document.getElementById('pocabinetMirrorCues'));
        if (cueEl && me && racing) {
            const cue = computeBrakeAndLaneCue(this.track, me.body, this.cars, this.grip);
            cueEl.dataset.left = cue.threatLeft > 0.35 ? '1' : '0';
            cueEl.dataset.right = cue.threatRight > 0.35 ? '1' : '0';
            cueEl.dataset.brake = cue.brakeUrgency > 0.4 ? '1' : '0';
        } else if (cueEl) {
            cueEl.dataset.left = '0';
            cueEl.dataset.right = '0';
            cueEl.dataset.brake = '0';
        }
        const chipEl = this._rivalEl?.isConnected ? this._rivalEl : (this._rivalEl = document.getElementById('pocabinetRivalChip'));
        if (chipEl && me && racing) {
            const nearby = [];
            for (const c of this.cars) {
                if (c === me || c.body.wrecked || !c.officialId || c.officialId === 'field') continue;
                const d = Math.hypot(c.render.x - me.render.x, c.render.y - me.render.y);
                if (d < 160) nearby.push({ id: c.officialId, name: c.name || c.officialId });
            }
            const top = this.rivalMemory?.topRival(nearby);
            chipEl.dataset.active = top ? '1' : '0';
            if (top) {
                const nm = chipEl.querySelector('[data-rival="name"]');
                const tg = chipEl.querySelector('[data-rival="tag"]');
                if (nm && nm.textContent !== top.name) nm.textContent = top.name;
                if (tg && tg.textContent !== top.tag) tg.textContent = top.tag;
            }
        } else if (chipEl) {
            chipEl.dataset.active = '0';
        }
    }

    /** Car poses for fx.js, in sim units. Locally simulated cars report their exact slide flag. */
    fxCars() {
        const exact = this.mode !== 'net';
        const out = this._fxCars || (this._fxCars = []);
        const cars = this.cars;
        out.length = cars.length;
        for (let i = 0; i < cars.length; i++) {
            const c = cars[i];
            let o = out[i];
            if (!o) o = out[i] = {};
            o.id = c.id;
            o.x = c.render.x;
            o.y = c.render.y;
            o.h = c.render.h;
            o.heading = c.render.heading;
            o.speed = c.render.speed;
            // For the in-world race-order board (fx.publishOrder).
            // The demo's autopilot car is local too, but nobody is driving it: never "YOU" there.
            o.name = c.name;
            o.isLocal = !!c.isLocal && this.mode !== 'demo';
            o.position = c.position || 0;
            o.dist = c.body?.distance;
            o.sliding = (exact || c.isLocal) ? !!c.body.sliding : false;
            o.braking = !!(c.mesh?.braking || (c.isLocal && this.lastControls.brake > 0.15));
            o.color = c.mesh?.paintHex || null;
            // Where the sim has the car on the road, when it knows (fx.js would otherwise
            // search blind, and on a course that crosses itself find the wrong level).
            o.hint = (exact || c.isLocal) ? c.body.segHint : -1;
            // What the hits have done, for the engine smoke and the fire of a wreck.
            o.engine = c.body.engine;
            o.wrecked = !!c.body.wrecked;
            // What it is on (physics SURF_*): gravel throws stones, grass dust, a raised kerb a jolt.
            o.surface = (exact || c.isLocal) ? c.body.surface : -1;
        }
        return out;
    }

    /** Listener on the camera (with its velocity, for Doppler) and every rival's engine. */
    updateAudioScene(dt, live) {
        const cam = this.scene.camera;
        const c = this.cam;
        const p = cam.position;
        if (c.init && dt > 0) {
            const dx = p.x - c.x, dy = p.y - c.y, dz = p.z - c.z;
            if (dx * dx + dy * dy + dz * dz > 9) {
                c.vx = c.vy = c.vz = 0;   // camera cut, not motion
            } else {
                const k = 1 - Math.exp(-dt * 8);
                c.vx += (dx / dt - c.vx) * k;
                c.vy += (dy / dt - c.vy) * k;
                c.vz += (dz / dt - c.vz) * k;
            }
        }
        c.x = p.x; c.y = p.y; c.z = p.z; c.init = true;
        cam.getWorldDirection(this.camFwd);
        audio.updateListener({ x: p.x, y: p.y, z: p.z }, this.camFwd, { x: 0, y: 1, z: 0 }, { x: c.vx, y: c.vy, z: c.vz });
        if (!live) { audio.updateRivals([]); return; }
        const list = [];
        const ear = this.director ? this.viewCar : this.local;
        for (const car of this.cars) {
            if (car === ear) continue;
            const h = car.render.heading, v = car.render.speed;
            list.push({
                id: car.id, style: car.mesh?.style ?? (car.id % 5), x: car.render.x / WS, y: car.render.h + 0.5, z: car.render.y / WS,
                vx: Math.cos(h) * v / WS, vz: Math.sin(h) * v / WS, kmh: Math.abs(v) * ph.KMH_PER_UNIT,
            });
        }
        // Sort nearest first so audio.updateRivals assigns HRTF voices to the closest 8 and routes
        // distant cars beyond 8 into the pack chorus (#20).
        if (list.length > RIVAL_VOICES) {
            for (const r of list) r.d2 = (r.x - p.x) ** 2 + (r.z - p.z) ** 2;
            list.sort((a, b) => a.d2 - b.d2);
        }
        audio.updateRivals(list);
    }

    /** Start gantry: pods light red one by one through the countdown, all green at GO. */
    updateLights(elapsedS) {
        const remaining = COUNTDOWN - elapsedS;
        let lit = 0, go = false;
        if (remaining > 0) lit = Math.min(GANTRY_PODS, Math.floor((COUNTDOWN - remaining) / COUNTDOWN * GANTRY_PODS) + 1);
        else if (remaining > -2.5) go = true;
        if (lit === this.lights.lit && go === this.lights.go) return;
        const wentGreen = go && !this.lights.go && this.lights.lit > 0;
        this.lights.lit = lit;
        this.lights.go = go;
        this.scene.setStartLights?.(lit, go);
        if (wentGreen) this.onGo();
    }

    /** GO: a jolt, and every car lights its rear tyres (the player's by how hard they launch). */
    onGo() {
        this.scene.fx.shake = Math.max(this.scene.fx.shake, 0.45);
        for (const car of this.cars) {
            const mine = car.isLocal && this.mode !== 'demo';
            this.fx?.launch(car.id, mine ? 0.9 : 0.6, mine ? Math.max(0.35, this.lastControls.throttle) : 0.55);
        }
    }

    // ── HUD bridge (solo modes) ──────────────────────────────────────────

    pushHud(elapsed) {
        if (this.hudFinishedSent) return;
        const local = this.local;
        // A wrecked player's race is over too, once they have watched it happen.
        // (Not in the demo: there the race runs to the flag whatever its autopilot car does.)
        const finished = this.mode === 'demo'
            ? this.simDone
            : !!local?.finished || (this.wreckAt >= 0 && this.clock - this.wreckAt > WRECK_HOLD);
        // The page needs the whole field twice: once to count it, and at the finish for the
        // standings. In between it only reads the local car, and marshalling a hundred rows
        // into .NET thirty times a second costs more than the race does.
        const whole = finished || !this.hudFieldSent || !local;
        this.hudFieldSent = true;
        const started = elapsed >= 0;
        const countdown = elapsed < 0 ? Math.ceil(-elapsed) : 0;
        const bestLap = local && local.bestLap > 0 ? local.bestLap : 0;
        if (!whole) {
            const line = this.line;
            // Demo mode renders its timing tower, caption and callouts straight in broadcast.js DOM,
            // so skip routine 30 Hz WASM interop unless countdown, lap, or radio dialogue changes.
            if (this.mode === 'demo') {
                const lineTick = line ? line.raceTick : 0;
                if (countdown === this._lastDemoCd && lineTick === this._lastDemoLine && local.lapsDone === this._lastDemoLap) return;
                this._lastDemoCd = countdown;
                this._lastDemoLine = lineTick;
                this._lastDemoLap = local.lapsDone;
            }
            // The per-tick path: positional primitives only, no nested object for .NET to
            // reflect over. Flags: 1 started, 2 lap invalid, 4 wrecked, 8 car finished.
            const flags = (started ? 1 : 0) | (local.lapInvalid ? 2 : 0) | (local.body.wrecked ? 4 : 0) | (local.finished ? 8 : 0);
            try {
                this.dotnet.invokeMethodAsync('OnSoloTickAsync', Math.max(0, elapsed), countdown,
                    local.id, local.lapsDone + 1, local.position, flags, bestLap,
                    line ? line.officialId : null, line ? line.text : null, line ? line.raceTick : 0);
            } catch { /* disposed */ }
            return;
        }
        // First tick and finish: the whole field, as one JSON string the page parses with
        // its source-generated context (PoCabinetJsonContext).
        const snap = {
            gameCode: 'SOLO',
            serverTimeMs: Math.round(this.clock * 1000),
            elapsedRaceTime: Math.max(0, elapsed),
            started,
            countdownSeconds: countdown,
            finished,
            localCarId: local ? local.id : null,
            cars: this.cars.map(c => ({
                id: c.id, name: c.name, officialId: c.officialId, color: c.color,
                x: round2(c.body.x), y: round2(c.body.y), heading: round3(c.body.heading),
                speedKmh: Math.round(Math.abs(c.body.speed) * ph.KMH_PER_UNIT),
                lap: c.lapsDone + 1,
                lapProgress: fraction(c.body.distance / this.track.length),
                position: c.position, isPlayer: c.isLocal, finished: c.finished, ackSeq: 0,
                damage: round3(c.body.damage), engine: round3(c.body.engine), pull: round3(c.body.pull),
                wrecked: !!c.body.wrecked, style: ph.archetype(c.persona), lapInvalid: !!c.lapInvalid,
            })),
            latestDialogue: this.line,
            static: null,
            bestLapSeconds: bestLap > 0 ? bestLap : null,
        };
        if (finished) this.hudFinishedSent = true;
        try { this.dotnet.invokeMethodAsync('OnSoloSnapshotJsonAsync', JSON.stringify(snap)); } catch { /* disposed */ }
    }

    // ── Recording ────────────────────────────────────────────────────────

    startRecording() {
        this.rec = {
            trackId: this.track.id,
            trackLength: this.track.lapLength,
            cars: this.cars.map(c => ({ id: c.id, isLocal: c.isLocal })),
            t: [],
            poses: [],   // per frame: flat [x, y, heading, speed, along] × cars
            local: { dist: [], kmh: [], thr: [], brk: [], str: [], lat: [] },
            laps: [],
        };
    }

    record(raceTime) {
        const r = this.rec;
        if (!r || this.simDone || r.t.length >= MAX_RECORD_FRAMES || raceTime < 0) return;
        const isNet = this.mode === 'net';
        const renderMs = isNet ? this.estServerMs() - INTERP_DELAY_MS : 0;
        // Float32: a hundred cars for a three-minute run is over three million numbers.
        const frame = new Float32Array(this.cars.length * 5);
        this.cars.forEach((car, k) => {
            let p = car.body;
            if (isNet && !car.isLocal) p = this.remotePose(car, renderMs) || car.render;
            frame[k * 5] = p.x; frame[k * 5 + 1] = p.y; frame[k * 5 + 2] = p.heading; frame[k * 5 + 3] = p.speed; frame[k * 5 + 4] = p.along;
        });
        r.t.push(raceTime);
        this.recT = raceTime;
        r.poses.push(frame);
        const l = this.local;
        r.local.dist.push(l ? l.body.distance : 0);
        r.local.kmh.push(l ? Math.abs(l.body.speed) * ph.KMH_PER_UNIT : 0);
        r.local.thr.push(this.lastControls.throttle);
        r.local.brk.push(this.lastControls.brake);
        r.local.str.push(this.lastControls.steer);
        r.local.lat.push(l ? l.body.lateral : 0);

        // Online lap boundaries come from the local car's own distance (the server
        // counts the official laps; this only slices the telemetry).
        if (isNet && l) {
            const L = this.track.lapLength;
            const done = r.laps.length;
            if (l.body.distance >= (done + 1) * L && done < this.totalLaps) {
                const startT = done === 0 ? 0 : r.laps[done - 1].endT;
                const time = raceTime - startT;
                const raceBest = done > 0 && r.laps.every(x => time < x.time);
                r.laps.push({ lap: done + 1, startT, endT: raceTime, time });
                this.adoptDeltaRef();
                this.onLocalLap(time, raceBest);
            }
        }
    }

    /**
     * Draw the chart. The comparison is fixed the first time: the reference is the PB
     * trace stored BEFORE this race, then this race's best is saved if it beat it —
     * so redrawing (e.g. after the replay) never ends up comparing the lap to itself.
     */
    telemetry(canvasId) {
        if (!this.telemetryPair) {
            const best = bestTrace(lapTraces({ ...this.rec, laps: this.rec.laps.filter(l => l.valid !== false) }));
            if (!best) return { summary: 'No complete lap was recorded, so there is no telemetry for this race.', hasReference: false };
            const reference = loadPbTrace(this.track.id);
            savePbTrace(this.track.id, best);
            this.telemetryPair = { best, reference };
        }
        const { best, reference } = this.telemetryPair;
        const facts = debriefFacts(best, reference);
        if (facts) facts.wallHits = this.wallHits;
        try { renderWinProbSparkline('pocabinetWinSpark', this.winProbHistory); } catch { /* decorative */ }
        return { summary: renderTelemetry(canvasId, best, reference), hasReference: !!reference, facts };
    }

    lapProof() {
        const wet = this.grip < 1;
        const p = this.proof;
        if (!p || !p.length) return { inputs: null, wet };
        const bytes = new Uint8Array(p.length * 6);
        const view = new DataView(bytes.buffer);
        p.forEach((q, i) => {
            view.setInt16(i * 6, q[0], true);
            view.setInt16(i * 6 + 2, q[1], true);
            view.setInt16(i * 6 + 4, q[2], true);
        });
        let bin = '';
        for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        return { inputs: btoa(bin), wet };
    }

    // ── Replay ───────────────────────────────────────────────────────────

    startReplay(fromT) {
        const r = this.rec;
        if (!r || r.t.length < 2) return false;
        const t0 = r.t[0], t1 = r.t[r.t.length - 1];
        this.replay = {
            t: Number.isFinite(fromT) ? Math.max(t0, Math.min(t1, fromT)) : t0,
            t0, t1, playing: true, speed: 1, camera: 'chase', pushedAt: 0, endAt: null,
        };
        this.photo.state = 'done';
        this.timeScale = 1;
        audio.silenceRace();
        this.scene.fx.slow = 0;
        this.scene.fx.rumble = 0;
        this.pushReplayState(true);
        return true;
    }

    stopReplay() {
        // A clip being recorded ends with the replay (its promise must settle, and nothing is shared).
        const rp = this.replay;
        if (rp?.onEnd) { rp.cancelled = true; rp.onEnd(); }
        this.replay = null;
        for (const car of this.cars) if (car.mesh) car.mesh.group.visible = !car.isLocal;
    }

    replayCommand(cmd, value) {
        const rp = this.replay;
        if (!rp) return;
        if (cmd === 'toggle') {
            if (!rp.playing && rp.t >= rp.t1) rp.t = rp.t0;
            rp.playing = !rp.playing;
        } else if (cmd === 'seek') {
            rp.t = rp.t0 + Math.min(1, Math.max(0, Number(value) || 0)) * (rp.t1 - rp.t0);
        } else if (cmd === 'speed') {
            rp.speed = [0.5, 1, 2].includes(Number(value)) ? Number(value) : 1;
        } else if (cmd === 'camera') {
            rp.camera = ['chase', 'far', 'tv'].includes(value) ? value : 'chase';
        }
        this.pushReplayState(true);
    }

    updateReplay(dt, now) {
        const rp = this.replay, r = this.rec;
        if (rp.playing) {
            rp.t += dt * rp.speed;
            if (rp.endAt !== null && rp.t >= rp.endAt) { rp.t = rp.endAt; rp.playing = false; rp.onEnd?.(); }
            if (rp.t >= rp.t1) { rp.t = rp.t1; rp.playing = false; rp.onEnd?.(); }
        }
        const fi = (rp.t - r.t[0]) / TICK;
        const i0 = Math.max(0, Math.min(r.poses.length - 1, Math.floor(fi)));
        const i1 = Math.min(r.poses.length - 1, i0 + 1);
        const f = Math.min(1, Math.max(0, fi - i0));
        let focus = null;
        this.cars.forEach((car, k) => {
            const a = r.poses[i0], b = r.poses[i1], o = k * 5;
            const x = a[o] + (b[o] - a[o]) * f;
            const y = a[o + 1] + (b[o + 1] - a[o + 1]) * f;
            const heading = a[o + 2] + wrapAngle(b[o + 2] - a[o + 2]) * f;
            const speed = a[o + 3];
            car.render.x = x; car.render.y = y; car.render.heading = heading; car.render.speed = speed;
            car.render.along = a[o + 4] + wrapHalf(b[o + 4] - a[o + 4], this.track.length) * f;
            this.place(car.render);
            car.mesh?.update({ x, y, heading, speedKmh: speed * ph.KMH_PER_UNIT, h: car.render.h, pitch: car.render.pitch, roll: car.render.roll });
            if (car.mesh) car.mesh.group.visible = true;
            if (car.isLocal) focus = car;
        });
        this.cull();
        focus = focus || this.cars[0];
        this.scene.setView({ ...focus.render, mode: rp.camera, dt });
        if (focus.mesh) focus.mesh.group.visible = true;
        // The replay gets the same smoke, sparks and speed blur; its skid marks are already down.
        const fx = this.scene.fx;
        fx.speed = rp.camera === 'tv' ? 0 : Math.min(1, Math.abs(focus.render.speed) / ph.MAX_SPEED);
        fx.focus = null;
        this.fx?.update(rp.playing ? dt * rp.speed : 0, this.fxCars(), { skids: false });
        this.reflections?.update(now / 1000, this.cars.map(c => c.mesh));
        this.pushReplayState(false, now);
    }

    pushReplayState(force, now) {
        const rp = this.replay;
        if (!rp) return;
        const t = now ?? performance.now();
        if (!force && t - rp.pushedAt < 250) return;
        rp.pushedAt = t;
        try {
            this.dotnet.invokeMethodAsync('OnReplayStateAsync', rp.t - rp.t0, rp.t1 - rp.t0, rp.playing, rp.camera, rp.speed);
        } catch { /* disposed */ }
    }

    dispose() {
        if (this.disposed) return;
        this.disposed = true;
        this.scene.offFrame?.(this.frameCb);
        document.removeEventListener('visibilitychange', this.onVisibility);
        if (typeof window !== 'undefined' && this.onLoadProgress) {
            window.removeEventListener('pocabinet:load-progress', this.onLoadProgress);
        }
        this.input.detach();
        clearTimeout(this.camToastTimer);
        if (this.ghostCar) { unmountCar(this.ghostCar); this.ghostCar = null; }
        for (const car of this.cars) if (car.mesh) unmountCar(car.mesh);
        if (this.mode !== 'net') ph.reportHits(null);
        clearDebris();
        this.crowd?.dispose();
        this.fx?.dispose();
        this.reflections?.dispose();
        this.director?.dispose();
        this.slip?.dispose();
        audio.silenceRace();
        const fx = this.scene.fx;
        if (fx) { fx.speed = 0; fx.rumble = 0; fx.slow = 0; fx.shake = 0; fx.focus = null; }
        this.scene.setStartLights?.(0, false);
        if (this.scene.scenery) this.scene.scenery.onFlash = null;
    }
}

function round2(v) { return Math.round((Number(v) || 0) * 100) / 100; }
function round3(v) { return Math.round((Number(v) || 0) * 1000) / 1000; }
function fraction(v) { const f = v % 1; return f < 0 ? f + 1 : f; }
/** A difference of two loop positions, taken the short way round a loop of length L. */
function wrapHalf(d, L) { return d > L / 2 ? d - L : d < -L / 2 ? d + L : d; }
