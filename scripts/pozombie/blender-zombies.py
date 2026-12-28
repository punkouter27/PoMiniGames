"""
Headless Blender 5.3 generator for photorealistic, anatomically sculpted PoZombie GLBs
with distinct vectorized numpy 512x512 seamless PBR textures (skin, jacket, denim, leather,
hair, wet cataract eyes, stained teeth) exported as compact WebP-embedded glTF 2.0 assets.

Pass 2 upgrades:
  - Continuous high-res (36x28) smooth craniofacial sculpt + hooded upper eyelids (dead stare)
  - Localized crimson cheek/jaw laceration + dried blood streaks down chin/neck & fingertips
  - Thinner wispy unevenly parted hair strands (zero thick bowl fringe)
  - Asymmetrical torn jacket sleeve (right arm ripped mid-arm exposing bruised bare forearm)
  - Front jacket placket, chest pockets, jagged tattered hem & worn knee patch
  - Anatomical tapered thighs/knees/calves + slight toe-out matte-sole boots
  - Realistic splayed/curled grasping fingers (zero comb-teeth forks)
  - Gentle bmesh vertex smoothing on organic cloth/skin silhouettes

Run:
  "C:\\Program Files\\Blender Foundation\\Blender 5.3\\blender.exe" -b -P scripts/pozombie/blender-zombies.py

Preserves exact PlayCanvas animation node hierarchy:
  zombie_root -> torso -> (head -> eyes, armL, armR), legL, legR
"""

import math
import os
import bpy
import bmesh
import numpy as np
from mathutils import Vector, Matrix

TAU = math.pi * 2.0
SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
OUT_DIR = os.path.normpath(
    os.path.join(SCRIPT_DIR, '..', '..', 'src', 'PoMiniGames.Client', 'wwwroot', 'models', 'pozombie')
)
BLEND_DIR = os.path.normpath(os.path.join(SCRIPT_DIR, '..', '..', 'assets', 'pozombie'))


def g2b(p):
    """glTF (x, y up, z forward) -> Blender (x, y back, z up)."""
    return Vector((float(p[0]), -float(p[2]), float(p[1])))


def hex_to_linear_rgba(h, alpha=1.0):
    def lin(c):
        return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4
    return (
        lin(((h >> 16) & 255) / 255.0),
        lin(((h >> 8) & 255) / 255.0),
        lin((h & 255) / 255.0),
        alpha,
    )


def lerp_rgba(a, b, t):
    t = max(0.0, min(1.0, t))
    return (
        a[0] + (b[0] - a[0]) * t,
        a[1] + (b[1] - a[1]) * t,
        a[2] + (b[2] - a[2]) * t,
        1.0,
    )


def mul_ao(rgba, ao):
    ao = max(0.18, min(1.08, ao))
    return (min(1.0, rgba[0] * ao), min(1.0, rgba[1] * ao), min(1.0, rgba[2] * ao), rgba[3])


def fbm_3d(x, y, z):
    return (
        0.50 * math.sin(x * 11.7 + y * 8.3 + z * 10.1)
        + 0.30 * math.sin(x * 21.1 - y * 16.5 + z * 18.7)
        + 0.20 * math.cos(x * 35.3 + y * 27.1 - z * 29.9)
    )


def _periodic_value_noise(size, freq, rng):
    grid = rng.random((freq, freq), dtype=np.float32)
    coords = np.linspace(0.0, freq, size, endpoint=False, dtype=np.float32)
    i0 = np.floor(coords).astype(np.int32) % freq
    i1 = (i0 + 1) % freq
    f = coords - np.floor(coords)
    s = f * f * (3.0 - 2.0 * f)
    sy = s[:, None]
    sx = s[None, :]
    g00 = grid[i0[:, None], i0[None, :]]
    g10 = grid[i0[:, None], i1[None, :]]
    g01 = grid[i1[:, None], i0[None, :]]
    g11 = grid[i1[:, None], i1[None, :]]
    return (g00 * (1.0 - sx) + g10 * sx) * (1.0 - sy) + (g01 * (1.0 - sx) + g11 * sx) * sy


def tileable_fbm(size, base_freq=8, octaves=5, seed=1):
    rng = np.random.default_rng(seed)
    out = np.zeros((size, size), dtype=np.float32)
    amp = 0.5
    norm = 0.0
    freq = base_freq
    for _ in range(octaves):
        if freq > size // 2:
            break
        out += amp * _periodic_value_noise(size, freq, rng)
        norm += amp
        amp *= 0.5
        freq *= 2
    return out / max(norm, 1e-5)


def height_to_normal_rgba(h, strength=1.8):
    dx = (np.roll(h, -1, axis=1) - np.roll(h, 1, axis=1)) * strength
    dy = (np.roll(h, -1, axis=0) - np.roll(h, 1, axis=0)) * strength
    dz = np.ones_like(h)
    inv = 1.0 / np.sqrt(dx * dx + dy * dy + dz * dz)
    rgba = np.empty((h.shape[0], h.shape[1], 4), dtype=np.float32)
    rgba[..., 0] = -dx * inv * 0.5 + 0.5
    rgba[..., 1] = -dy * inv * 0.5 + 0.5
    rgba[..., 2] = dz * inv * 0.5 + 0.5
    rgba[..., 3] = 1.0
    return rgba


def _make_image(name, rgba_array, non_color=False):
    h, w, _ = rgba_array.shape
    img = bpy.data.images.new(name, width=w, height=h, alpha=False)
    img.colorspace_settings.name = 'Non-Color' if non_color else 'sRGB'
    img.pixels.foreach_set(np.clip(rgba_array, 0.0, 1.0).ravel().astype(np.float32))
    img.pack()
    return img


def _gray_rgba(arr):
    rgba = np.empty((arr.shape[0], arr.shape[1], 4), dtype=np.float32)
    rgba[..., 0] = arr
    rgba[..., 1] = arr
    rgba[..., 2] = arr
    rgba[..., 3] = 1.0
    return rgba


def _rgb_rgba(rgb):
    rgba = np.empty((rgb.shape[0], rgb.shape[1], 4), dtype=np.float32)
    rgba[..., :3] = rgb
    rgba[..., 3] = 1.0
    return rgba


def build_skin_textures(size=512, seed=11):
    macro = tileable_fbm(size, base_freq=6, octaves=4, seed=seed)
    pores = tileable_fbm(size, base_freq=72, octaves=3, seed=seed + 1)
    creases = np.abs(tileable_fbm(size, base_freq=18, octaves=4, seed=seed + 2) - 0.5) * 2.0
    height = 0.42 * macro + 0.30 * creases + 0.28 * pores
    albedo = np.empty((size, size, 3), dtype=np.float32)
    bruise = np.clip((0.46 - macro) * 2.8, 0.0, 1.0)
    vein = np.clip((0.12 - np.abs(creases - 0.18)) * 5.0, 0.0, 1.0)
    base_val = 0.81 + 0.22 * macro - 0.09 * (1.0 - pores)
    albedo[..., 0] = base_val - 0.04 * bruise - 0.06 * vein
    albedo[..., 1] = base_val - 0.11 * bruise - 0.09 * vein
    albedo[..., 2] = base_val - 0.02 * bruise - 0.03 * vein
    rough = 0.52 + 0.28 * (1.0 - macro * 0.65) + 0.06 * pores
    return (
        _make_image('skin_alb', _rgb_rgba(albedo), non_color=False),
        _make_image('skin_nrm', height_to_normal_rgba(height, 2.2), non_color=True),
        _make_image('skin_rgh', _gray_rgba(np.clip(rough, 0.46, 0.86)), non_color=True),
    )


def build_jacket_textures(style, size=512, seed=21):
    yy, xx = np.mgrid[0:size, 0:size].astype(np.float32)
    u = xx / size * TAU
    v = yy / size * TAU
    grime = tileable_fbm(size, base_freq=8, octaves=5, seed=seed)
    stain = tileable_fbm(size, base_freq=4, octaves=4, seed=seed + 5)
    splatter = np.clip((tileable_fbm(size, base_freq=14, octaves=3, seed=seed + 9) - 0.64) * 3.8, 0.0, 1.0)
    weave = 0.06 * np.sin(u * 96.0) + 0.06 * np.sin(v * 96.0) + 0.03 * np.sin((u + v) * 96.0)
    height = 0.56 * grime + 0.26 * stain + 0.18 * (weave * 0.5 + 0.5)
    val = 0.74 + 0.28 * grime - 0.18 * np.clip(0.45 - stain, 0.0, 1.0)
    albedo = np.stack([val, val, val], axis=-1)

    if style == 'flannel':
        stripe_x = ((np.sin(u * 8.0) > 0.35).astype(np.float32) * 0.18
                    + (np.abs(np.sin(u * 8.0 + 1.57)) < 0.09).astype(np.float32) * 0.12)
        stripe_y = ((np.sin(v * 8.0) > 0.35).astype(np.float32) * 0.18
                    + (np.abs(np.sin(v * 8.0 + 1.57)) < 0.09).astype(np.float32) * 0.12)
        plaid = np.clip(1.0 - 0.55 * (stripe_x + stripe_y), 0.32, 1.05)
        albedo[..., 0] *= plaid * 1.03
        albedo[..., 1] *= plaid * 0.88
        albedo[..., 2] *= plaid * 0.86
        rough = 0.85 + 0.11 * (1.0 - grime) - 0.14 * splatter
        nrm_s = 1.8
    elif style == 'oilskin':
        albedo[..., 0] *= 0.94
        albedo[..., 1] *= 0.92
        albedo[..., 2] *= 0.90
        rough = 0.66 + 0.24 * (1.0 - stain) - 0.12 * splatter
        nrm_s = 2.0
    else:
        albedo[..., 0] *= 0.96
        albedo[..., 1] *= 1.00
        albedo[..., 2] *= 0.92
        rough = 0.82 + 0.13 * (1.0 - grime) - 0.12 * splatter
        nrm_s = 1.7

    # Subtle dried rain/dirt/blood flecks across outerwear
    albedo[..., 0] = albedo[..., 0] * (1.0 - 0.22 * splatter) + 0.28 * splatter * 0.22
    albedo[..., 1] *= (1.0 - 0.36 * splatter)
    albedo[..., 2] *= (1.0 - 0.36 * splatter)

    return (
        _make_image(f'jacket_{style}_alb', _rgb_rgba(albedo), non_color=False),
        _make_image(f'jacket_{style}_nrm', height_to_normal_rgba(height, nrm_s), non_color=True),
        _make_image(f'jacket_{style}_rgh', _gray_rgba(np.clip(rough, 0.58, 0.96)), non_color=True),
    )


def build_denim_textures(size=512, seed=41):
    yy, xx = np.mgrid[0:size, 0:size].astype(np.float32)
    diag = (xx + yy) / size * TAU
    twill = 0.5 + 0.5 * np.sin(diag * 116.0)
    wear = tileable_fbm(size, base_freq=6, octaves=5, seed=seed)
    fiber = tileable_fbm(size, base_freq=52, octaves=2, seed=seed + 3)
    height = 0.48 * wear + 0.30 * twill + 0.22 * fiber
    val = 0.74 + 0.26 * wear - 0.08 * (1.0 - twill)
    rough = 0.76 + 0.19 * (1.0 - wear * 0.7)
    return (
        _make_image('denim_alb', _rgb_rgba(np.stack([val, val, val * 1.02], axis=-1)), non_color=False),
        _make_image('denim_nrm', height_to_normal_rgba(height, 1.9), non_color=True),
        _make_image('denim_rgh', _gray_rgba(np.clip(rough, 0.72, 0.96)), non_color=True),
    )


def build_leather_textures(size=256, seed=61):
    pebble = tileable_fbm(size, base_freq=30, octaves=3, seed=seed)
    scuff = tileable_fbm(size, base_freq=6, octaves=4, seed=seed + 1)
    height = 0.55 * pebble + 0.45 * scuff
    val = 0.76 + 0.26 * scuff - 0.10 * (1.0 - pebble)
    rough = 0.56 + 0.28 * (1.0 - scuff)
    return (
        _make_image('leather_alb', _rgb_rgba(np.stack([val, val * 0.96, val * 0.92], axis=-1)), non_color=False),
        _make_image('leather_nrm', height_to_normal_rgba(height, 2.2), non_color=True),
        _make_image('leather_rgh', _gray_rgba(np.clip(rough, 0.52, 0.88)), non_color=True),
    )


def build_hair_textures(size=256, seed=71):
    rng = np.random.default_rng(seed)
    strands = np.repeat(rng.random((1, size), dtype=np.float32), size, axis=0)
    strands = 0.5 * strands + 0.25 * np.roll(strands, 1, axis=1) + 0.25 * np.roll(strands, -1, axis=1)
    clumps = tileable_fbm(size, base_freq=10, octaves=3, seed=seed + 2)
    height = 0.68 * strands + 0.32 * clumps
    val = 0.66 + 0.36 * height
    rough = 0.68 + 0.20 * (1.0 - clumps)
    return (
        _make_image('hair_alb', _rgb_rgba(np.stack([val, val * 0.95, val * 0.88], axis=-1)), non_color=False),
        _make_image('hair_nrm', height_to_normal_rgba(height, 2.5), non_color=True),
        _make_image('hair_rgh', _gray_rgba(np.clip(rough, 0.64, 0.92)), non_color=True),
    )


def build_eye_texture(size=128):
    yy, xx = np.mgrid[0:size, 0:size].astype(np.float32)
    nx = (xx / (size - 1) - 0.5) * 2.0
    ny = (yy / (size - 1) - 0.5) * 2.0
    r = np.sqrt(nx * nx + ny * ny)
    ang = np.arctan2(ny, nx)
    veins = np.clip((np.sin(ang * 16.0 + r * 10.0) * 0.5 + 0.5) * np.clip((r - 0.32) * 2.5, 0.0, 1.0), 0.0, 1.0)
    rgb = np.zeros((size, size, 3), dtype=np.float32)
    rgb[..., 0] = 0.76 - 0.14 * r + 0.14 * veins
    rgb[..., 1] = 0.69 - 0.22 * r - 0.24 * veins
    rgb[..., 2] = 0.61 - 0.24 * r - 0.26 * veins
    iris = (r < 0.37).astype(np.float32)
    iris_rim = np.clip(1.0 - np.abs(r - 0.35) * 18.0, 0.0, 1.0)
    iris_rad = 0.5 + 0.5 * np.sin(ang * 26.0)
    rgb[..., 0] = rgb[..., 0] * (1.0 - iris) + (0.46 + 0.10 * iris_rad) * iris
    rgb[..., 1] = rgb[..., 1] * (1.0 - iris) + (0.48 + 0.10 * iris_rad) * iris
    rgb[..., 2] = rgb[..., 2] * (1.0 - iris) + (0.40 + 0.08 * iris_rad) * iris
    rgb *= (1.0 - 0.64 * iris_rim)[..., None]
    pupil = (r < 0.13).astype(np.float32)
    rgb = rgb * (1.0 - pupil)[..., None] + np.array([0.04, 0.04, 0.05], dtype=np.float32) * pupil[..., None]
    return _make_image('eye_cataract_alb', _rgb_rgba(rgb), non_color=False)


def make_pbr_vcol_material(name, alb_img, nrm_img, rgh_img, nrm_strength=0.58, metallic=0.0, spec=0.26):
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    nt = mat.node_tree
    bsdf = nt.nodes.get('Principled BSDF')
    if bsdf:
        bsdf.inputs['Metallic'].default_value = metallic
        if 'Specular IOR Level' in bsdf.inputs:
            bsdf.inputs['Specular IOR Level'].default_value = spec

        vcol = nt.nodes.new('ShaderNodeVertexColor')
        vcol.layer_name = 'Color'
        tex_alb = nt.nodes.new('ShaderNodeTexImage')
        tex_alb.image = alb_img
        mix = nt.nodes.new('ShaderNodeMix')
        mix.data_type = 'RGBA'
        mix.blend_type = 'MULTIPLY'
        mix.inputs[0].default_value = 1.0
        nt.links.new(tex_alb.outputs['Color'], mix.inputs[6])
        nt.links.new(vcol.outputs['Color'], mix.inputs[7])
        nt.links.new(mix.outputs[2], bsdf.inputs['Base Color'])

        tex_nrm = nt.nodes.new('ShaderNodeTexImage')
        tex_nrm.image = nrm_img
        nrm_node = nt.nodes.new('ShaderNodeNormalMap')
        nrm_node.inputs['Strength'].default_value = nrm_strength
        nt.links.new(tex_nrm.outputs['Color'], nrm_node.inputs['Color'])
        nt.links.new(nrm_node.outputs['Normal'], bsdf.inputs['Normal'])

        tex_rgh = nt.nodes.new('ShaderNodeTexImage')
        tex_rgh.image = rgh_img
        nt.links.new(tex_rgh.outputs['Color'], bsdf.inputs['Roughness'])
    return mat


def make_eye_material(name, eye_img):
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    nt = mat.node_tree
    bsdf = nt.nodes.get('Principled BSDF')
    if bsdf:
        tex = nt.nodes.new('ShaderNodeTexImage')
        tex.image = eye_img
        nt.links.new(tex.outputs['Color'], bsdf.inputs['Base Color'])
        bsdf.inputs['Roughness'].default_value = 0.05
        bsdf.inputs['Metallic'].default_value = 0.0
        if 'Specular IOR Level' in bsdf.inputs:
            bsdf.inputs['Specular IOR Level'].default_value = 0.88
        bsdf.inputs['Emission Color'].default_value = (0.48, 0.46, 0.40, 1.0)
        bsdf.inputs['Emission Strength'].default_value = 0.05
    return mat


def make_simple_pbr(name, color_hex, roughness=0.35, metallic=0.0):
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get('Principled BSDF')
    if bsdf:
        bsdf.inputs['Base Color'].default_value = hex_to_linear_rgba(color_hex)
        bsdf.inputs['Roughness'].default_value = roughness
        bsdf.inputs['Metallic'].default_value = metallic
    return mat


class PartBuilder:
    def __init__(self, pivot_world_y=0.0, mud_color=None, uv_scale=2.2):
        self.bm = bmesh.new()
        self.vcolors = []
        self.pivot_world_y = pivot_world_y
        self.mud_color = mud_color or hex_to_linear_rgba(0x241c14)
        self.uv_scale = uv_scale

    def _add_vert(self, p_gltf, rgba, ao=1.0, apply_mud=True, grime_amp=0.14):
        x, y, z = float(p_gltf[0]), float(p_gltf[1]), float(p_gltf[2])
        grime = 1.0 - grime_amp * 0.5 + grime_amp * fbm_3d(x * 1.8, y * 1.8 + self.pivot_world_y, z * 1.8)
        col = mul_ao(rgba, ao * grime)
        if apply_mud:
            wy = self.pivot_world_y + y
            if wy < 0.46:
                mud_t = max(0.0, min(1.0, (0.46 - wy) / 0.40))
                mud_t = max(0.0, min(0.90, mud_t * (0.76 + 0.38 * fbm_3d(x * 4.4, wy * 4.4, z * 4.4))))
                col = lerp_rgba(col, self.mud_color, mud_t)
        v = self.bm.verts.new(g2b((x, y, z)))
        self.vcolors.append(col)
        return v

    def _ortho_basis(self, tangent):
        t = tangent.normalized()
        up = Vector((0.0, 0.0, 1.0)) if abs(t.y) > 0.92 else Vector((0.0, 1.0, 0.0))
        right = t.cross(up).normalized()
        fwd = right.cross(t).normalized()
        return right, fwd

    def add_loft(self, rings, sides=16, cap_start=True, cap_end=True, wrinkle_freq=5.0, ao_fn=None, color_fn=None, apply_mud=True, grime_amp=0.14):
        n = len(rings)
        ring_verts = []
        for i, item in enumerate(rings):
            c = Vector(item[0])
            rx, rz, rgba = item[1], item[2], item[3]
            wrinkle = item[4] if len(item) > 4 else 0.02
            base_ao = item[5] if len(item) > 5 else 1.0
            if i == 0:
                tang = Vector(rings[1][0]) - c
            elif i == n - 1:
                tang = c - Vector(rings[i - 1][0])
            else:
                tang = Vector(rings[i + 1][0]) - Vector(rings[i - 1][0])
            if tang.length < 1e-5:
                tang = Vector((0.0, 1.0, 0.0))
            right, fwd = self._ortho_basis(tang)
            t = i / max(1, n - 1)
            verts = []
            for s in range(sides):
                ang = (s / sides) * TAU
                fold = 1.0 + wrinkle * (
                    0.62 * math.sin(ang * wrinkle_freq + i * 1.45)
                    + 0.38 * math.cos(ang * max(2.0, wrinkle_freq - 2.0) - i * 2.1)
                )
                pos = c + right * (math.cos(ang) * rx * fold) + fwd * (math.sin(ang) * rz * fold)
                ao = base_ao
                if ao_fn is not None:
                    ao *= ao_fn(pos, ang, t)
                ao *= (1.0 - max(0.0, 1.0 - fold) * 1.25)
                col = color_fn(pos, ang, t, rgba) if color_fn is not None else rgba
                verts.append(self._add_vert(pos, col, ao=ao, apply_mud=apply_mud, grime_amp=grime_amp))
            ring_verts.append(verts)

        for i in range(n - 1):
            a, b = ring_verts[i], ring_verts[i + 1]
            for s in range(sides):
                s2 = (s + 1) % sides
                self.bm.faces.new((a[s], a[s2], b[s2], b[s]))

        if cap_start and len(ring_verts[0]) >= 3:
            cv = self._add_vert(rings[0][0], rings[0][3], ao=0.72, apply_mud=apply_mud)
            for s in range(sides):
                s2 = (s + 1) % sides
                self.bm.faces.new((ring_verts[0][s2], ring_verts[0][s], cv))
        if cap_end and len(ring_verts[-1]) >= 3:
            cv = self._add_vert(rings[-1][0], rings[-1][3], ao=0.76, apply_mud=apply_mud)
            for s in range(sides):
                s2 = (s + 1) % sides
                self.bm.faces.new((ring_verts[-1][s], ring_verts[-1][s2], cv))

    def add_sphere(self, center_gltf, radii_gltf, rgba, u_seg=24, v_seg=20, deform=None, apply_mud=False, grime_amp=0.10):
        cx, cy, cz = center_gltf
        rx, ry, rz = radii_gltf
        tmp = bmesh.new()
        bmesh.ops.create_uvsphere(tmp, u_segments=u_seg, v_segments=v_seg, radius=1.0)
        vmap = {}
        for v in tmp.verts:
            gx, gy, gz = v.co.x, v.co.z, -v.co.y
            px, py, pz = gx * rx, gy * ry, gz * rz
            col, ao = rgba, 1.0
            if deform is not None:
                px, py, pz, col, ao = deform(gx, gy, gz, px, py, pz, rgba)
            vmap[v.index] = self._add_vert((cx + px, cy + py, cz + pz), col, ao=ao, apply_mud=apply_mud, grime_amp=grime_amp)
        for f in tmp.faces:
            self.bm.faces.new([vmap[v.index] for v in f.verts])
        tmp.free()

    def add_box(self, center_gltf, size_gltf, rgba, rot_x_deg=0.0, rot_y_deg=0.0, rot_z_deg=0.0, bevel=0.004, ao=0.92, apply_mud=False):
        tmp = bmesh.new()
        bmesh.ops.create_cube(tmp, size=1.0)
        bmesh.ops.scale(tmp, vec=Vector((size_gltf[0], size_gltf[2], size_gltf[1])), verts=tmp.verts)
        if bevel > 0.0:
            bmesh.ops.bevel(tmp, geom=list(tmp.edges), offset=bevel, segments=1, affect='EDGES', clamp_overlap=True)
        if abs(rot_x_deg) > 1e-3:
            bmesh.ops.rotate(tmp, cent=Vector((0, 0, 0)), matrix=Matrix.Rotation(math.radians(rot_x_deg), 3, 'X'), verts=tmp.verts)
        if abs(rot_y_deg) > 1e-3:
            bmesh.ops.rotate(tmp, cent=Vector((0, 0, 0)), matrix=Matrix.Rotation(math.radians(rot_y_deg), 3, 'Z'), verts=tmp.verts)
        if abs(rot_z_deg) > 1e-3:
            bmesh.ops.rotate(tmp, cent=Vector((0, 0, 0)), matrix=Matrix.Rotation(math.radians(rot_z_deg), 3, 'Y'), verts=tmp.verts)
        c_b = g2b(center_gltf)
        vmap = {}
        for v in tmp.verts:
            p_b = v.co + c_b
            p_g = (p_b.x, p_b.z, -p_b.y)
            vmap[v.index] = self._add_vert(p_g, rgba, ao=ao, apply_mud=apply_mud, grime_amp=0.08)
        for f in tmp.faces:
            self.bm.faces.new([vmap[v.index] for v in f.verts])
        tmp.free()

    def smooth(self, factor=0.35, repeat=1):
        if len(self.bm.verts) > 0:
            bmesh.ops.smooth_vert(self.bm, verts=list(self.bm.verts), factor=factor, use_axis_x=True, use_axis_y=True, use_axis_z=True)
            for _ in range(max(0, repeat - 1)):
                bmesh.ops.smooth_vert(self.bm, verts=list(self.bm.verts), factor=factor, use_axis_x=True, use_axis_y=True, use_axis_z=True)

    def to_object(self, name, mat, parent=None, loc_gltf=None, smooth=True):
        bmesh.ops.recalc_face_normals(self.bm, faces=self.bm.faces)
        mesh = bpy.data.meshes.new(name)
        self.bm.to_mesh(mesh)
        self.bm.free()

        col_attr = mesh.color_attributes.new(name='Color', type='FLOAT_COLOR', domain='CORNER')
        mesh.color_attributes.active_color = col_attr
        uv_layer = mesh.uv_layers.new(name='UVMap')
        for poly in mesh.polygons:
            n = poly.normal
            ax, ay, az = abs(n.x), abs(n.y), abs(n.z)
            for li in poly.loop_indices:
                vi = mesh.loops[li].vertex_index
                col_attr.data[li].color = self.vcolors[vi]
                co = mesh.vertices[vi].co
                if az > ax and az > ay:
                    uv_layer.data[li].uv = (co.x * self.uv_scale, co.y * self.uv_scale)
                elif ax > ay:
                    uv_layer.data[li].uv = (co.y * self.uv_scale, co.z * self.uv_scale)
                else:
                    uv_layer.data[li].uv = (co.x * self.uv_scale, co.z * self.uv_scale)
            poly.use_smooth = smooth

        mesh.materials.append(mat)
        obj = bpy.data.objects.new(name, mesh)
        if parent is not None:
            obj.parent = parent
        if loc_gltf is not None:
            obj.location = g2b(loc_gltf)
        bpy.context.collection.objects.link(obj)
        return obj


def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def make_empty(name, parent=None, loc_gltf=(0.0, 0.0, 0.0)):
    obj = bpy.data.objects.new(name, None)
    if parent is not None:
        obj.parent = parent
    obj.location = g2b(loc_gltf)
    bpy.context.collection.objects.link(obj)
    return obj


def build_zombie(spec):
    clear_scene()
    s = spec['scale']
    c_skin = hex_to_linear_rgba(spec['skin'])
    c_skin_dark = hex_to_linear_rgba(spec['skin_dark'])
    c_blood = hex_to_linear_rgba(spec['blood'])
    c_blood_dark = hex_to_linear_rgba(0x2d0b09)
    c_wound = hex_to_linear_rgba(0x4b120f)
    c_jacket = hex_to_linear_rgba(spec['jacket'])
    c_jacket_dark = hex_to_linear_rgba(spec['jacket_dark'])
    c_shirt = hex_to_linear_rgba(spec['shirt'])
    c_pants = hex_to_linear_rgba(spec['pants'])
    c_belt = hex_to_linear_rgba(spec['belt'])
    c_boot = hex_to_linear_rgba(spec['boot'])
    c_sole = hex_to_linear_rgba(0x161310)
    c_hair = hex_to_linear_rgba(spec['hair'])
    c_mud = hex_to_linear_rgba(0x241c14)
    c_socket = hex_to_linear_rgba(0x271d18)

    skin_alb, skin_nrm, skin_rgh = build_skin_textures(512, seed=spec['seed'])
    jkt_alb, jkt_nrm, jkt_rgh = build_jacket_textures(spec['jacket_style'], 512, seed=spec['seed'] + 10)
    dnm_alb, dnm_nrm, dnm_rgh = build_denim_textures(512, seed=spec['seed'] + 20)
    lth_alb, lth_nrm, lth_rgh = build_leather_textures(256, seed=spec['seed'] + 30)
    hr_alb, hr_nrm, hr_rgh = build_hair_textures(256, seed=spec['seed'] + 40)
    eye_img = build_eye_texture(128)

    skin_mat = make_pbr_vcol_material(f"{spec['name']}_skin", skin_alb, skin_nrm, skin_rgh, nrm_strength=0.42, spec=0.30)
    jacket_mat = make_pbr_vcol_material(f"{spec['name']}_jacket", jkt_alb, jkt_nrm, jkt_rgh, nrm_strength=0.54, spec=0.16)
    shirt_mat = make_pbr_vcol_material(f"{spec['name']}_shirt", jkt_alb, jkt_nrm, jkt_rgh, nrm_strength=0.46, spec=0.14)
    pants_mat = make_pbr_vcol_material(f"{spec['name']}_pants", dnm_alb, dnm_nrm, dnm_rgh, nrm_strength=0.50, spec=0.16)
    leather_mat = make_pbr_vcol_material(f"{spec['name']}_leather", lth_alb, lth_nrm, lth_rgh, nrm_strength=0.56, spec=0.22)
    sole_mat = make_simple_pbr(f"{spec['name']}_sole", 0x1a1511, roughness=0.95, metallic=0.0)
    hair_mat = make_pbr_vcol_material(f"{spec['name']}_hair", hr_alb, hr_nrm, hr_rgh, nrm_strength=0.72, spec=0.18)
    eye_mat = make_eye_material(f"{spec['name']}_eyes_mat", eye_img)
    teeth_mat = make_simple_pbr(f"{spec['name']}_teeth", 0xb8a989, roughness=0.32, metallic=0.0)
    buckle_mat = make_simple_pbr(f"{spec['name']}_buckle", 0x6f685c, roughness=0.38, metallic=0.80)

    root = make_empty('zombie_root')

    hip_y = 0.89 * s
    shoulder_x = spec['shoulder_x'] * s
    shoulder_y = spec['shoulder_y'] * s
    hz = spec['hunch_z'] * s
    neck_y = spec['neck_y'] * s
    neck_z = (spec['hunch_z'] + 0.050) * s
    top_h = neck_y - hip_y
    w = spec['torso_w'] * s
    d = spec['torso_d'] * s

    # ── TORSO (smooth jacket + placket + chest pockets + ragged hem + blood streaks) ──
    torso = make_empty('torso', parent=root, loc_gltf=(0.0, hip_y, 0.0))

    pelvis_b = PartBuilder(pivot_world_y=hip_y, mud_color=c_mud, uv_scale=2.5)
    pelvis_b.add_loft([
        ((0, -0.18 * s, 0.0), w * 0.84, d * 0.72, c_pants, 0.02, 0.74),
        ((0, -0.05 * s, 0.0), w * 0.88, d * 0.76, c_pants, 0.025, 0.82),
        ((0, 0.05 * s, 0.004 * s), w * 0.87, d * 0.75, c_pants, 0.015, 0.80),
    ], sides=20, wrinkle_freq=5.0)
    pelvis_b.to_object('torso_pelvis', pants_mat, parent=torso)

    jkt_b = PartBuilder(pivot_world_y=hip_y, mud_color=c_mud, uv_scale=2.2)

    def jacket_ao(pos, ang, t):
        ao = 1.0
        if t < 0.18:
            ao *= 0.78 + t * 1.1
        if 0.62 < t < 0.84 and abs(math.cos(ang)) > 0.72:
            ao *= 0.76
        if t > 0.90:
            ao *= 0.82
        return ao

    def jacket_color(pos, ang, t, rgba):
        # Asymmetric dark dried blood stain across left chest / shoulder & jagged dirty lower hem
        col = rgba
        if pos.z > 0.02 and 0.35 < t < 0.90:
            # Blood streak dripping down from neck/shoulder
            dist_stain = math.hypot((pos.x - 0.05 * s) * 1.2, (t - 0.66) * 0.42)
            n = 0.5 + 0.5 * fbm_3d(pos.x * 16.0, pos.y * 14.0, pos.z * 16.0)
            if dist_stain < 0.12 * s + 0.07 * s * n:
                col = lerp_rgba(col, c_blood_dark, min(0.76, (1.0 - dist_stain / (0.20 * s)) * 0.92))
        if t < 0.16:
            col = lerp_rgba(col, c_jacket_dark, 0.45)
        return col

    jkt_b.add_loft([
        ((0, 0.005 * s, 0.002 * s), w * 1.00, d * 0.87, c_jacket_dark, 0.065, 0.80),  # jagged ragged hem
        ((0, 0.09 * s, 0.004 * s), w * 0.95, d * 0.84, c_jacket_dark, 0.045, 0.88),
        ((0, top_h * 0.30, hz * 0.25), w * 0.93, d * 0.85, c_jacket, 0.045, 0.95),
        ((0, top_h * 0.56, hz * 0.56), w * 1.02, d * 0.91, lerp_rgba(c_jacket, c_jacket_dark, 0.08), 0.04, 1.0),
        ((0, top_h * 0.76, hz * 0.84), w * 1.12, d * 0.96, c_jacket, 0.03, 1.0),
        ((0, top_h * 0.89, hz * 0.95), w * 0.96, d * 0.82, lerp_rgba(c_jacket, c_blood_dark, 0.20), 0.025, 0.92),
        ((0, top_h * 0.99, neck_z * 0.88), w * 0.34, d * 0.36, c_jacket_dark, 0.012, 0.82),
    ], sides=24, wrinkle_freq=6.0, ao_fn=jacket_ao, color_fn=jacket_color)

    # Smooth sloped trapezius-to-deltoid shoulder caps
    for side in (-1, 1):
        jkt_b.add_loft([
            ((side * w * 0.56, top_h * 0.85, hz * 0.80), w * 0.22, d * 0.44, c_jacket, 0.015, 0.96),
            ((side * w * 0.86, top_h * 0.77, hz * 0.80), w * 0.20, d * 0.40, c_jacket, 0.015, 0.94),
            ((side * w * 1.06, top_h * 0.67, hz * 0.82), w * 0.15, d * 0.34, c_jacket_dark, 0.02, 0.88),
        ], sides=14, apply_mud=False)

    # Subtle front stitched button placket & buttoned chest pockets for realistic garment silhouette
    jkt_b.add_box((0.0, top_h * 0.45, hz * 0.46 + d * 0.90), (0.036 * s, top_h * 0.72, 0.014 * s), c_jacket_dark, rot_x_deg=-9, bevel=0.003, ao=0.84, apply_mud=False)
    for side in (-1, 1):
        jkt_b.add_box((side * w * 0.44, top_h * 0.62, hz * 0.66 + d * 0.87), (0.092 * s, 0.105 * s, 0.016 * s), lerp_rgba(c_jacket, c_jacket_dark, 0.22), rot_x_deg=-8, bevel=0.004, ao=0.90, apply_mud=False)

    jkt_b.smooth(factor=0.28, repeat=1)
    jkt_b.to_object('torso_jacket', jacket_mat, parent=torso)

    # Flush dark bloodstained inner throat/collar recess
    shirt_b = PartBuilder(pivot_world_y=hip_y, uv_scale=3.2)
    shirt_b.add_loft([
        ((0, top_h * 0.985, neck_z * 0.88 + d * 0.26), w * 0.24, 0.012 * s, lerp_rgba(c_skin_dark, c_blood_dark, 0.35), 0.01, 0.74),
        ((0, top_h * 0.94, hz * 0.96 + d * 0.56), w * 0.20, 0.012 * s, lerp_rgba(c_shirt, c_blood_dark, 0.55), 0.01, 0.80),
        ((0, top_h * 0.87, hz * 0.92 + d * 0.68), w * 0.12, 0.010 * s, c_blood_dark, 0.01, 0.74),
    ], sides=10, apply_mud=False)
    shirt_b.to_object('torso_shirt', shirt_mat, parent=torso)

    belt_b = PartBuilder(pivot_world_y=hip_y, mud_color=c_mud, uv_scale=3.8)
    belt_b.add_loft([
        ((0, -0.025 * s, 0.004 * s), w * 0.915, d * 0.795, c_belt, 0.005, 0.86),
        ((0, 0.022 * s, 0.004 * s), w * 0.915, d * 0.795, c_belt, 0.005, 0.88),
    ], sides=22, cap_start=False, cap_end=False, apply_mud=False)
    belt_b.to_object('torso_belt', leather_mat, parent=torso)

    bkl_b = PartBuilder(pivot_world_y=hip_y, uv_scale=4.0)
    bkl_b.add_box((0, -0.002 * s, d * 0.805 + 0.012 * s), (0.064 * s, 0.052 * s, 0.016 * s), hex_to_linear_rgba(0x7c7468), bevel=0.003)
    bkl_b.to_object('torso_buckle', buckle_mat, parent=torso, smooth=False)

    # ── CONTINUOUS SCULPTED CRANIOFACIAL HEAD + HOODED EYELIDS + LACERATION + WISPY HAIR ──
    head_world_y = hip_y + top_h * 1.02
    head = make_empty('head', parent=torso, loc_gltf=(0.0, top_h * 1.02, neck_z))
    hs = spec['head_scale'] * s

    hb = PartBuilder(pivot_world_y=head_world_y, mud_color=c_mud, uv_scale=3.6)

    def skull_deform(nx, ny, nz, px, py, pz, base_col):
        col = base_col
        ao = 1.0
        # Adult human cranial taper toward jawline + sculpted chin
        if ny < -0.08:
            t_jaw = min(1.0, (-0.08 - ny) / 0.92)
            px *= 1.0 - 0.25 * t_jaw
            if nz > 0.15:
                pz += 0.010 * hs * math.sin(t_jaw * math.pi)
        # Overhanging brow ridge
        if nz > 0.42 and 0.26 <= ny <= 0.46 and abs(nx) < 0.72:
            pz += 0.014 * hs * math.cos(nx * 1.6)
            col = lerp_rgba(col, c_skin_dark, 0.24)
            ao = 0.92
        # Symmetrical dark bruised orbital eye sockets
        if nz > 0.30 and 0.08 < abs(nx) < 0.68 and -0.06 < ny < 0.30:
            d_sock = math.sqrt(((abs(nx) - 0.36) / 0.29) ** 2 + ((ny - 0.12) / 0.19) ** 2)
            if d_sock < 1.0:
                depth = 1.0 - d_sock * d_sock
                pz -= 0.050 * hs * depth
                col = lerp_rgba(base_col, c_socket, 0.64 * depth)
                ao = 1.0 - 0.36 * depth
        # Continuous sculpted nose bridge integrated straight into the face mesh!
        if nz > 0.58 and abs(nx) < 0.22 and -0.22 < ny < 0.26:
            d_nose = (abs(nx) / 0.20) ** 2
            h_prof = math.sin(max(0.0, min(1.0, (0.26 - ny) / 0.46)) * math.pi * 0.78)
            pz += 0.026 * hs * max(0.0, 1.0 - d_nose) * h_prof
            if ny < -0.14:
                ao *= 0.62
        # Gaunt zygomatic cheekbones
        if nz > 0.25 and 0.34 < abs(nx) < 0.78 and -0.18 < ny < 0.05:
            px += (0.011 * hs if nx > 0 else -0.011 * hs)
            pz += 0.007 * hs
            col = lerp_rgba(col, (base_col[0] * 1.08, base_col[1] * 1.08, base_col[2] * 1.08, 1.0), 0.45)
        # Starved hollowed cheeks
        if abs(nx) > 0.44 and -0.44 < ny < -0.10 and nz > -0.05:
            px *= 0.85
            col = lerp_rgba(col, c_skin_dark, 0.46)
            ao = 0.76
        # Recessed grimacing mouth crease straight into the continuous face mesh
        if nz > 0.52 and abs(nx) < 0.34 and -0.52 < ny < -0.28:
            dm = math.sqrt((nx / 0.32) ** 2 + ((ny + 0.40) / 0.11) ** 2)
            if dm < 1.0:
                pz -= 0.018 * hs * (1.0 - dm * dm)
                col = lerp_rgba(col, c_blood_dark, 0.82 * (1.0 - dm))
                ao *= 0.52
        # Asymmetric crimson cheek laceration wound (adds visceral realism!)
        d_cut = math.sqrt(((nx - 0.42) / 0.24) ** 2 + ((ny + 0.18) / 0.14) ** 2)
        if nz > 0.22 and d_cut < 1.0:
            w_t = 1.0 - d_cut
            pz -= 0.004 * hs * w_t
            col = lerp_rgba(col, c_wound, 0.85 * w_t)
        # Dried blood streaking down mouth corners onto chin & neck
        if nz > 0.38 and ny < -0.32:
            streak = max(0.0, math.sin(nx * 24.0 + ny * 3.0) * 0.5 + 0.5)
            st = max(0.0, min(1.0, (-0.32 - ny) * 1.4)) * (0.45 + 0.55 * streak)
            col = lerp_rgba(col, c_blood_dark, min(0.78, st))
            ao *= 0.86
        if ny < -0.58:
            ao *= 0.60
        return px, py, pz, col, ao

    hb.add_sphere(
        (0.0, 0.145 * hs, 0.010 * hs),
        (0.104 * hs, 0.130 * hs, 0.124 * hs),
        c_skin, u_seg=36, v_seg=28, deform=skull_deform,
    )
    # Subtle outer ears & neck column tucked inside jacket collar
    for side in (-1, 1):
        hb.add_loft([
            ((side * 0.098 * hs, 0.160 * hs, -0.014 * hs), 0.010 * hs, 0.018 * hs, c_skin_dark, 0.01, 0.78),
            ((side * 0.106 * hs, 0.136 * hs, -0.018 * hs), 0.012 * hs, 0.023 * hs, c_skin, 0.01, 0.86),
            ((side * 0.098 * hs, 0.110 * hs, -0.012 * hs), 0.010 * hs, 0.015 * hs, c_skin_dark, 0.01, 0.72),
        ], sides=8, apply_mud=False)

    # Hooded upper eyelids overhanging top ~25% of each eyeball (menacing dead stare!)
    for side in (-1, 1):
        ex = side * 0.036 * hs
        hb.add_loft([
            ((ex - 0.018 * hs, 0.164 * hs, 0.116 * hs), 0.0055 * hs, 0.006 * hs, c_skin_dark, 0.0, 0.74),
            ((ex, 0.169 * hs, 0.128 * hs), 0.0065 * hs, 0.007 * hs, lerp_rgba(c_skin, c_skin_dark, 0.35), 0.0, 0.80),
            ((ex + 0.018 * hs, 0.163 * hs, 0.116 * hs), 0.0055 * hs, 0.006 * hs, c_skin_dark, 0.0, 0.74),
        ], sides=6, apply_mud=False)

    # Neck column with dried blood smudges
    hb.add_loft([
        ((0.0, -0.04 * hs, -0.016 * hs), 0.064 * hs, 0.064 * hs, lerp_rgba(c_skin_dark, c_blood_dark, 0.32), 0.015, 0.66),
        ((0.0, 0.08 * hs, 0.002 * hs), 0.054 * hs, 0.056 * hs, lerp_rgba(c_skin_dark, c_blood_dark, 0.25), 0.015, 0.76),
    ], sides=14, apply_mud=False)

    hb.smooth(factor=0.30, repeat=2)
    hb.to_object('head_mesh', skin_mat, parent=head)

    # Subtle stained teeth recessed cleanly inside the grimacing slit
    tb_teeth = PartBuilder(pivot_world_y=head_world_y, uv_scale=8.0)
    for ti in range(-2, 3):
        tx = ti * 0.010 * hs
        tb_teeth.add_box((tx, 0.095 * hs, 0.123 * hs - abs(ti) * 0.003 * hs), (0.0075 * hs, 0.009 * hs, 0.004 * hs), hex_to_linear_rgba(0xb9aa88), bevel=0.001, ao=0.84)
        if abs(ti) <= 1:
            tb_teeth.add_box((tx, 0.083 * hs, 0.121 * hs - abs(ti) * 0.003 * hs), (0.0075 * hs, 0.007 * hs, 0.004 * hs), hex_to_linear_rgba(0xa59676), bevel=0.001, ao=0.76)
    tb_teeth.to_object('head_teeth', teeth_mat, parent=head, smooth=False)

    # Glossy wet bloodshot cataract eyeballs framed under hooded eyelids
    eb = PartBuilder(pivot_world_y=head_world_y, uv_scale=1.0)
    for side in (-1, 1):
        eb.add_sphere(
            (side * 0.036 * hs, 0.156 * hs, 0.119 * hs),
            (0.0150 * hs, 0.0145 * hs, 0.0135 * hs),
            (1.0, 1.0, 1.0, 1.0), u_seg=14, v_seg=12, apply_mud=False, grime_amp=0.0,
        )
    bmesh.ops.recalc_face_normals(eb.bm, faces=eb.bm.faces)
    eye_mesh = bpy.data.meshes.new('eyes')
    eb.bm.to_mesh(eye_mesh)
    eb.bm.free()
    uv_l = eye_mesh.uv_layers.new(name='UVMap')
    for poly in eye_mesh.polygons:
        for li in poly.loop_indices:
            vi = eye_mesh.loops[li].vertex_index
            co = eye_mesh.vertices[vi].co
            ex_b = (-0.036 if co.x < 0 else 0.036) * hs
            u = (co.x - ex_b) / (0.030 * hs) + 0.5
            v = (co.z - 0.156 * hs) / (0.030 * hs) + 0.5
            uv_l.data[li].uv = (max(0.0, min(1.0, u)), max(0.0, min(1.0, v)))
        poly.use_smooth = True
    eye_mesh.materials.append(eye_mat)
    eyes = bpy.data.objects.new('eyes', eye_mesh)
    eyes.parent = head
    bpy.context.collection.objects.link(eyes)

    # Thin wispy unevenly parted dark hair strands over a snug crown shell (NO bowl fringe!)
    hair_b = PartBuilder(pivot_world_y=head_world_y, uv_scale=4.5)
    hair_b.add_loft([
        ((0.0, 0.278 * hs, -0.008 * hs), 0.042 * hs, 0.045 * hs, c_hair, 0.02, 0.88),
        ((0.0, 0.262 * hs, -0.004 * hs), 0.088 * hs, 0.098 * hs, lerp_rgba(c_hair, c_skin_dark, 0.10), 0.04, 0.94),
        ((0.0, 0.232 * hs, -0.006 * hs), 0.108 * hs, 0.124 * hs, c_hair, 0.05, 0.90),
        ((0.0, 0.198 * hs, -0.028 * hs), 0.110 * hs, 0.118 * hs, c_hair, 0.06, 0.82),
        ((0.0, 0.156 * hs, -0.058 * hs), 0.102 * hs, 0.092 * hs, lerp_rgba(c_hair, c_skin_dark, 0.08), 0.07, 0.76),
        ((0.0, 0.106 * hs, -0.072 * hs), 0.082 * hs, 0.066 * hs, c_hair, 0.08, 0.68),
    ], sides=22, wrinkle_freq=7.0, apply_mud=False)
    for ci in range(24):
        deg = -170 + ci * 14.5 + math.sin(ci * 3.1) * 4.0
        ang = math.radians(deg)
        sx, sz = math.sin(ang), math.cos(ang)
        is_front = sz > 0.42
        # Uneven side-part gaps on forehead so strands look matted & wispy rather than a solid bowl!
        if is_front and abs(deg - 18) < 12:
            continue
        len_var = (0.042 if is_front else 0.102) + 0.036 * math.sin(ci * 2.9 + 0.7)
        r_mid = 0.108 * hs
        hair_b.add_loft([
            ((sx * 0.044 * hs, 0.260 * hs, sz * 0.044 * hs - 0.008 * hs), 0.015 * hs, 0.010 * hs, c_hair, 0.02, 0.86),
            ((sx * r_mid, (0.214 if is_front else 0.188) * hs, sz * r_mid * 1.11), 0.014 * hs, 0.009 * hs, lerp_rgba(c_hair, c_skin_dark, 0.09), 0.04, 0.90),
            ((sx * (r_mid * 1.03 + 0.008 * math.sin(ci) * hs), (0.214 - len_var) * hs, sz * r_mid * 1.15), 0.006 * hs, 0.004 * hs, c_hair, 0.03, 0.72),
        ], sides=6, apply_mud=False)
    hair_b.to_object('head_hair', hair_mat, parent=head)

    # ── ARMS (asymmetrical torn right sleeve exposing bruised elbow/forearm + realistic curled hands) ──
    aw = spec['arm_w'] * s
    arm_len = spec['arm_len'] * s
    for side, aname in ((-1, 'armL'), (1, 'armR')):
        arm_y = hip_y + (shoulder_y - hip_y)
        arm = make_empty(aname, parent=torso, loc_gltf=(side * shoulder_x, shoulder_y - hip_y, hz))
        out = side * 0.04 * s
        droop = 1.65 if side == -1 else 2.05
        is_torn = side == 1  # right sleeve ripped raggedly mid-arm for asymmetrical undead silhouette!

        slv_b = PartBuilder(pivot_world_y=arm_y, mud_color=c_mud, uv_scale=2.5)
        if is_torn:
            slv_b.add_loft([
                ((-side * 0.055 * s, 0.01 * s, -0.02 * s), aw * 1.14, aw * 1.12, c_jacket, 0.025, 0.88),
                ((out * 0.55, -0.11 * arm_len * droop, 0.14 * arm_len), aw * 0.98, aw * 0.94, c_jacket, 0.05, 0.96),
                ((out * 0.74, -0.17 * arm_len * droop, 0.29 * arm_len), aw * 0.88, aw * 0.84, lerp_rgba(c_jacket_dark, c_blood_dark, 0.42), 0.09, 0.82),
            ], sides=14, wrinkle_freq=6.0, apply_mud=False)
        else:
            slv_b.add_loft([
                ((-side * 0.055 * s, 0.01 * s, -0.02 * s), aw * 1.14, aw * 1.12, c_jacket, 0.025, 0.88),
                ((out * 0.55, -0.11 * arm_len * droop, 0.14 * arm_len), aw * 0.98, aw * 0.94, c_jacket, 0.05, 0.96),
                ((out * 0.80, -0.20 * arm_len * droop, 0.34 * arm_len), aw * 0.86, aw * 0.84, c_jacket_dark, 0.06, 0.88),
                ((out * 0.70, -0.22 * arm_len * droop, 0.52 * arm_len), aw * 0.78, aw * 0.76, lerp_rgba(c_jacket_dark, c_blood_dark, 0.35), 0.06, 0.84),
            ], sides=14, wrinkle_freq=5.0, apply_mud=False)
        slv_b.smooth(factor=0.25, repeat=1)
        slv_b.to_object(f'{aname}_sleeve', jacket_mat, parent=arm)

        hnd_b = PartBuilder(pivot_world_y=arm_y, mud_color=c_mud, uv_scale=4.0)
        start_f = 0.26 if is_torn else 0.49
        hnd_rings = []
        if is_torn:
            hnd_rings.append(((out * 0.74, -0.17 * arm_len * droop, start_f * arm_len), aw * 0.74, aw * 0.70, lerp_rgba(c_skin_dark, c_wound, 0.35), 0.02, 0.78))
            hnd_rings.append(((out * 0.70, -0.22 * arm_len * droop, 0.49 * arm_len), aw * 0.66, aw * 0.62, lerp_rgba(c_skin, c_blood_dark, 0.28), 0.02, 0.84))
        else:
            hnd_rings.append(((out * 0.70, -0.22 * arm_len * droop, 0.49 * arm_len), aw * 0.66, aw * 0.62, c_skin_dark, 0.02, 0.74))
        hnd_rings.extend([
            ((out * 0.56, -0.21 * arm_len * droop, 0.68 * arm_len), aw * 0.58, aw * 0.54, lerp_rgba(c_skin, c_blood_dark, 0.26), 0.02, 0.88),
            ((out * 0.44, -0.19 * arm_len * droop, 0.84 * arm_len), aw * 0.48, aw * 0.40, lerp_rgba(c_skin, c_blood, 0.44), 0.02, 0.92),
            ((out * 0.36, -0.19 * arm_len * droop, 0.95 * arm_len), aw * 0.68, aw * 0.30, lerp_rgba(c_skin, c_blood, 0.62), 0.02, 0.90),
        ])
        hnd_b.add_loft(hnd_rings, sides=12, apply_mud=False)

        hand = Vector((out * 0.36, -0.19 * arm_len * droop, 0.95 * arm_len))
        # Natural opposable thumb
        hnd_b.add_loft([
            ((hand.x - side * aw * 0.48, hand.y - 0.01 * s, hand.z - 0.02 * s), aw * 0.18, aw * 0.16, lerp_rgba(c_skin, c_blood, 0.55), 0.0, 0.86),
            ((hand.x - side * aw * 0.66, hand.y - 0.045 * s, hand.z + 0.032 * s), aw * 0.14, aw * 0.13, lerp_rgba(c_skin_dark, c_blood, 0.72), 0.0, 0.80),
        ], sides=7, apply_mud=False)
        # 4 uneven curled grasping fingers splayed naturally (no stiff comb-teeth forks!)
        finger_specs = [
            (-0.42, 0.056, -0.018, 0.022, 0.055),
            (-0.14, 0.072, -0.006, 0.032, 0.072),
            (0.14, 0.068, 0.005, 0.036, 0.078),
            (0.42, 0.050, 0.020, 0.028, 0.064),
        ]
        for off, flen, splay, dy1, dy2 in finger_specs:
            fx = off * aw * 1.15
            fl = flen * s
            hnd_b.add_loft([
                ((hand.x + fx, hand.y, hand.z - 0.004 * s), aw * 0.13, aw * 0.12, lerp_rgba(c_skin, c_blood, 0.56), 0.0, 0.86),
                ((hand.x + fx + splay * 0.5 * s, hand.y - dy1 * s, hand.z + fl * 0.54), aw * 0.11, aw * 0.10, lerp_rgba(c_skin_dark, c_blood, 0.72), 0.0, 0.82),
                ((hand.x + fx + splay * s, hand.y - dy2 * s, hand.z + fl * 0.84), aw * 0.09, aw * 0.08, c_blood_dark, 0.0, 0.74),
            ], sides=6, apply_mud=False)
        hnd_b.to_object(f'{aname}_hand', skin_mat, parent=arm)

    # ── ANATOMICAL LEGS (tapered thighs/calves, worn knee patches, slight toe-out matte-sole boots) ──
    lw = spec['leg_w'] * s
    hip_x = spec['hip_x'] * s
    for side, lname in ((-1, 'legL'), (1, 'legR')):
        leg = make_empty(lname, parent=root, loc_gltf=(side * hip_x, hip_y, 0.0))
        knee_z = 0.054 * s if side == -1 else 0.024 * s
        inward_x = -side * 0.012 * s

        p_b = PartBuilder(pivot_world_y=hip_y, mud_color=c_mud, uv_scale=2.4)

        def pants_color(pos, ang, t, rgba):
            # Worn faded/muddy knee scuff on front knee
            if 0.42 < t < 0.62 and pos.z > 0.02:
                return lerp_rgba(rgba, c_mud, 0.42)
            return rgba

        p_b.add_loft([
            ((0.0, 0.04 * s, 0.0), lw * 0.82, lw * 0.82, c_pants, 0.02, 0.74),
            ((inward_x * 0.4, -0.09 * s, 0.0), lw * 1.00, lw * 0.96, c_pants, 0.04, 0.86),
            ((inward_x * 0.9, -hip_y * 0.28, knee_z * 0.45), lw * 0.90, lw * 0.92, c_pants, 0.05, 0.92),
            ((inward_x, -hip_y * 0.50, knee_z), lw * 0.80, lw * 0.86, c_pants, 0.065, 0.94),
            ((inward_x * 0.6, -hip_y * 0.72, -0.015 * s), lw * 0.78, lw * 0.82, c_pants, 0.055, 0.90),  # calf bulge
            ((inward_x * 0.3, -hip_y * 0.89, -0.01 * s), lw * 0.68, lw * 0.72, lerp_rgba(c_pants, c_mud, 0.58), 0.06 if side == 1 else 0.04, 0.82),
        ], sides=18, wrinkle_freq=5.0, color_fn=pants_color)
        p_b.smooth(factor=0.22, repeat=1)
        p_b.to_object(f'{lname}_pants', pants_mat, parent=leg)

        # Slight natural toe-out boot stance
        toe_x = side * 0.018 * s
        bt_b = PartBuilder(pivot_world_y=hip_y, mud_color=c_mud, uv_scale=3.8)
        bt_b.add_loft([
            ((inward_x * 0.3, -hip_y + 0.20 * s, -0.01 * s), lw * 0.64, lw * 0.68, c_boot, 0.02, 0.80),
            ((inward_x * 0.3, -hip_y + 0.08 * s, 0.00 * s), lw * 0.66, lw * 0.72, c_boot, 0.01, 0.86),
        ], sides=12)
        bt_b.add_loft([
            ((0.0, -hip_y + 0.062 * s, -0.050 * s), lw * 0.64, 0.050 * s, c_boot, 0.01, 0.80),
            ((toe_x * 0.5, -hip_y + 0.056 * s, 0.065 * s), lw * 0.68, 0.045 * s, c_boot, 0.01, 0.84),
            ((toe_x, -hip_y + 0.042 * s, 0.168 * s), lw * 0.54, 0.031 * s, lerp_rgba(c_boot, c_mud, 0.68), 0.01, 0.80),
        ], sides=12)
        bt_b.to_object(f'{lname}_boot', leather_mat, parent=leg)

        sl_b = PartBuilder(pivot_world_y=hip_y, uv_scale=4.0)
        sl_b.add_box((toe_x * 0.45, -hip_y + 0.014 * s, 0.052 * s), (lw * 1.32, 0.028 * s, 0.245 * s), c_sole, rot_y_deg=side * 5.0, bevel=0.004, ao=0.70, apply_mud=False)
        sl_b.add_box((0.0, -hip_y + 0.018 * s, -0.046 * s), (lw * 1.30, 0.036 * s, 0.072 * s), c_sole, rot_y_deg=side * 5.0, bevel=0.004, ao=0.66, apply_mud=False)
        sl_b.to_object(f'{lname}_sole', sole_mat, parent=leg, smooth=False)

    os.makedirs(BLEND_DIR, exist_ok=True)
    blend_path = os.path.join(BLEND_DIR, f"zombie-{spec['name']}.blend")
    bpy.ops.file.pack_all()
    bpy.ops.wm.save_as_mainfile(filepath=blend_path, compress=True)
    print(f"[blender-zombies] Saved master {blend_path} ({os.path.getsize(blend_path) / 1024.0:.1f} KB)")

    os.makedirs(OUT_DIR, exist_ok=True)
    out_path = os.path.join(OUT_DIR, f"zombie-{spec['name']}.glb")
    bpy.ops.export_scene.gltf(
        filepath=out_path,
        export_format='GLB',
        export_yup=True,
        export_apply=False,
        export_texcoords=True,
        export_normals=True,
        export_materials='EXPORT',
        export_attributes=True,
        export_image_format='WEBP',
        export_image_quality=82,
    )
    print(f"[blender-zombies] Exported {out_path} ({os.path.getsize(out_path) / 1024.0:.1f} KB)")

    # Auto-generate simplified LOD1 GLB for distant treeline zombies (~65% fewer triangles).
    for obj in bpy.context.scene.objects:
        if obj.type == 'MESH' and obj.data and len(obj.data.polygons) >= 32:
            mod = obj.modifiers.new(name='LOD1_Decimate', type='DECIMATE')
            mod.ratio = 0.34
            mod.use_collapse_triangulate = True
    lod1_path = os.path.join(OUT_DIR, f"zombie-{spec['name']}-lod1.glb")
    bpy.ops.export_scene.gltf(
        filepath=lod1_path,
        export_format='GLB',
        export_yup=True,
        export_apply=True,
        export_texcoords=True,
        export_normals=True,
        export_materials='EXPORT',
        export_attributes=True,
        export_image_format='WEBP',
        export_image_quality=72,
    )
    print(f"[blender-zombies] Exported {lod1_path} ({os.path.getsize(lod1_path) / 1024.0:.1f} KB)")


ZOMBIES = [
    {
        'name': 'shambler',
        'seed': 11,
        'jacket_style': 'canvas',
        'scale': 1.0,
        'torso_w': 0.212,
        'torso_d': 0.132,
        'hunch_z': 0.070,
        'shoulder_x': 0.224,
        'shoulder_y': 1.40,
        'neck_y': 1.50,
        'head_scale': 0.96,
        'arm_w': 0.054,
        'arm_len': 0.66,
        'leg_w': 0.086,
        'hip_x': 0.106,
        'skin': 0x918c78,
        'skin_dark': 0x524f40,
        'blood': 0x5a1c17,
        'jacket': 0x5a5d48,
        'jacket_dark': 0x383a2c,
        'shirt': 0x6f685c,
        'pants': 0x424a53,
        'belt': 0x2c2219,
        'boot': 0x35291f,
        'hair': 0x2a231c,
    },
    {
        'name': 'runner',
        'seed': 29,
        'jacket_style': 'flannel',
        'scale': 0.96,
        'torso_w': 0.194,
        'torso_d': 0.122,
        'hunch_z': 0.130,
        'shoulder_x': 0.206,
        'shoulder_y': 1.37,
        'neck_y': 1.47,
        'head_scale': 0.95,
        'arm_w': 0.048,
        'arm_len': 0.72,
        'leg_w': 0.076,
        'hip_x': 0.100,
        'skin': 0x957d72,
        'skin_dark': 0x553f39,
        'blood': 0x621816,
        'jacket': 0x7c3b34,
        'jacket_dark': 0x4b2320,
        'shirt': 0x5b524c,
        'pants': 0x3b3a41,
        'belt': 0x282019,
        'boot': 0x31261e,
        'hair': 0x221b15,
    },
    {
        'name': 'brute',
        'seed': 47,
        'jacket_style': 'oilskin',
        'scale': 1.24,
        'torso_w': 0.268,
        'torso_d': 0.170,
        'hunch_z': 0.105,
        'shoulder_x': 0.284,
        'shoulder_y': 1.41,
        'neck_y': 1.50,
        'head_scale': 0.95,
        'arm_w': 0.070,
        'arm_len': 0.68,
        'leg_w': 0.100,
        'hip_x': 0.134,
        'skin': 0x897464,
        'skin_dark': 0x4c3c31,
        'blood': 0x5e1a15,
        'jacket': 0x464246,
        'jacket_dark': 0x2b282c,
        'shirt': 0x595149,
        'pants': 0x393836,
        'belt': 0x241d17,
        'boot': 0x2c221b,
        'hair': 0x1e1915,
    },
]


def main():
    for spec in ZOMBIES:
        build_zombie(spec)


if __name__ == '__main__':
    main()
