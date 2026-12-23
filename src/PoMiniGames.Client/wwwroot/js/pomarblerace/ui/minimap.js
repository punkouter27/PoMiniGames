// minimap.js — High-DPI 2D live track minimap and elevation bar for PoMarbleRace.
// Bottom-center speed/draft/spin telemetry lives solely in hud.js (.mr-telemetry).
const DEFAULT_ACTS = [
  { from: 0.00, to: 0.21, color: '#f59e0b' },
  { from: 0.21, to: 0.52, color: '#e879f9' },
  { from: 0.52, to: 0.69, color: '#fbbf24' },
  { from: 0.69, to: 0.86, color: '#38bdf8' },
  { from: 0.86, to: 1.00, color: '#ef4444' },
];

const LEADER_COLORS = ['#facc15', '#e2e8f0', '#fb923c']; // 1st gold, 2nd silver, 3rd bronze

export function createMinimap(container) {
  if (!container || typeof document === 'undefined') {
    return { setTrack() { }, update() { }, dispose() { } };
  }

  const W = 104, H = 228;
  const dpr = window.PoCanvasDpr.ceiling(2);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(W * dpr);
  canvas.height = Math.round(H * dpr);
  canvas.className = 'mr-minimap';
  canvas.setAttribute('aria-hidden', 'true');
  Object.assign(canvas.style, {
    position: 'absolute',
    right: '14px',
    bottom: '84px',
    width: `${W}px`,
    height: `${H}px`,
    borderRadius: '14px',
    background: 'rgba(10, 14, 30, 0.62)',
    border: '1px solid rgba(148, 163, 184, 0.28)',
    boxShadow: '0 8px 24px rgba(0, 0, 0, 0.35)',
    backdropFilter: 'blur(8px)',
    pointerEvents: 'none',
    zIndex: '4',
  });
  container.appendChild(canvas);

  const ctx = canvas.getContext('2d');
  let pts = [];
  let minX = -1, maxX = 1, minY = 0, maxY = 1, maxZ = 1;
  let trackLen = 1;
  let pulseT = 0;

  function toScreen(x, z) {
    const padL = 22, padR = 12, padY = 14;
    const nx = (x - minX) / Math.max(1, maxX - minX);
    const nz = z / Math.max(1, maxZ);
    return [padL + nx * (W - padL - padR), padY + nz * (H - padY * 2)];
  }

  let acts = DEFAULT_ACTS;
  function setTrack(track) {
    pts = [];
    acts = track && track.acts && track.acts.length ? track.acts : DEFAULT_ACTS;
    if (!track || !track.centerAt || !track.length) return;
    trackLen = track.length;
    minX = Infinity; maxX = -Infinity;
    minY = Infinity; maxY = -Infinity;
    maxZ = trackLen;
    const N = 120;
    for (let i = 0; i <= N; i++) {
      const f = i / N;
      const p = track.centerAt(f * trackLen);
      pts.push({ f, x: p.x, y: p.y, z: p.z });
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    const span = Math.max(60, maxX - minX);
    const mid = (minX + maxX) * 0.5;
    minX = mid - span * 0.55;
    maxX = mid + span * 0.55;
  }

  function update(marbles, chosenIdx, dt = 0.016, order = null) {
    if (!ctx || pts.length < 2) return;
    pulseT += dt * 5;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);

    // Left-edge vertical elevation profile bar
    const barX = 9, barTop = 14, barH = H - 28;
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.22)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(barX, barTop);
    ctx.lineTo(barX, barTop + barH);
    ctx.stroke();

    // Draw color-coded Act segments along the randomized spline.
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const act of acts) {
      ctx.beginPath();
      let started = false;
      for (const p of pts) {
        if (p.f < act.from - 0.01 || p.f > act.to + 0.01) continue;
        const [sx, sy] = toScreen(p.x, p.z);
        if (!started) { ctx.moveTo(sx, sy); started = true; }
        else ctx.lineTo(sx, sy);
      }
      ctx.strokeStyle = act.color;
      ctx.globalAlpha = 0.58;
      ctx.lineWidth = 4;
      ctx.stroke();
    }
    ctx.globalAlpha = 1;

    if (marbles && marbles.length) {
      // Top-3 leader indices (for gold/silver/bronze dots)
      const top3 = new Map();
      if (order && order.length) {
        for (let k = 0; k < Math.min(3, order.length); k++) top3.set(order[k].index, k);
      }

      // Draw rival pack dots
      for (let i = 0; i < marbles.length; i++) {
        if (i === chosenIdx || top3.has(i)) continue;
        const m = marbles[i];
        if (!m || m.eliminated || !m.body) continue;
        const [sx, sy] = toScreen(m.body.position.x, m.body.position.z);
        ctx.fillStyle = m.finished ? 'rgba(255,255,255,0.4)' : 'rgba(148,163,184,0.82)';
        ctx.fillRect(sx - 1.1, sy - 1.1, 2.2, 2.2);
      }

      // Draw Top-3 podium leader crowns (gold/silver/bronze)
      for (const [idx, rank] of top3) {
        if (idx === chosenIdx) continue;
        const m = marbles[idx];
        if (!m || m.eliminated || !m.body) continue;
        const [sx, sy] = toScreen(m.body.position.x, m.body.position.z);
        ctx.beginPath();
        ctx.arc(sx, sy, 3.0, 0, Math.PI * 2);
        ctx.fillStyle = LEADER_COLORS[rank];
        ctx.fill();
      }

      // Draw player's red marble + altitude tick on elevation bar + radial speed arc
      const me = marbles[chosenIdx >= 0 ? chosenIdx : 0];
      if (me && !me.eliminated && me.body) {
        const [sx, sy] = toScreen(me.body.position.x, me.body.position.z);
        const r = 4.2 + Math.sin(pulseT) * 1.1;
        ctx.beginPath();
        ctx.arc(sx, sy, r + 2.5, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(239, 68, 68, 0.35)';
        ctx.fill();
        ctx.beginPath();
        ctx.arc(sx, sy, 3.6, 0, Math.PI * 2);
        ctx.fillStyle = '#ef4444';
        ctx.fill();
        ctx.lineWidth = 1.4;
        ctx.strokeStyle = '#ffffff';
        ctx.stroke();

        // Altitude marker on left elevation bar
        const altFrac = 1 - Math.max(0, Math.min(1, (me.body.position.y - minY) / Math.max(1, maxY - minY)));
        const ay = barTop + altFrac * barH;
        ctx.fillStyle = '#22d3ee';
        ctx.fillRect(barX - 3, ay - 2, 6, 4);
      }
    }
  }

  function dispose() {
    canvas.remove();
  }

  return { setTrack, update, dispose };
}
