// avatar.js — sculpted articulated soldier avatar for the player and squadmates.
//
// Replaces bare boxes with organic human proportions: sculpted cranium & jaw, facial
// features (eyes, brows, nose), contoured helmet + visor, armored chest rig, rounded
// shoulders, capsule limbs with knee/elbow pads & combat boots, gloved hands, and a
// multi-part rifle. Render-only — the physics body is still the sphere in game.js.
//
// The group's origin is the body centre (0.9 above the feet), preserving game.js contracts.

import * as THREE from 'three-eco/webgpu';
import { createActorMaterial } from './materials.js';

export class Avatar {
  constructor(color) {
    this.group = new THREE.Group();
    this.rig = new THREE.Group();
    this.group.add(this.rig);

    this.geometries = [];
    const track = (geo) => { this.geometries.push(geo); return geo; };

    const clothColor = new THREE.Color(color);
    const gearColor = clothColor.clone().multiplyScalar(0.55);
    const skinColor = clothColor.clone().lerp(new THREE.Color(0xe6bfa0), 0.72);
    this.materials = [
      createActorMaterial({ color, roughness: 0.82, metalness: 0.02 }),                 // 0 cloth
      createActorMaterial({ color: skinColor, skin: true }),                            // 1 skin (SSS sheen)
      createActorMaterial({ color: 0x2b2d33, emissive: 0x000000, roughness: 0.36, metalness: 0.72 }), // 2 gun metal
      createActorMaterial({ color: gearColor, roughness: 0.72, metalness: 0.08 }),      // 3 armor / helmet / boots
      createActorMaterial({ color: 0x162230, roughness: 0.14, metalness: 0.65 }),       // 4 tinted goggles
      createActorMaterial({ color: 0xf4f0e8, roughness: 0.25, metalness: 0.0 }),        // 5 sclera
      createActorMaterial({ color: 0x1c1816, roughness: 0.12, metalness: 0.05 }),       // 6 iris/brows
    ];
    const [cloth, skin, metal, gear, visor, sclera, dark] = this.materials;
    this.gunMaterial = metal;

    const add = (parent, geo, material, x, y, z, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) => {
      const m = new THREE.Mesh(geo, material);
      m.position.set(x, y, z);
      m.rotation.set(rx, ry, rz);
      m.scale.set(sx, sy, sz);
      m.castShadow = true;
      parent.add(m);
      return m;
    };
    const pivot = (x, y, z) => {
      const p = new THREE.Group();
      p.position.set(x, y, z);
      this.rig.add(p);
      return p;
    };

    const gBox = track(new THREE.BoxGeometry(1, 1, 1));
    const gCyl = track(new THREE.CylinderGeometry(1, 1, 1, 10));
    const gSphere = track(new THREE.SphereGeometry(1, 14, 12));
    const gCap = track(new THREE.CapsuleGeometry(0.5, 1, 4, 10));
    const gDome = track(new THREE.SphereGeometry(1, 16, 10, 0, Math.PI * 2, 0, Math.PI * 0.56));

    // Pelvis & tapered athletic torso + tactical chest rig + utility belt.
    add(this.rig, track(new THREE.CylinderGeometry(0.24, 0.20, 0.22, 12)), cloth, 0, -0.04, 0, 0, 0, 0, 1.1, 1, 0.78);
    add(this.rig, track(new THREE.CylinderGeometry(0.30, 0.22, 0.56, 14)), cloth, 0, 0.28, 0, 0, 0, 0, 1.06, 1, 0.72);
    add(this.rig, gBox, gear, 0, 0.28, 0, 0, 0, 0, 0.54, 0.44, 0.38);  // plate carrier vest
    add(this.rig, gBox, gear, 0, 0.01, 0, 0, 0, 0, 0.50, 0.08, 0.34);  // tactical belt
    for (const s of [-1, 1]) {
      add(this.rig, gSphere, gear, s * 0.34, 0.48, 0, 0, 0, 0, 0.13, 0.11, 0.14); // rounded shoulder pads
    }

    // Neck + sculpted human head + facial features + contoured helmet & goggles.
    add(this.rig, gCyl, skin, 0, 0.59, 0, 0, 0, 0, 0.095, 0.14, 0.095);
    const head = new THREE.Group();
    head.position.set(0, 0.78, 0);
    this.rig.add(head);
    add(head, gSphere, skin, 0, 0, 0, 0, 0, 0, 0.18, 0.215, 0.195);
    // Chin/jaw contour slightly forward.
    add(head, gSphere, skin, 0, -0.11, -0.06, 0, 0, 0, 0.12, 0.095, 0.125);
    // Nose bridge + ears facing -Z forward.
    add(head, gCap, skin, 0, -0.01, -0.185, 0.25, 0, 0, 0.045, 0.045, 0.045);
    for (const s of [-1, 1]) {
      add(head, gSphere, skin, s * 0.175, -0.01, 0.01, 0, 0, 0, 0.032, 0.055, 0.04);
      add(head, gSphere, sclera, s * 0.065, 0.035, -0.165, 0, 0, 0, 0.032, 0.022, 0.018);
      add(head, gSphere, dark, s * 0.065, 0.035, -0.18, 0, 0, 0, 0.015, 0.015, 0.01);
      add(head, gBox, dark, s * 0.065, 0.072, -0.178, 0, 0, -s * 0.08, 0.068, 0.016, 0.02);
    }
    // Tactical helmet dome + brow goggles + headset ear cups.
    add(head, gDome, gear, 0, 0.04, 0.01, 0, 0, 0, 0.215, 0.22, 0.23);
    add(head, gBox, visor, 0, 0.075, -0.195, 0, 0, 0, 0.28, 0.075, 0.045);
    for (const s of [-1, 1]) {
      add(head, gCyl, gear, s * 0.205, -0.005, 0.01, 0, 0, Math.PI / 2, 0.055, 0.045, 0.055);
    }

    // Articulated capsule legs with knee pads & combat boots.
    this.legL = pivot(-0.15, -0.1, 0);
    this.legR = pivot(0.15, -0.1, 0);
    for (const leg of [this.legL, this.legR]) {
      add(leg, gSphere, cloth, 0, 0, 0, 0, 0, 0, 0.115, 0.11, 0.115);      // hip joint
      add(leg, gCap, cloth, 0, -0.21, 0, 0, 0, 0, 0.21, 0.26, 0.22);       // thigh
      add(leg, gSphere, gear, 0, -0.39, -0.075, 0, 0, 0, 0.075, 0.068, 0.055); // knee pad
      add(leg, gCap, cloth, 0, -0.56, 0, 0, 0, 0, 0.185, 0.26, 0.195);     // calf
      add(leg, gBox, gear, 0, -0.74, -0.045, 0, 0, 0, 0.18, 0.13, 0.30);   // combat boot
    }

    // Off-hand articulated arm + tactical glove.
    this.armL = pivot(-0.37, 0.45, 0);
    add(this.armL, gCap, cloth, 0, -0.25, 0, 0, 0, 0, 0.16, 0.36, 0.17);
    add(this.armL, gSphere, gear, 0, -0.27, 0, 0, 0, 0, 0.072, 0.065, 0.072);
    add(this.armL, gSphere, gear, 0, -0.54, 0, 0, 0, 0, 0.068, 0.075, 0.062);

    // Gun arm levelled down −Z with multi-part rifle (`this.gun` keeps `.position.y` kick contract).
    this.armR = pivot(0.37, 0.42, 0);
    this.armR.rotation.x = Math.PI / 2;
    add(this.armR, gCap, cloth, 0, -0.24, 0, 0, 0, 0, 0.16, 0.32, 0.17);
    add(this.armR, gSphere, gear, 0, -0.47, 0, 0, 0, 0, 0.068, 0.072, 0.062);

    this.gun = new THREE.Group();
    this.gun.position.set(0, -0.72, -0.06);
    add(this.gun, gBox, metal, 0, 0.02, 0, 0, 0, 0, 0.10, 0.42, 0.14);    // receiver
    add(this.gun, gBox, gear, 0, 0.30, 0.01, 0, 0, 0, 0.09, 0.24, 0.13);  // stock
    add(this.gun, gCyl, metal, 0, -0.34, -0.02, 0, 0, 0, 0.028, 0.42, 0.028); // barrel
    add(this.gun, gCyl, gear, 0, -0.04, -0.11, 0, 0, 0, 0.032, 0.18, 0.032);  // optic scope
    add(this.gun, gBox, gear, 0, -0.08, 0.13, 0.2, 0, 0, 0.06, 0.18, 0.09);   // magazine
    this.armR.add(this.gun);

    this.phase = 0;
    this.kick = 0;
    this.down = false;
  }

  /**
   * @param speed ground speed, m/s
   * @param firing true on a frame the primary is cycling
   * @param heat weapon heat 0..1 (squadmates pass 0 — their heat is not on the wire)
   */
  update(dt, speed, firing, heat = 0) {
    if (this.down) return;
    const stride = Math.min(1, speed / 6);
    this.phase += dt * Math.min(speed, 16) * 1.35;
    const swing = Math.sin(this.phase) * stride * 0.75;
    this.legL.rotation.x = swing;
    this.legR.rotation.x = -swing;
    this.armL.rotation.x = -swing * 0.8;
    this.rig.position.y = Math.abs(Math.sin(this.phase)) * 0.05 * stride;

    this.kick = firing ? 1 : this.kick * Math.exp(-dt * 16);
    this.gun.position.y = -0.72 + this.kick * 0.09;
    this.armR.rotation.x = Math.PI / 2 + this.kick * 0.06;
    // Barrel glow. Both actor materials (Lambert and Standard) carry an emissive colour.
    this.gunMaterial.emissive.setRGB(heat * heat * 1.6, heat * heat * 0.42, 0);
  }

  /** Lay the figure flat (a downed squadmate) or stand it back up. */
  setDown(down) {
    if (down === this.down) return;
    this.down = down;
    this.rig.rotation.x = down ? -Math.PI / 2 : 0;
    this.rig.position.y = down ? -0.62 : 0;
  }

  /** Floating name above the head. Drawn through walls: finding a squadmate is its job. */
  setName(text) {
    if (this.tag) { this.group.remove(this.tag); this.tag.material.map.dispose(); this.tag.material.dispose(); }
    const canvas = document.createElement('canvas');
    canvas.width = 256; canvas.height = 64;
    const g = canvas.getContext('2d');
    g.fillStyle = 'rgba(15, 23, 42, 0.62)';
    g.beginPath();
    g.roundRect(8, 10, 240, 44, 14);
    g.fill();
    g.font = '600 28px system-ui, sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillStyle = '#f4f7fd';
    g.fillText(String(text).slice(0, 16), 128, 33);
    const map = new THREE.CanvasTexture(canvas);
    map.colorSpace = THREE.SRGBColorSpace;
    this.tag = new THREE.Sprite(new THREE.SpriteMaterial({
      map, transparent: true, depthTest: false, depthWrite: false, fog: false,
    }));
    this.tag.scale.set(2.3, 0.58, 1);
    this.tag.position.y = 1.45;
    this.tag.renderOrder = 10;
    this.group.add(this.tag);
  }

  dispose() {
    this.group.parent?.remove(this.group);
    for (const geo of this.geometries) geo.dispose();
    for (const m of this.materials) m.dispose();
    if (this.tag) { this.tag.material.map.dispose(); this.tag.material.dispose(); }
  }
}
