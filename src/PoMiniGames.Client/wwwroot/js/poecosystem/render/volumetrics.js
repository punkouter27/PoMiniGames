// volumetrics.js — #1 Half-res volumetric wildfire smoke & morning valley mist layer.
// Bounded by SHADER_BUDGETS.volumetricSmoke (platform/polish/shaderVfxSuite.js).
// Zero per-frame allocations; disables cleanly on low tier.
import { AdditiveBlending, Color, Group, Mesh, MeshBasicNodeMaterial, NormalBlending, PlaneGeometry } from 'three-eco/webgpu';
import { clamp, dot, exp, float, mix, pow, smoothstep, uniform, uv, vec3 } from 'three-eco/tsl';
import { createVolumetricSmokeShader } from '../../platform/polish/shaderVfxSuite.js';
import { VIEW_ONLY_LAYER } from './materials.js';

const MAX_PLUMES = 6;

export function createVolumetrics(scene, { tier = 'high' } = {}) {
  const spec = createVolumetricSmokeShader(tier);
  const group = new Group();
  group.name = 'volumetrics';
  group.layers.set(VIEW_ONLY_LAYER);

  const enabled = spec.budget.maxSteps > 0;
  if (!enabled) {
    return {
      group,
      budget: spec.budget,
      update() {},
      dispose() {},
    };
  }

  scene.add(group);
  const uTime = uniform(0);
  const uSunColor = uniform(new Color(0xfff0d6));
  const uFireColor = uniform(new Color(0xff7728));
  const uOpacity = uniform(0.28);

  const geo = new PlaneGeometry(12, 16, 1, 1);
  const mat = new MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    blending: NormalBlending,
    side: 2,
  });

  // Soft ray-march-inspired multi-octave radial scattering lobe (1-pass budget).
  const p = uv().sub(0.5).mul(2.0);
  const r2 = dot(p, p);
  const body = smoothstep(1.0, 0.15, r2).mul(smoothstep(-1.0, -0.35, p.y));
  const scatter = pow(clamp(float(1.0).sub(absY(p.y)), 0, 1), 1.6);
  const rim = exp(r2.mul(-2.2)).mul(0.55);
  mat.colorNode = mix(vec3(0.24, 0.23, 0.24), uSunColor, scatter.mul(0.45)).add(uFireColor.mul(rim).mul(smoothstep(0.3, -0.8, p.y)));
  mat.opacityNode = body.mul(uOpacity);

  function absY(y) { return y.abs(); }

  const plumes = [];
  for (let i = 0; i < MAX_PLUMES; i++) {
    const m = new Mesh(geo, mat);
    m.visible = false;
    m.layers.set(VIEW_ONLY_LAYER);
    m.renderOrder = 6;
    group.add(m);
    plumes.push(m);
  }

  // Valley mist sheet tucked gently in low terrain hollows.
  const mistGeo = new PlaneGeometry(180, 180, 1, 1);
  mistGeo.rotateX(-Math.PI / 2);
  const mistMat = new MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
  });
  const mp = uv().sub(0.5).mul(2.0);
  const uMistAlpha = uniform(0);
  mistMat.colorNode = mix(vec3(0.65, 0.78, 0.88), uSunColor, float(0.3));
  mistMat.opacityNode = smoothstep(1.0, 0.2, dot(mp, mp)).mul(uMistAlpha);
  const mistMesh = new Mesh(mistGeo, mistMat);
  mistMesh.position.set(100, 1.4, 100);
  mistMesh.visible = false;
  mistMesh.layers.set(VIEW_ONLY_LAYER);
  mistMesh.renderOrder = 5;
  group.add(mistMesh);

  let activePlumes = 0;

  return {
    group,
    budget: spec.budget,
    get activePlumes() { return activePlumes; },

    /**
     * @param time seconds
     * @param fires array of { x, y, z, power }
     * @param camera PerspectiveCamera
     * @param opts { sunColor, mist, windX, windZ }
     */
    update(time, fires = [], camera = null, opts = {}) {
      uTime.value = time;
      if (opts.sunColor) uSunColor.value.copy(opts.sunColor);
      const mistAmt = Math.max(0, Math.min(1, opts.mist ?? 0));
      uMistAlpha.value = mistAmt * 0.09;
      mistMesh.visible = mistAmt > 0.05;

      activePlumes = 0;
      const windX = opts.windX ?? 0;
      const windZ = opts.windZ ?? 0;
      for (let i = 0; i < MAX_PLUMES; i++) {
        const m = plumes[i];
        const f = fires[i];
        if (!f) { m.visible = false; continue; }
        m.visible = true;
        activePlumes++;
        const scale = 0.75 + Math.min(1.6, (f.power ?? 1) * 0.35);
        m.position.set(f.x + windX * 4, (f.y ?? 1) + 7 * scale, f.z + windZ * 4);
        m.scale.set(scale, scale, 1);
        if (camera) m.lookAt(camera.position);
      }
    },

    dispose() {
      scene.remove(group);
      geo.dispose();
      mat.dispose();
      mistGeo.dispose();
      mistMat.dispose();
    },
  };
}
