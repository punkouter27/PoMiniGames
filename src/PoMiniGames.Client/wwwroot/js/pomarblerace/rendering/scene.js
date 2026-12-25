// scene.js — Three.js r186 WebGPU renderer/scene/lights + smooth orbit-follow camera, plus the
// TSL RenderPipeline: ACES tone mapping, soft shadows, TSL bloom, colour grade, speed streak,
// FXAA, speed-reactive FOV, 8k GPU particles, pooled impact light pulses, and Act-reactive lighting.
// Ahead of that chain sits the shared post stack (platform/3d/postStack.js): TRAA + auto-exposure
// + lens flare + anamorphic streaks on medium, + SSGI and SSR on high, and dynamic resolution
// driven by platform/renderBudget.js; the sun gets cascades and PCSS contact-hardening shadows
// (platform/3d/shadows.js) on high / PCSS alone on medium. Low keeps the old FXAA-only path.
import * as THREE from 'three-eco/webgpu';
import {
  Fn, convertToTexture, dot, max, mix, renderOutput, screenUV, uniform, vec3, vec4,
} from 'three-eco/tsl';
import { bloom } from 'three-eco/addons/tsl/display/BloomNode.js';
import { fxaa } from 'three-eco/addons/tsl/display/FXAANode.js';
import * as PostFx from '../../platform/postPunch.js'; // renderer-free half; postFx.js would pull r165 three in
import { POST_LIB } from '../../platform/3d/postAddons.js';
import { createPostStack, currentTier } from '../../platform/3d/postStack.js';
import { applySunShadows } from '../../platform/3d/shadows.js';
import { createRenderer, attachRenderer, createGpuTimer } from '../../platform/3d/renderer.js';
import { attachNativeClusteredLighting, ClusteredLightGrid } from '../../platform/3d/clusteredLights.js';
import { createCubePmremEnv, createBlurredBackdrop } from '../../platform/3d/r188Features.js';
import { createRaceFx } from './fxRace.js';
import * as TSL from 'three-eco/tsl';
import { createCaustics } from './caustics.js';
import { buildBackdrop } from './backdrop.js';
import { createLens } from './lens.js';
import { motionReduced } from '../../platform/prefs.js';

const BG = 0x0f172a;            // cyberpunk dark slate
// Broadcast-style chase cam: higher and further back for a cleaner, more
// professional framing that shows the leader plus the track ahead.
// High, pulled-back overview: a positive default pitch orbits the camera UP and
// behind the leader so it looks down into the channel over the tall walls,
// showing a complete view of the pack and the track ahead.
// The camera locks to the PLAYER'S marble (see _pickShot), which is a marble you steer —
// so the framing is a chase cam, not a pack overview: close and a touch low, tilted enough
// to read the road ahead so you can steer toward boost pads and away from the fall-off edge.
//
// CHASE, FLATTENED: a vantage almost on top of the marble (≈58° down) frames floor-plus-berms
// with the road ahead a thin sliver at the top, and the ramp is unreadable. Pulling BACK
// rather than UP flattens the look angle to ≈40° and lets the chute recede into frame, which
// is what makes the ramp legible.
//
// Sized for the authored course: the channel is 24-30 units across for most of its length
// (17 through Lane2), the walls are 8.3 tall, and the start helix turns on a 56-unit radius.
// A camera 62 units back from a marble on that helix would sit outside the spiral entirely
// and shoot through the track above it, so the lookback is a modest fraction of the channel
// width.
const CAM_HEIGHT = 20;          // base vantage height above the followed marble
const CAM_BACK = 28;            // behind the marble; the depth that lets the course recede and read
const CAM_LOOKAHEAD = 12;       // aims down-track so the road ahead owns the frame, not the floor underfoot
const CAM_LOOK_LIFT = 3;        // lifts the aim point; the marble settles into the lower third, road above it
const CAM_DEFAULT_PITCH = 0.12;  // positive → camera rides above and looks down into the chute
const CAM_LERP = 3.4;          // slightly smoother follow reads more cinematic
// Shot changes used to teleport the camera (a === 1). With the demo camera on the leader of a
// 101-marble pack that fired several times a second, which is the "jumping". The director's-cut
// intent is kept — a change still resolves fast — but it now runs as a hard ease over
// CAM_CUT_TIME instead of a single-frame warp, so a cut reads as a whip-pan and a lead swap
// between two adjacent marbles reads as nothing at all. See also the shot hysteresis in
// game.js _pickShot, which stops most cuts from being requested in the first place.
const CAM_CUT_LERP = 11;        // follow rate while a cut is resolving (vs CAM_LERP when settled)
const CAM_CUT_TIME = 0.5;       // seconds a cut stays on the accelerated rate
const FOV_BASE = 60;
// #4 speed-reactive FOV: the frame widens as the followed marble speeds up, so velocity is felt
// and not just measured. Mapped from marble speed; the start-line FOV punch rides on top.
const FOV_SPEED_ADD = 10;       // max degrees added at top speed
const FOV_SPEED_LO = 25;        // speed at which the widening starts
const FOV_SPEED_HI = 90;        // speed at which it saturates
// #26 finish swoop: when the winner crosses on camera, the orbit swings round the marble and lifts,
// then settles back — a whip-pan that turns the line into a reveal. The follow lerp smooths it.
const SWOOP_TIME = 1.6;         // seconds, out and back
const SWOOP_YAW = 1.05;         // radians of swing at the peak
const SWOOP_PITCH = 0.28;       // radians of lift at the peak

// Colour-grade post pass (#3). Runs in linear HDR before OutputPass.
//
// Purely the colour grade (#3) — a straight 1:1 texture read with
// saturation/contrast/tint applied. No multi-tap sampling of any kind.
const PostShader = {
  uniforms: {
    tDiffuse: { value: null },
    uTint: { value: new THREE.Vector3(1, 1, 1) },   // #3 — grade
    uContrast: { value: 1.0 },
    uSaturation: { value: 1.0 },
  },
  vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: `
    uniform sampler2D tDiffuse;
    uniform vec3 uTint; uniform float uContrast; uniform float uSaturation;
    varying vec2 vUv;

    void main() {
      vec3 col = texture2D(tDiffuse, vUv).rgb;

      // Grade (#3): saturation, then contrast about mid-grey, then tint. Clamped at zero —
      // this runs in linear HDR, where a contrast push can otherwise drive channels negative
      // and OutputPass turns those into black speckle.
      float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
      col = mix(vec3(luma), col, uSaturation);
      col = (col - 0.5) * uContrast + 0.5;
      col = max(col * uTint, 0.0);

      gl_FragColor = vec4(col, 1.0);
    }`,
};

// #3 grade presets. Eased toward, never snapped — see the grade easing in followTarget.
const GRADES = {
  // Pre-race on the grid: cool, desaturated, flat. Clinical — nothing has happened yet.
  pick: { tint: [0.88, 0.94, 1.10], contrast: 0.94, saturation: 0.78 },
  // The baseline look the game shipped with.
  racing: { tint: [1.00, 1.00, 1.00], contrast: 1.00, saturation: 1.00 },
  // Final stretch: warm, contrasty, tighter vignette. Matches the HUD's own 0.86 threshold.
  final: { tint: [1.12, 1.02, 0.90], contrast: 1.12, saturation: 1.14 },
  // Won: brief lift in saturation and exposure.
  win: { tint: [1.16, 1.10, 0.98], contrast: 1.08, saturation: 1.30 },
  // Lost or eliminated: drain the colour out.
  loss: { tint: [0.92, 0.92, 0.96], contrast: 0.96, saturation: 0.35 },
};

/** `?gpuTime`: ask the device for timestamp queries so a harness can read per-pass GPU cost. */
function gpuTimeWanted() {
  try { return new URLSearchParams(location.search).has('gpuTime'); } catch { return false; }
}

/** The race renderer: Three.js r188 WebGPURenderer (automatic WebGL2 backend fallback), ACES filmic. */
export function createSceneRenderer() {
  return createRenderer(THREE, { api: 'webgpu', antialias: true, alpha: false, powerPreference: 'high-performance', tone: 'aces', exposure: 1.15, shadows: 'pcfsoft', clearColor: BG });
}

/** @param {HTMLElement} container @param {object} renderer from createSceneRenderer @param {object} stage the game's 3D stage */
export function createScene(container, renderer, stage) {
  renderer.transmissionResolutionScale = 0.5;
  THREE.Texture.DEFAULT_ANISOTROPY = Math.min(16, renderer.getMaxAnisotropy?.() ?? renderer.capabilities?.getMaxAnisotropy?.() ?? 16);
  container.style.position = 'relative';
  container.style.overflow = 'hidden';
  container.appendChild(renderer.domElement);
  renderer.domElement.style.display = 'block';

  const scene = new THREE.Scene();
  // A flat BG matches the fog colour exactly, so the horizon shows no seam where fog
  // meets sky.
  scene.background = new THREE.Color(BG);
  // Fog tracks the camera distance: the haze must start comfortably PAST the followed marble or
  // it greys out the exact stretch of course the framing exists to show. Pulled in with
  // CAM_BACK 62→28 for the authored course — at 170/560 the fog now sat so far beyond the
  // subject that it never resolved anything, which on a course that spirals back over itself
  // costs real depth cues.
  scene.fog = new THREE.Fog(BG, 78, 260);

  // No scene.environment: the ambient + hemisphere + key rig below carries the lighting on
  // its own, and the marble and road materials keep metalness at 0 to suit (a metal with
  // nothing to reflect renders black).

  // FLICKER FIX (2/4) — depth precision. near 0.1 / far 2000 is a 20000:1 range, which leaves
  // almost no usable depth resolution out where the track is; the rumble/boost/kicker bands sit
  // a mere 0.05–0.06 above the floor ribbon and were z-fighting it, which is the flicker that
  // crawls across the road surface. Nothing is ever within 1 unit of this camera (it rides
  // ≥15 units off the marble at any orbit angle) and fog reaches BG by 560, so 1/1000 clips
  // nothing visible and buys ~20× the depth resolution.
  const camera = new THREE.PerspectiveCamera(FOV_BASE, 1, 1, 1000);
  camera.position.set(0, CAM_HEIGHT, -CAM_BACK);

  // Lighting — soft ambient + a shadow-casting key light; neon comes from emissive materials.
  //
  // With no environment map, the ambient and hemisphere carry most of the scene's illumination
  // (without them the frame is barely visible), so they are set high. The ambient is a neutral
  // slate rather than a dim blue: a blue fill lands on the largest surface in the scene and
  // makes the asphalt read as blue-grey, which is what the grey road texture would be fighting.
  // A faint cool sky tint is kept so the scene is not sterile.
  const ambient = new THREE.AmbientLight(0xb6b8bd, 3.6);
  scene.add(ambient);
  const hemi = new THREE.HemisphereLight(0xc2ccdd, 0x3a3c42, 2.2);
  scene.add(hemi);
  const key = new THREE.DirectionalLight(0xffffff, 3.0);
  key.position.set(40, 80, -30);
  key.castShadow = true;
  // FLICKER FIX (3/4) — shadow crawl. The shadow camera is dragged along by the followed
  // marble every frame (see followTarget), so its texel grid slid continuously over the
  // geometry and every shadow edge boiled. 2048 over the 150-wide frustum halves the texel,
  // and followTarget quantises the light position to SHADOW_TEXEL so the grid steps instead
  // of sliding.
  key.shadow.mapSize.set(2048, 2048);
  key.shadow.camera.near = 1;
  key.shadow.camera.far = 220;
  // A tight frustum matters: shadow-map texels spent on empty space either side of the
  // channel leave a marble's contact shadow — a ~2-unit feature — with too few texels, so it
  // resolves as a smudge rather than a contact. A smaller texel is the difference between a
  // marble looking like it is ON the road and looking like it is over a dark patch.
  //
  // The frustum tracks the followed marble (see followTarget), so a narrow one is not a
  // coverage risk — it is always centred on the action. It only has to cover what the shot
  // frames.
  const SHADOW_HALF = 30;
  key.shadow.camera.left = -SHADOW_HALF; key.shadow.camera.right = SHADOW_HALF;
  key.shadow.camera.top = SHADOW_HALF; key.shadow.camera.bottom = -SHADOW_HALF;
  key.shadow.bias = -0.0008;
  // A tighter frustum means a smaller texel, which means acne appears at a bias that would be
  // fine for a larger one. normalBias offsets along the surface normal and is the right control for curved
  // receivers (every marble in the pack is one).
  key.shadow.normalBias = 0.02;
  // frustum width ÷ map size — the world size of one shadow texel; followTarget snaps the
  // light to this grid so the map doesn't crawl as the camera follows.
  const SHADOW_TEXEL = (SHADOW_HALF * 2) / 2048;
  scene.add(key);
  scene.add(key.target);
  // Cascades (high) + contact-hardening soft shadows (medium and up). Boot-time: the filter and the
  // cascade node are baked into every receiver's program, and a live shadow map cannot be resized.
  // `?mrShadows=off` keeps the single PCF map for comparisons.
  const tier = currentTier();
  // Screen-space reflections + one-bounce global illumination are OFF by default: with them on, the
  // race ran at about 2 fps on the machine this was tried on (they are the dearest passes in the
  // stack, and they force a single-sample scene pass). `?mrGI=1` turns them on; `?postOff=ssgi,ssr`
  // turns them off again for an A/B.
  const giOn = new URLSearchParams(location.search).get('mrGI') === '1';
  const sun = applySunShadows(POST_LIB, key, {
    renderer,   // on the WebGL2 fallback PCSS (raw depth reads) cannot compile: shadows.js keeps plain PCF there
    tier: new URLSearchParams(location.search).get('mrShadows') === 'off' ? 'low' : tier,
    cascades: 2, maxFar: 150, splits: [0.3],
  });

  // ── Marble-only environment ───────────────────────────────────────────
  // Glass spheres are defined by their highlight. With no scene.environment the marbles would
  // have no specular response at all and render as matte putty — the one material in the scene
  // that most needs reflection.
  //
  // This is deliberately NOT scene.environment. It is handed to marbles.js and set as `envMap`
  // on the marble materials alone, so the road, berms and hazards stay matte exactly as asked;
  // only the 101 spheres get something to catch. The source is a tiny 2-stop vertical gradient
  // (cool sky over dark ground), not a room capture, so nothing recognisable is mirrored — it
  // reads as a lit environment rather than as a reflection of a place.
  //
  // PMREM-prefiltered because MeshStandardMaterial needs roughness-aware mips; feeding a raw
  // texture as envMap gives a hard mirror at every roughness.
  // r187+ cube-target PMREM (no CubeUVReflectionMapping) + optional r188 GPUTimer & Forward+ ClusteredLighting.
  const gpuTimer = gpuTimeWanted() ? createGpuTimer(THREE, renderer) : null;
  const clustered = attachNativeClusteredLighting(renderer, { tier });
  // #14 Physically based outdoor atmospheric sky dome (Rayleigh/Mie gradient + sun disc + FBM clouds)
  // that follows the camera, aligns the directional shadow sun, and drives live reflections.
  const uSkyZenith = uniform(new THREE.Color(0x1e4f8c));
  const uSkyHorizon = uniform(new THREE.Color(0xcfe7fb));
  const uSkyGround = uniform(new THREE.Color(0x4b5a68));
  const uSunColor = uniform(new THREE.Color(0xfff5d6));
  const uSunDir = uniform(new THREE.Vector3(0.32, 0.42, 0.85).normalize());
  const sunOffset = new THREE.Vector3();
  const syncSunOffset = () => {
    sunOffset.copy(uSunDir.value).multiplyScalar(92);
    if (sunOffset.y < 36) sunOffset.y = 36;
  };
  syncSunOffset();
  const skyGeo = new THREE.SphereGeometry(900, 32, 18);
  const skyMat = new THREE.MeshBasicNodeMaterial({ side: THREE.BackSide, depthWrite: false, fog: false });
  {
    const {
      positionLocal, normalize, dot, max, pow, mix, smoothstep, clamp, vec2, vec3, float,
      sin, floor, fract, time,
    } = TSL;
    const hash21 = (p) => fract(sin(dot(p, vec2(127.1, 311.7))).mul(43758.5453123));
    const noise2 = (p) => {
      const i = floor(p);
      const f = fract(p);
      const u = f.mul(f).mul(float(3.0).sub(f.mul(2.0)));
      return mix(
        mix(hash21(i), hash21(i.add(vec2(1.0, 0.0))), u.x),
        mix(hash21(i.add(vec2(0.0, 1.0))), hash21(i.add(vec2(1.0, 1.0))), u.x),
        u.y,
      );
    };
    const d = normalize(positionLocal);
    const upT = smoothstep(0.0, 0.72, max(d.y, float(0.0)));
    const downT = smoothstep(0.0, -0.35, d.y);
    const skyCol = mix(uSkyHorizon, uSkyZenith, upT);
    const fullSky = mix(skyCol, uSkyGround, downT);
    // Mie sun halo + crisp disc + warm horizon aerial perspective inscattering (#5)
    const sd = max(dot(d, uSunDir), float(0.0001));
    const halo = pow(sd, float(10.0)).mul(0.32).add(pow(sd, float(180.0)).mul(2.2));
    const hazeBand = pow(sd, float(5.0)).mul(smoothstep(0.36, -0.04, d.y)).mul(0.28);
    // 3-octave domain-warped FBM drifting clouds with warm silver lining (#5)
    const cloudUv = d.xz.div(max(d.y, float(0.14))).mul(0.85).add(vec2(time.mul(0.008), time.mul(0.004)));
    const warp = noise2(cloudUv.mul(1.2));
    const c1 = noise2(cloudUv.mul(1.8).add(vec2(warp.mul(0.65), warp.mul(-0.45))));
    const c2 = noise2(cloudUv.mul(3.9).sub(vec2(time.mul(0.012), warp.mul(0.3))));
    const c3 = noise2(cloudUv.mul(8.2));
    const fbm = c1.mul(0.56).add(c2.mul(0.30)).add(c3.mul(0.14));
    const clMask = smoothstep(0.05, 0.28, d.y);
    const clDensity = smoothstep(0.50, 0.84, fbm).mul(clMask);
    const silver = pow(sd, float(5.0)).mul(0.45).add(0.82);
    const cloudCol = mix(vec3(0.76, 0.80, 0.86), uSunColor.mul(silver), smoothstep(0.50, 0.72, fbm).mul(0.65));
    const withSky = fullSky.add(uSunColor.mul(halo.add(hazeBand)));
    skyMat.colorNode = clamp(mix(withSky, cloudCol, clDensity.mul(0.78)), 0.0, 3.6);
  }
  const skyDome = new THREE.Mesh(skyGeo, skyMat);
  skyDome.frustumCulled = false;
  skyDome.renderOrder = -10;
  skyDome.name = 'mr-sky-dome';
  scene.add(skyDome);

  function buildEnvFromSky(sky = { zenith: 0x1e4f8c, horizon: 0xcfe7fb, ground: 0x4b5a68, sun: 0xfff5d6, sunElev: 0.42 }) {
    const W = 256, H = 128;
    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    const g = c.getContext('2d');
    const hexS = (n) => '#' + (n >>> 0).toString(16).padStart(6, '0').slice(-6);
    // 1. Rayleigh zenith-to-horizon sky & ground bounce
    const grd = g.createLinearGradient(0, 0, 0, H);
    grd.addColorStop(0.00, hexS(sky.zenith));
    grd.addColorStop(0.46, hexS(sky.horizon));
    grd.addColorStop(0.52, hexS(sky.ground));
    grd.addColorStop(1.00, '#181c20');
    g.fillStyle = grd;
    g.fillRect(0, 0, W, H);
    // 2. Soft horizontal drifting cloud bands above the horizon (#4)
    if (g.createRadialGradient) {
      for (let i = 0; i < 18; i++) {
        const cx = ((i * 53 + 17) % W);
        const cy = 22 + ((i * 29) % 30);
        const rx = 18 + (i % 5) * 9;
        const cg = g.createRadialGradient(cx, cy, 1, cx, cy, rx);
        cg.addColorStop(0, 'rgba(255,252,246,0.34)');
        cg.addColorStop(1, 'rgba(255,252,246,0)');
        g.fillStyle = cg;
        g.fillRect(cx - rx, cy - 8, rx * 2, 16);
      }
      // 3. Warm Mie sun glow + crisp sun disc aligned with uSunDir
      const elev = Math.max(0.12, Math.min(0.85, sky.sunElev ?? 0.42));
      const sx = W * 0.36;
      const sy = H * (0.50 - elev * 0.38);
      const sg = g.createRadialGradient(sx, sy, 2, sx, sy, 42);
      sg.addColorStop(0, 'rgba(255,250,235,0.95)');
      sg.addColorStop(0.18, 'rgba(255,240,205,0.55)');
      sg.addColorStop(1, 'rgba(255,230,185,0)');
      g.fillStyle = sg;
      g.fillRect(0, 0, W, H * 0.65);
    }
    // 4. Distant multi-layer mountain ridge silhouettes along the equator
    const drawRidge = (baseY, amp, col) => {
      g.fillStyle = col;
      g.beginPath();
      g.moveTo(0, H * 0.54);
      for (let x = 0; x <= W; x += 4) {
        const a = (x / W) * Math.PI * 2;
        const h = Math.abs(Math.sin(a * 3.0 + 0.4)) * amp
          + Math.abs(Math.sin(a * 7.0 + 1.9)) * amp * 0.45
          + Math.sin(a * 13.0) * amp * 0.18;
        g.lineTo(x, baseY - h);
      }
      g.lineTo(W, H * 0.55);
      g.closePath();
      g.fill();
    };
    drawRidge(H * 0.515, 11, 'rgba(54,66,82,0.55)');
    drawRidge(H * 0.525, 7, 'rgba(34,42,52,0.78)');
    const src = new THREE.CanvasTexture(c);
    src.mapping = THREE.EquirectangularReflectionMapping;
    src.colorSpace = THREE.SRGBColorSpace;
    try {
      return createCubePmremEnv(THREE, renderer, src, { disposeSource: true });
    } catch {
      return { texture: src, dispose() { src.dispose(); } };
    }
  }
  let marbleEnv = buildEnvFromSky();

  // ── WebGPU / TSL RenderPipeline (unified WGSL + GLSL post-processing graph) ──
  const heavy = PostFx.allowHeavy();
  // Always 'full': every game runs at high quality, and the Effects: Lite switch is gone.
  let effects = 'full';
  const raceFx = createRaceFx({ scene, level: effects });

  const uTint = uniform(new THREE.Vector3(1, 1, 1));
  const uContrast = uniform(1);
  const uSaturation = uniform(1);

  let pipeline = null;
  let stack = null;
  let bloomNode = null;
  let lens = null;   // lens.js: drops, shockwaves, fringe, motion blur, shafts, leader cam
  try {
    pipeline = new THREE.RenderPipeline(renderer);
    pipeline.outputColorTransform = false;
    // The shared front half: scene pass, SSGI, SSR, TRAA, exposure, flare, streaks (tier-gated).
    // On low it is a plain single-sample scene pass and FXAA below stays the anti-aliasing.
    // With `?mrGI=1` the shared stack also builds the MRT normal / metal-rough attachments that
    // reflections (wet track, puddles, glass) and bounce light with contact occlusion between the
    // marbles need. High tier only.
    stack = createPostStack(POST_LIB, renderer, scene, camera, {
      tier,
      reflections: { enabled: giOn && tier === 'high' },
      features: { flare: false, streak: false, ssgi: giOn && tier === 'high', ssr: giOn && tier === 'high' },
    });
    const sceneTex = stack.node;
    bloomNode = bloom(sceneTex, 0.12, 0.30, 1.42);
    const combined = sceneTex.add(bloomNode);
    // The lens sits between the scene and the grade, so the grade and the tone map treat the
    // leader cam, the drops and the shafts exactly as they treat the rest of the frame.
    let lensed = combined;
    try {
      // `?mrLens=off` leaves the lens out, for A/B frame-time comparisons.
      if (new URLSearchParams(location.search).get('mrLens') === 'off') throw new Error('off by ?mrLens=off');
      lens = createLens({ stack, tier, heavy });
      lensed = lens.build(combined);
    } catch (err) {
      console.warn('[PoMarbleRace] lens unavailable:', err?.message || err);
      lens = null;
    }

    const graded = Fn(() => {
      const col = lensed.rgb.toVar();
      const luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
      col.assign(mix(vec3(luma), col, uSaturation));
      col.assign(col.sub(0.5).mul(uContrast).add(0.5));
      col.assign(max(col.mul(uTint), 0.0));
      // Subtle atmospheric warmth lift along top horizon + gentle natural vignette (zero tunnel rings)
      const topHaze = max(screenUV.y.sub(0.62), 0.0).mul(0.08);
      col.assign(mix(col, col.mul(vec3(1.02, 1.0, 0.96)), topHaze));
      const c = screenUV.sub(0.5);
      col.mulAssign(dot(c, c).mul(0.14).oneMinus());
      return vec4(col, 1.0);
    })();

    // TRAA already resolved the edges when the stack runs it; FXAA is the low-tier path.
    pipeline.outputNode = stack.antialiased ? renderOutput(graded) : fxaa(convertToTexture(renderOutput(graded)));
  } catch (err) {
    console.warn('[PoMarbleRace] TSL RenderPipeline unavailable, using direct WebGPU render:', err?.message || err);
    try { stack?.dispose(); } catch { /* half built */ }
    stack = null;
    pipeline = null;
  }
  // GPU colliding particles (fxRace.js -> platform/3d/gpuParticles.js) reproject into this depth.
  raceFx.attachGpu?.({ renderer, camera, depth: stack?.depthNode ?? null });

  // ── Per-map theme ─────────────────────────────────────────────────────
  // Each map in maps.js may carry a `theme`: background (which is also the fog colour, so the
  // horizon never shows a seam), fog range, the three lights and
  // exposure. A map without one keeps the rig above. The light COUNT never changes, so switching
  // theme never recompiles a shader.
  function setTheme(t) {
    if (!t) return;
    renderer.setClearColor(t.bg, 1);
    scene.background.setHex(t.bg);
    scene.fog.color.setHex(t.bg);
    scene.fog.near = t.fogNear;
    scene.fog.far = t.fogFar;
    fogBase.near = t.fogNear; fogBase.far = t.fogFar;
    applyClearAir();
    ambient.color.setHex(t.ambient[0]); ambient.intensity = t.ambient[1];
    hemi.color.setHex(t.hemi[0]); hemi.groundColor.setHex(t.hemi[1]); hemi.intensity = t.hemi[2];
    key.color.setHex(t.key[0]); key.intensity = t.key[1];
    renderer.toneMappingExposure = t.exposure;
    baseExposure = t.exposure ?? 1.0;
    raceFx.setTheme(t);   // a theme with `reflect` asks for SSR (fxRace.js)
    stack?.setReflections(giOn && tier === 'high');   // the shared stack's SSR: opt-in, high tier only
    lens?.setAtmosphere?.(t.id);          // #2 volumetric biome mist & heat-haze advection
    if (t.sky) {
      uSkyZenith.value.setHex(t.sky.zenith);
      uSkyHorizon.value.setHex(t.sky.horizon);
      uSkyGround.value.setHex(t.sky.ground);
      uSunColor.value.setHex(t.sky.sun);
      const elev = t.sky.sunElev ?? 0.36;
      uSunDir.value.set(0.32, elev, 0.85).normalize();
      syncSunOffset();
      const nextEnv = buildEnvFromSky(t.sky);
      const oldEnv = marbleEnv;
      marbleEnv = nextEnv;
      oldEnv?.dispose?.();
    }
  }

  // ── Clear air (#3): the pre-race flyover looks at the whole course from high up, where the
  // race's fog would grey everything out. `clearAir` 0..1 pushes the fog and the far plane out.
  const fogBase = { near: scene.fog.near, far: scene.fog.far };
  let clearAir = 0;
  function applyClearAir() {
    const k = 1 + clearAir * 14;
    scene.fog.near = fogBase.near * k;
    scene.fog.far = fogBase.far * k;
    const far = 1000 + clearAir * 5000;
    if (Math.abs(camera.far - far) > 1) { camera.far = far; camera.updateProjectionMatrix(); }
  }
  function setClearAir(k) {
    const v = Math.max(0, Math.min(1, k));
    if (v === clearAir) return;
    clearAir = v;
    applyClearAir();
    // From the high shot the canyon-wall splats read as grey smoke over the course: they sit it out.
    if (backdrop) backdrop.object.visible = clearAir < 0.3;
  }

  // ── Impact light pulses (GFX #5) ──────────────────────────────────────
  // A hard hit or a kicker discharge lights the track around it for a beat. Three point lights
  // live in the scene from the start at zero intensity and are only re-aimed and brightened:
  // adding and removing lights would change the light count and recompile every lit material.
  const PULSES = 3;
  const pulses = Array.from({ length: PULSES }, () => {
    const l = new THREE.PointLight(0xffffff, 0, 26, 2);
    scene.add(l);
    return { light: l, life: 0, peak: 0 };
  });
  let pulseHead = 0;
  const pulseHeadRef = () => {
    const p = pulses[pulseHead];
    pulseHead = (pulseHead + 1) % PULSES;
    return p;
  };
  function pulseLight(pos, colorHex, strength = 1) {
    const p = pulseHeadRef();
    p.light.position.set(pos.x, pos.y + 2.5, pos.z);
    p.light.color.set(colorHex);
    p.peak = 150 * strength;   // candela; ≈ 3× the key light on the floor right under it
    p.life = 1;
  }
  function updatePulses(dt) {
    for (const p of pulses) {
      if (p.life <= 0) continue;
      p.life = Math.max(0, p.life - dt / 0.35);
      p.light.intensity = p.peak * p.life * p.life;
    }
  }

  // ── #3 MegaLights-Style Dynamic Clustered Track Illumination ───────────
  // Fixed pool of 10 dynamic PointLights allocated once (never changes light count mid-race)
  // paired with ClusteredLightGrid binning metadata for boost pads, coils, kickers & top marbles.
  const clusterGrid = new ClusteredLightGrid({ tier });
  const TRACK_LIGHT_POOL = tier === 'low' ? 0 : 10;
  const trackLights = Array.from({ length: TRACK_LIGHT_POOL }, () => {
    const l = new THREE.PointLight(0xffffff, 0, 22, 2);
    scene.add(l);
    return l;
  });
  function updateTrackLights(items) {
    if (!trackLights.length) return;
    clusterGrid.reset();
    let i = 0;
    if (items && items.length) {
      for (const it of items) {
        if (i >= trackLights.length) break;
        const l = trackLights[i++];
        l.position.set(it.x, it.y + (it.lift ?? 1.8), it.z);
        l.color.setHex(it.color);
        l.distance = it.radius ?? 22;
        l.intensity = it.intensity ?? 45;
        clusterGrid.addLight(it.x, it.y, it.z, l.distance, l.color.r, l.color.g, l.color.b, l.intensity);
      }
      clusterGrid.assignClusters();
    }
    for (; i < trackLights.length; i++) trackLights[i].intensity = 0;
  }

  // Sparkle/spark bursts disabled; kept as a no-op for caller compatibility.
  function burstSparks() { }

  function burstConfetti(pos, count = 24) {
    raceFx.burst('confetti', pos, null, count);
  }

  // ── Audio spatialization helper (#9) ──────────────────────────────────
  // Turns a world position into a stereo pan and a distance gain relative to the LIVE camera,
  // so audio.js never needs to know about the camera or three.js at all. Pan comes from the
  // projected NDC x, which is exactly "where on screen did this happen" — the thing a player
  // is actually looking at when the sound arrives.
  const _cue = new THREE.Vector3();
  const AUDIO_NEAR = 30;        // full volume within this distance
  const AUDIO_FAR = 420;        // floor volume at/after this distance
  const AUDIO_FLOOR = 0.18;     // distant events recede but never vanish
  function audioCue(pos) {
    _cue.set(pos.x, pos.y, pos.z);
    const dist = _cue.distanceTo(camera.position);
    _cue.project(camera);
    // NDC x is unbounded behind the camera; clamp so an off-screen event pans hard rather than
    // producing a nonsense pan value.
    const pan = Math.max(-1, Math.min(1, _cue.x));
    const t = Math.max(0, Math.min(1, (dist - AUDIO_NEAR) / (AUDIO_FAR - AUDIO_NEAR)));
    return { pan, gain: 1 - (1 - AUDIO_FLOOR) * t, dist };
  }

  const camTarget = new THREE.Vector3();
  const prevFwd = new THREE.Vector3(0, 0, 1);
  let camRoll = 0;
  let baseExposure = 1.0;
  let adaptExposure = 1.0;
  let haveTarget = false;
  let cutT = 0;                 // seconds left on the accelerated post-cut ease
  let fovPunch = 0;
  let csmFov = FOV_BASE;
  function punchFov() { fovPunch = -9; }
  let swoopT = 0;               // seconds left on the finish swoop (#26)
  let swoopDir = 1;

  // ── #3 grade state ────────────────────────────────────────────────────
  // Live values are eased toward the targets every frame so a grade change is always a
  // transition and never a cut.
  let gradeTo = GRADES.racing;
  const gradeNow = {
    tint: new THREE.Vector3(1, 1, 1), contrast: 1, saturation: 1,
  };

  // Name one of GRADES ('pick' | 'racing' | 'final' | 'win' | 'loss'). Unknown names are
  // ignored rather than throwing — the grade is decoration, and a typo here must never take
  // the render loop down mid-race.
  function setGrade(name) {
    const g = GRADES[name];
    if (g) gradeTo = g;
  }

  function updatePost(dt) {
    const k = 1 - Math.exp(-3.2 * dt);      // grade easing; slower than the FOV so it reads as a mood shift
    gradeNow.tint.x += (gradeTo.tint[0] - gradeNow.tint.x) * k;
    gradeNow.tint.y += (gradeTo.tint[1] - gradeNow.tint.y) * k;
    gradeNow.tint.z += (gradeTo.tint[2] - gradeNow.tint.z) * k;
    gradeNow.contrast += (gradeTo.contrast - gradeNow.contrast) * k;
    gradeNow.saturation += (gradeTo.saturation - gradeNow.saturation) * k;

    uTint.value.copy(gradeNow.tint);
    uContrast.value = gradeNow.contrast;
    uSaturation.value = gradeNow.saturation;
  }

  // ── Left-drag mouse orbit around the followed target ──────────────────
  let orbitYaw = 0;
  let orbitPitch = CAM_DEFAULT_PITCH; // start tilted down so the marble sits centered, not at the top
  let dragging = false;
  let lastX = 0, lastY = 0;
  const YAW_SPEED = 0.008, PITCH_SPEED = 0.006;
  const PITCH_MIN = -0.55, PITCH_MAX = 1.15;

  const canvas = renderer.domElement;
  canvas.style.cursor = 'grab';
  canvas.style.touchAction = 'none';

  const onPointerDown = (e) => {
    if (e.button !== 0) return;           // left button only
    dragging = true;
    lastX = e.clientX; lastY = e.clientY;
    canvas.style.cursor = 'grabbing';
    try { canvas.setPointerCapture(e.pointerId); } catch { }
  };
  const onPointerMove = (e) => {
    if (!dragging) return;
    const dx = e.clientX - lastX, dy = e.clientY - lastY;
    lastX = e.clientX; lastY = e.clientY;
    orbitYaw -= dx * YAW_SPEED;
    orbitPitch = Math.max(PITCH_MIN, Math.min(PITCH_MAX, orbitPitch + dy * PITCH_SPEED));
  };
  const onPointerUp = () => {
    dragging = false;
    canvas.style.cursor = 'grab';
  };
  stage.listen(canvas, 'pointerdown', onPointerDown);
  stage.listen(canvas, 'pointermove', onPointerMove);
  stage.listen(window, 'pointerup', onPointerUp);

  // The stage measures the container (deferred ResizeObserver + window resize) and sizes the
  // renderer, composer and camera aspect; the passes that own their own targets follow here.
  // Both of these own internal render targets sized independently of the composer's; missing
  // either leaves it sampling a stale buffer at the old aspect (AO / bokeh stretched).
  const rig = attachRenderer(stage, renderer, { camera, onResize: (view) => stack?.resync(view.dpr) });
  const resize = () => rig.resize();

  // Smoothly move the camera to orbit-and-follow `pos`. With no drag this is the default
  // above-and-behind view; left-drag adds a yaw/pitch offset that rotates around the target.
  // `forward` (optional) is the track's full 3D heading at the followed marble. It places the
  // camera (behind along the track rather than behind in world -Z, and lifted by the climb of
  // the ground behind) as well as aiming it down-track along travel, so the road ahead reads
  // around curves and down the ramp. `speed` (optional) drives the speed-reactive FOV.
  function followTarget(pos, dt, snap, forward, speed) {
    // Track-relative framing. A fixed world -Z offset would be wrong twice over
    // on this track: the chute TURNS (so "behind in -Z" can put the camera in FRONT of the
    // marble through a hairpin), and it DESCENDS at up to ~0.42 (so a fixed world-Y lift leaves
    // the eye below the 44-unit berms of the stretch behind, which then wall the shot in — the
    // pulled-back CAM_BACK made that unmissable). Offsetting along the track's own heading and
    // adding the climb of the ground behind keeps the eye CAM_HEIGHT above the *track surface*
    // it has to see over, on the flat and on the ramp alike.
    let fx = 0, fy = 0, fz = 1;                  // unit heading of travel; +Z when not supplied
    if (forward) {
      const L = Math.hypot(forward.x, forward.y, forward.z) || 1;
      fx = forward.x / L; fy = forward.y / L; fz = forward.z / L;
    }
    const fxz = Math.hypot(fx, fz) || 1;
    // #26 swoop: a sine out-and-back added to the orbit, so it composes with any drag offset.
    let yaw = orbitYaw, pitch = orbitPitch;
    if (swoopT > 0) {
      const e = Math.sin(Math.PI * (1 - swoopT / SWOOP_TIME));
      yaw += swoopDir * SWOOP_YAW * e;
      pitch = Math.min(PITCH_MAX, pitch + SWOOP_PITCH * e);
      swoopT = Math.max(0, swoopT - Math.max(0, dt));
    }
    const horiz = CAM_BACK * Math.cos(pitch);
    const vert = CAM_HEIGHT + CAM_BACK * Math.sin(pitch);
    const climb = -(fy / fxz) * horiz;           // fy < 0 descending → the ground behind is higher
    // Backward heading rotated by the orbit yaw; yaw 0 → directly behind, matching the old
    // (sin, -cos) world offset when `forward` is +Z.
    const bx = -fx / fxz, bz = -fz / fxz;
    const cy = Math.cos(yaw), sy = Math.sin(yaw);
    const desired = new THREE.Vector3(
      pos.x + (bx * cy - bz * sy) * horiz,
      pos.y + vert + climb,
      pos.z + (bx * sy + bz * cy) * horiz);
    // `snap` no longer teleports. It arms CAM_CUT_TIME of accelerated easing, so a director's
    // cut still resolves in a few frames but travels rather than warping. The one true warp
    // left is placement: the first call, and the dt === 0 calls _buildTrack makes to frame the
    // start gate, where easing would move the camera nowhere at all.
    if (snap) cutT = CAM_CUT_TIME;
    const instant = !haveTarget || dt <= 0;
    const a = instant ? 1 : 1 - Math.exp(-(cutT > 0 ? CAM_CUT_LERP : CAM_LERP) * dt);
    cutT = Math.max(0, cutT - dt);
    camera.position.lerp(desired, a);

    // Look-ahead along the direction of travel (falls back to straight down-track). Only when
    // roughly behind the target, so it stays centred when orbited round. Lift the look-at point
    // so the marble (radius ≈ 1) sits ~mid-screen instead of clipped against the bottom edge.
    // The aim point rides the full 3D heading, so on the ramp it tracks the road DOWN instead of
    // floating above it — aiming a flat CAM_LOOKAHEAD ahead in XZ only pointed the camera at
    // empty air over a descent, which is half of why the ramp never read.
    const laFactor = Math.max(0, Math.cos(yaw)) * CAM_LOOKAHEAD;
    const look = new THREE.Vector3(
      pos.x + fx * laFactor,
      pos.y + fy * laFactor + CAM_LOOK_LIFT,
      pos.z + fz * laFactor);
    if (!haveTarget) { camTarget.copy(look); haveTarget = true; }
    camTarget.lerp(look, a);
    camera.lookAt(camTarget);

    // #10 Physical camera weight: banked lateral G-force roll in curves + gentle sun/shade exposure adaptation
    if (!motionReduced() && dt > 0) {
      const turnCross = prevFwd.x * fz - prevFwd.z * fx;
      const spdN = Math.min(1, (speed || 0) / 70);
      const targetRoll = Math.max(-0.055, Math.min(0.055, turnCross * 2.4 * spdN));
      camRoll += (targetRoll - camRoll) * (1 - Math.exp(-3.6 * dt));
      if (Math.abs(camRoll) > 0.0005) camera.rotateZ(camRoll);
    } else {
      camRoll = 0;
    }
    prevFwd.set(fx, fy, fz);
    if (dt > 0) {
      const sunAlign = fx * uSunDir.value.x + fy * uSunDir.value.y + fz * uSunDir.value.z;
      const expTarget = baseExposure * (1.0 - sunAlign * 0.06);
      adaptExposure += (expTarget - adaptExposure) * (1 - Math.exp(-0.85 * dt));
      renderer.toneMappingExposure = adaptExposure;
    }

    // Keep the shadow-casting key light (and its frustum) over the action for crisp shadows,
    // aligned directly to the sky dome's visible sun direction (#3).
    const qx = Math.round(pos.x / SHADOW_TEXEL) * SHADOW_TEXEL;
    const qy = Math.round(pos.y / SHADOW_TEXEL) * SHADOW_TEXEL;
    const qz = Math.round(pos.z / SHADOW_TEXEL) * SHADOW_TEXEL;
    key.position.set(qx + sunOffset.x, qy + sunOffset.y, qz + sunOffset.z);
    key.target.position.set(qx, qy, qz + 6);
    key.target.updateMatrixWorld();

    // FOV: base + speed-reactive widening (#4) + start-line punch (#10), all eased toward.
    const spd = speed || 0;
    const speedT = Math.max(0, Math.min(1, (spd - FOV_SPEED_LO) / (FOV_SPEED_HI - FOV_SPEED_LO)));
    const targetFov = FOV_BASE + speedT * FOV_SPEED_ADD + fovPunch;
    camera.fov += (targetFov - camera.fov) * (1 - Math.exp(-5 * dt));
    camera.updateProjectionMatrix();
    // The cascades are fitted to the view frustum: refit when the speed FOV has moved it enough to matter.
    if (Math.abs(camera.fov - csmFov) > 1.5) { csmFov = camera.fov; sun.updateFrustums(); }
    fovPunch = Math.abs(fovPunch) > 0.05 ? fovPunch * Math.exp(-6 * dt) : 0;

    // Camera shake, applied LAST so it offsets the final framing. Put
    // before lookAt it would be cancelled out, because lookAt recomputes the
    // orientation from the (already shaken) position and the shake would only
    // translate the eye without moving the image.
    PostFx.applyCameraShake(camera, performance.now() / 1000, 1.4);

    updatePulses(dt);
    raceFx.update(dt, spd);         // #24/#28 bursts and the speed streak follow the shot's marble
    updatePost(dt);                 // #3 TSL colour grade + streak uniforms
  }

  // Place the camera outright (the pre-race flyover, #3). The follow cam picks up from wherever
  // this leaves it, so handing back to followTarget eases rather than cuts.
  function setCameraPose(pos, look, lightAt) {
    camera.position.copy(pos);
    camTarget.copy(look);
    haveTarget = true;
    camera.lookAt(camTarget);
    camera.fov += (FOV_BASE - camera.fov) * 0.2;
    camera.updateProjectionMatrix();
    const at = lightAt || look;
    const qx = Math.round(at.x / SHADOW_TEXEL) * SHADOW_TEXEL;
    const qy = Math.round(at.y / SHADOW_TEXEL) * SHADOW_TEXEL;
    const qz = Math.round(at.z / SHADOW_TEXEL) * SHADOW_TEXEL;
    key.position.set(qx + sunOffset.x, qy + sunOffset.y, qz + sunOffset.z);
    key.target.position.set(qx, qy, qz + 6);
    key.target.updateMatrixWorld();
  }

  // ── Lens state (lens.js) ──
  // The sun the shafts stream from is a low virtual one ahead and to the side of the camera: the
  // real key light sits almost overhead, out of any chase shot, and would throw no rays at all.
  const _sunV = new THREE.Vector3(), _fwd = new THREE.Vector3(), _side = new THREE.Vector3();
  const _proj = new THREE.Vector3();
  let pipSubject = null;   // { pos: Vector3, dir: Vector3 } of the leader, or null
  let pipFrame = 0;
  const pipRect = [0.72, 0.06, 0.97, 0.3];
  /** Where a world point lands on screen, as uv (0..1, top-left), or null behind the camera. */
  function screenOf(pos) {
    _proj.set(pos.x, pos.y, pos.z).project(camera);
    if (_proj.z > 1) return null;
    return { x: (_proj.x + 1) / 2, y: (1 - _proj.y) / 2 };
  }
  function lensFrame(dt, st) {
    if (!lens) return;
    const w = canvas.clientWidth || 1, h = canvas.clientHeight || 1;
    // The inset: a quarter of the width (200-340 px), 16:9, tucked under the top-right corner.
    const pw = Math.max(200, Math.min(340, w * 0.26));
    const ph = pw * 9 / 16;
    const top = 16 + (w < 640 ? 44 : 0);
    pipRect[0] = (w - 16 - pw) / w; pipRect[1] = top / h; pipRect[2] = (w - 16) / w; pipRect[3] = (top + ph) / h;
    pipSubject = st.leader || null;
    camera.getWorldDirection(_fwd);
    _fwd.y = 0;
    if (_fwd.lengthSq() < 1e-6) _fwd.set(0, 0, 1);
    _fwd.normalize();
    _side.set(-_fwd.z, 0, _fwd.x);
    _sunV.copy(_fwd).multiplyScalar(0.86).addScaledVector(_side, 0.32);
    _sunV.y += 0.3;
    _sunV.normalize().multiplyScalar(600).add(camera.position);
    const sp = screenOf(_sunV);
    lens.update(dt, {
      w, h,
      boost: 0,
      final: st.final || 0,
      blur: effects !== 'lite' && !!st.racing,
      pip: effects !== 'lite' && !!pipSubject,
      racing: !!st.racing,
      pipRect,
      sun: sp ? { x: sp.x, y: sp.y, on: !!st.racing } : { x: 0.5, y: -1, on: false },
    });
  }
  // The leader cam: a chase shot of the leader rendered into the lens's small target, every third
  // frame. The shadow map is reused (not re-rendered for this camera) and the splat backdrop sits
  // this pass out: its depth sort belongs to the main camera, and sorting for two cameras a frame
  // would thrash the worker.
  function renderPip() {
    if (!lens || !pipSubject || lens.pipAlpha <= 0.002) return;
    if ((pipFrame++ % 3) !== 0) return;
    const { pos, dir } = pipSubject;
    const cam = lens.pipCam;
    cam.position.set(pos.x - dir.x * 13, pos.y - dir.y * 13 + 6.5, pos.z - dir.z * 13);
    cam.lookAt(pos.x + dir.x * 9, pos.y + dir.y * 9 + 1, pos.z + dir.z * 9);
    const auto = key.shadow.autoUpdate;
    const bd = backdrop ? backdrop.object.visible : false;
    key.shadow.autoUpdate = false;
    if (backdrop) backdrop.object.visible = false;
    const prev = renderer.getRenderTarget();
    try {
      renderer.setRenderTarget(lens.pipTarget);
      renderer.render(scene, cam);
    } catch (err) {
      console.warn('[PoMarbleRace] leader cam failed:', err?.message || err);
      pipSubject = null;
    } finally {
      renderer.setRenderTarget(prev);
      key.shadow.autoUpdate = auto;
      if (backdrop) backdrop.object.visible = bd;
    }
  }

  // ── Act-reactive dynamic lighting cross-fade across Grand Circuit's 5 Acts ──
  const ACT_LIGHTS = [
    { bg: new THREE.Color(0x16110e), key: new THREE.Color(0xffd2a0), hemi: new THREE.Color(0xffdca8) }, // Act 1: Spiral Works (warm sodium)
    { bg: new THREE.Color(0x0a0a1e), key: new THREE.Color(0xe0dcff), hemi: new THREE.Color(0xb89cff) }, // Act 2: Neon Canyon (neon violet)
    { bg: new THREE.Color(0x16243a), key: new THREE.Color(0xffe6b8), hemi: new THREE.Color(0xbce0ff) }, // Act 3: Grand Spiral (golden sky)
    { bg: new THREE.Color(0x071a26), key: new THREE.Color(0x8be9fd), hemi: new THREE.Color(0x38bdf8) }, // Act 4: Playground Tunnel (cool cyan)
    { bg: new THREE.Color(0x180a16), key: new THREE.Color(0xffb4c8), hemi: new THREE.Color(0xf472b6) }, // Act 5: Double Gauntlet (electric finale)
  ];
  // A dealt course (composer.js) brings its own act colours: [{ bg, key, hemi }] as hex.
  function setActLights(list) {
    if (!list || !list.length) return;
    ACT_LIGHTS.length = 0;
    for (const l of list) ACT_LIGHTS.push({ bg: new THREE.Color(l.bg), key: new THREE.Color(l.key), hemi: new THREE.Color(l.hemi) });
  }

  // ── The flume's water (#14) ──
  // Foam is the fluid grid's density (flume.js), read through the surface's UVs, which ARE the
  // grid's cells. Clear water is a deep teal with ripples running down the flume; foam turns it
  // white, opaque and rough. setFoam swaps the texture when the GPU grid takes over.
  function waterMaterial(foamTex) {
    const { texture, uv, time, vec3, float, mix, sin, smoothstep, pow, abs, dot, normalize, positionViewDirection, normalView } = TSL;
    const foamNode = texture(foamTex, uv());
    const u = uv();
    const rippleA = sin(u.y.mul(70).sub(time.mul(7)).add(sin(u.x.mul(29).add(time)).mul(1.4))).mul(0.5).add(0.5);
    const rippleB = sin(u.x.mul(52).add(time.mul(5.2)).sub(u.y.mul(34))).mul(0.5).add(0.5);
    const curlBoost = smoothstep(0.08, 0.65, foamNode.g);
    const foam = smoothstep(0.04, 0.55, foamNode.r.add(curlBoost.mul(0.35)));
    const white = vec3(0.94, 0.98, 1.0);
    const shallow = vec3(0.14, 0.52, 0.66);
    const deep = vec3(0.02, 0.18, 0.3);
    const ndv = abs(dot(normalize(normalView), normalize(positionViewDirection)));
    const fresnel = pow(max(float(1).sub(ndv), float(0.0001)), 3.0);
    const base = mix(deep, shallow, rippleA.mul(0.32).add(rippleB.mul(0.22)).add(fresnel.mul(0.45)));
    const m = new THREE.MeshStandardNodeMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide, metalness: 0.05 });
    m.colorNode = mix(base, white, foam);
    m.opacityNode = float(0.54).add(foam.mul(0.42)).add(fresnel.mul(0.14));
    m.roughnessNode = mix(float(0.04), float(0.58), foam);
    m.emissiveNode = white.mul(foam).mul(0.26).add(vec3(0.25, 0.72, 0.92).mul(fresnel).mul(0.18));
    m.userData.setFoam = (t) => { foamNode.value = t; };
    return m;
  }

  // ── Caustics (#13) and the splat backdrop (#19) ──
  let caustics = null;
  function setCaustics(list) {
    if (!caustics) {
      try { caustics = createCaustics(scene); } catch (err) { console.warn('[PoMarbleRace] caustics unavailable:', err?.message || err); caustics = false; }
    }
    if (caustics) caustics.update(list);
  }
  let backdrop = null;
  // Splats per tier: the walls are most of the frame's edges, but every splat is overdraw.
  const BACKDROP_BUDGET = { high: 170000, medium: 100000, low: 50000 };
  function setBackdrop(spec) {
    if (backdrop) { backdrop.dispose(); backdrop = null; }
    if (!spec) return;
    try {
      backdrop = buildBackdrop(spec, BACKDROP_BUDGET[tier] ?? BACKDROP_BUDGET.medium);
      scene.add(backdrop.object);
    } catch (err) {
      console.warn('[PoMarbleRace] splat backdrop unavailable:', err?.message || err);
      backdrop = null;
    }
  }

  function setActLighting(actIndex, dt) {
    const target = ACT_LIGHTS[actIndex];
    if (!target) return;
    const rate = 1 - Math.exp(-2.2 * Math.min(dt || 0.016, 0.05));
    scene.background.lerp(target.bg, rate);
    if (scene.fog) scene.fog.color.lerp(target.bg, rate);
    key.color.lerp(target.key, rate);
    hemi.color.lerp(target.hemi, rate);
  }

  return {
    scene,
    camera,
    renderer,
    // Handed to createMarbles so ONLY the marble materials get a specular environment (#3).
    get marbleEnv() { return marbleEnv.texture; },
    get sunDir() { return uSunDir.value; },
    add(obj) { scene.add(obj); },
    remove(obj) { scene.remove(obj); },
    // True where the device can afford the heavy passes (GTAO, glass transmission).
    heavy,
    followTarget,
    burstSparks,
    burstConfetti,
    pulseLight,       // GFX #5
    updateTrackLights, // #3 MegaLights-style pooled clustered lights
    getClusterStats: () => ({ lights: clusterGrid.lightCount, tier }),
    updateBackdrop: (dt, opts) => backdrop?.update?.(dt, opts),
    setTheme,
    setActLighting,
    setActLights,
    waterMaterial,
    setCaustics,
    setBackdrop,
    audioCue,         // #9
    setGrade,         // #3
    punchFov,
    setCameraPose,    // #3 the pre-race flyover
    setClearAir,      // #3 fog pushed out for the flyover's high shot
    screenOf,
    /** #12 a shockwave in the lens where `pos` lands on screen. */
    shockwave(pos, k = 1) {
      if (!lens || effects === 'lite') return;
      const sp = screenOf(pos);
      if (sp) lens.shockwave(sp.x, sp.y, k);
    },
    /** #15 water on the lens. */
    splash(n) { if (lens && effects !== 'lite') lens.splash(n); },
    /** Per-frame lens state: { racing, final 0..1, leader: { pos, dir } | null }. */
    lensFrame,
    /** The leader-cam inset as uv [x0, y0, x1, y1], for the HUD's label. */
    get pipRect() { return pipRect; },
    get pipAlpha() { return lens ? lens.pipAlpha : 0; },
    get lens() { return lens; },
    photoFinish() {
      // Handled via finishSwoop + TSL bloom/grade transition on WebGPU.
    },
    /** #24 GPU burst: kind 'kicker' | 'pop' | 'boost' | 'finish' | 'sparks' | 'confetti'. */
    burstFx(kind, pos, dir, big) { raceFx.burst(kind, pos, dir, big); },
    /** The race effects (fxRace.js); `.gpu` is the colliding compute-particle system, for tools and tests. */
    get raceFx() { return raceFx; },
    /** #28 the followed marble is on a boost pad: the streak swells. */
    setBoosting(b) { raceFx.setBoosting(b); },
    /** #26 swing the camera round the winner at the line. Skipped on Lite and under reduced motion. */
    finishSwoop() {
      if (effects === 'lite' || motionReduced()) return;
      swoopDir = Math.random() < 0.5 ? -1 : 1;
      swoopT = SWOOP_TIME;
    },
    /** 'full' | 'lite' — toggles GPU bursts, speed streak, and swoop. */
    setEffects(level) {
      effects = level === 'lite' ? 'lite' : 'full';
      raceFx.setLevel(effects);
      if (effects === 'lite') swoopT = 0;
    },
    get effects() { return effects; },
    composer: pipeline,
    /** The shared post stack (null on the plain render path): features, exposure, scale, budget. */
    post: () => stack,
    sun,
    gpuTimer,
    createBackdropBlur(tex, amount = 0.55) { return createBlurredBackdrop(THREE, renderer, tex ?? marbleEnv.texture, amount); },
    render() {
      skyDome.position.copy(camera.position);
      gpuTimer?.sampleBefore(30);
      if (pipeline && effects !== 'lite') { renderPip(); stack?.update(); pipeline.render(); }
      else renderer.render(scene, camera);
      gpuTimer?.sampleAfter();
    },
    resize,
    dispose() {
      skyGeo.dispose(); skyMat.dispose(); scene.remove(skyDome);
      if (caustics) caustics.dispose();
      lens?.dispose();
      setBackdrop(null);
      raceFx.dispose();
      marbleEnv.dispose();
      gpuTimer?.dispose();
      clustered.then?.((c) => c?.dispose?.()).catch?.(() => {});
      try { bloomNode?.dispose?.(); } catch { }
      try { stack?.dispose(); } catch { }
      sun.dispose();
    },
  };
}
