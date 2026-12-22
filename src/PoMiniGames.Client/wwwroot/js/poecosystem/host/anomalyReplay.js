// anomalyReplay.js — #20 Ecological anomaly tagging, time-lapse highlight selection,
// and delta-compressed keyframe encoding. Pure JS, zero server dependency.

/**
 * Detect dramatic anomalies from per-year rows [year, rabbits, deer, wolves, humans, tech, H'*1000]
 * and landmark records.
 */
export function detectEcologicalAnomalies(years = [], landmarks = []) {
  const anomalies = [];
  if (Array.isArray(years) && years.length >= 3) {
    const totals = years.map((r) => (r[1] ?? 0) + (r[2] ?? 0) + (r[3] ?? 0) + (r[4] ?? 0));
    const diffs = [];
    for (let i = 1; i < totals.length; i++) diffs.push(totals[i] - totals[i - 1]);
    const mean = diffs.reduce((a, b) => a + b, 0) / Math.max(1, diffs.length);
    const variance = diffs.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, diffs.length);
    const std = Math.sqrt(variance) || 1;

    for (let i = 1; i < years.length; i++) {
      const z = (diffs[i - 1] - mean) / std;
      const year = years[i][0] ?? i;
      if (z <= -1.6) {
        anomalies.push({
          year,
          kind: 'crash',
          severity: Math.min(1, Math.round(Math.abs(z) * 28) / 100),
          headline: `Population crash (${diffs[i - 1]} in Y${year})`,
          tile: -1,
        });
      } else if (z >= 1.8) {
        anomalies.push({
          year,
          kind: 'boom',
          severity: Math.min(1, Math.round(Math.abs(z) * 25) / 100),
          headline: `Ecological boom (+${diffs[i - 1]} in Y${year})`,
          tile: -1,
        });
      }
      // Extinction check
      for (let sp = 1; sp <= 4; sp++) {
        if ((years[i - 1][sp] ?? 0) > 0 && (years[i][sp] ?? 0) === 0) {
          const names = ['', 'Rabbits', 'Deer', 'Wolves', 'Humans'];
          anomalies.push({
            year,
            kind: 'extinction',
            severity: 1.0,
            headline: `${names[sp]} vanished in Y${year}`,
            tile: -1,
          });
        }
      }
    }
  }

  for (const lm of landmarks ?? []) {
    const k = String(lm.kind ?? '').toLowerCase();
    if (k === 'war' || k === 'eruption' || k === 'outbreak' || k === 'extinction') {
      anomalies.push({
        year: lm.year ?? 0,
        kind: k,
        severity: k === 'eruption' || k === 'extinction' ? 0.95 : 0.78,
        headline: lm.text ?? `${k} in Y${lm.year ?? 0}`,
        tile: lm.tile ?? -1,
      });
    }
  }

  anomalies.sort((a, b) => b.severity - a.severity || a.year - b.year);
  return anomalies;
}

/** Pick top dramatic highlights spaced across the timeline for time-lapse auto-direction. */
export function selectTimelapseHighlights(anomalies = [], max = 5) {
  const picked = [];
  for (const a of anomalies) {
    if (picked.length >= max) break;
    if (picked.some((p) => Math.abs(p.year - a.year) <= 1 && p.kind === a.kind)) continue;
    picked.push(a);
  }
  picked.sort((a, b) => a.year - b.year);
  return picked;
}

/**
 * Delta-compress compact decade keyframe rows [[year, tick, c0, c1, c2, c3]].
 * Returns JSON-safe delta payload roughly 2-4x smaller than full records for long runs.
 */
export function packDeltaKeyframes(keyframes = []) {
  const rows = [];
  let prev = [0, 0, 0, 0, 0, 0];
  for (const kf of keyframes) {
    const c = kf.counts ?? kf.Counts ?? [0, 0, 0, 0];
    const cur = [kf.year ?? kf.Year ?? 0, kf.tick ?? kf.Tick ?? 0, c[0] ?? 0, c[1] ?? 0, c[2] ?? 0, c[3] ?? 0];
    rows.push(cur.map((v, i) => v - prev[i]));
    prev = cur;
  }
  return { v: 1, delta: rows };
}

export function unpackDeltaKeyframes(packed) {
  if (!packed || !Array.isArray(packed.delta)) return [];
  const out = [];
  const acc = [0, 0, 0, 0, 0, 0];
  for (const d of packed.delta) {
    for (let i = 0; i < 6; i++) acc[i] += d[i] ?? 0;
    out.push({ year: acc[0], tick: acc[1], counts: [acc[2], acc[3], acc[4], acc[5]] });
  }
  return out;
}
