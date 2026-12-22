// director.js — the auto-director: an idle camera that finds the island's drama on its own.
// Pure maths over the interpolated frame and the heightmap (no three.js, no DOM), so it
// can be unit-driven like playerController.js. It moves the same player pose the
// controller does; the renderer just asks it to take over the god between input steps.
//
// A shot is either a creature (orbit it, tracking as it moves) or a point (an event tile).
// Creatures are chosen by what they are doing — a hunt beats a graze — and every shot has
// a time limit so a quiet island still cuts around. Any real input hands control back.
import { FRAME } from '../sim/frame.js';
import { GOAL, GOAL_NAMES } from '../sim/behavior/utility.js';
import { lerpAngle } from '../../platform/math.js';

const TAU = Math.PI * 2;
export const DIRECTOR = Object.freeze({
  shotSeconds: 14,
  eventSeconds: 9,
  orbitRate: 0.11,          // radians per second the camera circles its subject
  creatureRadius: 8,
  creatureHeight: 3.2,
  eventRadius: 24,
  eventHeight: 13,
  ease: 1.8,                // exponential follow rate once a shot is established
  cutEase: 7,               // faster for the first moments after a cut
  minClearance: 2.2,        // metres above the ground the camera never dips below
  canopyClearance: 12,      // metres above the ground when every orbit spot is wooded (trees stand ~5–7 m)
});

// What makes a creature worth watching (#2 salience-ranked telemetry + #13 story weights).
const PRIORITY = {
  [GOAL.FIGHT_RIVAL]: 8.5, [GOAL.HUNT]: 6.8, [GOAL.BUILD]: 5.6, [GOAL.FLEE]: 5.5,
  [GOAL.MATE]: 5.0, [GOAL.DRINK]: 3.2, [GOAL.PATROL]: 2.9, [GOAL.CHOP]: 2.5,
  [GOAL.TEND_FIELD]: 2.3, [GOAL.FOLLOW_PARENT]: 2.1, [GOAL.EAT]: 1.4,
};


export function createDirector({ onSubject = () => {}, onCaption = () => {}, random = Math.random } = {}) {
  let enabled = false;
  let shot = null;
  let angle = 0;
  let justCut = 0;      // seconds of fast easing left after a cut
  let lastHandle = -1;
  let lastSpecies = -1;

  const rowOf = (handles, count, handle) => { for (let k = 0; k < count; k++) if (handles[k] === handle) return k; return -1; };

  function choose(interp, handles, count, now) {
    if (count === 0) { shot = null; return; }
    let best = -1; let bestScore = -1e9;
    for (let k = 0; k < count; k++) {
      const o = k * FRAME.CREATURE_STRIDE;
      const species = interp[o + 5] | 0;
      const goal = interp[o + 6] | 0;
      const flags = interp[o + FRAME.STATE] | 0;
      const sickBonus = (flags & FRAME.C_SICK) ? 2.4 : 0;
      const watchBonus = (flags & FRAME.C_WATCHED) ? 2.2 : 0;
      const tamedBonus = (flags & FRAME.C_TAMED) ? 1.5 : 0;
      const repeatPenalty = (handles[k] === lastHandle ? -4.5 : 0) + (species === lastSpecies ? -1.4 : 0);
      const score = (PRIORITY[goal] ?? 0) + sickBonus + watchBonus + tamedBonus + repeatPenalty + random() * 0.9;
      if (score > bestScore) { bestScore = score; best = k; }
    }
    if (best < 0) { shot = null; return; }
    const bo = best * FRAME.CREATURE_STRIDE;
    const goal = interp[bo + 6] | 0;
    const flags = interp[bo + FRAME.STATE] | 0;
    lastHandle = handles[best];
    lastSpecies = interp[bo + 5] | 0;
    const captionTag = (flags & FRAME.C_SICK) ? ' · Outbreak' : (flags & FRAME.C_TAMED) ? ' · Village Hound' : '';
    shot = {
      kind: 'creature', handle: handles[best], until: now + DIRECTOR.shotSeconds,
      radius: DIRECTOR.creatureRadius, height: DIRECTOR.creatureHeight, caption: (GOAL_NAMES[goal] ?? '') + captionTag,
    };
    angle = random() * TAU;
    justCut = 1.2;
    onSubject(shot.handle);
    onCaption(shot.caption);
  }

  return {
    get enabled() { return enabled; },
    get caption() { return shot?.caption ?? ''; },
    get subject() { return shot?.kind === 'creature' ? shot.handle : -1; },
    setEnabled(on) {
      if (enabled === !!on) return;
      enabled = !!on;
      shot = null;
      if (!enabled) { onSubject(-1); onCaption(''); }
    },
    /** Force the director to cut immediately to the highest-drama creature on the next step. */
    retakeNow() {
      enabled = true;
      shot = null;
    },
    /** Cut to a world point (an event tile) for a while. Ignored while off. */
    cut(x, z, caption, now) {
      if (!enabled) return;
      shot = { kind: 'point', x, z, until: now + DIRECTOR.eventSeconds, radius: DIRECTOR.eventRadius, height: DIRECTOR.eventHeight, caption };
      angle = random() * TAU;
      justCut = 1.2;
      onSubject(-1);
      onCaption(caption);
    },
    /**
     * Drive the player pose toward the current shot. `now` in seconds. Returns false when
     * nothing was done (off, no terrain, or an empty island).
     */
    update(dt, now, { player, terrain, interp, handles, count, blocked = null }) {
      if (!enabled || !terrain) return false;
      let row = -1;
      if (shot?.kind === 'creature') row = rowOf(handles, count, shot.handle);
      if (!shot || now >= shot.until || (shot.kind === 'creature' && row < 0)) {
        choose(interp, handles, count, now);
        if (!shot) return false;
        row = shot.kind === 'creature' ? rowOf(handles, count, shot.handle) : -1;
        if (shot.kind === 'creature' && row < 0) { shot = null; return false; }
      }
      let tx; let ty; let tz;
      if (shot.kind === 'creature') { const o = row * FRAME.CREATURE_STRIDE; tx = interp[o]; ty = interp[o + 1]; tz = interp[o + 2]; }
      else { tx = shot.x; tz = shot.z; ty = terrain.heightAt(tx, tz); }

      angle += DIRECTOR.orbitRate * dt;
      // In woodland the orbit spot slides in toward the subject until it is in the open;
      // only when every spot on the way is wooded does the camera rise over the canopy.
      // Orbiting blindly at its usual height flew it through the trees, and the shot was
      // all leaves and trunks.
      let radius = shot.radius; let clearance = DIRECTOR.minClearance;
      if (blocked) {
        const wooded = (x, z) => {
          const size = terrain.size; const cx = Math.floor(x); const cz = Math.floor(z);
          for (let oz = -1; oz <= 1; oz++) for (let ox = -1; ox <= 1; ox++) {
            const bx = cx + ox; const bz = cz + oz;
            if (bx >= 0 && bz >= 0 && bx < size && bz < size && blocked[bz * size + bx]) return true;
          }
          return false;
        };
        const sx = Math.sin(angle); const sz = Math.cos(angle);
        let r = shot.radius;
        while (r > 2.5 && wooded(tx + sx * r, tz + sz * r)) r -= 1;
        if (wooded(tx + sx * r, tz + sz * r)) clearance = DIRECTOR.canopyClearance; else radius = r;
      }
      const gx = tx + Math.sin(angle) * radius;
      const gz = tz + Math.cos(angle) * radius;
      const gy = Math.max(ty + shot.height, terrain.heightAt(gx, gz) + clearance);
      const rate = justCut > 0 ? DIRECTOR.cutEase : DIRECTOR.ease;
      justCut = Math.max(0, justCut - dt);
      const k = Math.min(1, dt * rate);
      player.x += (gx - player.x) * k;
      player.y += (gy - player.y) * k;
      player.z += (gz - player.z) * k;

      const dx = tx - player.x; const dy = ty + 0.8 - player.y; const dz = tz - player.z;
      const yaw = Math.atan2(dx, dz);
      const pitch = Math.atan2(dy, Math.hypot(dx, dz) || 1e-6);
      const look = Math.min(1, dt * 4);
      player.yaw = lerpAngle(player.yaw, yaw, look);
      player.pitch += (pitch - player.pitch) * look;
      player.mode = 'fly';
      player.vy = 0;
      return true;
    },
  };
}
