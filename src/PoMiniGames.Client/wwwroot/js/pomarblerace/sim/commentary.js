// commentary.js — Local $0 Telemetry Race Coach for PoMarbleRace.
// PoMiniGames.Api stays 100% free of server AI (AGENTS.md compliance).

export function createRaceTelemetry() {
  return {
    iceSec: 0,
    sandSec: 0,
    mudSec: 0,
    puddleSec: 0,
    draftSec: 0,
    airSec: 0,
    overtakes: 0,
    spinBursts: 0,
    respawns: 0,
    topSpeed: 0,
    surface: 'surface',
  };
}

/** Records one frame of player telemetry during racing. */
export function recordRaceTelemetry(tel, dt, { surface, speed, draft, airborne }) {
  if (!tel) return;
  const h = Math.min(Math.max(dt, 0), 0.1);
  tel.surface = surface || 'surface';
  if (surface === 'ice') tel.iceSec += h;
  else if (surface === 'sand') tel.sandSec += h;
  else if (surface === 'mud') tel.mudSec += h;
  else if (surface === 'water') tel.puddleSec += h;
  if (draft > 0.25) tel.draftSec += h;
  if (airborne) tel.airSec += h;
  if (speed > tel.topSpeed) tel.topSpeed = speed;
}

/** Generates a concise, personalized local coaching summary ($0 cost, zero latency). */
export function buildCoachNote(tel, place, won, themeId = 'alpine') {
  if (!tel) return '';
  const tips = [];
  if (tel.respawns > 0) {
    tips.push(`Recovered from ${tel.respawns} off-track ${tel.respawns === 1 ? 'fall' : 'falls'} — hug the center on banked bends.`);
  }
  if (tel.mudSec > 1.4) {
    tips.push(`Spent ${tel.mudSec.toFixed(1)}s in wet mud — steer along drier cobbles or fire Space spin-burst.`);
  } else if (tel.sandSec > 1.8) {
    tips.push(`Spent ${tel.sandSec.toFixed(1)}s in sand — steer wide or trigger Space spin-burst to exit faster.`);
  }
  if (tel.puddleSec > 1.5) {
    tips.push(`Splashed through ${tel.puddleSec.toFixed(1)}s of puddles — skate the dry ridges to keep speed.`);
  }
  if (tel.iceSec > 1.5) {
    tips.push(`Held ${tel.iceSec.toFixed(1)}s on ice — minimize steering inputs while skidding.`);
  }
  if (tel.draftSec > 2.2) {
    tips.push(`Great slipstream drafting (${tel.draftSec.toFixed(1)}s in wake)!`);
  }
  if (tel.spinBursts === 0 && !won) {
    tips.push('Try Space for a grounded English spin-burst to escape slow traffic.');
  }
  const head = won
    ? `P${place} finish at ${Math.round(tel.topSpeed)} u/s top speed (${themeId}).`
    : place > 0
      ? `Finished P${place} (${Math.round(tel.topSpeed)} u/s peak).`
      : `DNF after hitting ${Math.round(tel.topSpeed)} u/s.`;
  return [head, ...tips.slice(0, 2)].join(' ');
}
