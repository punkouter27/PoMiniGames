import { mulberry32 } from '../../platform/rng.js';
// composer.js — Pure, obstacle-free realistic outdoor terrain composer for Grand Circuit.
// Every race seed picks an outdoor biome (sky, sun, horizon haze, embankments) and composes
// the entire 2800-unit descent exclusively from realistic terrains, lumpy heightfields,
// natural sculpted ramps/rollers, braided drainage gullies, and recessed reflective puddles.
//
// Zero mechanical obstacles (no plinko, pendulums, kickers, turnstiles, magnets, conveyors,
// see-saws, trampolines, or gauntlet rotors). What stays fixed for server verification:
//   · LENGTH = 2800, DROP = 1120, START_Y = 240 (MarbleRaceRunVerifier.cs)
//   · Deterministic pure arithmetic on `seed` (online host & guest build the identical run).

/** a + (b - a) * t for two 0xRRGGBB colours. */
export function mixHex(a, b, t) {
  const ch = (h, s) => (h >> s) & 255;
  const m = (s) => Math.round(ch(a, s) + (ch(b, s) - ch(a, s)) * t) & 255;
  return (m(16) << 16) | (m(8) << 8) | m(0);
}

const FAVOR_WEIGHT = 2.5;

// ── Outdoor Biomes (Rayleigh/Mie daylight, golden-hour & alpine skies) ──────────────────────
export const THEMES = [
  {
    id: 'alpine', name: 'Alpine Pass',
    bg: 0x8db6d8, fogNear: 140, fogFar: 520,
    ambient: [0xdbeafe, 0.52], hemi: [0xbde0ff, 0x3b4452, 0.95], key: [0xfff6e5, 4.15], exposure: 0.98,
    reflect: true, kerbTint: 0xd8e4ef,
    sky: { zenith: 0x1e4f8c, horizon: 0xcfe7fb, ground: 0x4b5a68, sun: 0xfff5d6, sunElev: 0.42 },
    bankTint: 0x6b7c8e,
    acts: ['#7dd3fc', '#cbd5e1', '#38bdf8', '#f8fafc'],
    actNames: ['Snowline', 'Glacier Shelf', 'Melt Stream', 'Granite Run'],
    favor: ['ice', 'cobble', 'puddles', 'ramps'],
    splat: { kind: 'peaks', rock: [0x475569, 0x64748b], top: 0xf1f5f9, accent: [0xbae6fd], accentShare: 0.008 },
  },
  {
    id: 'forest', name: 'Woodland Creek',
    bg: 0x7aa393, fogNear: 130, fogFar: 490,
    ambient: [0xd1e7d5, 0.50], hemi: [0xcde8d0, 0x313624, 0.90], key: [0xfff0cc, 3.95], exposure: 1.0,
    reflect: true, kerbTint: 0x6f7f56,
    sky: { zenith: 0x2d6280, horizon: 0xd3e6cf, ground: 0x313d27, sun: 0xffebb8, sunElev: 0.36 },
    bankTint: 0x5c6648,
    acts: ['#4ade80', '#a3e635', '#38bdf8', '#f59e0b'],
    actNames: ['Timber Approach', 'Mossy Gorge', 'Creek Puddles', 'Pine Basin'],
    favor: ['timber', 'moss', 'mud', 'puddles'],
    splat: { kind: 'canopy', rock: [0x3d4234, 0x515742], top: 0x3a6b3d, accent: [0xfde68a, 0x86efac], accentShare: 0.006 },
  },
  {
    id: 'canyon', name: 'Red Rock Canyon',
    bg: 0xd2a483, fogNear: 140, fogFar: 520,
    ambient: [0xf5dec7, 0.48], hemi: [0xffe4c4, 0x57301d, 0.86], key: [0xfff1d6, 4.35], exposure: 0.96,
    reflect: true, kerbTint: 0xc27b52,
    sky: { zenith: 0x2b6ca3, horizon: 0xf4cfb0, ground: 0x733c22, sun: 0xffe4b5, sunElev: 0.30 },
    bankTint: 0x9c5534,
    acts: ['#f59e0b', '#fb923c', '#38bdf8', '#fde68a'],
    actNames: ['Sandstone Ridge', 'Dune Wash', 'Arroyo Jump', 'Oasis Pools'],
    favor: ['sand', 'gravel', 'ramps', 'gullies'],
    splat: { kind: 'mesa', rock: [0x8c4727, 0xb8643a], top: 0xdd9f6c, accent: [0xfde68a], accentShare: 0.004 },
  },
  {
    id: 'quarry', name: 'Highland Quarry',
    bg: 0x9aa6b4, fogNear: 135, fogFar: 510,
    ambient: [0xdbe2e8, 0.54], hemi: [0xd0dce8, 0x393e46, 0.92], key: [0xfff4e0, 4.05], exposure: 0.99,
    reflect: true, kerbTint: 0x949ba3,
    sky: { zenith: 0x3b5c7d, horizon: 0xd6dfe8, ground: 0x4b5159, sun: 0xfff3d4, sunElev: 0.45 },
    bankTint: 0x69707a,
    acts: ['#94a3b8', '#fbbf24', '#38bdf8', '#cbd5e1'],
    actNames: ['Quarry Rim', 'Crushed Shale', 'Cobble Drop', 'Slate Run'],
    favor: ['gravel', 'cobble', 'ramps', 'puddles'],
    splat: { kind: 'basalt', rock: [0x4b525c, 0x646c78], top: 0x8b939e, accent: [0xe2e8f0], accentShare: 0.004 },
  },
  {
    id: 'autumn', name: 'Golden Valley',
    bg: 0xcab8a4, fogNear: 135, fogFar: 510,
    ambient: [0xf2dfc8, 0.50], hemi: [0xffe0b8, 0x43301e, 0.88], key: [0xffdfa8, 4.25], exposure: 0.97,
    reflect: true, kerbTint: 0xb88652,
    sky: { zenith: 0x33608c, horizon: 0xf2cfa8, ground: 0x5c3e24, sun: 0xffd599, sunElev: 0.24 },
    bankTint: 0x7d583a,
    acts: ['#fb923c', '#facc15', '#38bdf8', '#4ade80'],
    actNames: ['Boardwalk Crest', 'Wet Clay Bend', 'Maple Rollers', 'Valley Creek'],
    favor: ['timber', 'mud', 'ramps', 'cobble'],
    splat: { kind: 'canopy', rock: [0x594233, 0x78553d], top: 0xb85e2a, accent: [0xf59e0b, 0xfde047], accentShare: 0.015 },
  },
];

// ── Natural Terrain, Ramp, Gully & Puddle Segments (NO obstacles) ───────────────────────────
const TERRAIN_PIECES = [
  { id: 'gravel', name: 'Loose Gravel', line: 'Loose gravel — feel the chatter!', len: (r) => 0.09 + r() * 0.03, kind: 'terrain', terrain: 'gravel' },
  { id: 'cobble', name: 'Cobblestone', line: 'Worn river cobblestones ahead!', len: (r) => 0.08 + r() * 0.03, kind: 'terrain', terrain: 'cobble' },
  { id: 'mud', name: 'Wet Mud', line: 'Thick wet mud — keep momentum!', len: (r) => 0.075 + r() * 0.025, kind: 'terrain', terrain: 'mud' },
  { id: 'sand', name: 'Rippled Sand', line: 'Wind-rippled sand dunes!', len: (r) => 0.08 + r() * 0.03, kind: 'terrain', terrain: 'sand' },
  { id: 'ice', name: 'Glacial Ice', line: 'Glacial ice sheet — low grip!', len: (r) => 0.085 + r() * 0.03, kind: 'terrain', terrain: 'ice' },
  { id: 'timber', name: 'Timber Boardwalk', line: 'Weathered timber planks ahead!', len: (r) => 0.085 + r() * 0.03, kind: 'terrain', terrain: 'timber' },
  { id: 'moss', name: 'Mossy Slate', line: 'Damp mossy slate slabs!', len: (r) => 0.075 + r() * 0.025, kind: 'terrain', terrain: 'moss' },
  { id: 'ramps', name: 'Natural Ramps', line: 'Sculpted ramps and rollers ahead!', len: (r) => 0.095 + r() * 0.025, kind: 'ramp' },
  { id: 'puddles', name: 'Puddle Basins', line: 'Reflective puddle basins ahead!', len: (r) => 0.095 + r() * 0.03, kind: 'puddle' },
  { id: 'gullies', name: 'Braided Gullies', line: 'Braided sandbar channels!', len: (r) => 0.09 + r() * 0.025, kind: 'gully' },
];

const DEAL_FROM = 0.04;
const DEAL_TO = 0.905;
const MIN_GAP = 0.012;
const FINALE_FROM = 0.855;

export function composeCourse(seed) {
  const r = mulberry32((seed ^ 0x5eedc0de) >>> 0);
  const theme = THEMES[Math.floor(r() * THEMES.length)];

  // Ensure every race includes ramps, puddles, and varied realistic terrains.
  const guaranteed = ['ramps', 'puddles'];
  const rest = TERRAIN_PIECES.filter((p) => !guaranteed.includes(p.id)).map((p) => {
    const w = theme.favor.includes(p.id) ? FAVOR_WEIGHT : 1;
    return { p, k: Math.pow(r(), 1 / w) };
  }).sort((x, y) => y.k - x.k).map((e) => e.p);

  const lens = new Map(TERRAIN_PIECES.map((p) => [p.id, p.len(r)]));
  const chosen = guaranteed.map((id) => TERRAIN_PIECES.find((p) => p.id === id));
  const budget = DEAL_TO - DEAL_FROM;
  let used = chosen.reduce((acc, p) => acc + lens.get(p.id), 0);
  for (const p of rest) {
    const need = used + lens.get(p.id) + MIN_GAP * (chosen.length + 1);
    if (need <= budget) { chosen.push(p); used += lens.get(p.id); }
  }
  for (let i = chosen.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [chosen[i], chosen[j]] = [chosen[j], chosen[i]];
  }

  const gaps = chosen.length + 1;
  const slack = Math.max(0, budget - used - MIN_GAP * gaps);
  const shares = Array.from({ length: gaps }, () => 0.5 + r());
  const shareSum = shares.reduce((a, b) => a + b, 0);
  const gapLen = shares.map((w) => MIN_GAP + slack * (w / shareSum));

  // Pure natural terrain & hydrology bands (all mechanical obstacles purged).
  const Z = {
    ICE: [], SAND: [], GRAVEL: [], COBBLE: [], MUD: [], TIMBER: [], MOSS: [],
    RAMPS: [], PUDDLES: [], GULLIES: [],
    FINISH: [0.945, 1.0],
  };

  const out = {
    pinches: [],
    flares: [{ c: 0.975, w: 0.035, d: 0.35 }], // wide natural finish basin
    plunges: [],
    reverb: [],
  };

  const placed = [];
  let s = DEAL_FROM;
  for (let i = 0; i < chosen.length; i++) {
    s += gapLen[i];
    const p = chosen[i];
    const a = s;
    const b = Math.min(DEAL_TO, s + lens.get(p.id));
    if (p.kind === 'terrain') {
      if (p.terrain === 'gravel') Z.GRAVEL.push([a, b]);
      else if (p.terrain === 'cobble') Z.COBBLE.push([a, b]);
      else if (p.terrain === 'mud') Z.MUD.push([a, b]);
      else if (p.terrain === 'sand') Z.SAND.push([a, b]);
      else if (p.terrain === 'ice') Z.ICE.push([a, b]);
      else if (p.terrain === 'timber') Z.TIMBER.push([a, b]);
      else if (p.terrain === 'moss') Z.MOSS.push([a, b]);
    } else if (p.kind === 'ramp') {
      // Two sculpted launch ramps / tabletops + rolling whoops
      const mid = (a + b) * 0.5;
      Z.RAMPS.push({ a, b: mid, kind: 'jump', amp: 4.8 + r() * 2.2 });
      Z.RAMPS.push({ a: mid, b, kind: 'rollers', amp: 2.2 + r() * 0.8 });
    } else if (p.kind === 'puddle') {
      // 3-4 staggered recessed puddle basins spanning this wet stretch
      const cnt = 3 + (r() > 0.5 ? 1 : 0);
      const step = (b - a) / cnt;
      for (let k = 0; k < cnt; k++) {
        const pa = a + k * step + step * 0.08;
        const pb = a + (k + 1) * step - step * 0.08;
        const lat = (k % 2 === 0 ? -1 : 1) * (0.12 + r() * 0.3);
        Z.PUDDLES.push({ a: pa, b: pb, lat, width: 0.48 + r() * 0.28, depth: 0.78 });
      }
      // Subtle damp gravel lining around puddles
      Z.GRAVEL.push([a, b]);
    } else if (p.kind === 'gully') {
      Z.GULLIES.push({ a, b, depth: 1.15, ridge: 1.1 });
    }
    placed.push({ p, a, b });
    s = b;
  }

  // Always add one extra natural roller/ramp run near the finish for exciting airtime into the line!
  Z.RAMPS.push({ a: 0.895, b: 0.935, kind: 'rollers', amp: 2.0 });
  // And two subtle early puddles right after the start descent
  Z.PUDDLES.push({ a: 0.055, b: 0.08, lat: -0.22, width: 0.52, depth: 0.72 });
  Z.PUDDLES.push({ a: 0.095, b: 0.12, lat: 0.25, width: 0.48, depth: 0.72 });

  // Acts across the natural descent
  const acts = [];
  const per = Math.max(1, Math.ceil(placed.length / 4));
  for (let k = 0; k < 4; k++) {
    const run = placed.slice(k * per, (k + 1) * per);
    if (!run.length) continue;
    const color = theme.acts[k % theme.acts.length];
    acts.push({
      from: acts.length === 0 ? 0 : run[0].a - 0.004,
      color,
      tag: `ACT ${acts.length + 1} · ${theme.actNames[k].toUpperCase()}`,
      sub: run.map((e) => e.p.name).join(' · '),
      line: run[0].p.line,
    });
  }
  acts.push({
    from: FINALE_FROM, color: '#38bdf8',
    tag: `ACT ${acts.length + 1} · FINAL DESCENT`, sub: 'Natural Rollers to the Finish Basin',
    line: 'Final rollers into the finish basin!',
  });
  for (let k = 0; k < acts.length; k++) {
    acts[k].to = k + 1 < acts.length ? acts[k + 1].from : 1;
    const hex = parseInt(acts[k].color.slice(1), 16);
    acts[k].light = { bg: mixHex(theme.bg, hex, 0.12), key: theme.key[0], hemi: mixHex(theme.hemi[0], hex, 0.22) };
  }

  const variant = {
    track: { LENGTH: 2800, DROP: 1120, START_Y: 240, CHANNEL_WIDTH: 54 + Math.round(r() * 8), SEGMENTS: 520 },
    zones: Z,
    pinches: out.pinches,
    flares: out.flares,
    plunges: out.plunges,
    curve: 0.92 + r() * 0.24,
    kerbTint: theme.bankTint,
    bankTint: theme.bankTint,
    themeId: theme.id,
    checkpoints: acts.slice(1).map((a) => a.from),
  };

  return {
    variant,
    theme,
    acts,
    reverbZones: out.reverb,
    name: `${theme.name} · Terrain ${String(seed % 10000).padStart(4, '0')}`,
    sub: placed.map((e) => e.p.name).join(' · '),
    pieces: placed.map((e) => e.p.id),
    spans: placed.map((e) => ({ id: e.p.id, name: e.p.name, a: e.a, b: e.b })),
  };
}
