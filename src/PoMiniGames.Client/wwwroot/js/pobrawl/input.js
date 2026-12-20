// input.js — keyboard → fight intents for the two local layouts.
// Intent shape (shared with ai.js): { move: -1|0|1 (+1 = toward opponent),
// side: -1|0|1 (held), punch: bool (press edge), kick: bool
// (press edge), punchHeld: bool, kickHeld: bool, block: bool, super: bool,
// taunt: bool (press edge) }.
// The press edge starts a charge; the engine releases the attack when the
// matching *Held flag drops — hold longer for a more powerful strike.
//
// Layout 1 (P1): A/D move · W away / S toward camera · R block (hold) · F punch · G kick · T grab
// Layout 2 (P2): ←/→ move · ↑ away / ↓ toward camera · ; block (hold) · K punch · L kick · O grab
//
// The GRAB is its own key (and a button on the touch pad), or punch and kick together: either
// way both press edges reach the engine, which reads two on one tick (or the second inside
// constants.js GRAB.chord of the first) as the grab. A pad has no spare button for it, so a pad
// grabs with the two together. The TAUNT is block tapped twice inside TAUNT.tap
// seconds; the engine only takes it with the opponent out of strike range, so the same two
// taps in a scrap are just two guards. Both work unchanged from a pad and the touch panel,
// which press these same key codes.
//
// No super key: a human's signature move fires by itself when the meter fills
// (game.js `_autoSuperReady`). `super` stays in the intent shape for ai.js,
// which paces its own activation.
//
// `left`/`right` are SCREEN-relative: the left key always walks the fighter
// toward the left edge of the screen, the right key toward the right edge,
// no matter which side of the ring the fighter is standing on. update() folds
// the fighter's facing back in to produce the engine's opponent-relative
// `move` (+1 = toward opponent).
// `depthAway` / `depthToward` publish `side` = +1 / −1, which the engine applies
// along the CAMERA's forward axis: +1 walks into the screen, −1 walks out toward
// the viewer. Because the fighters stand side-on to the camera, that axis is
// also the one that carries you around your opponent — this is the circle
// control, expressed in the frame the player actually sees.
//
// Camera-relative is the point: an axis derived from the line between the
// fighters would flip on screen whenever they swap sides.

import { BUTTONS, pressed } from '../platform/gamepadBus.js';
import { TAUNT } from './constants.js';

// Exported because the touch panel (below) and padCodes (the controller) press these same codes.
const KEYS_STORAGE_KEY = 'pobrawl.keys.v1';
const DEFAULT_LAYOUTS = {
  1: {
    left: 'KeyA', right: 'KeyD',
    depthAway: 'KeyW', depthToward: 'KeyS',
    block: 'KeyR', punch: 'KeyF', kick: 'KeyG', grab: 'KeyT',
  },
  2: {
    left: 'ArrowLeft', right: 'ArrowRight',
    depthAway: 'ArrowUp', depthToward: 'ArrowDown',
    block: 'Semicolon', punch: 'KeyK', kick: 'KeyL', grab: 'KeyO',
  },
};

export const LAYOUTS = {
  1: { ...DEFAULT_LAYOUTS[1] },
  2: { ...DEFAULT_LAYOUTS[2] },
};

function loadSavedBindings() {
  try {
    const raw = localStorage.getItem(KEYS_STORAGE_KEY);
    if (!raw) return;
    const saved = JSON.parse(raw);
    if (saved && typeof saved === 'object') {
      for (const action of Object.keys(DEFAULT_LAYOUTS[1])) {
        if (typeof saved[action] === 'string' && saved[action].length > 0) {
          LAYOUTS[1][action] = saved[action];
        }
      }
    }
  } catch { /* ignore blocked storage */ }
}
loadSavedBindings();

export function getBindings() {
  return { ...LAYOUTS[1] };
}

export function setBindings(map) {
  if (!map || typeof map !== 'object') return getBindings();
  const next = { ...DEFAULT_LAYOUTS[1] };
  for (const action of Object.keys(DEFAULT_LAYOUTS[1])) {
    if (typeof map[action] === 'string' && map[action].length > 0) next[action] = map[action];
  }
  Object.assign(LAYOUTS[1], next);
  try { localStorage.setItem(KEYS_STORAGE_KEY, JSON.stringify(next)); } catch { /* */ }
  return getBindings();
}

export function resetBindings() {
  Object.assign(LAYOUTS[1], DEFAULT_LAYOUTS[1]);
  try { localStorage.removeItem(KEYS_STORAGE_KEY); } catch { /* */ }
  return getBindings();
}

// ── Controllers ──
// A pad drives the same key codes as the keyboard: game.js hands padCodes to the shared
// KeyBridge (../platform/gamepadBus.js), which presses and releases them for it.
//
// Stick deadzone. 0.4 rather than a tight 0.15: a worn stick resting at 0.25 would otherwise walk
// the fighter on its own, and nothing here is analogue (the keyboard model is on/off, so there is
// no precision to buy with a small one).
const PAD_DEADZONE = 0.4;

/** The key codes of layout `k` that this pad is holding. */
export function padCodes(pad, k) {
  const want = new Set();
  const ax = pad.axes[0] || 0, ay = pad.axes[1] || 0;
  if (ax < -PAD_DEADZONE || pressed(pad, BUTTONS.left)) want.add(k.left);
  if (ax > PAD_DEADZONE || pressed(pad, BUTTONS.right)) want.add(k.right);
  if (ay < -PAD_DEADZONE || pressed(pad, BUTTONS.up)) want.add(k.depthAway);
  if (ay > PAD_DEADZONE || pressed(pad, BUTTONS.down)) want.add(k.depthToward);
  // Face buttons: south/west punch, east/north kick, so both the "A punches" and the
  // "square punches" instincts land on the same move.
  if (pressed(pad, BUTTONS.south) || pressed(pad, BUTTONS.west)) want.add(k.punch);
  if (pressed(pad, BUTTONS.east) || pressed(pad, BUTTONS.north)) want.add(k.kick);
  // Any shoulder or trigger guards: it is a HOLD, and a trigger is the natural thing to hold down.
  if (pressed(pad, BUTTONS.lb) || pressed(pad, BUTTONS.rb) || pressed(pad, BUTTONS.lt) || pressed(pad, BUTTONS.rt)) want.add(k.block);
  return want;
}

export class KeyboardController {
  // game.js `_autoSuperReady` reads this: humans get an automatic super, AI
  // fighters do not (ai.js paces its own activation as a difficulty knob).
  isHuman = true;

  constructor(layout, { ignoreEditable = false } = {}) {
    this.map = LAYOUTS[layout];
    this.down = new Set();
    this.punchQueued = false;
    this.kickQueued = false;
    this.tauntQueued = false;
    // Wall-clock time of the last block press, for the double tap (the taunt).
    this._blockDownAt = -1e9;

    this._onDown = (e) => {
      // Let any modified chord through untouched: Ctrl+R / Cmd+R is reload, and
      // no binding in either layout uses a modifier.
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (ignoreEditable && e.target?.matches?.('input,select,textarea,[contenteditable="true"]')) return;
      if (Object.values(this.map).includes(e.code)) e.preventDefault();
      if (e.repeat) return;
      this.down.add(e.code);
      if (e.code === this.map.punch) this._pressAttack('punch');
      else if (e.code === this.map.kick) this._pressAttack('kick');
      else if (e.code === this.map.grab) {
        this._pressAttack('punch');
        this._pressAttack('kick');
      }
      else if (e.code === this.map.block) this._pressBlock();
    };
    this._onUp = (e) => {
      this.down.delete(e.code);
    };
    // A window that loses focus (alt-tab, a tab switch, a phone call) never sees the key-ups:
    // without this, D held through an alt-tab walks the fighter into the ropes until it is
    // pressed again. game.js also calls releaseAll() when it pauses.
    this._onLost = () => this.releaseAll();
    this._onVis = () => { if (document.hidden) this.releaseAll(); };
    window.addEventListener('keydown', this._onDown);
    window.addEventListener('keyup', this._onUp);
    window.addEventListener('blur', this._onLost);
    document.addEventListener('visibilitychange', this._onVis);
  }

  /** Let go of every held key and drop any queued press. */
  releaseAll() {
    this.down.clear();
    this.punchQueued = false;
    this.kickQueued = false;
    this.tauntQueued = false;
    this._blockDownAt = -1e9;
  }

  update(ctx) {
    // Screen-relative intent: +1 = right key, −1 = left key.
    const worldDir = (this.down.has(this.map.right) ? 1 : 0) - (this.down.has(this.map.left) ? 1 : 0);
    // Fold in facing so the keys stay screen-relative. towardX is the sign of
    // (opponent.x − self.x); multiplying maps screen-left/right onto the
    // engine's toward/away `move`. Defaults to +1 when facing is unknown.
    const towardX = (ctx && ctx.towardX) || 1;
    const move = worldDir * towardX;
    // Deliberately NOT folded through towardX: this axis is screen-relative, so W
    // walks into the screen whichever side of the ring the fighter stands on.
    const circle = (this.down.has(this.map.depthAway) ? 1 : 0)
      - (this.down.has(this.map.depthToward) ? 1 : 0);
    const block = this.down.has(this.map.block);
    const intent = {
      move,
      side: circle,
      punch: this.punchQueued,
      kick: this.kickQueued,
      // Held flags keep a charge alive; the `|| queued` term guarantees a
      // sub-tick tap still reads as held for one update (then releases).
      punchHeld: this.down.has(this.map.punch) || this.punchQueued,
      kickHeld: this.down.has(this.map.kick) || this.kickQueued,
      block,
      // Always false for a human; published explicitly because `intent.super`
      // is read unguarded in _tickFighter.
      super: false,
      // Block tapped twice (see _pressBlock). The engine decides whether it may happen.
      taunt: this.tauntQueued,
    };
    this.punchQueued = false;
    this.kickQueued = false;
    this.tauntQueued = false;
    return intent;
  }

  // An attack press.
  _pressAttack(name) {
    this[name + 'Queued'] = true;
  }

  // A block press. The second of two inside TAUNT.tap asks for the taunt; a third starts over,
  // so a player drumming the guard never chains them.
  _pressBlock() {
    const now = performance.now();
    if (now - this._blockDownAt <= TAUNT.tap * 1000) {
      this.tauntQueued = true;
      this._blockDownAt = -1e9;
    } else {
      this._blockDownAt = now;
    }
  }

  dispose() {
    window.removeEventListener('keydown', this._onDown);
    window.removeEventListener('keyup', this._onUp);
    window.removeEventListener('blur', this._onLost);
    document.removeEventListener('visibilitychange', this._onVis);
  }
}

// ── Touch controls ───────────────────────────────────────────────────
// Docked along the bottom of the arena. Left cluster: walk in/out plus the two
// circle keys. Right cluster: block (hold), punch, kick (hold to charge). Each
// cluster stacks its small keys over its big ones, so the pad fits a 360px
// phone. The host
// gets .pb-has-pad so the page's bottom-docked chrome (training bar, caption,
// result chrome) can lift clear of it. Synthetic key events feed the normal
// input path, so the touch panel has no control semantics of its own —
// rebinding a key in LAYOUTS rebinds the button. Returns the panel; the caller
// removes it (and .pb-has-pad) on dispose.
export function buildTouchControls(container, online) {
  const K = LAYOUTS[1];
  const panel = document.createElement('div');
  panel.className = 'pb-touch';
  const mk = (code, label, name, small = false) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.setAttribute('aria-label', name); // the glyphs alone read as "black left-pointing triangle"
    if (small) b.className = 'pb-touch-small';
    const down = (e) => {
      e.preventDefault();
      b.classList.add('pb-touch-held');
      window.dispatchEvent(new KeyboardEvent('keydown', { code }));
      // Haptic tick on press, heavier for strikes, through impactBus's gate (the Haptics
      // setting, not mute — "sound off, buzz on" is a real choice; reduced haptics; the
      // kiosk/demo guard; the rate cap). pad: false — a finger on glass is not a controller.
      try {
        window.PoImpact?.vibrate?.([(code === K.punch || code === K.kick) ? 16 : 8], { pad: false });
      } catch { }
    };
    const up = () => {
      if (!b.classList.contains('pb-touch-held')) return;
      b.classList.remove('pb-touch-held');
      window.dispatchEvent(new KeyboardEvent('keyup', { code }));
    };
    b.addEventListener('pointerdown', down);
    b.addEventListener('pointerup', up);
    b.addEventListener('pointercancel', up);
    b.addEventListener('pointerleave', up); // finger slid off = release
    b.addEventListener('contextmenu', (e) => e.preventDefault());
    return b;
  };
  // Left cluster is the movement axis: walk in/out, and the two circle keys
  // beside them. All four are hold-to-act, matching the keyboard exactly —
  // these dispatch synthetic keydown/keyup for the very same codes.
  const cluster = (small, big) => {
    const c = document.createElement('div');
    c.className = 'pb-touch-cluster';
    const top = document.createElement('div');
    top.className = 'pb-touch-row pb-touch-row--small';
    top.append(...small);
    const bottom = document.createElement('div');
    bottom.className = 'pb-touch-row';
    bottom.append(...big);
    c.append(top, bottom);
    return c;
  };
  const left = online
    ? cluster([], [mk(K.left, '◀', 'Move left'), mk(K.right, '▶', 'Move right')])
    : cluster(
      [mk(K.depthAway, '↺', 'Circle counter-clockwise', true), mk(K.depthToward, '↻', 'Circle clockwise', true)],
      [mk(K.left, '◀', 'Move left'), mk(K.right, '▶', 'Move right')]);
  const guard = [
    mk(K.block, '🛡', 'Block (hold; twice from range to taunt)', true),
    mk(K.grab, '🤼', 'Grab', true),
  ];
  // Online has a special (full energy); the local modes fire theirs by themselves.
  if (online) guard.push(mk('KeyH', '⚡', 'Special', true));
  const right = cluster(guard,
    [mk(K.punch, '👊', online ? 'Punch' : 'Punch (hold to charge)'),
     mk(K.kick, '🦵', online ? 'Kick' : 'Kick (hold to charge)')]);
  panel.append(left, right);
  container.appendChild(panel);
  container.classList.add('pb-has-pad');
  return panel;
}
