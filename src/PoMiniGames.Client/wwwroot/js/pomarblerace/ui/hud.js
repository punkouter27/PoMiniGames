// hud.js — GPU-composited engine-owned overlays for PoMarbleRace (#19).
// Zero layout thrashing: container dimensions are cached via ResizeObserver, and EVERY animated
// element (tower rows, threat chevrons, PiP badge, flyover tags, iris ring, telemetry pill, and
// upset alert) moves exclusively via `transform: translate3d(...) scale(...)` and `opacity`.
// Uses `--po-*` design tokens and respects `prefers-reduced-motion`.

import { HudAutoRecedeController, updateTelemetryCounter, StandingsTowerAnimator } from '../../platform/polish/uiPolish.js';

const STYLE_ID = 'mr-hud-style';
const CSS = `
.mr-tower { position: absolute; left: 14px; top: 78px; z-index: 4; width: 218px; pointer-events: none;
  font: 600 12px/1 var(--font-display, system-ui, sans-serif); color: var(--po-slate-light, #e2e8f0);
  padding: 6px; border-radius: 12px; background: rgba(8, 12, 24, 0.64);
  border: 1px solid rgba(148, 163, 184, 0.22); box-shadow: 0 6px 18px rgba(2, 6, 18, 0.4);
  backdrop-filter: blur(8px) saturate(1.2); transition: opacity 260ms ease, transform 320ms cubic-bezier(.22,1,.36,1); }
.mr-tower.is-off { opacity: 0; transform: translate3d(-12px, 0, 0); }
.mr-tower-rows { position: relative; height: 154px; overflow: hidden; }
.mr-tower-row { position: absolute; left: 0; right: 0; top: 0; height: 22px; display: flex; align-items: center; gap: 7px;
  padding: 0 6px; border-radius: 7px; will-change: transform, opacity;
  transition: transform 420ms cubic-bezier(.34,1.56,.64,1), opacity 240ms ease, background 240ms ease; }
.mr-tower-row.is-me { background: rgba(239, 68, 68, 0.22); box-shadow: inset 2px 0 0 var(--po-red, #ef4444); }
.mr-tower-row.is-gone { opacity: 0; }
.mr-tower-row.is-flash { background: rgba(250, 204, 21, 0.28); }
.mr-tower-pos { width: 22px; text-align: right; font-variant-numeric: tabular-nums; color: var(--po-slate-muted, #94a3b8); font-weight: 800; }
.mr-tower-pos.is-p1 { color: #facc15; }
.mr-tower-dot { width: 9px; height: 9px; border-radius: 50%; flex: none; background: var(--dot); box-shadow: 0 0 6px var(--dot); }
.mr-tower-name { flex: 1; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.mr-tower-gap { font-variant-numeric: tabular-nums; color: var(--po-slate-muted, #94a3b8); font-weight: 600; }
.mr-tower-sep { position: absolute; left: 8px; right: 8px; top: 0; height: 0; border-top: 1px dashed rgba(148, 163, 184, 0.35);
  will-change: transform, opacity; transition: transform 420ms cubic-bezier(.34,1.56,.64,1), opacity 200ms ease; }
.mr-pip-label { position: absolute; left: 0; top: 0; z-index: 5; pointer-events: none; display: flex; align-items: center; gap: 6px;
  padding: 3px 9px 3px 7px; border-radius: 999px; background: rgba(8, 12, 24, 0.78);
  border: 1px solid rgba(250, 204, 21, 0.55); color: #fde68a; font: 800 10.5px/1.2 var(--font-display, system-ui, sans-serif);
  letter-spacing: 0.08em; will-change: transform, opacity; opacity: 0; transition: opacity 220ms ease; white-space: nowrap; }
.mr-pip-label i { width: 7px; height: 7px; border-radius: 50%; background: var(--po-red, #ef4444); box-shadow: 0 0 6px var(--po-red, #ef4444); animation: mr-rec 1.1s steps(2, jump-none) infinite; }
@keyframes mr-rec { 50% { opacity: 0.2; } }
.mr-iris { position: absolute; left: 0; top: 0; z-index: 6; width: 200vmax; height: 200vmax; margin: -100vmax 0 0 -100vmax;
  border-radius: 50%; pointer-events: none; opacity: 0; will-change: transform, opacity;
  border: 6px solid var(--ring, rgba(56, 189, 248, 0.95));
  box-shadow: 0 0 0 200vmax rgba(2, 6, 23, 0.92), inset 0 0 28px var(--ring, rgba(56, 189, 248, 0.7)); }
.mr-tag { position: absolute; left: 0; top: 0; z-index: 5; pointer-events: none; will-change: transform, opacity; opacity: 0;
  transition: opacity 260ms ease; display: flex; flex-direction: column; align-items: center; gap: 2px; }
.mr-tag b { padding: 3px 9px; border-radius: 999px; background: rgba(8, 12, 24, 0.84); border: 1px solid var(--c);
  color: #f8fafc; font: 700 11px/1.2 var(--font-display, system-ui, sans-serif); white-space: nowrap;
  box-shadow: 0 0 12px color-mix(in srgb, var(--c) 45%, transparent); }
.mr-tag i { width: 2px; height: 14px; background: linear-gradient(var(--c), transparent); }
.mr-tag.is-on { opacity: 1; }
.mr-telemetry { position: absolute; left: 50%; bottom: 14px; z-index: 4; pointer-events: none;
  display: flex; align-items: center; gap: 10px; padding: 6px 14px; border-radius: 999px;
  background: rgba(8, 12, 24, 0.72); border: 1px solid rgba(148, 163, 184, 0.28);
  backdrop-filter: blur(8px); color: var(--po-slate-light, #e2e8f0);
  font: 700 11.5px/1 var(--font-display, system-ui, sans-serif); font-variant-numeric: tabular-nums;
  transform: translate3d(-50%, 0, 0); opacity: 0; visibility: hidden; will-change: transform, opacity;
  transition: opacity 260ms ease, transform 280ms cubic-bezier(.22,1,.36,1), visibility 0s linear 260ms; }
.mr-telemetry.is-on { opacity: 1; visibility: visible; transition: opacity 260ms ease, transform 280ms cubic-bezier(.22,1,.36,1), visibility 0s; }
.mr-tel-spd { color: var(--po-cyan, #22d3ee); font-size: 13px; }
.mr-tel-chip { padding: 2px 7px; border-radius: 999px; font-size: 10px; letter-spacing: 0.06em;
  background: rgba(56, 189, 248, 0.16); border: 1px solid rgba(56, 189, 248, 0.45); color: #bae6fd; }
.mr-tel-chip.is-dim { opacity: 0.35; border-color: rgba(148, 163, 184, 0.28); color: #94a3b8; background: transparent; }
.mr-tel-chip.is-spin { border-color: rgba(168, 85, 247, 0.55); color: #e9d5ff; background: rgba(168, 85, 247, 0.18); }
.mr-upset { position: absolute; left: 50%; top: 58px; z-index: 6; pointer-events: none;
  padding: 5px 14px; border-radius: 999px; font: 800 11px/1 var(--font-display, system-ui, sans-serif);
  letter-spacing: 0.1em; color: #fef08a; background: rgba(127, 29, 29, 0.88);
  border: 1px solid rgba(250, 204, 21, 0.72); box-shadow: 0 4px 18px rgba(239, 68, 68, 0.45);
  transform: translate3d(-50%, -10px, 0) scale(0.92); opacity: 0; will-change: transform, opacity;
  transition: opacity 220ms ease, transform 280ms cubic-bezier(.34,1.56,.64,1); }
.mr-upset.is-on { opacity: 1; transform: translate3d(-50%, 0, 0) scale(1); }
@media (max-width: 560px) {
  .mr-tower { display: none; }
  .mr-telemetry { left: auto; right: 10px; top: 14px; bottom: auto; transform: translate3d(0, 0, 0);
    padding: 4px 9px; gap: 5px; font-size: 10px; }
  .mr-tel-spd { font-size: 11px; }
  .mr-tel-chip { padding: 2px 5px; font-size: 9px; }
}
@media (max-height: 480px) { .mr-tower, .mr-telemetry { display: none; } }
@media (prefers-reduced-motion: reduce) {
  .mr-tower-row, .mr-tower-sep, .mr-upset, .mr-telemetry { transition: opacity 200ms ease; }
  .mr-pip-label i { animation: none; }
  .mr-iris { display: none; }
}`;

const ROW_H = 24;
const TOP_N = 5;

const reducedMotion = () =>
  typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

const hexCss = (n) => '#' + (n >>> 0).toString(16).padStart(6, '0').slice(-6);

function ensureStyle() {
  if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
  const st = document.createElement('style');
  st.id = STYLE_ID;
  st.textContent = CSS;
  document.head.appendChild(st);
}

function el(tag, cls, parent) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (parent) parent.appendChild(e);
  return e;
}

export function createHud(container) {
  const noop = () => { };
  const probe = typeof document !== 'undefined' && document.createElement ? document.createElement('div') : null;
  if (!container || !probe || typeof probe.style?.setProperty !== 'function' || typeof probe.animate !== 'function') {
    return {
      tower: noop, hideTower: noop, pipLabel: noop, iris: noop,
      tags: noop, clearTags: noop, telemetry: noop, upset: noop, dispose: noop,
    };
  }
  ensureStyle();

  // Cached container geometry (zero per-frame layout reads).
  let cw = container.clientWidth || 1280;
  let ch = container.clientHeight || 720;
  let ro = null;
  if (typeof ResizeObserver === 'function') {
    ro = new ResizeObserver((entries) => {
      const r = entries[0]?.contentRect;
      if (r && r.width > 0 && r.height > 0) { cw = r.width; ch = r.height; }
    });
    try { ro.observe(container); } catch { /* detached */ }
  }

  // ── #7 standings tower (GPU-composited rows) ──
  const tower = el('div', 'mr-tower is-off po-hud-rail', container);
  tower.setAttribute('aria-hidden', 'true');
  const towerHudCtrl = new HudAutoRecedeController(tower, 2500);
  const towerAnimator = new StandingsTowerAnimator(ROW_H);
  const rowsBox = el('div', 'mr-tower-rows', tower);
  const sep = el('div', 'mr-tower-sep', rowsBox);
  const rows = new Map();

  function rowFor(idx) {
    let r = rows.get(idx);
    if (r) return r;
    const root = el('div', 'mr-tower-row is-gone', rowsBox);
    const pos = el('span', 'mr-tower-pos', root);
    const dot = el('span', 'mr-tower-dot', root);
    const name = el('span', 'mr-tower-name', root);
    const gap = el('span', 'mr-tower-gap', root);
    r = { root, pos, dot, name, gap, slot: -1, place: -1, text: '' };
    rows.set(idx, r);
    return r;
  }

  function showTower(list) {
    tower.classList.remove('is-off');
    towerHudCtrl.noteActivity(typeof performance !== 'undefined' ? performance.now() : Date.now());
    const orderedForFlip = [];
    const keep = new Set();
    let slot = 0;
    let pinned = false;
    for (const it of list) {
      const r = rowFor(it.index);
      keep.add(it.index);
      orderedForFlip.push({ id: it.index, element: r.root });
      if (it.me && it.place > TOP_N) { pinned = true; slot = TOP_N; }
      const y = (slot + (pinned && it.me ? 0.35 : 0)) * ROW_H;
      if (r.slot !== slot) {
        r.root.style.transform = `translate3d(0, ${y.toFixed(1)}px, 0)`;
        if (r.slot > slot && r.slot >= 0) {
          r.root.classList.add('is-flash');
          setTimeout(() => r.root.classList.remove('is-flash'), 380);
        }
        r.slot = slot;
      }
      r.root.classList.remove('is-gone');
      r.root.classList.toggle('is-me', !!it.me);
      if (r.place !== it.place) {
        const climbed = r.place > 0 && it.place < r.place;
        r.place = it.place;
        updateTelemetryCounter(r.pos, String(it.place), climbed);
        r.pos.classList.toggle('is-p1', it.place === 1);
      }
      if (r.name.textContent !== it.name) r.name.textContent = it.name;
      r.dot.style.setProperty('--dot', hexCss(it.color));
      const g = it.place === 1 ? (it.win >= 0 ? `LEAD ${it.win}%` : 'LEAD') : it.finished ? 'FIN' : `+${it.gap.toFixed(1)}`;
      if (r.text !== g) { r.text = g; updateTelemetryCounter(r.gap, g, false); }
      slot++;
    }
    towerAnimator.update(orderedForFlip);
    sep.style.opacity = pinned ? '1' : '0';
    sep.style.transform = `translate3d(0, ${(TOP_N * ROW_H + 4).toFixed(1)}px, 0)`;
    for (const [idx, r] of rows) {
      if (keep.has(idx)) continue;
      r.root.classList.add('is-gone');
      r.root.style.transform = `translate3d(0, ${((TOP_N + 0.6) * ROW_H).toFixed(1)}px, 0)`;
      r.slot = -1;
      if (!r.dead) {
        r.dead = setTimeout(() => {
          if (r.slot === -1) { r.root.remove(); rows.delete(idx); }
          r.dead = 0;
        }, 300);
      }
    }
  }
  function hideTower() { tower.classList.add('is-off'); }

  // ── #9 leader-cam badge (transform-only translate3d) ──
  const pip = el('div', 'mr-pip-label', container);
  pip.setAttribute('aria-hidden', 'true');
  el('i', '', pip);
  const pipText = el('span', '', pip);
  function pipLabel(rect, alpha, text) {
    if (!rect || alpha <= 0.01) { pip.style.opacity = '0'; return; }
    const x = rect[0] * cw + 10;
    const y = rect[1] * ch + 4;
    pip.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)`;
    pip.style.opacity = alpha.toFixed(2);
    if (pipText.textContent !== text) pipText.textContent = text;
  }

  // ── #2 GPU-composited iris ring (transform scale + opacity, no @property gradient repaint) ──
  const irisEl = el('div', 'mr-iris', container);
  let irisAnim = null;
  function iris(mode, x, y, ring) {
    if (reducedMotion() || typeof irisEl.animate !== 'function') return;
    const cx = x * cw;
    const cy = y * ch;
    if (ring) irisEl.style.setProperty('--ring', ring);
    irisAnim?.cancel();
    const openT = `translate3d(${cx.toFixed(1)}px, ${cy.toFixed(1)}px, 0) scale(1.05)`;
    const shutT = `translate3d(${cx.toFixed(1)}px, ${cy.toFixed(1)}px, 0) scale(0.035)`;
    const frames = mode === 'blink'
      ? [
        { transform: openT, opacity: 0.95, easing: 'cubic-bezier(.55,0,.75,.4)' },
        { transform: shutT, opacity: 1, offset: 0.42 },
        { transform: shutT, opacity: 1, offset: 0.55, easing: 'cubic-bezier(.2,.7,.3,1)' },
        { transform: openT, opacity: 0 },
      ]
      : [
        { transform: shutT, opacity: 1, easing: 'cubic-bezier(.3,.6,.2,1)' },
        { transform: openT, opacity: 0 },
      ];
    irisAnim = irisEl.animate(frames, { duration: mode === 'blink' ? 1150 : 720, fill: 'none' });
  }

  // ── #3 flyover tags (transform-only translate3d) ──
  const tagEls = [];
  function tags(list) {
    while (tagEls.length < list.length) {
      const t = el('div', 'mr-tag', container);
      const b = el('b', '', t);
      el('i', '', t);
      tagEls.push({ t, b });
    }
    for (let i = 0; i < tagEls.length; i++) {
      const { t, b } = tagEls[i];
      const g = list[i];
      if (!g || g.x == null) { t.classList.remove('is-on'); continue; }
      const x = g.x * cw;
      const y = g.y * ch;
      t.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) translate(-50%, -100%)`;
      t.style.setProperty('--c', g.color || '#38bdf8');
      if (b.textContent !== g.text) b.textContent = g.text;
      t.classList.toggle('is-on', !!g.on);
    }
  }
  function clearTags() {
    for (const { t } of tagEls) t.classList.remove('is-on');
  }

  // ── #19 High-Signal Telemetry Pill ──
  const telEl = el('div', 'mr-telemetry', container);
  telEl.setAttribute('aria-hidden', 'true');
  const telSpd = el('span', 'mr-tel-spd', telEl);
  const telDraft = el('span', 'mr-tel-chip is-dim', telEl);
  telDraft.textContent = 'DRAFT';
  const telSpin = el('span', 'mr-tel-chip is-spin', telEl);
  telSpin.textContent = 'SPIN READY';
  const telSurf = el('span', 'mr-tel-chip is-dim', telEl);
  let lastSpdTxt = '', lastSpinTxt = '', lastSurfTxt = '';

  function telemetry(data) {
    if (!data || !data.active) {
      telEl.classList.remove('is-on');
      telEl.setAttribute('aria-hidden', 'true');
      return;
    }
    telEl.classList.add('is-on');
    telEl.setAttribute('aria-hidden', 'false');
    const st = `${Math.round(data.speed || 0)} u/s`;
    if (st !== lastSpdTxt) { lastSpdTxt = st; telSpd.textContent = st; }
    const drafting = (data.draft || 0) > 0.22;
    telDraft.classList.toggle('is-dim', !drafting);
    const spTxt = (data.spinCd || 0) > 0.05 ? `SPIN ${data.spinCd.toFixed(1)}s` : 'SPIN READY';
    if (spTxt !== lastSpinTxt) { lastSpinTxt = spTxt; telSpin.textContent = spTxt; }
    telSpin.classList.toggle('is-dim', (data.spinCd || 0) > 0.05);
    const sfTxt = (data.surface || 'TRACK').toUpperCase();
    if (sfTxt !== lastSurfTxt) { lastSurfTxt = sfTxt; telSurf.textContent = sfTxt; }
    telSurf.classList.toggle('is-dim', sfTxt === 'SURFACE' || sfTxt === 'TRACK');
  }

  // ── #15 Upset Alert Badge ──
  const upsetEl = el('div', 'mr-upset', container);
  upsetEl.setAttribute('aria-hidden', 'true');
  let upsetTimer = 0;
  function upset(text = 'UPSET ALERT!') {
    upsetEl.textContent = text;
    upsetEl.classList.add('is-on');
    if (upsetTimer) clearTimeout(upsetTimer);
    upsetTimer = setTimeout(() => { upsetEl.classList.remove('is-on'); upsetTimer = 0; }, 2200);
  }

  function dispose() {
    ro?.disconnect();
    irisAnim?.cancel();
    if (upsetTimer) clearTimeout(upsetTimer);
    for (const r of rows.values()) if (r.dead) clearTimeout(r.dead);
    rows.clear();
    tower.remove();
    pip.remove();
    irisEl.remove();
    telEl.remove();
    upsetEl.remove();
    for (const { t } of tagEls) t.remove();
  }

  return { tower: showTower, hideTower, pipLabel, iris, tags, clearTags, telemetry, upset, dispose };
}
