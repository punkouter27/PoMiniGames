# Overview

How the site works as a whole: hosting, online play, scores, the hub and the shared shell. Moved out of README.md on 2026-11-29; the README keeps the short version.


Fourteen small games on one website. The browser runs each game in full, including its
computer opponents; the server referees online play, checks and stores scores. There is no
sign-in: a player is a random browser id plus three initials.

- **One origin.** The API host serves the Blazor client it is then called by, so there is no
  cross-site setup in production.
- **Each game is a Razor page plus a JavaScript engine** (`wwwroot/js/<game>/`), loaded on
  demand and wired together with JS interop callbacks.
- **Online play runs over 18 SignalR hubs.** Match, lobby and race state is held in server
  memory and is lost on restart.
- **Lobby recovery is visible.** Shared lobbies automatically rejoin after SignalR reconnects
  when the game supports it, report a failed rejoin, and offer a manual retry after reconnect
  attempts are exhausted.
- **A browser with no seat is told why (2026-11-20).** The shared `OnlineLobby` shows the
  server's own sentence and the one button that asks for a seat, in place of a "couldn't reach
  the lobby" toast beside a green "connected" pill:
  - *Refused* (a hub throws a `HubException` from `OpenSeat`, or answers `Join` with a roster the
    caller is not on): the reason, and **Try again**. While it waits, the visitor watches the room
    (`LobbyHub.Join` sends a refused caller the current `lobbyState`); when a seat frees the
    button becomes **Take the seat**. Nothing joins by itself: there are no queues.
  - *Removed* (`kicked`: the host, another tab of the same player, idling): the reason, and
    **Rejoin here**.
  - *Old build* (the refusal starts with `LobbyRefusal.ReloadPrefix`): **Reload**, through the
    service worker (`poPwa.applyUpdate`).
  - A lobby that words its own no-seat states opts out with `SeatNotices="false"` (Cabinet).
  - `LobbyPanel` takes four opt-in presentation parameters, used by Brawl: `Heading` (a sentence
    in place of "Players · n/m"), `QuietWhenConnected` (no "connected" pill while the hub is
    healthy), `ShowInvite="false"` and `UnreadyLabel`. A browser with no seat gets no Ready
    button in any lobby. The seat count is also on the card as `data-lobby-seats="n/m"`.
- **PoBrawl's online lobby (`/pobrawl/multi`) asks for one thing: Ready.**
  - The fighter is picked directly inside the lobby using the portrait `PoBrawlFighterGrid` with
    archetype filter chips (`All / Aggressor / Counter / Turtle`), a collapsible compact dossier
    peek, a pre-match RTT ping badge, and an SVG countdown ring. The pick is remembered
    (`pominigames:pobrawl-online-fighter`) and sent once the browser holds a seat.
  - The lobby card is one sentence that says what the room is waiting on and what to press, the
    two seats, and **Ready** / **Leave**. The empty seat holds **Invite a friend**.
  - Both seats ready counts down from three in each browser and the host's starts the fight;
    **Cancel Ready** calls it off.
  - The same player in a second tab still takes the seat over, and the older tab is now told so
    (`kicked`, with **Rejoin here**), as is a seat lost to idling. `PoBrawlLobbyService.Seat`
    reports every connection it displaced.
  - A full room refuses with "The room is full: two players are already in."
  - The hub refuses a browser whose `PoBrawlRollbackSim.WireVersion` (the `v` query parameter
    of the hub URL) is not the server's, and asks it to reload. Raise `WireVersion` with every
    change to an online rule, an input's bits or the packed state. A tab opened before
    2026-11-20 sends no version, so it is refused and still shows its old "couldn't reach the
    lobby" toast until it reloads.
- **PoBrawl's 1P ladder and 2P local are three-round bouts.** All three rounds (60 seconds
  each) are fought and scored on health at the bell (a bell too close to call is nobody's
  round), with round pips under the clock; whoever is ahead on rounds after the third takes it,
  level is a draw. A **KO ends the whole match** on the spot. The Cup, online and the training
  room stay one round. A hard enough beating in a short space is a **knockdown**: the fighter
  cannot be hit on the canvas and the **referee counts to ten**, one number a second. The blow
  that dropped them decides whether they beat it (`knockdown.js` `riseOdds`: a knockdown blow of
  10 damage or less is always beaten, 40 or more never, linear between, about half overall);
  one who beats it rises on a number from 3 to 8, and what the player holds as they rise still
  picks the get-up (plain, a roll, rising into the guard, or a wake-up strike). Counted out is a
  KO. The training room keeps the free get-up game, and online keeps its own rollback rules. Taps punch left-right-left (jab, cross); a coil
  is the right hand. Body damage costs each region something different: head = stunned longer
  and down sooner, torso = slower energy regen, arms = weaker strikes and a guard that leaks,
  legs = slower on the feet and off the canvas. The rules are pure modules
  (`js/pobrawl/energy.js`, `knockdown.js`, `rounds.js`, `combat.js`; the per-fighter state
  machine is `fighterTick.js`).
  The fastest-KO board takes a round-one knockout only. Online has the knockdown and both hands
  too, in the rollback sim's own integer terms (daze, down / rising / rolling, jab and cross), so
  the packed state grew from 26 ints to 38 (16 a corner), and to 42 with the taunt (see above).
- **PoBrawl has a grab and a taunt (2026-11-19), in every mode.** Locally (1P, 2P, the Cup,
  training) their numbers are `GRAB` and `TAUNT` in `js/pobrawl/constants.js`; online they are
  rules of the rollback sim (the online bullet further down).
  - **Grab:** its own key (**T** for Player 1, **O** for Player 2, a 🤼 button on the touch pad),
    or punch and kick together (the second button inside 0.07 s of the first counts; that is how
    a gamepad grabs). It is short, cannot be charged, goes straight through a held guard and throws the fighter
    (about 1.5 m, into the ropes, a turnbuckle or the crates if they are there); holding away as
    it starts throws them behind you. Any strike beats it: a fighter who is swinging, coiling,
    reeling or on the canvas cannot be grabbed, and grabbing air leaves a 0.45 s recovery. Two
    grabs at once break. A throw is never the knockout. Resolved by `hitResolution.js _tryGrab`.
  - **Taunt:** block tapped twice with the opponent out of strike range plays the fighter's
    entrance gesture: 1.1 s with no guard, steps or swing. Finish it and the energy bar refills,
    the signature meter gains 30% and the crowd roars; a blow that lands during it does 25% more.
    Seven seconds of cooldown. `fighterTick.js _canTaunt / _enterTaunt / _finishTaunt`.
  - **The CPU uses both** (`ai.js`, `tactics.js`): it grabs a player who hides behind the guard
    (weighted by the same turtle read and habit profile as its baits, never on rungs 1-2),
    taunts when it is well ahead and far away, and walks in to kick a player who taunts.
- **PoBrawl's corner talks between rounds (1P ladder).** At a round break one scripted line says
  what the round showed and what to do about it (`js/pobrawl/corner.js`: about ten rules, worst
  problem first). When one of the president's signature phrases did the damage, the line spells
  that phrase out from its own steps ("A jab, a jab, then a wound-up punch. Guard the last
  beat."), so the advice cannot drift from the pattern. It stays up until the bell and the page's
  live region reads it (`OnCornerAdvice`).
- **PoBrawl's recap counts more, and fights earn feats.** The round scorecard
  (`js/pobrawl/rounds.js blankStats`) also counts strikes thrown, perfect guards, grabs, taunts,
  times gassed and health lost by body part. The result's Recap tab adds accuracy, perfect
  guards, knockdowns and throws (rows nobody scored on are left out), and a Damage tab draws
  where each corner was hurt. Eleven **feats** (`js/pobrawl/feats.js`, mirrored by
  `PoBrawlFeats.cs`: a round without losing health, a win from 10 health or less, a knockout off
  a perfect guard's counter, and so on) are decided by the engine at the end of each round and
  reported with the result; the 1P page stores them per player (`pobrawl_feats_{name}`), each is
  an achievement on the profile, and Brawl HQ's Ladder tab lists them with a stamp for every
  president beaten.
- **PoBrawl keeps a poster of the last fight** (`js/pobrawl/keepsake.js`; 1P, 2P and the Cup).
  The poster is a frame from the last quarter second before the knockout (or the bell), both
  fighters still in the fight's own framing, with who beat whom, how and when lettered over it.
  It lives in memory only (nothing is uploaded, a reload forgets it) and is shown, downloaded and
  shared from Brawl HQ's **Last fight** tab, because the end card keeps its one button.
- **Online, the grab and the taunt are rules of the rollback sim (2026-11-20)**, written in both
  copies (`rollbackSim.js`, `PoBrawlRollbackSim.cs`) as two more presses: `Grab = 7` and
  `Taunt = 8` on `PoBrawlMatchAction`, so an input's press field is 4 bits wide, not 3.
  - **Grab (T, punch+kick chord within 70 ms for gamepads, or the 🤼 touch button):** takes hold of a
    corner within 1.3 m that is standing (not on the canvas, not swinging this frame, not still in
    a swing's cooldown, or one that is taunting). It ignores the guard, does a flat 9 damage with
    no roll, throws the corner 1.5 m and never knocks out. Grabbing air costs a 36-frame cooldown,
    a landed throw 24. Two grabs on one frame break. There is no back throw: the online ring is a
    line and P1 is always the left corner.
  - **Taunt (guard tapped twice):** only taken with the other corner on its feet and more than
    2.1 m away, at most once every 7 s. It lasts 66 frames with no walking, guard or swing, then
    adds 30 energy (online the bar is the special's meter). A blow or grab that lands during it
    does 125% and ends it.
  - The packed state is 42 ints (18 a corner: `taunt` and `tauntCd` are new), so a browser still
    running the old script cannot read a new server's snapshots until it reloads.
  - Parity is checked by `scripts/dev/brawl-rollback-golden.mjs` (the rules on the JavaScript copy,
    and the checksums of four scripted 4,000-frame fights) and `PoBrawlRollbackSimTests` (the same
    rules and the same fights on the C# copy). Change a rule in both, run the script, paste its
    numbers into the test.
  - `netplay.js` shows a grab's reach at once and what it did a tenth of a second later, when the
    hands close, so a rollback can still correct it.
- **PoBrawl's online 1v1 uses rollback netcode.** Both browsers and the server run the same
  integer, 60 Hz fight sim, written twice to give bit-identical results
  (`Shared/Games/PoBrawlRollbackSim.cs` and `wwwroot/js/pobrawl/rollbackSim.js`). Your own
  keys apply at once, two frames ahead; the opponent is predicted and the fight is
  re-simulated when their real input arrives. The match hub relays frame-stamped inputs
  (`matchInput`, echoed to everyone with the frame the server applied them on) and answers
  `Ping` for clock sync. Snapshots (`matchState`, the full sim state plus a checksum) go out
  at 10 Hz. The server decides which frame each input lands on and is the only source of the
  result. Corrections are presented, not hidden: a rollback that moves a fighter plays a
  2–3 frame chromatic smear, an unconfirmed swing trails a faint ghost, and a signal meter
  beside the corner pill shows the round trip and rollbacks per second.
- **Haptics are one platform layer.** `wwwroot/js/platform/impactBus.js` gates every controller rumble
  and phone vibration in the app: the Haptics setting (`pomini_haptics`, on by default), reduced
  haptics under reduced motion, and rate and duty caps so nothing holds a motor on. PoBrawl
  routes rumble to the local human only (`js/pobrawl/haptics.js`): a rising pulse while a strike
  charges, a tick on a perfect guard, thumps scaled by the hit, a long KO thud.
- **Sound is one mix.** `wwwroot/js/platform/audioBus.js` owns the single AudioContext: master volume
  (`pomini_volume`), an Effects level (`pomini_sfx_volume`, default 100) and a Music level
  (`pomini_music_volume`, default 0, so music is opt-in). Every sound is synthesized
  (`dsp.js` + `gameCues.js`), with no audio files. `musicLayers.js` adds adaptive layers that build
  with PoRacer's laps and PoBrawl's round clock. Shared camera-shake presets live in
  `feelPresets.js` (`window.PoFeel`), and particle bursts in `gpuFx.js`
  (`PoFx.burst(x, y, 'win' | 'ko' | 'highscore')`).
- **One game host for 2D and 3D (`wwwroot/js/platform/stage/`, `2d/`, `3d/`).** Every canvas engine
  runs on `createStage({ kind: '2d' | '3d', ... })`. The stage owns the canvas size through the
  shared pixel-ratio policy (`canvasDpr.js`), a loop-safe ResizeObserver, the rAF loop (dt clamp,
  optional fixed step, hitstop time scale), pause on a hidden tab or lost focus, the `PoQuality`
  tier and every teardown. Games keep only what they simulate and draw.
  - **Features are written once.** A feature is one file in `platform/stage/features/` plus one line in
    its `index.js`; `kind: 'any' | '2d' | '3d'` decides which stages get it, and `default: true` turns
    it on everywhere (a game opts out with `exclude: ['id']`). Today: `shake` (default, any; camera
    shake driven by `PoImpact` trauma), `renderBudget` (opt-in, 3D; the adaptive pixel-ratio and
    shadow ladder), `photoMode` (default, 3D, 2026-11-21; N freezes the game and opens a free camera with focus,
    exposure and Save PNG; never in an online or `/multi` route, and it takes a key the game does not bind:
    `userData.photoKey` / `boundKeys`) and `paper` (opt-in, 3D, 2026-11-20; loose paper simulated on the GPU:
    `stage.feature('paper').attach(scene, renderer, { rect, groundHeight, blocked, indoors })`, then
    `feed({ wind, movers })` each frame and `blast(x, z, strength, radius)`; the tier sets how many
    sheets unless the game pins `setLevel`; three.js loads only on `attach`).
  - **2D helpers:** `bindCanvas` and `makeLayer` (HUD and offscreen canvases), `fitWorld` (letterbox and
    integer-pixel scaling), `createParticles2D`, `tween.js` (easing, damp, spring), `createShaderQuad`
    (raw WebGL2 full-screen shaders).
  - **3D helpers:** `createRenderer(THREE, { api: 'webgl' | 'webgpu' | 'auto', tone, shadows, ... })` takes
    `THREE` as an argument, so it works with either build; every engine now passes the r186 one.
    `attachRenderer(stage, renderer, { camera, composer })` sizes the renderer on every resize and
    disposes it with the stage. `disposeObject3D` and `watchContextLoss` handle teardown and context
    loss, and `warmup` compiles shaders before the first frame. `fluidGrid.js` /
    `fluidGridGpu.js` (2026-11-20, from PoCapitol's gas) carry a light density (gas, smoke, dust)
    over the ground on a wind and pressure-solved flow round walls: `createFluidGrid(rect, cols,
    rows, blocked, indoors, { lifeOut, lifeIn, windShare })` on the CPU, `createGpuFluidGrid(...)` the
    same on WebGPU compute (resolves null without WebGPU; `lost()` says when to fall back).
  - **Shared r186 3D modules (2026-11-21, `platform/3d/`):** `postStack.js` (scene pass, TRAA, auto-exposure,
    lens flare, anamorphic streaks, SSGI and SSR as ONE HDR node; SSGI and SSR are *earned*: off at boot, on only after
    the measured p95 frame time shows headroom, shed at once and barred for a growing cooldown when it does not;
    `?postOff=ssgi,ssr,traa,exposure,flare,streak,dynres|all` switches passes off and `?postEarn=all` forces
    both on, for A/B), `postAddons.js` (the r186 addon imports), `shadows.js` (cascaded sun shadows + PCSS soft
    shadows; plain PCF on the WebGL2 fallback), `gpuParticles.js` (compute particles that collide with scene depth
    through `depthGrid.js`; capacity 65,536 / 32,768 / 16,384 on high / medium / low), `gpuCulling.js` (GPU frustum +
    occlusion culling into an indirect draw), `splats.js` (Gaussian-splat backdrops on r186: PoCabinet's court scan and its scanned house, with view-dependent colour; the sort worker culls to the view, thins what is far away and keeps to a draw budget, so a 2.8M-splat interior draws up to 450k at a time),
    `softBody.js` (XPBD soft bodies on the GPU).
- **GFX / physics / audio layer (2026-11-17).**
  All of these are in `wwwroot/js/platform/` and are lazy-imported by engines, except `springUi`, `framePacing`
  and `resultCeremony`, which load globally from `index.html`.
    Single-game modules live with their game: `pobrawl/` (`debrisField`, `softChain`, `ragdollBlend`, `simInterest`,
    `feelPresets`, `warmup`), `poecosystem/` (`ambisonics`, `geoTerrain`), `pocabinet/` (`diegeticBoard`, `gltfLoader`),
    `pofighter/` (`poseInput`, `particles2d`), `povoxelstrike/` (`damageSignature`), `pocapitol/` (`volumetricFog`).
    Shared motion/tier reads are `platform/prefs.js` (`motionReduced`, `liveTier`).
  - **Shared table:** `impactMaterials.js` is one table (metal, wood, stone, glass, rubber, paint, flesh, dirt,
    water) that drives the hit decals and particles (`damageSignature.js`), the debris (`debrisField.js`) and the
    synthesized hit sound (`impactSynth.js`).
  - **Graphics:**
    - `renderBudget.js`: the p95 frame-time quality ladder, never above the `PoQuality` tier.
    - `anticipation.js`: the pre-impact bloom and exposure dip.
    - `instancedPool.js`: fixed-size GPU pools.
    - `lightRig.js`: light presets, plus lightning that fires a `po-lightning` event.
    - `diegeticBoard.js`: an in-world board, always mirrored to an `aria-live` HUD.
    - `volumetricFog.js`: ray-marched fog, with fog cards as the fallback.
  - **Physics:**
    - `platform/physics/` (2026-11-21): one Rapier engine for the 3D games (`rapier.js` the world, contact events and a
      raycast; `cannonCompat.js` the cannon-es API on top of it, which PoMarbleRace and PoBrawl's props run on;
      `workerWorld.js` / `physicsWorker.js` for a worker-hosted world). Contacts reach `impactSynth` by themselves for
      materials that carry an `impactTag`.
    - `contactLoop.js`: a continuous rolling/scraping voice (worklet `worklets/contactVoice.js`) driven by contacts.
    - `feelPresets.fromImpulse/impulseImpact`: one profile for shake, hit-stop, blur, haptics and the crowd
      (a `po-crowd-recoil` event).
    - `ragdollBlend.js`, `debrisField.js` and `softChain.js`.
    - `simInterest.js`: interest management. Anything that is multiplayer or replay state is always simulated at
      full precision.
  - **Audio:**
    - `impactSynth.js` (pitch scales with object size).
    - `acousticProbe.js`: ray-cast early reflections and occlusion from the game's own geometry (PoEcosystem terrain, PoMarbleRace's course through Rapier).
    - `ambisonics.js`: a first-order ambience bed that rotates with the camera.
    - Acoustic zones: `acoustics.setZone/zoneAt`.
    - `tensionMixer.js`: drives six-stem `musicLayers`.
    - Keyboard-only `data-sonify` menu cues in `uiAudio.js` (pan ≤ 0.6, pitch carries the meaning). `uiAudio.js` loads globally
      from `index.html` so the listener binds on the hub; the hub mode chips opt in.
    - `speechBus.speakResultSummary`, which only speaks when the voice announcer is on.
  - **UI:**
    - `springUi.js` (`data-spring`/`data-magnetic`); `uiTargets.js` is the one list of controls that get the press spring
      and press cue (`uiAudio.js`).
    - The hub launch morph keeps the top bar still, adds an edge wipe and plays a sweep cue.
    - `resultCeremony.js`: the five-beat game-over sequence. It can be skipped and is off under reduced motion.
    - `framePacing.js`: after a heavier graphics tier is picked (PoCabinet's panel), a 60-second stutter
      watch rolls back to the last stable tier. (The Settings preview it also measured went with the sheet.)
  - **Wired into:**
    - PoCabinet: render budget, anticipation, light rig, standings board, tunnel/garage zones.
    - Voxel Strike: damage signatures.
    - PoCapitol: fog cards.
    - PoBrawl: impulse coupling, cloth banners, seeded debris, ragdoll smoothing, balloon interest culling.
    - PoMarbleRace: impact synth.
    - PoRacer: tension mixer.
- **No database.** Scores, ratings, saves and AI spend ledgers live in Azure Table Storage;
  PoEcosystem world files live in Blob Storage. A player is the browser's player id and
  initials; there is no Player table.
- **Computer opponents are hand-written rules, not trained models.** Difficulty is a table of
  numbers in source. No LLM and no AI service; all of it is classic game AI (2026-11-18):
  - **Connect Five / Tic-Tac-Toe** share one k-in-a-row engine (`Client/Services/BoardAi/`):
    time-budgeted iterative deepening (Easy 5 ms, Medium 40 ms, Hard 150 ms), a Zobrist
    transposition table, TT/killer/history move ordering, a gravity-aware VCF threat search, an
    opening book, shape-based evaluation, and MCTS (Connect Five Hard and top rungs). Weak rungs
    make plausible mistakes by softmax over the top moves instead of random moves. The top rung
    (Hard, Elo 1700+) of both games also plays a generated deep opening book (about 1,500 and 1,000
    positions, the first 8 plies along the best and plausible replies; `GridOpeningBook`, the
    `*DeepBook.g.cs` files, rewritten by the skipped `Generate_DeepOpeningBooks` test): a hit
    plays the stored move at once, a miss searches as before. Connect Five's MCTS rungs can also
    take policy priors from a 42 KB net (`wwwroot/models/boardai/connectfive.onnx`, 126-64-32-9,
    trained by `scripts/boardai/train.mjs` on MCTS self-play from the skipped
    `Generate_ConnectFiveSelfPlay` test). It runs in a worker with ONNX Runtime Web (WebGPU, else
    WASM; `js/boardai/priors.js`); `GridPriorCache` answers from memory, keeps one request in
    flight and returns nothing until the net has answered, so the search never waits and falls
    back to playouts alone. Only the policy is used (its value head is no better than chance).
  - **Brawl** (`js/pobrawl/`): a cross-session habit profile (`playerProfile.js`, localStorage key
    `pomini_pobrawl_profile`), an n-gram predictor of the player's next action (`predictor.js`),
    utility scoring of tactics under per-archetype behaviour trees (`tactics.js`: aggressor,
    counter-puncher, turtle) and bait-and-punish. The optional rung table in `rungTuning.json` is opt-in, not applied.
    `scripts/pobrawl/tune-rungs.mjs` Bayesian-tunes the rungs against a cloned-player bot toward a falling
    human-win curve (about 85% at rung 1 to 35% at rung 16); it writes `rungTuning.json` only when the
    validated curve is sane. A tiny 8->16->6 intent net (`models/pobrawl/intent-v1.onnx` + `.weights.json`,
    1.3 KB + 2.9 KB, trained offline by `scripts/pobrawl/train-intent.mjs` on simulated fights) feeds
    `onnxPredictor.js` (plain-JS forward pass, or ORT when a page exposes it) through the shared
    `platform/inferQueue.js` (one request in flight per key, TTL cache, fallback, never blocks) and
    blends into the swing read at rung 10 and up. In the free-for-all, `ffaAgents.js` attack tokens
    let at most two CPUs attack one target at once (10 Hz leases, released on hit/whiff/stagger/death);
    the rest circle and pick another target. Ringside commentary draws from a ~200-line bank
    (`commentaryLines.js`) with a recent-history no-repeat picker; lines are captions, read aloud only
    through the existing opt-in browser voice.
  - **Racer** (`Api/Features/PoRacer/PoRacerRacingLine.cs`): a per-track braking/acceleration
    speed profile and apex line, one-move defending and committed overtakes, rubber-banding capped
    at ±4% (solo only, off on the final lap), and bots that learn braking points from the fastest
    human lap (in memory only).
  - **Mule** (`Shared/Games/PoMule/PoMuleAi.cs`): goal planning per colonist (secure food/energy,
    mine, corner a good, cash out) and next-month price forecasts for buying and selling, still
    deterministic so the server's replay check matches. Land-auction bids (`PoMuleBidding`) come
    from 64 seeded Monte Carlo outcomes per candidate bid (plot value, noisy rival limits, the
    real auction rule, a quarter-deviation risk term), integer-only and seeded from the match seed,
    so they replay identically; the saved-match version went to 4.
- **No AI services.** PoFunQuiz and PoCoupleQuiz pick random questions from JSON banks
  (`Features/PoFunQuiz/Data/questions.json`, `Features/PoCoupleQuiz/Data/questions.json`)
  loaded into memory once at startup; PoCoupleQuiz matches answers with free fuzzy matching
  (`AnswerMatcher`). Question choice is shared by the room, so nothing adapts per player. Ecosystem, Brawl and Cabinet commentary is scripted. Cabinet's radio lines
  are also spoken: each scripted line was voiced once, on a developer machine, by
  `scripts/pocabinet/radio-voices.mjs` (a local text-to-speech model) and ships as an MP3, so no
  model runs in the browser or on the server. PoEcosystem's creature thoughts and the narrator
  line on its chronicle cards are spoken the same way (`scripts/poecosystem/voices.mjs`,
  `wwwroot/audio/poecosystem/`): the creature being studied says its thought, in a voice of
  its species, from where it stands.
- **Around the games.** The hub is the game cards plus *Watch all demos* (the Today card,
  streak, Continue strip, pins and filters were cut on 2026-10-19, the search box on 2026-11-15), and it
  launches games without rebooting the app. Each card carries one line saying what the game
  is, and its modes are capped at three chips with the rest behind a `+N` popover. On a phone
  the bottom bar is Games / Scores (2026-11-29; Leaderboards and My stats are the two tabs of
  Scores). Leaderboards have all-time and weekly boards, drawn as a podium for the
  top three and rank cards below, with the player's own place pinned when it falls outside the
  ten shown. The profile shows achievements behind a progress bar and the first three rows,
  with the rest on a disclosure. There is no version stamp in the page corner. The pages
  share one `PageHeader`. Gamepads work in every game
  and on the hub. The game-over sheet can share a result card. There is no settings page (removed in `080be6b6`).
  Each demo in the reel gets a 60-second slot, including games whose match ends early.
  Reel controls fit narrow phones, and Ecosystem skips its interactive onboarding in the
  reel. Mule reserves room for the controls and uses readable player cards in portrait.
  Every demo page gives the bar's height back through `--kiosk-clearance`, so a board's last
  row or a HUD panel never sits under the controls, and the bar keeps its labels at full
  contrast (it thins only its backdrop while the viewer is idle). A reload or a shared
  `?kiosk=N` link re-arms the reel where it left off. Connect Five's demo plays Red one ply
  deeper than Yellow, which is what makes the attract loop end in a win instead of a
  two-row stripe.
  Voxel Strike's automatic graphics budget responds to sustained frame times rather than
  assuming a fast GPU from CPU core count; explicit graphics choices remain authoritative.
  Its collision narrowphase searches terrain within each chunk's actual footprint and
  rejects disjoint convex bounds before expensive contact tests, preserving the existing
  contact solver, masses, debris limits, and 60 Hz timestep.
  Box collision tests discard duplicate opposite edge directions and compute exact
  projection intervals directly; sparse collision bookkeeping avoids clearing a dense
  matrix for hundreds of mostly static bodies.
  Chunk remeshing caches voxel samples across all six face sweeps without changing
  geometry, damage tinting, or collision accuracy.
  The `/diag` "System status" page shows the API, data and services in plain words, plus the
  build version; every page shows the build version (vYYMMDD) bottom-right.
- **Works offline.** A score that cannot reach the server is parked in the browser and sent
  automatically later.

## Operating notes

Consolidated from `docs/notes.md`. Identity, Radzen UI rules, CI/CD, and UNITE scope live in `AGENTS.md` and `README.md`.

- **Three.js r186 & vendored libs.** Every 3D engine renders with three r186 `WebGPURenderer` and node materials (TSL), with automatic WebGL2 fallback (`?ecoBackend=webgl2` / `?brawlBackend=webgl2` force fallback; `?ecoCsm=off`, `?ecoAo=off`, `?ecoCreatures=boxes` override PoEcosystem). PoEcosystem's worker loads Rapier (`@dimforge/rapier3d-compat` `0.21.0`) via CDN URL (`RAPIER_CDN_URL`) and falls back to local `cannon-es` (`0.20.0`) after 4 s. `yuka` (`0.7.8`) and the CSP-safe Basis Universal KTX2 transcoder (`wwwroot/lib/basis/`, built via `scripts/pocabinet/basis-build.sh`) are vendored locally.
- **PoRacer scoring, interop & weather.** Ranks **best completed laps** separately from final race times (legacy `totalTimeSeconds` / `TotalTimeSeconds` retained for stored-score compatibility). Solo has 63 AI rivals (64 in demo; 8 max online); `?perf=1` exposes `window.PoRacer.getPerformanceProfile()`. Snapshots transfer via Blazor byte-array interop; only the top four standings rows return to Blazor. Weather draws once per track and UTC day (`PoRacerWeather`: 58% clear, 25% rain grip 0.90, 11% snow grip 0.80, 6% fog).
- **Azure F1 budget (331 MB/day egress, 1 GB disk).** No rollback step or Kudu zip pull on deploy. `scripts/pre-deploy.ps1` clears old `data/SitePackages` zips and, when `PoMiniGames__Models__BaseUrl` is set, uploads changed `wwwroot/models` and large `wwwroot/data/pofighter` media (`.webp`, `.mp4`, `.webm`) to the public `models` blob container and strips them from the package (`UsePoMiniGamesModelRedirect` redirects those paths and adds the base URL to CSP `connect-src`, `img-src`, and `media-src`). Release publishes Brotli copies only.
- **Verification.** `pwsh scripts/verify.ps1` runs format, Release build, Unit, Integration, CSS lint, and JS lint/tests; `-Full` adds Bicep, the 35 MB WASM trim audit, E2E API, and E2E UI. Provision Azure resources locally with `az deployment sub create -l westus2 -f infra/main.bicep -p infra/main.bicepparam`.
