// ghost.js — Game mixin: Personal Best (cyan) + Azure Blob World-Record (gold) ghost replays (#20).
// See the Ghost block in tuning.js. Mixed into Game.prototype by game.js.
import * as THREE from 'three-eco/webgpu';
import { encodeTrack, resample, sampleAt, loadGhost, saveGhost } from '../../platform/ghostTrack.js';
import { GHOST_HZ, GHOST_SCALES, GHOST_KEY } from '../tuning.js';
import { update as updateSave } from '../store.js';

export class GhostMixin {
  _armGhost() {
    this._dropGhost();
    if (this.demo || this.online || (this.track.regenerate && !this.day) || this.chosen < 0) return;
    const best = loadGhost(GHOST_KEY + this.map.id);
    const me = this.marbleSet.marbles[this.chosen];
    let mesh = null;
    if (best) {
      mesh = new THREE.Mesh(
        new THREE.SphereGeometry(me.radius, 20, 14),
        new THREE.MeshBasicMaterial({ color: 0xdff6ff, transparent: true, opacity: 0.34, depthWrite: false }));
      mesh.visible = false;
      this.scene.add(mesh);
    }
    const state = { best, mesh, wrTrack: null, wrMesh: null, times: [], vals: [], next: 0 };
    this._ghost = state;
    // #20 Best-effort fetch of the global World-Record ghost from Azure Blob Storage.
    if (typeof fetch === 'function' && typeof window !== 'undefined') {
      fetch(`/api/marblerace/ghosts/${this.map.id}`)
        .then((r) => (r.ok && r.status !== 204 ? r.json() : null))
        .then((dto) => {
          if (!dto?.payload || this._ghost !== state || this.disposed) return;
          state.wrTrack = dto.payload;
          const wrMesh = new THREE.Mesh(
            new THREE.SphereGeometry(me.radius, 20, 14),
            new THREE.MeshBasicMaterial({ color: 0xfacc15, transparent: true, opacity: 0.36, depthWrite: false }));
          wrMesh.visible = false;
          this.scene.add(wrMesh);
          state.wrMesh = wrMesh;
        })
        .catch(() => {});
    }
  }

  _dropGhost() {
    const g = this._ghost;
    this._ghost = null;
    if (!g) return;
    for (const m of [g.mesh, g.wrMesh]) {
      if (!m) continue;
      this.scene.remove(m);
      m.geometry.dispose();
      m.material.dispose();
    }
  }

  _tickGhost() {
    const g = this._ghost;
    if (!g) return;
    const me = this.marbleSet.marbles[this.chosen];
    if (me && !me.finished && !me.eliminated && this.raceClock >= g.next) {
      const p = me.body.position;
      g.times.push(this.raceClock);
      g.vals.push(p.x, p.y, p.z);
      g.next = this.raceClock + 1 / GHOST_HZ;
    }
    if (g.mesh) {
      const at = this._ghostOn ? sampleAt(g.best.track, this.raceClock, [0, 0, 0]) : null;
      g.mesh.visible = !!at;
      if (at) g.mesh.position.set(at[0], at[1], at[2]);
    }
    if (g.wrMesh && g.wrTrack) {
      const at = this._ghostOn ? sampleAt(g.wrTrack, this.raceClock, [0, 0, 0]) : null;
      g.wrMesh.visible = !!at;
      if (at) g.wrMesh.position.set(at[0], at[1], at[2]);
    }
  }

  _keepGhost(time) {
    const g = this._ghost;
    if (!g || g.times.length < GHOST_HZ) return;
    g.times.push(time);
    const p = this.marbleSet.marbles[this.chosen].body.position;
    g.vals.push(p.x, p.y, p.z);
    const encoded = encodeTrack(resample(g.times, g.vals, 3, GHOST_HZ), 3, GHOST_HZ, GHOST_SCALES);
    saveGhost(GHOST_KEY + this.map.id, time, encoded);
    // #20 Offer verified faster finish ghost to Azure Blob Storage (server ratchets to fastest).
    if (typeof fetch === 'function' && typeof window !== 'undefined' && typeof encoded === 'string' && encoded.length <= 24000) {
      fetch(`/api/marblerace/ghosts/${this.map.id}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ finishSeconds: Math.round(time * 100) / 100, payload: encoded }),
      }).catch(() => {});
    }
    g.times = [];
  }

  toggleGhost() {
    this._ghostOn = !this._ghostOn;
    updateSave((s) => { s.ghostOn = this._ghostOn; });
    if (!this._ghostOn) {
      if (this._ghost?.mesh) this._ghost.mesh.visible = false;
      if (this._ghost?.wrMesh) this._ghost.wrMesh.visible = false;
    }
  }
}
