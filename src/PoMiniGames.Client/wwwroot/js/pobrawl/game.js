// game.js — PoBrawl match orchestrator.
// Owns: scene, camera, the fixed-timestep match loop (countdown, the fight tick, ring
// clamp and push-apart, KO, result), spawning, hit-pause + screen shake, the audio bus
// and the Blazor interop callbacks. One fighter's own turn — movement, energy and the
// state machine — is fighterTick.js; the rules it applies are energy.js, knockdown.js
// and combat.js; best-of-three is rounds.js.
import * as THREE from 'three-eco/webgpu';
import { buildArena, animateCrowd, updateAtmosphere, updateRopes, updateBanners, twangRope, damagePost, disposeArenaReflector, applyRungTheme, RING_HALF } from './arena.js';
import { buildProps, resetProps, updateProps, disposeProps } from './props.js';
import { buildFighter, updateJiggles, setExpression, CHARACTERS, CHARACTER_IDS } from './fighters.js';
import { Animator } from './animation.js';
import { KeyboardController, buildTouchControls, LAYOUTS, padCodes } from './input.js';
import { AiController } from './ai.js';
import { RandomGenerator } from './rng.js';
import { CombatPlay } from './combat.js';
import { PERSONALITIES, makePersonalityState } from './personalities.js';
import * as PostFx from '../platform/postPunch.js';
import * as VisualRuntime from '../platform/visualRuntime.js';
import * as Quality from './quality.js';
import { applyFighterFx, inkHandles } from './fighterFx.js';
import { createArenaStage, bindView, sampleGpuTime, beginGpuFrame, endGpuFrame } from './stageHost.js';
import { warmup } from './warmup.js';
import { AudioBus } from './audio.js';
import { CannonRagdoll } from './ragdollPhysics.js';
import {
  createPhysicsWorld, stepWorld, buildArenaColliders, createRootBody, syncRigRoot,
} from './physics.js';
// ── Subsystem mixins ────────────────────────────────────────────────────────
// Personality/supers, VFX, KO sequence + camera and hit resolution are mixed
// into BrawlGame's prototype below, so `this` is the live game in each.
// mixin.js explains why prototypes rather than free functions or Object.assign.
import { mixin } from './mixin.js';
import { FfaMode } from './ffaMode.js';
import { PersonalityEffects } from './personalityEffects.js';
import { Vfx } from './vfx.js';
import { Blood } from './blood.js';
import { Cinematics, BASE_FOV } from './cinematics.js';
import { HitResolution } from './hitResolution.js';
import { Training } from './training.js';
import { SIM_DT, MAX_HP, TIME_LIMIT, MAT_HALF } from './constants.js';
import { ENERGY_DEFAULT } from './energy.js';
import { FighterTick } from './fighterTick.js';
import { newMatch, roundLabel, blankStats } from './rounds.js';
import { SceneSetup, ENV_INTENSITY } from './sceneSetup.js';
import { KeyBridge } from '../platform/gamepadBus.js';
import { BrawlHaptics } from './haptics.js';
import { NetController, Netplay } from './netplay.js';
import { Commentary } from './commentary.js';
import { Spectacle, REWIND_SEC } from './spectacle.js';
import { Cup } from './cup.js';
import { Ceremony } from './ceremony.js';
import { Director } from './director.js';
import { Show, SHOW_MODULES } from './show.js';
import { ReactiveArena } from './reactiveArena.js';
import { Lighting } from './lighting.js';
import { HudFeedback } from './hudFeedback.js';
import { motionReduced } from '../platform/prefs.js';

const MAX_FRAME_DT = 0.05;

// KO shot readability caps (_updateFx): afterimage feedback, speedline strength, and the share
// of the rack focus's blur radius kept while the KO camera runs.
const KO_SMEAR_MAX = 0;
const KO_SPEED_MAX = 0;
const KO_DOF_MUL = 0.6;

// The app-wide reduced-motion flag (user toggle OR OS preference), stamped by
// appPrefs.js on <html data-motion="reduce">. The only comfort switch: gore is
// always on and the calm presentation follows this alone.

// How close the two health bars have to be at TIME! for the decision to be a
// draw rather than a win, in HP points out of MAX_HP (100) — so this reads as
// "within a tenth of a bar". A band, not an exact tie: exact ties are
// unreachable, and ten points (about one clean hit) is the smallest margin a
// player can actually see on the bars.
const DRAW_HP_BAND = 10;

// ── Spawn X by HUD side ────────────────────────────────────────────────────
// Each fighter spawns at the X that lines up with the side their energy bar
// is drawn on by the Blazor HUD:
//   • index 1 → HUD `.pb-hp-side` (no right class) → renders on the LEFT
//   • index 2 → HUD `.pb-hp-side.pb-hp-right`     → renders on the RIGHT
// Negative X projects to the left of the camera (which sits at +Z looking
// toward −Z). Change here, not in `_spawnFighters`, so spawn and HUD agree.
const SPAWN_X_BY_SIDE = { left: -1.6, right: 1.6 };

// ── Overhead house light swing ────────────────────────────────────────────

const MIN_SEPARATION = 0.95;
// Full-body capsule around a floored fighter (lying flat on their back along facing yaw):
// half-length scales by rig heightScale to match head-to-feet (~0.72m); radius gives snug step-around clearance.
const DOWN_CAPSULE_HALF = 0.72;
const DOWN_CAPSULE_RADIUS = 0.55;

/** Push only `standPos` outside the lying head-to-feet capsule of `downFighter` (never moves the downed body). */
export function pushAroundDowned(downFighter, standPos) {
  const dp = downFighter.rigBody.position;
  const yaw = downFighter.rig.root.rotation.y || 0;
  const half = DOWN_CAPSULE_HALF * (downFighter.rig?.root?.scale?.x || 1);
  const fx = Math.sin(yaw);
  const fz = Math.cos(yaw);
  const rx = standPos.x - dp.x;
  const rz = standPos.z - dp.z;
  const along = Math.max(-half, Math.min(half, rx * fx + rz * fz));
  const cx = dp.x + fx * along;
  const cz = dp.z + fz * along;
  const ox = standPos.x - cx;
  const oz = standPos.z - cz;
  const od = Math.hypot(ox, oz);
  if (od >= DOWN_CAPSULE_RADIUS) return false;
  const push = DOWN_CAPSULE_RADIUS - od;
  if (od < 1e-4) {
    standPos.x += -fz * push;
    standPos.z += fx * push;
  } else {
    standPos.x += (ox / od) * push;
    standPos.z += (oz / od) * push;
  }
  return true;
}
// Side-view modes (cinematics.js _sideView): the camera never orbits, so the pair is held
// within ~30° of side-on — the circle keys sidestep in depth but can never stack the two
// fighters one behind the other. tan(30°).
const SIDE_VIEW_DEPTH_RATIO = 0.577;


// VS splash hold, shared by the first match and resetMatch.
const SPLASH_HOLD_MS = 1300;

// How long the ring holds on a round's winner before the next round's splash.
const ROUND_BREAK_SECS = 2.4;

// Mirror match (2P, both players on one president): player 2 wears the alternate kit, the
// suit and tie turned round the colour wheel (and the suit lifted a touch, since most are near
// black), so the two read apart at a glance. Colour only: same materials, no shader recompile.
function altKit(rig) {
  const { suitMat, tieMat } = rig.materials;
  const turn = (mat, base, h, l) => {
    if (!mat) return;
    mat.color.offsetHSL(h, 0.15, l);
    mat.sheenColor?.offsetHSL(h, 0.15, l);
    base?.offsetHSL(h, 0.15, l);
  };
  turn(suitMat, rig.baseColors?.suit, 0.42, 0.1);
  turn(tieMat, rig.baseColors?.tie, 0.5, 0);
}


// Danger state: below this share of max HP a fighter is "in the red"; the
// effect is full strength DANGER_RAMP below it.
const DANGER_HP = 0.25;
const DANGER_RAMP = 0.2;

// The view-transition pseudo-elements live on the document root, which a
// Blazor-scoped stylesheet cannot reach, so the timing for the name flight is
// injected once, globally. Namespaced to pb-name-* and harmless when unused.
function ensureViewTransitionStyle() {
  if (document.getElementById('pb-vt-style')) return;
  const st = document.createElement('style');
  st.id = 'pb-vt-style';
  st.textContent = `
    ::view-transition-group(pb-name-1),
    ::view-transition-group(pb-name-2) {
      animation-duration: 0.62s;
      animation-timing-function: cubic-bezier(.2, .9, .2, 1);
    }
    ::view-transition-old(pb-name-1), ::view-transition-new(pb-name-1),
    ::view-transition-old(pb-name-2), ::view-transition-new(pb-name-2) {
      height: 100%;
      animation-duration: 0.62s;
    }`;
  document.head.appendChild(st);
}


// Scratch vectors.
const _blobPos = new THREE.Vector3();
const _dmgProj = new THREE.Vector3();
const _spotTarget = new THREE.Vector3();
const _blDir = new THREE.Vector3();
const _beamDir = new THREE.Vector3();
const _postDelta = new THREE.Vector3();
const _upY = new THREE.Vector3(0, 1, 0);
const _animVel = new THREE.Vector3();
const _lookA = new THREE.Vector3();
const _lookB = new THREE.Vector3();

export class BrawlGame {
  constructor(container, dotnetRef, options) {
    this.container = container;
    this.dotnet = dotnetRef;
    this.options = options;
    this.muted = false;
    this.disposed = false;
    this.stage = null;
    this.accumulator = 0;
    this.timeScale = 1;
    // Fast-forward multiplier (tournament only, see PoBrawl.setSpeed); 1 everywhere else.
    this.speed = 1;
    // Pause menu (setPaused): 1P/2P only, countdown or fight only. Freezes the sim and the loop.
    this.paused = false;
    // Splash heading override for the rounds after the first (tournament bouts).
    this._roundLabel = null;
    // Effects list — sparks, debris, post chunks. Updated each render tick.
    this.effects = [];
    // Renderer-level feedback: hit-pause, FOV punch.
    this.hitstopT = 0;
    this.fovPunch = 0;
    this.fovBase = BASE_FOV; // _fitFov re-derives it from the container's aspect
    // Post-FX pulses: bloom strength, chromatic aberration, radial blur and
    // exposure spike on hits and KO, then decay exponentially in _updateFx.
    this.caPulse = 0;
    this.bloomPulse = 0;
    this.exposurePulse = 0;
    this.radialPulse = 0;
    // Clash (striker-vs-striker) debounce.
    this._clashCooldown = 0;
    // Spring-damper camera state (see _updateCamera).
    this._camVel = new THREE.Vector3();
    // KO "lights down" blend (0 = house lights, 1 = spotlight-only).
    this.lightsDim = 0;
    // Atmosphere clock — always advances (this.clock only runs while fighting).
    // Driven by the RENDER loop, so it is wall-clock seconds, not sim seconds.
    this.atmoT = 0;
    // ── Simulation clock ────────────────────────────────────────────────
    // Monotonic seconds accumulated in _tick, the fixed-step sim tick. This is
    // the "now" that every timed personality effect is written against
    // (`this.t + cfg.durationSecs`, `this.t < per.iframesUntil`, …).
    // Deliberately NOT reset between rounds: it only has to be monotonic, and
    // per-round state is rebuilt by makePersonalityState on respawn anyway.
    // Advancing on the sim tick rather than alongside atmoT keeps effect
    // durations in step with the simulation that consumes them — hitstop pauses
    // both together instead of letting buffs bleed out during a frozen frame.
    this.t = 0;
    // The PA's ring introduction for the next splash (PoBrawlPage fetches it; PoBrawl.next
    // hands in the next rung's). One-shot: _introHold speaks it and clears it.
    this._introLine = (options && options.introLine) || null;
    // Cinematic state: KO zoom.
    this._setCameraMode('normal', { force: true }); // 'normal' | 'ko' | 'super'
    this.cameraModeT = 0;
    this.koShot = 'side'; // per-KO camera variant: 'side' | 'overhead'
    this.excited = 0; // crowd excitement
    this.audio = new AudioBus();
    // Seeded RNG: pass options.seed to reproduce a match; otherwise a random seed
    // so headlines, KO shots and demo pairings differ per visit.
    this.rng = new RandomGenerator((options && options.seed) || (1 + Math.floor(Math.random() * 0x7ffffffe)));
    // The free-for-all (ffaMode.js): a full field on this same engine.
    this.ffa = options?.mode === 'ffa';
    // The training room (training.js), 1-player only.
    this.training = options && options.training && options.mode === '1p'
      ? this._makeTraining()
      : null;
    // Three rounds (rounds.js) where a human fights: the 1P ladder and 2P local. Null in
    // the Cup, online and the training room, which stay one round.
    this.match = this._roundsMode() ? newMatch() : null;
    // Feats each corner has earned this match (feats.js), reported with the result.
    this._matchFeats = [new Set(), new Set()];
  }

  async start() {
    // Once per engine: a second call would build a second renderer, scene and rAF loop on top
    // of the first, and dispose() only knows about the latest of each.
    if (this._started || this.disposed) return;
    this._started = true;
    const w = this.container.clientWidth || 800;
    const h = this.container.clientHeight || 540;
    // Cached host size (kept by _onResize). Per-frame code reads these, never
    // clientWidth: that read forces a synchronous layout of the whole page.
    this._hostW = w;
    this._hostH = h;

    // ── Audio-reactive HUD ──────────────────────────────────────────────
    // Publishes --audio-bass/mid/treble/peak (visualRuntime.js). Off by default
    // there; switched on here and off in dispose so only this page pays for it.
    try { VisualRuntime.enableAudioReactive(true); } catch { /* never block the game on chrome */ }
    // Booting builds the whole scene's shaders: seconds of stalled frames that are not the
    // GPU's speed. The warm-up releases this once the first real frames are drawing.
    try { VisualRuntime.holdQuality(30000); } catch { /* as above */ }

    // The shared stage owns the renderer, its sizing (tier-aware DPR through PoCanvasDpr's pixel
    // budget), the rAF loop and the dispose; this keeps only the look.
    // PCF: soft-edged shadows, a real penumbra under the fighters. AgX handles saturated
    // bright lights (bloom pulses, colored corner accents) far more gracefully than ACES (~15%
    // of pixels stay in the midtones). Contrast comes from the lighting ratio (key vs hemisphere
    // fill), NOT exposure, which lifts shadows and highlights together; it is tied to
    // ENV_INTENSITY: with the env fill 1.5 would re-flatten the contrast.
    // antialias:false is deliberate: every frame goes through the pipeline's own MSAA scene
    // pass (see _buildComposer) and reaches the canvas as a fullscreen quad, so a multisampled
    // canvas would never be resolved against any geometry.
    this.exposureBase = ENV_INTENSITY > 0 ? 1.36 : 1.5;
    const { stage, renderer } = await createArenaStage(this.container,
      { tone: 'agx', exposure: this.exposureBase, shadows: 'pcf' },
      { maxDpr: Quality.settings().maxDpr, maxDt: MAX_FRAME_DT, onFrame: (dt) => this._frame(dt) });
    if (this.disposed) { stage.dispose(); return; }
    this.stage = stage;
    stage.userData.isOnline = () => this.options.mode === 'online';   // photo mode never opens in a live match
    stage.userData.boundKeys = ['KeyP', 'KeyO'];
    this.renderer = renderer;

    this.scene = new THREE.Scene();
    // ── IBL ─────────────────────────────────────────────────────────────
    // An environment built FROM this arena's own palette (see
    // _buildEnvironment), not a generic studio: RoomEnvironment's white
    // softboxes washed the hall out. Held well under 1 so it fills rather than
    // lights; ENV_INTENSITY 0 disables it with nothing else to change.
    this._buildEnvironment();
    // Light COUNT is fixed at boot from the tier — it is a shader #define, so it
    // cannot track live tier changes without recompiling every material. Shadow map
    // sizes and the post chain are retuned live in _applyQuality below.
    this.arena = buildArena(this.scene, { rectAreaLights: Quality.settings().rectAreaLights, renderer: this.renderer });
    // Before _applyTextureAnisotropy, so the jumbotron canvas texture it
    // installs gets filtered along with everything else.
    this._initReactiveArena();

    this.camera = new THREE.PerspectiveCamera(BASE_FOV, w / h, 0.1, 100);
    this.camera.position.set(0, 2.4, 7);

    // Post chain: render → GTAO → bloom → CA/vignette → tone-map/sRGB
    // output (see _buildComposer).
    this._buildComposer(w, h);

    // GPU particle pool: one instanced draw call for every spark, sweat
    // droplet and confetti fleck. Additive blending means "fade" is just
    // color → black, so no per-particle alpha attribute is needed.
    this._initParticles();
    // Pooled blood + sweat droplets, stains and wound caps (blood.js).
    this._initBlood();

    // Pooled shock rings + the flat-silhouette / speedline / smear timers.
    this._initShaderKeepers();
    this._initImpactFrames();
    // Shockwave, comic KO, pyro, light kick, rewind, shatter (spectacle.js).
    this._initSpectacle();
    // Tournament only: round looks, crowd fill, Elo storyline, the belt (cup.js, ceremony.js).
    this._initCup();
    // The showtime layer: charge aura, audio show, and under the Full show the balloons, LED
    // boards, replay and result glass, which load on demand (show.js). The warm-up waits for them.
    const showLoad = this._initShow();

    // Impact light pool: reused PointLights flashed at hit points. A fixed
    // pool keeps the scene's light count constant (adding/removing lights at
    // runtime forces shader recompiles).
    this._impactLights = Array.from({ length: 3 }, () => {
      const light = new THREE.PointLight(0xffa050, 0, 5, 2);
      this.scene.add(light);
      return { light, life: 0, dur: 0.15, peak: 0 };
    });
    this._impactCursor = 0;

    // Per-fighter backlights: cool kicker spots behind each fighter, opposite
    // the camera — constant halo separation from the dark background.
    // Repositioned every frame in _updateLighting.
    this._backlights = [0, 1].map(() => {
      const s = new THREE.SpotLight(0x7d95ff, 3.0, 14, Math.PI / 5, 0.85, 1.6);
      s.castShadow = false;
      this.scene.add(s);
      this.scene.add(s.target);
      return s;
    });

    this.banner = document.createElement('div');
    this.banner.className = 'pb-banner';
    this.container.appendChild(this.banner);

    // CSS overlay for chromatic aberration / vignette flash on KO.
    this.flash = document.createElement('div');
    this.flash.className = 'pb-flash';
    this.container.appendChild(this.flash);

    // Floating hit feedback: damage numbers rising off the contact point and a
    // per-fighter combo readout. DOM rather than sprites on purpose — these are
    // screen-space text that must stay crisp and theme-independent, and routing
    // them through three.js would mean a texture atlas and a draw call per
    // number for something the compositor already does for free.
    this.fx = document.createElement('div');
    this.fx.className = 'pb-fx';
    this.fx.innerHTML = `
      <div class="pb-combo pb-combo--p1"><span class="pb-combo__n"></span><span class="pb-combo__label">HIT</span></div>
      <div class="pb-combo pb-combo--p2"><span class="pb-combo__n"></span><span class="pb-combo__label">HIT</span></div>`;
    this.container.appendChild(this.fx);
    this._comboEls = [
      this.fx.querySelector('.pb-combo--p1'),
      this.fx.querySelector('.pb-combo--p2'),
    ];
    this._dmgNodes = [];
    // Ringside commentary + the caption bar every spoken line goes through (commentary.js).
    this._initCommentary();

    // Virtual touch controls for coarse-pointer / portrait-mobile layouts
    // (CSS decides visibility). Buttons dispatch synthetic KeyboardEvents,
    // so the P1 KeyboardController — including hold-to-charge and the
    // tap-vs-hold block key — works unchanged.
    const spectating = this.options.mode === 'online' && !this.options.localSide;
    // The tournament is CPU vs CPU: nobody to hand a pad or touch controls to.
    const cpuOnly = this.options.mode === 'tournament' || (this.ffa && !this.options.human);
    if (!cpuOnly && !spectating) {
      this.touchEl = buildTouchControls(this.container, this.options.mode === 'online');
    }

    // Controllers drive the same key codes as the keyboard (gamepadBus.js KeyBridge + padCodes).
    // 1P: the first pad is player 1. 2P: first pad P1, second P2, and each keeps its slot
    // until it is unplugged. Tournament: none.
    if (!cpuOnly) {
      this.gamepads = new KeyBridge(this.options.mode === '2p' ? [1, 2] : [1], (pad, layout) => padCodes(pad, LAYOUTS[layout]));
    }
    // Rumble and phone buzz for the humans only (haptics.js); CPU-only and spectated fights get
    // an inert router that still claims the platform haptics, so nothing buzzes on their behalf.
    this.haptics = new BrawlHaptics(this, { active: !cpuOnly && !spectating });

    // Inter-round splash. Created once; reused via _showSplash() so the
    // browser doesn't pay the cost of mounting a new DOM node every match.
    this.splash = document.createElement('div');
    this.splash.className = 'pb-splash';
    // Fight-card layout: two name cards slam in and meet at a spinning seal.
    // The name spans are what the View Transition in _hideSplash flies up
    // into the HUD.
    this.splash.innerHTML = `
      <div class="pb-splash__inner">
        <div class="pb-splash__round"></div>
        <div class="pb-splash__cards">
          <div class="pb-splash__card pb-splash__card--p1"><span class="pb-splash__p1"></span></div>
          <div class="pb-splash__seal" aria-hidden="true"><span class="pb-splash__versus">VS</span></div>
          <div class="pb-splash__card pb-splash__card--p2"><span class="pb-splash__p2"></span></div>
        </div>
      </div>`;
    this.container.appendChild(this.splash);
    this._splashHide = 0; // wall-clock at which the splash should fade out

    // The stage re-measures on every container change (the touch pad's row appearing, the shell's
    // chrome: a window listener left the buffer stretched), sizes renderer, composer and camera
    // aspect through the shared DPR budget, then runs this.
    bindView(this.stage, { camera: this.camera, composer: this.composer, onResize: (view) => {
      if (this.disposed) return;
      this._hostW = view.cssW;
      this._hostH = view.cssH;
      // BokehPass owns render targets sized independently of the composer's;
      // without this its depth buffer keeps the old aspect and the blur skews.
      this.rackFocus?.setSize(view.cssW, view.cssH);
      // Portrait frames widen the lens (cinematics.js _fitFov).
      this._fitFov();
      // setSize cleared the canvas; a paused loop draws nothing on its own, so ask for one frame.
      this._pauseRedraw = true;
    } });

    // Track the measured tier for the rest of the match (visualRuntime's
    // monitor self-starts on import, so this is a live signal).
    // Mid-match nothing is rebuilt (the DPR cap is the same on every tier); everything else recompiles shaders,
    // so it waits for the next warm-up (resetMatch).
    this._offTierChange = Quality.onTierChange(() => {
      if (this.disposed) return;
      this._applyQuality(true);
    });
    // Seed from the boot tier. Shadow sizes and post-pass enables built above use
    // the same settings object, so this is normally a no-op — it matters when the
    // tier has ALREADY dropped during Blazor boot, before the engine started.
    this._applyQuality();

    // Build the physics world before spawning fighters — each fighter's
    // kinematic rig root is created in _spawnFighters.
    this._physics = createPhysicsWorld();
    // Static post/rope colliders — only the KO ragdoll interacts with them.
    buildArenaColliders(this._physics.world, this._physics.materials);
    // Destructible corner crates + debris (props.js). The hooks let the module
    // deal chip damage / spawn impact FX back through the engine.
    this._propHooks = this._makePropHooks();
    this.props = buildProps(this._physics.world, this._physics.materials, this.scene);
    if (this.ffa) this._ffaInit();
    this._spawnFighters(this.options.p1Character, this.options.p2Character);
    this._initTraining();
    if (this.options.mode === 'online') this._initNet();
    // Textures are built by arena.js/fighters.js as module-level cached
    // singletons with no renderer handle, so they cannot set anisotropy
    // themselves. Apply it once here, after the first arena+fighter build;
    // later rounds reuse the same cached textures and stay filtered.
    this._applyTextureAnisotropy();
    // The first match opens on the VS splash too; training skips it. Either way the
    // count waits for the shader warm-up. Optional Full-show dressing (show.js) finishes
    // loading in the background without blocking the arena's first frame.
    const ready = this._warmupRender();
    if (showLoad) {
      showLoad.then(() => {
        if (this.disposed) return;
        this._applyTextureAnisotropy(); // their textures were not in the scene for the pass above
      });
    }
    if (this.options.mode === 'online') {
      ready.then(() => {
        if (!this.disposed) this.dotnet?.invokeMethodAsync('OnArenaReady').catch(() => {});
      });
    }
    if (this.training) {
      ready.then(() => { if (!this.disposed) this._startCountdown(); });
    } else if (this.ffa) {
      // The free-for-all has no VS card: the field idles until the warm-up settles, then counts.
      this.phase = 'intro';
      this.phaseT = 0;
      this.clock = 0;
      this.winner = 0;
      this._snapCameraToFraming();
      this._ffaRoundStarted();
      this._armSplashTimer(0);
    } else {
      this._beginWithSplash(this.fighters[0].charId, this.fighters[1].charId,
        this.options.mode === '2p' ? '3 ROUNDS · ROUND 1'
          : this.options.mode === 'tournament' ? (this.options.roundLabel || 'TOURNAMENT')
          : this.options.mode === 'online' ? (spectating ? 'LIVE · SPECTATING' : 'ONLINE · 60 SECONDS')
          : this.match ? 'MAIN EVENT · 3 ROUNDS'
          : 'MAIN EVENT');
    }

    // Kick the audio context the first time the user interacts with the page —
    // .razor lifecycle alone doesn't always satisfy autoplay policy.
    // An instance field so dispose() can drop it: a Cup nobody touches
    // never fires it, and a leftover listener would resume a closed AudioContext.
    // Not while paused (the context is suspended on purpose): it waits for the resume,
    // which calls it (setPaused).
    this._resumeAudio = () => {
      if (this.paused) return;
      this._audioKicked = true;
      this.audio.resume();
      // No startMusic(): background music is off in every game.
      // The hall bed can only start once the context is unsuspended;
      // starting looping sources on a suspended context leaves them silently
      // stalled and they never recover on resume.
      this.audio.startCrowd();
      this._dropResumeAudio();
    };
    this._dropResumeAudio = () => {
      window.removeEventListener('pointerdown', this._resumeAudio);
      window.removeEventListener('keydown', this._resumeAudio);
    };
    window.addEventListener('pointerdown', this._resumeAudio);
    window.addEventListener('keydown', this._resumeAudio);
    // M mutes the fight. No binding in any layout uses M, and a focused text field keeps it.
    this._onMuteKey = (e) => {
      if (e.code !== 'KeyM' || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
      const tag = (e.target?.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || e.target?.isContentEditable) return;
      this.setMuted(!this.muted);
      this._caption(this.muted ? '🔇 Muted (M)' : '🔊 Sound on (M)');
    };
    window.addEventListener('keydown', this._onMuteKey);
    // Losing the window never leaves a key held down (input.js does the same per controller,
    // the pads and the online corner are released here).
    this._onFocusLost = () => {
      this._releaseHeldInput();
    };
    this._onVisibility = () => { if (document.hidden) this._onFocusLost(); };
    window.addEventListener('blur', this._onFocusLost);
    document.addEventListener('visibilitychange', this._onVisibility);

    this.stage.start();
  }

  /** One rendered frame, called by the stage with the clamped dt (MAX_FRAME_DT). */
  _frame(dt) {
    if (this.paused) {
      // Frozen: no pads, no sim ticks, no clock, no render-time animation. The canvas keeps
      // its last frame; only a resize (which clears it) draws one more. The stage's clock
      // keeps running, so the first frame after the resume carries no catch-up dt.
      if (this._pauseRedraw && !this._compiling) {
        this._pauseRedraw = false;
        this.composer.render();
      }
      return;
    }
    this._pauseRedraw = false;
    // Sample the pads before the sim so a press lands on this frame's tick.
    if (this.gamepads) this.gamepads.poll();
    // `speed` is the tournament's fast-forward (PoBrawl.setSpeed): more fixed ticks per frame,
    // never a longer tick, so the fight resolves exactly as it would at 1x.
    this.accumulator += dt * this.timeScale * this.speed;
    while (this.accumulator >= SIM_DT) {
      this.accumulator -= SIM_DT;
      this._tick(SIM_DT);
    }
    this._updateCamera(dt);
    this._updateEffects(dt);
    this._updateCrowd(dt);
    this._updateFx(dt);
    this._updateShow(dt);
    this._updateLighting(dt);
    this.atmoT += dt;
    updateAtmosphere(this.arena, dt, this.atmoT, this.excited, this._phoneLevel);
    updateRopes(this.arena, dt, this.fighters, this.atmoT);
    // The shared impulse profile (hitResolution: KO / heavy hits) leaves a one-shot gust
    // here; the banners' soft grid takes it and settles. Calm mode keeps them on the draft.
    updateBanners(this.arena.backdrop, this.atmoT, dt, this._calm() ? 0 : (this._bannerGust || 0));
    this._bannerGust = 0;
    if (this.props) updateProps(this.props, dt, this.fighters, this._propHooks);
    this._updateBlobShadows();
    this._updateMatWear(dt);
    if (this.fighters) {
      for (const f of this.fighters) {
        updateJiggles(f.rig, dt);
        this._updateTrail(f, dt);
        // Transient 'hurt' faces relax back to the resting expression.
        // KO'd fighters keep the dazed face under the result modal.
        if (f.expressionT > 0) {
          f.expressionT -= dt;
          if (f.expressionT <= 0 && f.state !== 'ko') {
            setExpression(f.rig, 'neutral');
          }
        }
      }
    }
    // While programs link in the background a render would block on them, so the
    // canvas keeps its last frame until the warm-up settles.
    if (this._compiling) return;
    beginGpuFrame(this.stage);
    this.composer.render();
    // The GPU's own frame time (r188 GPUTimer batched readback), for the adaptive tier (stageHost.js).
    const gpuMs = endGpuFrame(this.stage);
    this.gpuMs = gpuMs > 0 ? gpuMs : sampleGpuTime(this.stage, this.renderer);
    // Showtime modules that read the finished frame (replay grade, result glass).
    this._renderShow(performance.now());
    // The result shatter snapshots the frame, so it has the same constraint.
    if (this._shatterPending) this._shatterNow();
  }

  // ── Pause ───────────────────────────────────────────────────────────────

  /** Pause is allowed in 1P, training, and FFA once past the intro. */
  _canPause() {
    const m = this.options?.mode;
    return (m === '1p' || m === '2p' || !!this.training || !!this.ffa) && this.phase !== 'intro';
  }

  /**
   * Pause or resume (PoBrawl.setPaused, Escape/P, losing the window). Paused: no sim ticks, no
   * clock, the audio context suspended and the loop idle on its last frame; resuming restarts
   * the frame clock, so there is no dt spike. A request to pause outside _canPause is ignored.
   * Tells the page on every change (OnPauseChanged). Returns the state it landed in.
   */
  setPaused(on) {
    const want = !!on && !this.disposed && this._canPause();
    if (want === this.paused) return this.paused;
    this.paused = want;
    // Both ways, every held or queued key is dropped: nothing held into the menu keeps walking,
    // and a punch tapped under it does not fire on the resume. A pad still held presses again
    // on its next poll; a keyboard key wants a fresh press.
    this._releaseHeldInput();
    this.audio?.setPaused(want);
    if (!want) {
      // The first gesture of the session may have arrived while paused (see _resumeAudio).
      if (!this._audioKicked) this._resumeAudio?.();
    }
    try {
      this.dotnet?.invokeMethodAsync(this.ffa ? 'OnFfaPaused' : 'OnPauseChanged', want).catch(() => {});
    } catch { /* the page's reference is already disposed */ }
    // A champion's hold that ran out under the pause menu starts the next round on resume.
    if (!want && this.ffa && this.ffaResultPending) this._ffaNextRound();
    return want;
  }

  /**
   * Pause menu: run the bout back from the count, same corners and same CPU rung, without a
   * re-init. The training room just puts both fighters back on their marks.
   */
  restart() {
    const m = this.options.mode;
    if (this.disposed || !this.fighters || (m !== '1p' && m !== '2p')) return;
    this.setPaused(false);
    if (this.training) { this.resetTraining(); return; }
    this.resetMatch({ splash: false });
  }

  /** Let go of every held key: keyboards, pads and the online corner (which tells the server). */
  _releaseHeldInput() {
    for (const f of this.fighters || []) f.controller?.releaseAll?.();
    this.gamepads?.releaseAll();
    this.netInput?._onBlur?.();
  }

  _makeController(playerIndex, spawnedCharId = null) {
    const mode = this.options.mode;
    const difficulty = this.options.difficulty || 'medium';
    // Each AI controller also learns its charId so it can pull personality
    // additive AI knobs (HW Bush's blockP/baitP/punishP bump). The SPAWNED id wins
    // over options (it is the resolved one: an unknown id falls back to the first).
    const charIdForIndex = spawnedCharId ?? (playerIndex === 1
      ? this.options.p1Character
      : this.options.p2Character);
    // The training room (1P) claims the dummy's slot. Null means "not a training slot".
    const trainingController = this._trainingController(playerIndex);
    if (trainingController) return trainingController;
    // Online both corners are driven by the local rollback sim (netplay.js / rollbackSession.js).
    if (mode === 'online') return new NetController(playerIndex === this.options.localSide);
    const keys = (layout) => new KeyboardController(layout);
    if (mode === 'tournament') return new AiController(difficulty, this.rng, charIdForIndex);
    if (mode === 'ffa') {
      return this.options.human && spawnedCharId === 'bob'
        ? keys(1) : new AiController(difficulty, this.rng, charIdForIndex);
    }
    if (mode === '2p') return keys(playerIndex);
    return playerIndex === 1
      ? keys(1)
      : new AiController(difficulty, this.rng, charIdForIndex);
  }

  _disposeRig(root) {
    if (!root) return;
    const geos = new Set();
    const mats = new Set();
    root.traverse((o) => {
      if (o.userData?.shared || o.userData?.sharedGeo) return;
      if (o.geometry) geos.add(o.geometry);
      if (o.material) {
        for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
          if (m && !m.userData?.shared) mats.add(m);
        }
      }
    });
    for (const g of geos) g.dispose?.();
    for (const m of mats) m.dispose?.(); // cached face textures are kept alive in _faceTexCache
  }

  _spawnFighters(p1Char, p2Char) {
    if (this.fighters) {
      for (const f of this.fighters) {
        this._removeFighterPhysics(f);
        if (f.koRagdoll) f.koRagdoll.dispose();
        this._disposeRig(f.rig.root);
        this.scene.remove(f.rig.root);
        if (f.blob) {
          this.scene.remove(f.blob);
          f.blob.geometry.dispose();
          f.blob.material.dispose(); // texture is shared; disposed in dispose()
        }
        if (f.aoDisc) {
          this.scene.remove(f.aoDisc);
          f.aoDisc.geometry.dispose();
          f.aoDisc.material.dispose();
        }
        if (f.trail) {
          this.scene.remove(f.trail.mesh);
          f.trail.mesh.geometry.dispose();
          f.trail.mesh.material.dispose();
        }
        f.controller.dispose();
      }
    }

    // A fresh match starts on a clean canvas — the accumulated blood
    // stains belong to the fight that produced them. Not in the tournament:
    // there the ring keeps the tournament's bouts' blood, scuffs and sweat (cup.js).
    const keepWear = this.options.mode === 'tournament' || (this.match?.played ?? 0) > 0;
    if (!keepWear) this._clearBlood();
    // …and so do the scuffs, skids and sweat.
    if (this.matWear && !keepWear) this.matWear.clear();
    this._koDust = null;

    // Clear any arms torn off in the previous fight.
    if (this._pendingSevers) this._pendingSevers.length = 0;
    if (this._severedLimbs) {
      for (const l of this._severedLimbs) {
        if (l.arm) l.arm.dispose();
        for (const obj of [l.shoulder, l.elbow]) {
          if (!obj) continue;
          this.scene.remove(obj);
          obj.traverse((o) => {
            if (o.userData.shared) return; // blood.js wound caps share one geometry + material
            if (o.geometry) o.geometry.dispose();
            if (o.material) for (const m of Array.isArray(o.material) ? o.material : [o.material]) m.dispose();
          });
        }
      }
      this._severedLimbs.length = 0;
    }

    this.combat = new CombatPlay({ maxHealth: MAX_HP });

    const resolve = (id) => (CHARACTERS[id] ? id : CHARACTER_IDS[0]);
    const ids = this.ffa ? this._ffaCharIds() : [p1Char, p2Char];
    const spots = this.ffa ? this._ffaSpawnSlots(ids.length) : null;
    const mirror = !this.ffa && resolve(p1Char) === resolve(p2Char);
    this.fighters = ids.map((charId, slot) => {
      const index = slot + 1;
      const resolvedId = resolve(charId);
      // Wardrobe material tier. Build-time only, like the light count and for the
      // same reason: swapping a material's class means new shader programs for
      // every mesh wearing it, so it cannot chase a live tier change without a
      // recompile stall. Fighters ARE rebuilt between rounds, so a tier that
      // dropped mid-match is picked up at the next spawn.
      const rig = buildFighter(resolvedId, {
        physicalMaterials: Quality.settings().physicalMaterials,
      });
      if (mirror && index === 2) altKit(rig);
      // The ink edge and the blood, on the graphs every fighter shares (fighterFx.js).
      // Before the first render, so the warm-up compiles the finished materials.
      const bloodWear = applyFighterFx(rig);
      const inkUniforms = inkHandles(bloodWear);
      // Spawn on the same side as this fighter's HUD bar (SPAWN_X_BY_SIDE).
      const side = index === 1 ? 'left' : 'right';
      if (spots) {
        rig.root.position.set(spots[slot].x, 0, spots[slot].z);
        rig.root.rotation.y = spots[slot].yaw;
      } else {
        rig.root.position.set(SPAWN_X_BY_SIDE[side], 0, 0);
      }
      this.scene.add(rig.root);
      const playerId = `p${index}`;
      this.combat.addPlayer({ playerId, teamId: String(index) });

      const rigBody = createRootBody(this._physics.world, this._physics.materials,
        { x: rig.root.position.x, z: rig.root.position.z });

      // Soft contact shadow + ambient-occlusion disc. Two stacked planes:
      //   • blob — radial gradient that darkens and widens as the fighter
      //     drops; sells vertical grounding
      //   • aoDisc — a tight, near-pitch-black inner ring that hugs the
      //     planted foot. Reads as ambient occlusion, not cast shadow —
      //     sells horizontal contact (the fighter isn't floating).
      const blob = new THREE.Mesh(
        new THREE.PlaneGeometry(1.5, 1.5),
        new THREE.MeshBasicMaterial({
          map: this._makeBlobTexture(), transparent: true,
          opacity: 0.34, depthWrite: false,
        })
      );
      blob.rotation.x = -Math.PI / 2;
      blob.position.y = 0.055;
      this.scene.add(blob);

      // AO disc scales with mass — heavy fighters (LBJ mass 1.25) get a
      // visibly larger plant patch than light fighters (JFK mass 0.9).
      const aoR = 0.95 * Math.sqrt(rig.config.mass || 1.0);
      const aoDisc = new THREE.Mesh(
        new THREE.PlaneGeometry(aoR * 2, aoR * 2),
        new THREE.MeshBasicMaterial({
          map: this._makeBlobTexture({ inner: 'rgba(0,0,0,0.85)', outer: 'rgba(0,0,0,0)' }),
          transparent: true, opacity: 0.55, depthWrite: false,
        })
      );
      aoDisc.rotation.x = -Math.PI / 2;
      aoDisc.position.y = 0.056; // 1 mm above blob to avoid z-fight
      this.scene.add(aoDisc);

      return {
        index,
        playerId,
        // 'left' | 'right' — the side this fighter's HUD bar is drawn on and
        // the X they spawned at. Do not mutate after spawn.
        side,
        // Resolved character id (an unknown id falls back to the first — the
        // HUD reads it back via the OnMatchStart callback so the on-screen
        // names always match the actual fighters).
        charId: resolvedId,
        rig,
        // The ink-edge uniform objects for this rig's materials, so the
        // super cinematic can spike the edge to the character's accent colour
        // and let it fall back without re-walking the hierarchy every frame.
        inkUniforms,
        // This rig's shader values: ink edge, and the blood on its skin and clothes
        // (fighterFx.js; blood.js _bloody raises `wear`).
        bloodWear,
        // Stance offsets give each president a personal idle silhouette
        // (Trump's chin-up lean, Nixon's hunch) on top of the shared guard.
        animator: new Animator(rig.joints, rig.config.stance),
        controller: this._makeController(index, resolvedId),
        // Personality entrance — played under the "3 / 2 / 1 / FIGHT!" banner
        // during _startCountdown. Resolves to GUARD by the time FIGHT! fires.
        entranceKey: (CHARACTERS[charId] && CHARACTERS[charId].entrance) || 'salute',
        state: 'idle',
        stateT: 0,
        attack: null,
        hasHit: false,
        // ── Hold-to-charge ────────────────────────────────────────────
        chargeName: null,  // 'punch'|'kick' while state === 'charge'
        chargeAmt: 0,      // 0..1 charge drained out of `energy` while charging
        chargeMul: 1,      // damage/knockback multiplier of the current swing
        energy: ENERGY_DEFAULT, // 0..1 strike power AND stamina (see the ENERGY_* block)
        gassed: false,     // true while under the floor: no punch, no kick (see _canAttack)
        // ── Both hands (combat.js pickPunchArm) ───────────────────────
        strike: null,       // 'punch' | 'punchL' | 'kick': hitbox set + track of the live swing
        armMul: 1,          // damage multiplier of that swing's hand (jab / cross)
        lastPunchArm: null, // 'L' | 'R' of the previous punch
        lastPunchT: -99,    // engine time it was thrown
        // ── The canvas (knockdown.js) ─────────────────────────────────
        daze: 0,              // fills on landed hits, drains fast; full = knocked down
        dazeImmuneUntil: -99, // no daze builds until this time (just got up)
        getupTime: 0,         // seconds this rise takes (hurt legs add to it)
        wakeStrike: null,     // 'punch' | 'kick' pressed on the way up
        // ── Guard timing (see the PERFECT_GUARD_* block) ──────────────
        // Engine time the guard last went UP. Every route into the 'block'
        // state stamps it, and _applyHit compares it against the moment the
        // strike connects to tell a read from a camp. -99 so a fighter who has
        // not guarded yet can never score a perfect one off the initialiser.
        guardAt: -99,
        blockStunT: 0,     // frozen out of our own recovery by the guard we hit
        counterUntil: -99, // perfect guard armed a bonus swing until this time
        // ── Grab and taunt (constants.js GRAB / TAUNT) ────────────────
        grabHit: false,      // this grab has landed: the short recovery applies
        grabBack: false,     // held away as it started: throw them behind us
        wakeSwing: false,    // the live swing was pressed on the way up off the canvas
        tauntCdUntil: -99,   // no new taunt before this time

        // The super meter is NOT here: it lives on `personality.superMeter`.
        // Don't add a copy on the fighter — the HUD and AI would bind to it.
        // ── Per-round scorecard ───────────────────────────────────────
        // Counters for the end-of-fight recap and the on-screen combo readout.
        // Every round (including a best-of-3 rematch) goes through
        // _spawnFighters, so initialising here IS the per-round reset.
        // Shape: rounds.js blankStats (the recap, the feats and the corner's advice read it).
        stats: blankStats(),
        comboN: 0,      // consecutive landed hits inside COMBO_WINDOW
        comboT: -99,    // engine time of this fighter's last landed hit
        chargeCued: false, // full-charge audio cue fired
        chargeSparkT: 0,   // spark-mote emission timer
        // ── Momentum + weight ─────────────────────────────────────────
        vel: new THREE.Vector3(),
        targetVel: new THREE.Vector3(),
        knockback: new THREE.Vector3(),
        // ── Per-region damage ─────────────────────────────────────────
        regionDmg: { head: 0, torso: 0, arms: 0, legs: 0 },
        // ── Dismemberment ─────────────────────────────────────────────
        // Which arm sides ('L'/'R') have torn off, plus the still-bleeding
        // stumps that pump in time with the heart. See _severArm / blood.js.
        armsLost: new Set(),
        stumps: [],
        // 0..1 sweat built over the round (blood.js _tickSweat).
        sweat: 0,
        // ── Misc ──────────────────────────────────────────────────────
        idleT: this.rng.random() * 10,
        speedAmt: 0,
        // Facial expression timer: >0 while a transient 'hurt' face is held.
        expressionT: 0,
        // Rotational knockback: yaw angular velocity + accumulated offset
        // layered on top of the hard-set facing (see the yaw-track block).
        spinVel: 0,
        spinYaw: 0,
        // Skid/landing ground-reaction state.
        _skidT: 0,
        _wasSkidding: false,
        // ── Personality state (per-president Punch-Out!! pattern) ──────
        // Runtime counters that personalities data above refer to. Reset on
        // match restart via _resetPersonalities below.
        // Off online: every personality effect that moves HP (reflect, flourishes, supers) would
        // move HP the server never moved. BOB has none either way.
        personality: makePersonalityState(this.options.mode === 'online' ? null : resolvedId),
        // Slow effect (Biden charge hit): applies a moveMul to the body for
        // a few seconds. Read in the _tickFighting mobility pass.
        slowUntil: 0,
        slowMul: 1.0,
        // Block-reduce nudge (Nixon "Tricky Dick"): on the next commit dirty
        // hit, the defender's block absorbs `dirtyBlockFraction` less.
        dirtyBlockReduce: 0,
        hpCur: MAX_HP,
        // Impact feedback: cartoon squash timer (shape only — per user request
        // the model's colors never change on hits or KO).
        squashT: 0,
        // Soft contact-shadow mesh (tracks the hips each frame).
        blob,
        // AO disc: mass-tinted "planted foot" patch. Tighter than blob,
        // never widens with drop — it just anchors the fighter to the floor.
        aoDisc,
        // Additive swing ribbon following the striking limb.
        trail: this._makeTrail(),
        // Track the last frame's windup flag for the AI to read.
        lastWasWindup: false,
        // Rigid-body ragdoll — the cannon-es skeleton used for the KO.
        // Built lazily (pendingKO), outside world.step.
        koRagdoll: new CannonRagdoll(this._physics.world, this._physics.materials.ragdoll, rig),
        pendingKO: null,
        // Kinematic cannon body for shoving ragdolls/props; null once KO'd.
        rigBody,
      };
    });
    if (this.ffa) this.fighters.forEach((f, i) => this._ffaDecorate(f, this.ffaRoster[i]));
    if (!this.ffa && this.arena) {
      const rungIdx = Math.max(0, CHARACTER_IDS.indexOf(this.fighters[1]?.charId));
      applyRungTheme(this.arena, rungIdx);
    }
    this.hudDirty = true;
    this.hudTimer = 0;
    // Tell the HUD which characters actually spawned so the left/right names
    // match the fighters (an unknown id resolves to a different one).
    if (this.dotnet && !this.ffa) {
      this.dotnet.invokeMethodAsync('OnMatchStart',
        this.fighters[0].charId, this.fighters[1].charId).catch(() => {});
      // Whether this match is a training session, so the page can drop the
      // ladder chrome. Its own call rather than a third OnMatchStart argument:
      // interop fails silently on an arity change.
      this.dotnet.invokeMethodAsync('OnTrainingState', !!this.training).catch(() => {});
    }
  }

  /** Pairs of standing fighters close enough to need pushing apart (both corners in a 1v1). */
  _separationPairs() {
    if (!this.ffa) return [this.fighters];
    const out = [];
    const fs = this.fighters.filter((f) => f.alive);
    for (let i = 0; i < fs.length; i++) {
      const p = fs[i].rig.root.position;
      for (let j = i + 1; j < fs.length; j++) {
        const q = fs[j].rig.root.position;
        const reach = (fs[i].state === 'down' || fs[j].state === 'down')
          ? DOWN_CAPSULE_HALF + DOWN_CAPSULE_RADIUS
          : MIN_SEPARATION;
        if (Math.abs(p.x - q.x) < reach && Math.abs(p.z - q.z) < reach) out.push([fs[i], fs[j]]);
      }
    }
    return out;
  }

  _hp(f) {
    return Math.max(0, Math.round(this.combat.getPlayer(f.playerId).health));
  }

  _notifyKoPhase(active) {
    const next = !!active;
    if (this._koPhaseNotified === next) return;
    this._koPhaseNotified = next;
    try { this.dotnet?.invokeMethodAsync('OnKoPhase', next).catch(() => {}); } catch { /* disposed */ }
  }

  _startCountdown() {
    this.phase = 'countdown';
    this.phaseT = 0;
    this._show('countdown');
    this.clock = 0;
    this.winner = 0;
    // Rebuild the corner crate stacks so each round opens with an intact ring.
    // The tournament restacks only what survived: broken crates stay broken all night.
    if (this.props) resetProps(this.props, { keepBroken: this.options.mode === 'tournament', rung: this.options?.rung ?? 0 });
    this._notifyKoPhase(false);
    // Drop the previous round's floating numbers and combo badges.
    this._clearFx();
    this._clearSpectacle();
    // Land the previous match's celebrant before the fresh countdown.
    if (this.celebrant) this.celebrant.rig.root.position.y = 0;
    this.celebrant = null;
    this.pendingCelebration = null;
    this.celebrationT = 0;
    this.timeScale = 1;
    this._setCameraMode('normal', { force: true });
    this.cameraModeT = 0;
    // A super fired on the last frame of the previous round would otherwise
    // still own timeScale and the camera into this countdown.
    this._superT = 0;
    this._superFighter = null;
    // Re-arm the PA count; without this the new round's "3" matches the
    // remembered value and the announcer sits out the whole countdown.
    this._lastCount = null;
    this._resetCommentary();
    // Snap the boom back to the canonical +Z side before the round starts.
    // The KO cinematic swings the camera to the −Z side and the spring
    // camera keeps whatever side it's on, so without this the next round is
    // filmed from behind and P1 renders on the right, against its HUD name.
    this._snapCameraToFraming();
    // Kick the personality entrance for each fighter. The track lasts ~1.5 s
    // (3-4 keyframes); the countdown is 3.7 s, so the entrance resolves to
    // GUARD before FIGHT! fires and the match starts clean.
    if (this.fighters) {
      for (const f of this.fighters) {
        f.roundKnockdowns = 0;
        f.groggyT = 0;
        f.groggyMax = 0;
        f.downProgress = 0;
        f.downStruggle = null;
        f.refCount = undefined;
        f.animator?.setGroggy?.(0);
        if (f.animator && f.entranceKey) f.animator.play(f.entranceKey);
      }
      // Period-appropriate chiptune intro for the opponent (P2). Plays on
      // introGain while the music loop ducks; fades back up after ~5 s.
      if (this.audio && this.fighters[1]) {
        this.audio.playIntroTheme(this.fighters[1].charId);
      }
    }
    this._setBanner('3');
    this._dangerPushed = -1;
  }

  /**
   * Opening VS splash for an engine's first match: the same card
   * resetMatch shows between rounds, then the countdown. The fighters idle under
   * it — phase 'intro' matches none of _tick's branches, so nothing fights,
   * scores or times out until the countdown takes over.
   */
  _beginWithSplash(p1Char, p2Char, label) {
    this.phase = 'intro';
    this.phaseT = 0;
    this.clock = 0;
    this.winner = 0;
    this._snapCameraToFraming();
    this._showSplash(p1Char, p2Char, SPLASH_HOLD_MS, label);
    const hold = this._introHold();
    // Online the server's pre-roll starts the count (netplay.js applyNet), so both screens say
    // "FIGHT!" on the same tick.
    if (this.options.mode === 'online') return;
    this._armSplashTimer(hold);
  }

  // Close the splash into the countdown once the hold has run AND the shader warm-up
  // has settled. The phase check drops a stale timer (netplay or a newer reset took over).
  _armSplashTimer(hold) {
    clearTimeout(this._splashTimer);
    this._splashTimer = setTimeout(() => this._ready.then(() => {
      if (this.disposed || this.phase !== 'intro') return;
      this._hideSplash();
      this._startCountdown();
    }), hold);
  }

  /**
   * Speak the ring introduction, if one is waiting, and return how long the VS splash should
   * hold so the line finishes before "3" (the count cancels whatever the PA is saying).
   */
  /**
   * A knockout bracket cannot advance a draw, so a tournament bout always has a winner at the
   * bell: more health; level health goes to the higher seed (the page's `higherSeed`), and
   * without one to more hits landed, then the bigger single hit, then a seeded coin.
   */
  _tournamentDecision(h1, h2) {
    if (h1 !== h2) return h1 > h2 ? 1 : 2;
    // A level bout goes to the higher seed (the tournament standard; the page sends it, cup.js).
    const seeded = this._cup?.higherSeed;
    if (seeded === 1 || seeded === 2) return seeded;
    const [a, b] = this.fighters.map((f) => f.stats);
    if (a.hits !== b.hits) return a.hits > b.hits ? 1 : 2;
    if (a.biggestHit !== b.biggestHit) return a.biggestHit > b.biggestHit ? 1 : 2;
    return this.rng.random() < 0.5 ? 1 : 2;
  }

  _introHold() {
    const line = this._introLine;
    this._introLine = null;
    if (!line || this.training) return SPLASH_HOLD_MS;
    // Keep the caption up long enough to read into the countdown, without stalling the VS splash for 7 s.
    const words = String(line).split(/\s+/).length;
    const hold = Math.min(2200, Math.max(SPLASH_HOLD_MS, 500 + words * 120));
    const captionSecs = Math.min(7, Math.max(3.2, 0.6 + words * 0.32));
    this._caption(line, captionSecs);
    return hold;
  }

  // Compile every GPU program the current scene needs, then reset the frame
  // clock. three compiles a material's shader lazily, on its first render;
  // with this many distinct materials (arena + backdrop + crowd + props + two
  // freshly built fighters + the whole post chain) that lands as one long
  // stall on the first animated frame of a match, which also starves the
  // music scheduler past its lookahead. Warming up here spends the same
  // time, but before the clock starts / behind the round splash.
  //
  // compileAsync links the scene's programs without blocking the page
  // (KHR_parallel_shader_compile); the loop skips rendering until it settles.
  // Then one render with the passes the match switches on later (afterimage
  // smear, KO rack focus) compiles those too, instead of on the frame they appear.
  // Returns (and stores as _ready) a promise that settles when it is done.
  _warmupRender() {
    this._compiling = true;
    // A newer warm-up (boot, then the first bout's reset) supersedes this one: only the
    // latest may hand the loop back, or the frame after an early finish builds the rest
    // of the scene synchronously.
    const run = this._warmupRun = (this._warmupRun || 0) + 1;
    // The builds below starve the frame loop; that is not the GPU being slow (visualRuntime).
    try { VisualRuntime.holdQuality(30000); } catch { /* chrome, never the game's problem */ }
    // compile() only walks visible objects, and much of the scene waits hidden until
    // it is needed (strike trails, shock rings, flash bulbs, the shader keepers). Show
    // them for the synchronous compile pass inside the call, then hide them again.
    const hidden = [];
    this.scene.traverse((o) => { if (!o.visible) { hidden.push(o); o.visible = true; } });
    // Compile against the composer's buffer, where RenderPass draws the scene. With no
    // target bound, three builds the on-screen variants (tone mapping + sRGB output
    // baked in), which the composer never uses, and the real ones still compile on
    // first draw.
    const prevTarget = this.renderer.getRenderTarget();
    this.renderer.setRenderTarget(this.composer.readBuffer);
    let compiled;
    try {
      // The shared warm-up: compileAsync raced against a short cap so a cold GPU driver
      // never leaves the arena blank for 8 seconds; remaining materials compile on first use.
      compiled = warmup(this.renderer, this.scene, this.camera, { render: false, timeoutMs: 2500 });
    } catch (e) {
      compiled = Promise.reject(e);
    } finally {
      this.renderer.setRenderTarget(prevTarget);
      for (const o of hidden) o.visible = false;
    }
    this._ready = compiled.catch(() => {}).then(() => {
      if (run !== this._warmupRun) return this._ready;
      this._compiling = false;
      // Judge frames again once the first real ones have gone by.
      try { VisualRuntime.holdQuality(2500, true); } catch { /* as above */ }
      if (this.disposed) return;
      const transient = [this.afterimage, this.rackFocus?.pass].filter((p) => p && !p.enabled);
      try {
        for (const p of transient) p.enabled = true;
        this.composer.render();
      } catch { /* best effort — never block the match on the warm-up */ }
      for (const p of transient) p.enabled = false;
      // Don't bill the warm-up to the simulation: the next frame's dt is
      // measured from here, and no catch-up ticks are owed.
      this.accumulator = 0;
    });
    return this._ready;
  }

  /**
   * The next bout on the same engine (PoBrawl.next / matchup / restart): fresh fighters from
   * options, then the VS splash and the count. `splash: false` (the pause menu's restart) goes
   * straight back to the count once the new rigs have compiled.
   */
  resetMatch({ splash = true, nextRound = false } = {}) {
    // Out of 'result' (or a paused fight) at once, before anything below can tick.
    this.setPaused(false);
    // A new bout starts a new best-of-three; only the engine's own round break keeps the score.
    this._roundBreak = false;
    if (!nextRound) {
      this.match = this._roundsMode() ? newMatch() : null;
      this._matchFeats = [new Set(), new Set()];
      this._hideCorner();
    }
    this.phase = 'intro';
    this.phaseT = 0;
    this.hitstopT = 0;
    this.timeScale = 1;
    this._show('reset');
    const p1 = this.options.p1Character, p2 = this.options.p2Character;
    // A tier change deferred mid-match lands here, ahead of the warm-up that compiles it.
    if (this._qualityDirty) this._applyQuality();
    this._spawnFighters(p1, p2);
    if (this.ffa) this._ffaRoundStarted();
    this._initTraining();
    this._renderTrainingHud();
    // New rigs mean new materials: compile them under the splash rather than
    // on the countdown's first frame.
    this._warmupRender();
    if (!splash) {
      this._setBanner('');
      this._snapCameraToFraming();
      this._armSplashTimer(0);
      return;
    }
    // Show the inter-round splash, then start the countdown once it's
    // faded in. The splash doubles as a brief loading screen — the new
    // match's physics + arena are ready under it, so the transition reads
    // as "next round" rather than "page reload".
    this._showSplash(p1, p2, SPLASH_HOLD_MS);
    // The tape rewinds into the next fight under the splash (spectacle.js).
    this._rewindT = REWIND_SEC;
    this.audio?.rewind(REWIND_SEC);
    this._armSplashTimer(this._introHold());
  }

  _showSplash(p1Char, p2Char, holdMs, label = null) {
    const p1 = CHARACTERS[p1Char]?.name ?? p1Char;
    const p2 = CHARACTERS[p2Char]?.name ?? p2Char;
    // `label` is the first match's heading (_beginWithSplash); rounds after it get the generic one.
    // The tournament page names every bout ('QUARTERFINAL 2 OF 4') through PoBrawl.matchup.
    label ||= this.training ? 'TRAINING'
      : this._roundLabel ? this._roundLabel
      : this.match ? roundLabel(this.match)
      : 'NEXT ROUND';
    this.splash.querySelector('.pb-splash__round').textContent = label;
    this.splash.querySelector('.pb-splash__p1').textContent = p1;
    this.splash.querySelector('.pb-splash__p2').textContent = p2;
    this.splash.classList.remove('pb-splash--instant');
    this.splash.classList.add('pb-splash--visible');
    // Riser into a boom timed to the cards slamming together.
    this.audio?.vsSting();
  }

  // The names FLY into the HUD. With the View Transitions API the splash's
  // two name spans and the page's two .pb-hp-name labels swap a shared
  // view-transition-name across the DOM update, so the browser morphs each name
  // from the centre card to its health bar. Only one element per name may carry
  // it at a time, which is why it moves from the splash to the HUD INSIDE the
  // update callback. Without the API (Firefox, Safari < 18), under reduced
  // motion, or if the HUD is not on the page, the splash just fades.
  _hideSplash() {
    const splash = this.splash;
    if (!splash.classList.contains('pb-splash--visible')) return;
    const huds = this.container.parentElement?.querySelectorAll('.pb-hp-name') || [];
    const names = [splash.querySelector('.pb-splash__p1'), splash.querySelector('.pb-splash__p2')];
    const vt = window.PoViewTransition;
    if (!vt?.canTransition({ requireVisible: true }) || huds.length < 2 || motionReduced()) {
      splash.classList.remove('pb-splash--visible');
      return;
    }
    ensureViewTransitionStyle();
    vt.run(() => {
      names[0].style.viewTransitionName = '';
      names[1].style.viewTransitionName = '';
      huds[0].style.viewTransitionName = 'pb-name-1';
      huds[1].style.viewTransitionName = 'pb-name-2';
      // The new state must have the splash fully gone, not mid-fade — the
      // root cross-fade is what fades it.
      splash.classList.add('pb-splash--instant');
      splash.classList.remove('pb-splash--visible');
    }, {
      requireVisible: true,
      onBefore: () => {
        names[0].style.viewTransitionName = 'pb-name-1';
        names[1].style.viewTransitionName = 'pb-name-2';
      },
      onFinally: () => {
        huds[0].style.viewTransitionName = '';
        huds[1].style.viewTransitionName = '';
        names[0].style.viewTransitionName = '';
        names[1].style.viewTransitionName = '';
      },
    });
  }

  // ── simulation ──────────────────────────────────────────────────────────

  _tick(dt) {
    // The instant replay (replay.js) owns the rigs and the camera: the sim holds still under it.
    if (this.phase === 'replay') return;
    // The sim clock every timed personality effect is written against.
    this.t += dt;
    this.phaseT += dt;
    if (this.ffa) this._ffaTick(dt);

    if (this.phase === 'countdown') {
      const remaining = 3 - Math.floor(this.phaseT);
      this._setBanner(remaining > 0 ? String(remaining) : 'FIGHT!');
      // The bell at zero. Edge-triggered off the banner value rather than a timer of
      // its own, so it can never drift out of step with the number on screen.
      if (remaining !== this._lastCount) {
        this._lastCount = remaining;
        if (remaining <= 0) {
          // The banner already says FIGHT! (no caption under it); the jumbotron echoes it in-world.
          this._jumboCaption('FIGHT', 1.4);
          this.audio?.bell?.(0.95);
          this.audio?.crowdSwell(0.85);
        }
      }
      if (this.phaseT >= 3.7) {
        this.phase = 'fighting';
        this._hideCorner();
        this._show('fight');
        this.combat.startGame();
        this._setBanner('');
      }
    } else if (this.phase === 'fighting') {
      this.clock += dt;
      // The free-for-all keeps fighting over the fallen: their ragdolls are built and driven here.
      if (this.ffa) this._buildPendingKO();
      this._tickFighting(dt);
      if (this.ffa) this._tickKoFall(dt);
      this._tickCombos();
      this._tickCommentary();
      // The training room has no clock.
      if (this.training) this._tickTraining();
      // Online the server rings the bell (netplay.js _tickNet), on its own clock.
      // The free-for-all has no bell: past the clock it goes to overtime (ffaMode.js).
      if (!this.training && !this.online && !this.ffa && this.clock >= TIME_LIMIT && this.phase === 'fighting') {
        const someoneDown = this.fighters.some((f) => f.state === 'down');
        if (someoneDown) {
          this.audio?.bell?.(1.1);
          this._showRefCount?.('BELL', { urgent: true, subtitle: 'SAVED BY THE BELL!' });
          for (const f of this.fighters) { f.downStruggle = null; f.refCount = undefined; }
        }
        const h1 = this._hp(this.fighters[0]), h2 = this._hp(this.fighters[1]);
        // Decision on health. A clear health lead wins; bars within DRAW_HP_BAND
        // of each other is a DRAW.
        const margin = Math.abs(h1 - h2);
        let winner;
        if (this.options.mode === 'tournament') winner = this._tournamentDecision(h1, h2);
        else if (margin <= DRAW_HP_BAND) winner = 0;   // too close to call
        else winner = h1 > h2 ? 1 : 2;
        // 'TIME!' is the flash on the way out, not the final word: _endMatch
        // calls _reportResult synchronously and that sets the real banner —
        // 'DRAW' for winner 0, '<NAME> WINS!' otherwise.
        this._endMatch(winner, someoneDown ? 'SAVED BY THE BELL!' : 'TIME!');
      }
    } else if (this.phase === 'ko') {
      // Build any pending rigid-body ragdoll now — we're guaranteed to be
      // outside cannon's step here, so body removal/creation is safe.
      this._buildPendingKO();
      this._buildPendingSevers();
      if (this._physics) stepWorld(this._physics.world, dt);
      this._tickKoFall(dt);
      if (this.phaseT >= 1.4) {
        this.timeScale = 1;
        // The instant replay (replay.js) runs between the fall and the result when it
        // can, and calls _koResult itself once it is done.
        // A round that leaves the match open goes straight to the break: the replay
        // is for the knockout that ends it.
        if (!this._roundDecides(this.winner) || !this._replayBegin?.()) this._koResult();
      }
    } else if (this.phase === 'result') {
      this._buildPendingKO();
      this._buildPendingSevers();
      if (this._physics) stepWorld(this._physics.world, dt);
      this._tickKoFall(dt);
      this._tickCelebration(dt);
      // Between rounds (cinematics.js _roundOver): hold on the round's winner, then go again.
      if (this._roundBreak && this.phaseT >= ROUND_BREAK_SECS) this._nextRound();
    }

    // Hit-pause countdown: skip sim while paused but still advance render rate later.
    if (this.hitstopT > 0) {
      this.hitstopT = Math.max(0, this.hitstopT - dt);
    }
    if (this._clashCooldown > 0) this._clashCooldown -= dt;

    for (const f of this.fighters) {
      f.idleT += dt;
      this._updatePosture(f, this._opponentOf(f), dt);
      // Per-fighter personality evaluation only while actively fighting so
      // startup buffs (FDR) don't expire during countdown.
      if (this.phase === 'fighting') {
        this._tickPersonalities(f, dt);
        this._tickClintonFlourish(f, dt);
      }
      f.animator.update({
        dt, speed: f.speedAmt, idleT: f.idleT,
        root: f.rig.root,
        vel: _animVel.set(f.vel.x + f.knockback.x, 0, f.vel.z + f.knockback.z),
      });
      f.animator.decayLean(dt);
      f.hpCur = this._hp(f);
      if (f.hpCur < f.stats.lowHp) f.stats.lowHp = f.hpCur;

      // Cartoon squash: compress the whole body for a couple of frames on impact.
      if (f.squashT > 0) {
        f.squashT = Math.max(0, f.squashT - dt);
        const q = f.squashT / 0.14;
        const s = q * q * 0.2;
        f.rig.joints.hips.scale.set(1 + s * 0.8, 1 - s, 1 + s * 0.8);
      }

      // Bleeding stumps and the sweat a round builds up (blood.js).
      this._tickStumps(f, dt);
      this._tickSweat(f, dt);
    }

    // Drive music tension from the lower of the two HPs (0..1 → 0..1).
    if (this.fighters && this.fighters.length) {
      const low = Math.min(...this._duo().map((f) => f.hpCur)) / MAX_HP;
      this.audio.setMusicTension(1 - low);
    }

    // Audio-reactive bloom: every SFX call nudges the AudioBus envelope;
    // here we decay it and pulse UnrealBloomPass strength so each impact
    // glows brighter for ~150 ms. Base 0.32, peak +0.6, eased back via
    // exp-decay (k ≈ 7.5 in audio.tick).
    if (this.audio && typeof this.audio.tick === 'function') this.audio.tick(dt);
    if (this.bloomPass) {
      const env = (this.audio && this.audio.getEnvelope) ? this.audio.getEnvelope() : 0;
      const target = env * 0.45;
      const k = 1 - Math.exp(-dt * 18);
      this._audioBloom = (this._audioBloom || 0) + (target - (this._audioBloom || 0)) * k;
    }

    this._pushHud(dt);
  }

  _tickFighting(dt) {

    // Skip sim while in hit-pause.
    if (this.hitstopT > 0) return;

    // Strikes that reach their active frames this tick are queued by
    // _tickFighter and resolved after BOTH fighters have ticked. Resolving them
    // inline handed every same-frame trade to P1: his hit put P2 in hitstun
    // before P2's own active frame was ever tested. Online keeps the inline
    // path — the server already rules on each swing (netplay.js).
    this._pendingHits = this.online ? null : [];

    for (const f of this.fighters) {
      // The fallen of a free-for-all lie where they dropped.
      if (this.ffa && !f.alive) continue;
      if (f.blockStunT > 0) {
        f.blockStunT = Math.max(0, f.blockStunT - dt);
        f.vel.multiplyScalar(0.2);
        f.knockback.multiplyScalar(0.25);
      }
      const opp = this._opponentOf(f);
      const ctx = this._aiContext(f, opp, dt);
      let intent = f.controller.update(ctx);
      if (this.ffa) intent = this._ffaGateIntent(f, intent);
      if (f.blockStunT > 0) {
        intent = { ...intent, punch: false, kick: false, block: false, side: 0, taunt: false };
      }
      // ── Nixon "I Am Not a Crook" eye-gouge / Ford "PARDON ME" ───────
      // Block presses drop with the blind window's miss rate
      // (f._inputBlindMissRate, 30% Nixon / 60% Ford). Rolled ONCE per blind
      // window: a per-tick roll strobed the guard, and every re-raise restamped
      // guardAt — so the gouge handed its victim free PERFECT guards.
      if (f._inputBlindUntil && this.t < f._inputBlindUntil) {
        if (f._blindRolledFor !== f._inputBlindUntil) {
          const missRate = f._inputBlindMissRate
            || PERSONALITIES.nixon?.oncePerRound?.blindMissRate
            || 0.30;
          f._blindRolledFor = f._inputBlindUntil;
          f._blindDropsGuard = this.rng.random() < missRate;
        }
        if (f._blindDropsGuard) intent = { ...intent, block: false };
      }
      // ── W Bush "Decider Mode" freeze: stall out his attacking moves ──
      if (f.controller?.__freezeUntil && this.t < f.controller.__freezeUntil) {
        intent = { ...intent, punch: false, kick: false, side: 0, taunt: false };
      }
      this._tickFighter(f, opp, intent, dt);
      if (this.online) this._netDeadline(f, opp);
      // Super meter fills passively by taking damage (see _tickSuperMeter).
      // Drain any activated super state, decay swing-counted supers.
      this._tickSuperMeter(f, opp, dt);
    }

    // Resolve this tick's strikes. Both were tested against the same frame,
    // so two swings that connect together both land — a true trade. _tryHit
    // skips a swing whose thrower the first strike already knocked out.
    const pending = this._pendingHits;
    this._pendingHits = null;
    if (pending) {
      for (const [atk, def, attack] of pending) {
        if (!atk.hasHit) this._tryHit(atk, def, attack);
      }
    }

    if (this.online) this._tickNet(dt);

    // ── Ring clamp + cannon-es physics step ────────────────────────
    // 1. Clamp each fighter inside the ring (still the engine's job — cannon
    //    wouldn't otherwise know about the arena boundary). A fighter thrown
    //    hard into the boundary rebounds off the ropes instead of sticking.
    for (const f of this.fighters) {
      const pos = f.rig.root.position;
      const rawX = pos.x, rawZ = pos.z;
      pos.x = THREE.MathUtils.clamp(rawX, -RING_HALF, RING_HALF);
      pos.z = THREE.MathUtils.clamp(rawZ, -RING_HALF, RING_HALF);
      // Elastic rope rebound: the ropes catch a launched fighter and spring
      // them back INTO the ring. Restitution ramps 0.55 → 0.9 with incoming
      // speed, so harder impacts snap back harder.
      if (pos.x !== rawX && Math.abs(f.knockback.x) > 1.2) {
        const speed = Math.abs(f.knockback.x);
        const power = Math.min(2.6, speed / 3.5);
        const restitution = THREE.MathUtils.clamp(0.55 + speed * 0.05, 0.55, 0.9);
        f.knockback.x *= -restitution;
        f.animator.applyLean(0, rawX > 0 ? 0.4 : -0.4);
        f.animator.applyReaction('torso', -3, 0, 0);
        twangRope(this.arena, 'x', rawX > 0 ? 1 : -1, power);
        this.audio.prop({ material: 'rope', power, worldPos: pos });
        this.audio.ropeCreak?.(Math.min(1, power / 2.2), pos);
        if (power > 1.8) this._kickRig(0.25, pos.x, pos.z);
      }
      if (pos.z !== rawZ && Math.abs(f.knockback.z) > 1.2) {
        const speed = Math.abs(f.knockback.z);
        const power = Math.min(2.6, speed / 3.5);
        const restitution = THREE.MathUtils.clamp(0.55 + speed * 0.05, 0.55, 0.9);
        f.knockback.z *= -restitution;
        f.animator.applyLean(rawZ > 0 ? -0.4 : 0.4, 0);
        f.animator.applyReaction('torso', -3, 0, 0);
        twangRope(this.arena, 'z', rawZ > 0 ? 1 : -1, power);
        this.audio.prop({ material: 'rope', power, worldPos: pos });
        this.audio.ropeCreak?.(Math.min(1, power / 2.2), pos);
        if (power > 1.8) this._kickRig(0.25, pos.x, pos.z);
      }

      // Turnbuckle hazard: a fighter knocked into a CORNER takes bonus
      // damage and is flung back toward ring-center harder than a plain rope
      // bounce. Cooldown-gated so a body wedged in the corner isn't shredded.
      f._cornerCd = Math.max(0, (f._cornerCd || 0) - dt);
      const inCorner = Math.abs(pos.x) > RING_HALF - 0.5 && Math.abs(pos.z) > RING_HALF - 0.5;
      const cornerKb = Math.hypot(f.knockback.x, f.knockback.z);
      if (inCorner && cornerKb > 3.0 && f._cornerCd === 0 && f.state !== 'ko') {
        f._cornerCd = 0.6;
        const sx = Math.sign(pos.x) || 1, sz = Math.sign(pos.z) || 1;
        const tox = -sx / Math.SQRT2, toz = -sz / Math.SQRT2; // toward center
        f.knockback.x = tox * cornerKb * 0.7;
        f.knockback.z = toz * cornerKb * 0.7;
        f.animator.applyReaction('torso', -3.5, 0, 0);
        this._propHooks.onChip(f, Math.min(4, cornerKb - 3.0), tox, toz);
        const pv = new THREE.Vector3(sx * (RING_HALF + 0.1), 1.0, sz * (RING_HALF + 0.1));
        this._spawnSparks(pv, sx < 0 ? 0xff5a4a : 0x4a7dff, 10, 2.2);
        this.audio.impact({ power: 1.3, worldPos: pv });
        this.audio.prop({ material: 'steel', power: 1.2, worldPos: pv });
        this._kickRig(0.6, pv.x, pv.z);
      }

      // ── Ground reaction: skids and landings ────────────────────────
      // Heavy knockback drags the feet: kick up canvas dust along the
      // slide, then a landing squash when the body finally grips.
      const kb = Math.hypot(f.knockback.x, f.knockback.z);
      if (kb > 3.2 && f.state !== 'ko') {
        f._wasSkidding = true;
        f._skidT -= dt;
        if (f._skidT <= 0) {
          f._skidT = 0.05;
          this.audio?.footworkGrain?.(Math.min(1, kb / 8), Math.min(1, (kb - 2.5) / 6), pos);
          this._spawnParticle(
            pos.x + (this.rng.random() - 0.5) * 0.25, 0.1,
            pos.z + (this.rng.random() - 0.5) * 0.25,
            -f.knockback.x * 0.12, 0.7 + this.rng.random() * 0.6, -f.knockback.z * 0.12,
            0x8a8fb8, 0.4, -2.5);
        }
      } else if (f._wasSkidding && kb < 1.6) {
        // The slide grips: compress into the landing.
        f._wasSkidding = false;
        f.squashT = Math.max(f.squashT, 0.12);
      }
    }

    // 2. Sync cannon bodies to current rig transforms BEFORE stepping so
    //    the solver sees the fighter where the controllers put them.
    if (this._physics) {
      for (const f of this.fighters) {
        if (f.state !== 'ko' && f.rigBody) syncRigRoot(f.rigBody, f);
      }
      stepWorld(this._physics.world, dt);
      this._checkClash();
      // Arms torn off by this tick's hits get their bodies built here,
      // outside world.step.
      this._buildPendingSevers();

      // 3. Push-apart via cannon-es contact events: translate standing roots by
      //    half the overlap along the contact normal; downed fighters stay planted.
      for (const f of this.fighters) {
        if (f.state !== 'ko' && f.state !== 'down' && f.rigBody) {
          for (const c of this._physics.world.contacts) {
            const a = c.bi, b = c.bj;
            if (a === f.rigBody || b === f.rigBody) {
              const other = a === f.rigBody ? b : a;
              if (!other.userData || other.userData.kind !== 'rigRoot') continue;
              const dx = f.rigBody.position.x - other.position.x;
              const dz = f.rigBody.position.z - other.position.z;
              const d = Math.hypot(dx, dz) || 1e-4;
              const overlap = (f.rigBody.shapes[0].radius +
                              other.shapes[0].radius) - d;
              if (overlap > 0) {
                const nx = dx / d, nz = dz / d;
                const push = overlap * 0.5;
                f.rigBody.position.x += nx * push;
                f.rigBody.position.z += nz * push;
                other.position.x -= nx * push;
                other.position.z -= nz * push;
              }
            }
          }
        }
      }

      // 3b. Cannon never generates contacts between the two rig roots —
      //    both are KINEMATIC, and the broadphase skips pairs with no
      //    dynamic body — so the contact loop above only handles ragdoll
      //    shoves. Enforce the fighter-vs-fighter minimum separation
      //    directly: XZ only. If one fighter is downed, push ONLY the
      //    standing fighter outside the full-body head-to-feet capsule so
      //    they step cleanly around outstretched legs without sliding the body.
      for (const [fA, fB] of this._separationPairs()) {
      if (fA.state !== 'ko' && fB.state !== 'ko'
          && fA.rigBody && fB.rigBody) {
        const aDown = fA.state === 'down';
        const bDown = fB.state === 'down';
        const pa = fA.rigBody.position;
        const pb = fB.rigBody.position;
        if (aDown && !bDown) {
          pushAroundDowned(fA, pb);
        } else if (bDown && !aDown) {
          pushAroundDowned(fB, pa);
        } else if (!aDown && !bDown) {
          const dx = pa.x - pb.x, dz = pa.z - pb.z;
          const d = Math.hypot(dx, dz) || 1e-4;
          if (d < MIN_SEPARATION) {
            const nx = dx / d, nz = dz / d;
            const push = (MIN_SEPARATION - d) * 0.5;
            pa.x += nx * push; pa.z += nz * push;
            pb.x -= nx * push; pb.z -= nz * push;

            // Body-check shove: the part of each fighter's knockback driving
            // INTO the other is transferred, so charging/knocked into an opponent
            // shoves them instead of both sliding to a dead stop at the clamp.
            const aInto = -(fA.knockback.x * nx + fA.knockback.z * nz); // A → B
            if (aInto > 0.4) {
              fB.knockback.x += -nx * aInto * 0.45;
              fB.knockback.z += -nz * aInto * 0.45;
              fA.knockback.x -= -nx * aInto * 0.2;
              fA.knockback.z -= -nz * aInto * 0.2;
            }
            const bInto = (fB.knockback.x * nx + fB.knockback.z * nz);  // B → A
            if (bInto > 0.4) {
              fA.knockback.x += nx * bInto * 0.45;
              fA.knockback.z += nz * bInto * 0.45;
              fB.knockback.x -= nx * bInto * 0.2;
              fB.knockback.z -= nz * bInto * 0.2;
            }
          }
        }
      }

      }

      // 3c. Side view: cap the depth offset between the two standing fighters at
      //    SIDE_VIEW_DEPTH_RATIO of their side-on spacing, half the correction each.
      //    Skip while either fighter is floored so walking doesn't drag them on the mat.
      const [fA, fB] = this.fighters;
      if (!this.ffa && this._sideView() && fA.state !== 'ko' && fB.state !== 'ko'
          && fA.state !== 'down' && fB.state !== 'down'
          && fA.rigBody && fB.rigBody) {
        const pa = fA.rigBody.position;
        const pb = fB.rigBody.position;
        const dz = pb.z - pa.z;
        const maxDz = Math.abs(pb.x - pa.x) * SIDE_VIEW_DEPTH_RATIO;
        if (Math.abs(dz) > maxDz) {
          const fix = (Math.abs(dz) - maxDz) * 0.5 * Math.sign(dz);
          pa.z += fix;
          pb.z -= fix;
        }
      }

      // 4. Read rig-root positions back into the THREE rigs so the visual
      //    matches the kinematic body. Clamped again: the push-apart above runs after
      //    step 1's ring clamp, and a fighter shoved onto the ropes rendered ~0.2 m
      //    through them.
      for (const f of this.fighters) {
        if (f.state !== 'ko' && f.rigBody) {
          const p = f.rigBody.position;
          p.x = THREE.MathUtils.clamp(p.x, -RING_HALF, RING_HALF);
          p.z = THREE.MathUtils.clamp(p.z, -RING_HALF, RING_HALF);
          f.rig.root.position.x = p.x;
          f.rig.root.position.z = p.z;
        }
      }
      if (this.ffa) this._ffaResolveDownedBodies(dt);
    }

    // Post collisions: high-momentum knockback against breakable props.
    for (const f of this.fighters) {
      for (const post of this.arena.posts) {
        if (!post.userData.breakable || !post.visible) continue;
        _postDelta.subVectors(post.position, f.rig.root.position);
        const horiz = Math.hypot(_postDelta.x, _postDelta.z);
        if (horiz < 0.55 && f.knockback.lengthSq() > 6) {
          // Chunks leave the way the fighter hit the post, carrying their momentum.
          const chunks = damagePost(post, 30, this.scene, {
            dir: { x: _postDelta.x, y: 0.4, z: _postDelta.z },
            momentum: f.knockback,
            seed: (Math.round(this.t * 60) ^ (post.id * 2654435761)) >>> 0,
          });
          this.effects.push(...chunks.map((c) => ({
            mesh: c,
            life: c.userData.life,
            vel: c.userData.vel,
            angVel: c.userData.angVel,
            gravity: -9.8,
            sharedGeo: true,
          })));
          // Reflect knockback and dampen hard.
          f.knockback.multiplyScalar(-0.3);
          this._spawnSparks(post.position, 0xc8a060, 8, 1.5);
          this.audio.impact({ power: 1.0, worldPos: post.position });
          this.audio.prop({ material: 'steel', power: 1.0, worldPos: post.position });
        }
      }
    }

    // Face each other (yaw only). A body lying on the canvas doesn't yaw-track.
    // Rotational knockback rides on top as a decaying yaw offset: a hook
    // spins the defender off-facing, then they recover square.
    for (const f of this.fighters) {
      if (f.state !== 'ko' && f.state !== 'down') {
        const opp = this._opponentOf(f);
        if (f.spinVel !== 0 || f.spinYaw !== 0) {
          f.spinYaw += f.spinVel * dt;
          f.spinYaw = THREE.MathUtils.clamp(f.spinYaw, -0.7, 0.7);
          f.spinVel *= Math.exp(-dt * 5.5);
          f.spinYaw *= Math.exp(-dt * 4);
          if (Math.abs(f.spinVel) < 0.02 && Math.abs(f.spinYaw) < 0.005) {
            f.spinVel = 0;
            f.spinYaw = 0;
          }
        }
        const p = opp.rig.root.position;
        f.rig.root.rotation.y = Math.atan2(
          p.x - f.rig.root.position.x, p.z - f.rig.root.position.z) + f.spinYaw;
      }
    }
  }

  // Decay the post-FX pulses and push them into the passes.
  _updateFx(dt) {
    // The super cinematic runs on WALL-CLOCK dt, which is why it lives here rather than in
    // _tick: the cinematic's own time dilation would otherwise stretch its
    // timeline, and a beat that slows itself down never ends.
    this._tickSuperCinematic(dt);
    this.caPulse *= Math.exp(-dt * 4);
    this.bloomPulse *= Math.exp(-dt * 5);
    this.exposurePulse *= Math.exp(-dt * 5);
    this.radialPulse *= Math.exp(-dt * 7);
    // Speedlines decay fast — they are a stamp, not a state. The super
    // cinematic re-arms them every frame while it runs, which is what keeps
    // them up for its duration without needing a second code path.
    this._speedPulse = (this._speedPulse || 0) * Math.exp(-dt * 6.5);
    if (this._speedPulse < 0.002 || this._calm()) this._speedPulse = 0;
    // The KO shot has to read: the killing blow arms a 0.78 afterimage and full speedlines,
    // which over a body launched across the ring smeared the frame into mush. Both are held
    // down for as long as the KO camera runs, and the rack focus follows the body below.
    const koShot = this.cameraMode === 'ko';
    if (koShot) this._speedPulse = Math.min(this._speedPulse, KO_SPEED_MAX);
    this._updateImpactFrames(dt);
    this._updateSpectacle(dt);

    // The room drops out for the length of the freeze. Driven from the
    // renderer rather than from _hitFeedback so it tracks the ACTUAL pause
    // (which _tick decrements) instead of the requested one; every path that
    // sets hitstopT — hits, clashes, supers — gets it for free.
    if (this.audio) this.audio.setHitstop(this.hitstopT > 0);

    // Afterimage. The pass is switched off (not just faded to 0) the moment
    // the window closes, because a damp-0 AfterimagePass still costs a full
    // screen blit and a target swap every frame; a disabled one costs nothing.
    if (this.afterimage) {
      if (this._smearT > 0) {
        this._smearT -= dt;
        this.afterimage.enabled = true;
        this.afterimage.uniforms.damp.value = koShot ? Math.min(this._smearAmt, KO_SMEAR_MAX) : this._smearAmt;
        if (this._smearT <= 0) {
          this._smearT = 0;
          this._smearAmt = 0;
          this.afterimage.enabled = false;
        }
      } else if (this.afterimage.enabled) {
        this.afterimage.enabled = false;
      }
    }

    // No-op unless a KO is running.
    if (this.rackFocus) {
      this.rackFocus.update(dt);
      // The focus was measured once, at the blow; the camera then pushes in on a moving body.
      // Keep it on the body's hips, and keep the field shallow rather than smeared.
      const pass = this.rackFocus.pass;
      const down = koShot && pass.enabled ? this.fighters?.find((f) => f.state === 'ko') : null;
      if (down) {
        down.rig.joints.hips.getWorldPosition(_blobPos);
        pass.uniforms.focus.value = this.camera.position.distanceTo(_blobPos);
        pass.uniforms.maxblur.value *= KO_DOF_MUL;
      }
    }
    if (this.fxPass) {
      // The shared impact envelope is ADDED to this game's own pulses rather
      // than replacing them. PoBrawl's per-attack feedback is tuned to the
      // attack (a kick smears more than a jab) and that nuance is worth
      // keeping; impactBus contributes the part that is common to every game,
      // so a hit punches the 3D image and shakes the DOM chrome on one curve.
      this.fxPass.uniforms.uCA.value = this.caPulse + PostFx.punchAberration(0.8);
      this.fxPass.uniforms.uRadial.value = this.radialPulse + PostFx.punchRadial(0.35);
      // Sensory "dazed" feedback (#9) while local human is floored or groggy post-rise.
      const downedHuman = this.fighters?.find((f) => f.controller?.isHuman && (f.state === 'down' || f.groggyT > 0));
      const dazeFx = downedHuman
        ? (downedHuman.state === 'down'
          ? (1 - (downedHuman.downStruggle?.effort || 0) * 0.65)
          : (0.45 * (downedHuman.groggyT / Math.max(0.1, downedHuman.groggyMax || 1))))
        : 0;
      // KO color drain rides the lights-down blend (keeps the reds hot).
      this.fxPass.uniforms.uDesat.value = Math.max(this.lightsDim * 0.55, dazeFx * 0.35);
      // One uniform serves both the impact stamp and the super, which
      // simply keeps re-arming _speedPulse while its cinematic runs.
      this.fxPass.uniforms.uSpeed.value = this._speedPulse || 0;

      // Film grain clock. atmoT always advances, even between
      // rounds, so the grain never freezes on a paused frame.
      this.fxPass.uniforms.uTime.value = this.atmoT;
      // Vignette breathing: a slow ±0.04 swell around the 0.5 base,
      // tightening hard as the house lights drop for the KO or human daze pulse.
      this.fxPass.uniforms.uVignette.value =
        0.5 + 0.04 * Math.sin(this.atmoT * 0.7) + this.lightsDim * 0.35
        + dazeFx * (0.28 + 0.1 * Math.sin(this.atmoT * Math.PI * 2));

      // Godrays stay off (visible streaks from the spotlight): held at 0 so the
      // shader's `if (uGodrays > 0.003)` branch skips its 16 taps per pixel.
      this.fxPass.uniforms.uGodrays.value = 0;
    }
    if (this.bloomPass) this.bloomPass.strength = 0.32 + this.bloomPulse + (this._audioBloom || 0);
    this.renderer.toneMappingExposure = this.exposureBase + this.exposurePulse;

    // Impact-light pool decay.
    for (const s of this._impactLights || []) {
      if (s.life > 0) {
        s.life = Math.max(0, s.life - dt);
        s.light.intensity = s.peak * (s.life / s.dur);
      }
    }
    this._updateDanger(dt);
  }

  // ══ Danger state ══════════════════════════════════════════════════════
  // A fighter under DANGER_HP is in the red: a heartbeat starts under the mix,
  // quickening as they drop; the music sinks under a lowpass; and the screen
  // edge on THEIR side of the frame tints red on each beat. The side is taken
  // from where the fighter actually is on screen (they swap sides), not from
  // which player they are. Wall-clock, so the beat keeps time through hitstop.
  _updateDanger(dt) {
    const side = [0, 0];
    let worst = 0;
    let worstF = null;
    if (this.phase === 'fighting' && !this.training && this.fighters && this.combat) {
      for (const f of this.fighters) {
        const hp = this._hp(f) / MAX_HP;
        if (hp <= 0) continue;
        const d = THREE.MathUtils.clamp((DANGER_HP - hp) / DANGER_RAMP, 0, 1);
        if (d <= 0) continue;
        _dmgProj.copy(f.rig.root.position).project(this.camera);
        const s = _dmgProj.x < 0 ? 0 : 1;
        side[s] = Math.max(side[s], d);
        if (d > worst) { worst = d; worstF = f; }
      }
    }
    const k = 1 - Math.exp(-dt * 3);
    this._dangerL = (this._dangerL || 0) + (side[0] - (this._dangerL || 0)) * k;
    this._dangerR = (this._dangerR || 0) + (side[1] - (this._dangerR || 0)) * k;

    // Heartbeat: 70 bpm at the threshold, 130 at the brink.
    if (worst > 0.01) {
      const period = 60 / (70 + 60 * worst);
      this._heartT = (this._heartT ?? period) + dt;
      if (this._heartT >= period) {
        this._heartT = 0;
        this._heartAge = 0;
        this.audio?.heartbeat(0.45 + 0.55 * worst);
        // Every other beat the fighter in the red sucks wind, in their own voice.
        this._breathBeat = !this._breathBeat;
        if (this._breathBeat && worstF) this.audio?.breath(worstF.charId, worst);
      }
    } else {
      this._heartT = undefined;
    }
    this._heartAge = (this._heartAge ?? 9) + dt;
    const a = this._heartAge;
    // Lub-dub envelope, matching the two thumps audio.heartbeat schedules.
    let pulse = Math.exp(-a * 7) + (a > 0.17 ? 0.7 * Math.exp(-(a - 0.17) * 7) : 0);
    if (this._calm()) pulse = 0.5; // reduced motion: the tint holds still
    if (this.fxPass) {
      const u = this.fxPass.uniforms;
      u.uDangerL.value = this._dangerL < 0.003 ? 0 : this._dangerL;
      u.uDangerR.value = this._dangerR < 0.003 ? 0 : this._dangerR;
      u.uHeart.value = Math.min(1, pulse);
    }
    // The music filter: throttled like the crowd push, for the same reason.
    if (this.audio && Math.abs(worst - (this._dangerPushed ?? -1)) > 0.04) {
      this._dangerPushed = worst;
      this.audio.setDanger(worst);
    }
  }

  // ══ Mat wear ══════════════════════════════════════════════════════════
  // Footwork scuffs the vinyl where a moving fighter plants; knockback drags
  // skid streaks; a KO'd body leaves a scrape and a puff of canvas dust.
  _updateMatWear(dt) {
    if (!this.matWear) return;
    this.matWear.update(dt);
    if (!this.fighters) return;
    if (this.phase === 'fighting' || this.phase === 'ko') {
      for (const f of this.fighters) {
        if (f.state === 'ko' || !f.vel || !f.knockback) continue;
        const root = f.rig.root.position;
        const kb = Math.hypot(f.knockback.x, f.knockback.z);
        if (kb > 1.6) {
          // Skid: two parallel streaks (one per shoe) from last frame's spot.
          if (f._skidFrom) {
            const dx = root.x - f._skidFrom.x, dz = root.z - f._skidFrom.z;
            const len = Math.hypot(dx, dz) || 1;
            const ox = (-dz / len) * 0.12, oz = (dx / len) * 0.12;
            const str = Math.min(1, kb / 4);
            this.matWear.skid(f._skidFrom.x + ox, f._skidFrom.z + oz, root.x + ox, root.z + oz, str);
            this.matWear.skid(f._skidFrom.x - ox, f._skidFrom.z - oz, root.x - ox, root.z - oz, str);
          } else {
            this._spawnDust(root.x, root.z, 0.3);
          }
          f._skidFrom = { x: root.x, z: root.z };
          continue;
        }
        f._skidFrom = null;
        const sp = Math.hypot(f.vel.x, f.vel.z);
        f._scuffT = (f._scuffT || 0) - dt;
        if (sp > 0.9 && f._scuffT <= 0) {
          f._scuffT = 0.14;
          const ang = Math.atan2(f.vel.z, f.vel.x);
          for (const name of ['footL', 'footR']) {
            const j = f.rig.joints[name];
            if (!j) continue;
            j.getWorldPosition(_blobPos);
            this.matWear.scuff(_blobPos.x, _blobPos.z, ang, Math.min(1, sp / 3));
          }
        }
      }
    }
    // The KO'd body meets the mat a beat after the blow (see the KO block in
    // hitResolution.js, which arms this): dust, a scrape and a sweat splash.
    if (this._koDust) {
      this._koDust.t -= dt;
      if (this._koDust.t <= 0) {
        const f = this._koDust.fighter;
        this._koDust = null;
        const hips = f?.rig?.joints?.hips;
        if (hips) {
          hips.getWorldPosition(_blobPos);
          if (Math.abs(_blobPos.x) < MAT_HALF && Math.abs(_blobPos.z) < MAT_HALF) {
            this._spawnDust(_blobPos.x, _blobPos.z, 1.3);
            this.matWear.bodyfall(_blobPos.x, _blobPos.z, 1);
            this._kickRig(1, _blobPos.x, _blobPos.z);
          }
        }
      }
    }
  }

  // ══ Result package: shatter + pyro (Full show) ═══════════════════════════
  // Called from _reportResult once the winner is known. The result itself — line, recap,
  // press — is the page's one result modal; nothing here repeats it.
  _presentResult() {
    // Full show: a KO breaks the glass into the result, and the winner gets the pyro.
    if (this._fullShow() && this.fighters.some((f) => f.state === 'ko')) {
      this._shatterPending = true;
      if (this.winner) this._startPyro();
    }
  }

  // Photosensitive-safe presentation: the app-wide reduced-motion setting
  // (user toggle OR OS preference) alone. Read live rather than cached so
  // flipping it mid-fight takes effect at once.
  _calm() {
    return motionReduced();
  }

  _triggerFlash() {
    // CSS chromatic-aberration flash on KO — DOM overlay so we don't need a
    // post-processing chain. Auto-clears on the next animation frame.
    if (!this.flash || this._calm()) return;
    this.flash.classList.remove('pb-flash-active');
    void this.flash.offsetWidth; // force reflow
    this.flash.classList.add('pb-flash-active');
  }

  // Hooks handed to props.js so the crate module can push damage / FX back
  // through the engine without importing it.
  _makePropHooks() {
    return {
      onChip: (f, dmg, dx, dz) => this._propChip(f, dmg, dx, dz),
      onImpactFx: (pos, power, kind) => {
        this._spawnSparks(pos, 0xc8a060, 8, 1.6);
        if (kind === 'wood') {
          this.audio.prop({ material: 'wood', power: power ?? 1, worldPos: pos, splintersOnly: true });   // the contact bridge voices the knock
          // 1.4 is a crate breaking apart (props.js damageCrate); a lighter knock only thuds.
          if ((power ?? 1) >= 1.4) this._crateSplinters(pos);
          this._kickRig(0.35, pos.x, pos.z);
        } else {
          this.audio.impact({ power: power ?? 1, worldPos: pos });
        }
      },
    };
  }

  // Secondary "chip" damage from crashing into / getting hit by a crate
  // (chain reactions, corner turnbuckle). Capped so a crate can never land the
  // KILLING blow — HP is floored at 5 — keeping the KO strictly a fist/foot
  // event and the combat/KO pipeline untouched.
  _propChip(f, dmg, dx = 0, dz = 0) {
    if (!f || f.state === 'ko' || dmg <= 0) return;
    const player = this.combat.getPlayer(f.playerId);
    if (!player) return;
    const capped = Math.min(dmg, Math.max(0, player.health - 5));
    if (capped <= 0.1) return;
    // Online the server owns every point of HP — the crate still flies, it just costs nothing.
    if (!this.online) this.combat.damage({ playerId: f.playerId, amount: capped, sourceId: f.playerId });
    this.hudDirty = true;
    f.stats.crateHits += 1;
    this._commentate('crate', f);
    const p = f.rig.root.position;
    this._spawnSparks(new THREE.Vector3(p.x, 1.0, p.z), 0xffd0a0, 5, 1.2);
    this.audio.grunt({ power: 0.6, charId: f.charId });
    setExpression(f.rig, 'hurt');
    f.expressionT = Math.max(f.expressionT, 0.4);
  }

  // Remove a fighter's live-fight rig root (and any retired FFA corpse proxy).
  // Used at KO handoff, respawn and dispose. Never call from inside a physics step.
  _removeFighterPhysics(f) {
    if (!this._physics) return;
    const world = this._physics.world;
    if (f.rigBody) {
      if (world.bodies.includes(f.rigBody)) world.removeBody(f.rigBody);
      f.rigBody = null;
    }
    if (f.ffaCorpseBody) {
      if (world.bodies.includes(f.ffaCorpseBody)) world.removeBody(f.ffaCorpseBody);
      f.ffaCorpseBody = null;
    }
  }

  _updateEffects(dt) {
    this._updateParticles(dt);
    this._updateSeveredLimbs(dt);
    this._updateBlood(dt);
    // The mesh-based list below carries post debris chunks.
    for (let i = this.effects.length - 1; i >= 0; i--) {
      const e = this.effects[i];
      e.life -= dt;
      const mesh = e.mesh;
      if (e.vel) {
        mesh.position.x += e.vel.x * dt;
        mesh.position.y += e.vel.y * dt;
        mesh.position.z += e.vel.z * dt;
        e.vel.y += (e.gravity ?? 0) * dt;
      }
      if (e.angVel) {
        mesh.rotation.x += e.angVel.x * dt;
        mesh.rotation.y += e.angVel.y * dt;
        mesh.rotation.z += e.angVel.z * dt;
      }
      if (!e.vel) mesh.scale.multiplyScalar(1 + dt * 10);
      mesh.material.opacity = Math.max(0, e.life / 0.35);
      if (e.life <= 0) {
        this.scene.remove(mesh);
        if (!e.sharedGeo && mesh.geometry) mesh.geometry.dispose();
        if (mesh.material) mesh.material.dispose();
        this.effects.splice(i, 1);
      }
    }
  }

  _updateCrowd(dt) {
    // Tournament: round baseline + the Elo storyline (cup.js); null in every other mode.
    this._tickCup(dt);
    const cup = this._cup;
    // The stands lean toward the middle of the action (still under reduced motion).
    const cf0 = this.fighters?.[0]?.rig.root.position, cf1 = this.fighters?.[1]?.rig.root.position;
    animateCrowd(this.arena.crowd, dt, this.clock, this.excited,
      cf0 && cf1 && !this._calm() ? { x: (cf0.x + cf1.x) / 2, z: (cf0.z + cf1.z) / 2 } : null);
    // Phones come up for the last ten seconds, a fighter in the red, and the result.
    const phonesWanted = Math.max(cup ? cup.phones : 0, this.phase === 'result' ? 0.8
      : this.phase === 'fighting' && !this.training
        && (TIME_LIMIT - (this.clock || 0) <= 10 || (this._dangerPushed || 0) > 0.3) ? 1 : 0);
    this._phoneLevel += (phonesWanted - this._phoneLevel) * (1 - Math.exp(-dt * 1.5));
    this.excited = Math.max(cup ? cup.exciteFloor : 0, this.excited - dt * (cup ? cup.decay : 0.4));
    // The reactive hall shares the crowd's clock because it is driven by
    // the same two signals (excitement and the audio envelope).
    this._updateReactiveArena(dt);
    // The crowd you HEAR is fed the same excitement value as the crowd you
    // SEE, plus a floor that rises as the round wears on and a lift when either
    // fighter is nearly out. One signal, so the hall can never look tense and
    // sound bored.
    if (this.audio && this.fighters && this.combat) {
      const lowest = Math.min(this._hp(this.fighters[0]), this._hp(this.fighters[1])) / MAX_HP;
      const desperation = 1 - lowest;
      const late = Math.min(1, (this.clock || 0) / TIME_LIMIT);
      const want = Math.min(1, (0.18 + (cup ? cup.crowdLift : 0) + this.excited * 0.45 + desperation * 0.4 + late * 0.15)
        * (cup ? cup.energy : 1));
      // Throttled: each call cancels and rewrites automation on three
      // AudioParams, and at 60 fps that is 180 scheduled ramps a second for a
      // value that moves slowly. Every ramp is 0.6 s long anyway, so pushing
      // more often than the change is audible only cancels the previous ramp
      // before it arrives — the level would crawl instead of gliding.
      if (Math.abs(want - (this._crowdPushed ?? -1)) > 0.03) {
        this._crowdPushed = want;
        this.audio.setCrowdIntensity(want);
      }
    }
  }

  setMuted(m) {
    this.muted = !!m;
    this.audio.setMuted(this.muted);
  }

  dispose() {
    this._ffaDispose?.();
    this.disposed = true;
    this.stage?.stop();
    clearTimeout(this._splashTimer);
    // The pads first: releasing their held keys has to
    // reach the controllers before those are disposed below.
    if (this.gamepads) { this.gamepads.dispose(); this.gamepads = null; }
    if (this.haptics) { this.haptics.dispose(); this.haptics = null; }
    if (this.matWear) { this.matWear.dispose(); this.matWear = null; }
    if (this._particles) { this._particles.dispose(); this._particles = null; }
    if (this._gpuSparks) { this._gpuSparks.dispose?.(); this._gpuSparks = null; }
    if (this._confetti) { this._confetti.dispose(); this._confetti = null; }
    if (this._splinters) { this._splinters.dispose(); this._splinters = null; }
    this._disposeBlood();
    // Drop the tier subscription before anything else is torn down — the handler
    // touches the renderer and the arena lights, and a `po-gfx-tier` firing during
    // teardown would reach both after they are gone.
    if (this._offTierChange) { this._offTierChange(); this._offTierChange = null; }
    // Hand the analyser pump back. Leaving it on would keep a rAF loop
    // alive on every page the player visits afterwards, writing CSS variables
    // nothing reads.
    try { VisualRuntime.enableAudioReactive(false); } catch { /* */ }
    if (this._dropResumeAudio) this._dropResumeAudio();
    window.removeEventListener('keydown', this._onMuteKey);
    window.removeEventListener('blur', this._onFocusLost);
    document.removeEventListener('visibilitychange', this._onVisibility);
    this._disposeShow();
    this._disposeTraining();
    this._disposeNet();
    this._disposeCommentary();
    this._clearSpectacle();
    this._disposeCup();
    if (this.touchEl) { this.touchEl.remove(); this.container.classList.remove('pb-has-pad'); }
    if (this.fighters) for (const f of this.fighters) f.controller.dispose();
    if (this.audio) this.audio.close();
    if (this.props) { disposeProps(this.props); this.props = null; }
    if (this.fighters) {
      for (const f of this.fighters) {
        this._removeFighterPhysics(f);
        if (f.koRagdoll) f.koRagdoll.dispose();
      }
    }
    this._physics = null;
    // Before the traverse: a Reflector's render target is invisible to a
    // geometry/material walk. See disposeArenaReflector.
    disposeArenaReflector();
    if (this.scene) {
      this.scene.traverse((obj) => {
        if (obj.geometry) obj.geometry.dispose();
        if (obj.material) {
          for (const m of Array.isArray(obj.material) ? obj.material : [obj.material]) m.dispose();
        }
      });
    }
    if (this.composer) this.composer.dispose?.();
    // The painted environment texture, invisible to the geometry/material traverse above.
    if (this._envTex) { this._envTex.dispose(); this._envTex = null; }
    if (this.scene) this.scene.environment = null;
    // The contact-shadow and AO-disc gradients, shared by every spawn (lighting.js); the
    // traverse above freed their materials, never the maps.
    this._disposeBlobTextures();
    // The live jumbotron canvas texture. The traverse above disposes
    // materials but never their maps, and this one is ours (arena.js's cached
    // static texture, which we replaced, deliberately is not touched).
    if (this._jumboTex) { this._jumboTex.dispose(); this._jumboTex = null; }
    this._jumboCanvas = this._jumboCtx = null;
    this._rigLenses = null;
    // dispose() frees three's GPU objects but not the context: the stage also forces the loss
    // (an SPA walks between 3D games; zombie contexts hit the browser's ~16 ceiling and the next
    // getContext() fails, "This game needs 3D graphics") and removes the canvas.
    this.stage?.dispose();
    this.stage = null;
    if (this.banner) this.banner.remove();
    if (this.flash) this.flash.remove();
    if (this.splash) this.splash.remove();
    if (this._cornerEl) { this._cornerEl.remove(); this._cornerEl = null; }
    // Removing the fx layer takes its damage numbers and combo badges with it;
    // dropping the node list too so a disposed game holds no detached elements.
    if (this.fx) this.fx.remove();
    if (this._dmgNodes) this._dmgNodes.length = 0;
    this.dotnet = null;
  }
}
// ── Subsystem composition ───────────────────────────────────────────────────
// Must run at module scope, after the class declaration and before any instance
// is constructed. index.js only ever imports BrawlGame from here, so by the time
// `new BrawlGame()` can be reached these methods are already on the prototype. The Full-show
// layers are the exception: show.js mixes them in when they first load.
mixin(BrawlGame.prototype, SceneSetup, FfaMode, FighterTick, PersonalityEffects, Vfx, Blood, Cinematics, HitResolution, Training, Netplay, Commentary, Spectacle, Cup, Ceremony, Director, Show, ...SHOW_MODULES,
  ReactiveArena, Lighting, HudFeedback);
