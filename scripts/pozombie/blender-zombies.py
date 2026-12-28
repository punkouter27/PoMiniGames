"""
Headless Blender 5.3 generator for photorealistic, weathered PoZombie GLBs blended
into the late-autumn `alyard` 3DGS forest scene.

Run:
  "C:\\Program Files\\Blender Foundation\\Blender 5.3\\blender.exe" -b -P scripts/pozombie/blender-zombies.py

Outputs:
  src/PoMiniGames.Client/wwwroot/models/pozombie/zombie-shambler.glb
  src/PoMiniGames.Client/wwwroot/models/pozombie/zombie-runner.glb
  src/PoMiniGames.Client/wwwroot/models/pozombie/zombie-brute.glb

Design goals:
  - Realistic adult human proportions (~1/7.5 head ratio), tapered neck, sloped shoulders,
    subtle spinal hunch, seamless pelvis/belt overlap, relaxed bent knees/elbows, staggered boots.
  - Desaturated late-autumn palette matching the real yard scan (olive-taupe, dark slate denim,
    weathered burgundy fleece, bruised ash-olive skin, dried rust blood, matte PBR 0.92 roughness).
  - Higher-res organic lofts (sides=14..16) with cloth wrinkle displacement, matted dark hair tufts,
    sculpted brow/nose bridge/cheekbones/jawline, and baked vertex-color ambient occlusion
    (chin, neck, armpits, waist, sockets, inner thighs, and mud/leaf dirt climbing boots & shins).
  - Subtle deeply-recessed pale eyes (low emission 0.9-1.15) rather than glowing LED bulbs.
  - Exact node hierarchy preserved for PlayCanvas runtime animation:
      zombie_root -> torso -> (head -> eyes, armL, armR), legL, legR
"""

import math
import os
import bpy
import bmesh
from mathutils import Vector

TAU = math.pi * 2.0
SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
OUT_DIR = os.path.normpath(
    os.path.join(SCRIPT_DIR, '..', '..', 'src', 'PoMiniGames.Client', 'wwwroot', 'models', 'pozombie')
)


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
    ao = max(0.22, min(1.0, ao))
    return (rgba[0] * ao, rgba[1] * ao, rgba[2] * ao, rgba[3])


def fbm_noise(x, y, z):
    """Deterministic lightweight pseudo-noise for organic cloth folds & weathered decay."""
    return (
        0.5 * math.sin(x * 13.7 + y * 9.3 + z * 11.1)
        + 0.3 * math.sin(x * 23.1 - y * 17.5 + z * 19.7)
        + 0.2 * math.cos(x * 37.3 + y * 29.1 - z * 31.9)
    )


def make_procedural_textures():
    """Generate compact tileable 256x256 fabric/skin normal & roughness maps using pure Blender Python."""
    size = 256
    inv = 1.0 / size

    def height_at(ix, iy):
        u = (ix % size) * inv * TAU
        v = (iy % size) * inv * TAU
        # Tileable woven cloth micro-ribs + weathered organic pitting
        warp = math.sin(u * 32.0) * math.cos(v * 8.0) * 0.25
        weft = math.sin(v * 32.0) * math.cos(u * 8.0) * 0.25
        fold = (
            0.30 * math.sin(u * 4.0 + v * 3.0)
            + 0.20 * math.cos(u * 7.0 - v * 5.0)
            + 0.14 * math.sin(u * 13.0 + v * 11.0)
        )
        return warp + weft + fold

    heights = [height_at(x, y) for y in range(size) for x in range(size)]
    nrm_pixels = [0.0] * (size * size * 4)
    rough_pixels = [0.0] * (size * size * 4)
    strength = 2.6

    for y in range(size):
        ym = (y - 1) % size
        yp = (y + 1) % size
        for x in range(size):
            xm = (x - 1) % size
            xp = (x + 1) % size
            dx = (heights[y * size + xp] - heights[y * size + xm]) * strength
            dy = (heights[yp * size + x] - heights[ym * size + x]) * strength
            dz = 1.0
            inv_len = 1.0 / math.sqrt(dx * dx + dy * dy + dz * dz)
            nx = -dx * inv_len * 0.5 + 0.5
            ny = -dy * inv_len * 0.5 + 0.5
            nz = dz * inv_len * 0.5 + 0.5
            idx = (y * size + x) * 4
            nrm_pixels[idx] = nx
            nrm_pixels[idx + 1] = ny
            nrm_pixels[idx + 2] = nz
            nrm_pixels[idx + 3] = 1.0

            # Roughness in [0.78, 0.98] for matte decayed fabric & skin
            h = heights[y * size + x]
            r = max(0.78, min(0.98, 0.88 - h * 0.11))
            rough_pixels[idx] = r
            rough_pixels[idx + 1] = r
            rough_pixels[idx + 2] = r
            rough_pixels[idx + 3] = 1.0

    nrm_img = bpy.data.images.new('zombie_fabric_nrm', width=size, height=size, alpha=False)
    nrm_img.colorspace_settings.name = 'Non-Color'
    nrm_img.pixels.foreach_set(nrm_pixels)
    nrm_img.pack()

    rough_img = bpy.data.images.new('zombie_fabric_rough', width=size, height=size, alpha=False)
    rough_img.colorspace_settings.name = 'Non-Color'
    rough_img.pixels.foreach_set(rough_pixels)
    rough_img.pack()
    return nrm_img, rough_img


def make_vcol_material(name, nrm_img, rough_img, roughness=0.92, metallic=0.0):
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    nt = mat.node_tree
    bsdf = nt.nodes.get('Principled BSDF')
    if bsdf:
        bsdf.inputs['Roughness'].default_value = roughness
        bsdf.inputs['Metallic'].default_value = metallic
        if 'Specular IOR Level' in bsdf.inputs:
            bsdf.inputs['Specular IOR Level'].default_value = 0.24
        vcol = nt.nodes.new('ShaderNodeVertexColor')
        vcol.layer_name = 'Color'
        nt.links.new(vcol.outputs['Color'], bsdf.inputs['Base Color'])

        tex_nrm = nt.nodes.new('ShaderNodeTexImage')
        tex_nrm.image = nrm_img
        nrm_node = nt.nodes.new('ShaderNodeNormalMap')
        nrm_node.inputs['Strength'].default_value = 0.55
        nt.links.new(tex_nrm.outputs['Color'], nrm_node.inputs['Color'])
        nt.links.new(nrm_node.outputs['Normal'], bsdf.inputs['Normal'])

        tex_rough = nt.nodes.new('ShaderNodeTexImage')
        tex_rough.image = rough_img
        nt.links.new(tex_rough.outputs['Color'], bsdf.inputs['Roughness'])
    return mat


def make_eye_material(name, color_hex, strength=0.95):
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get('Principled BSDF')
    rgba = hex_to_linear_rgba(color_hex)
    if bsdf:
        bsdf.inputs['Base Color'].default_value = rgba
        bsdf.inputs['Roughness'].default_value = 0.14
        bsdf.inputs['Emission Color'].default_value = rgba
        bsdf.inputs['Emission Strength'].default_value = strength
    return mat


class PartBuilder:
    """Organic lofted geometry builder with procedural cloth folds & baked vertex AO."""

    def __init__(self, pivot_world_y=0.0, mud_color=None):
        self.bm = bmesh.new()
        self.vcolors = []
        self.pivot_world_y = pivot_world_y
        self.mud_color = mud_color or hex_to_linear_rgba(0x2a2119)

    def _add_vert(self, p_gltf, rgba, ao=1.0, apply_mud=True):
        x, y, z = float(p_gltf[0]), float(p_gltf[1]), float(p_gltf[2])
        # Grime/mottling micro-variation so large cloth surfaces never look plasticky.
        grime = 0.88 + 0.16 * fbm_noise(x * 1.4, y * 1.4 + self.pivot_world_y, z * 1.4)
        col = mul_ao(rgba, ao * grime)
        if apply_mud:
            wy = self.pivot_world_y + y
            if wy < 0.38:
                mud_t = max(0.0, min(1.0, (0.38 - wy) / 0.34))
                # Mottled splash line so boots blend organically into dead leaves.
                mud_t = max(0.0, min(0.88, mud_t * (0.78 + 0.35 * fbm_noise(x * 3.0, wy * 3.5, z * 3.0))))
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

    def add_loft(self, rings, sides=14, cap_start=True, cap_end=True, wrinkle_freq=5.0, ao_fn=None):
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
            verts = []
            for s in range(sides):
                ang = (s / sides) * TAU
                # Asymmetric fabric fold displacement
                fold = 1.0 + wrinkle * (
                    0.65 * math.sin(ang * wrinkle_freq + i * 1.45)
                    + 0.35 * math.cos(ang * (wrinkle_freq - 2.0) - i * 2.1)
                )
                pos = c + right * (math.cos(ang) * rx * fold) + fwd * (math.sin(ang) * rz * fold)
                ao = base_ao
                if ao_fn is not None:
                    ao *= ao_fn(pos, ang, i / max(1, n - 1))
                # Crevice fold darkening inside inward cloth creases
                ao *= (1.0 - max(0.0, 1.0 - fold) * 1.4)
                verts.append(self._add_vert(pos, rgba, ao=ao))
            ring_verts.append(verts)

        for i in range(n - 1):
            a, b = ring_verts[i], ring_verts[i + 1]
            for s in range(sides):
                s2 = (s + 1) % sides
                self.bm.faces.new((a[s], a[s2], b[s2], b[s]))

        if cap_start and len(ring_verts[0]) >= 3:
            cv = self._add_vert(rings[0][0], rings[0][3], ao=0.72)
            for s in range(sides):
                s2 = (s + 1) % sides
                self.bm.faces.new((ring_verts[0][s2], ring_verts[0][s], cv))
        if cap_end and len(ring_verts[-1]) >= 3:
            cv = self._add_vert(rings[-1][0], rings[-1][3], ao=0.78)
            for s in range(sides):
                s2 = (s + 1) % sides
                self.bm.faces.new((ring_verts[-1][s], ring_verts[-1][s2], cv))

    def add_sphere(self, center_gltf, radii_gltf, rgba, u_seg=14, v_seg=10, deform=None, apply_mud=False):
        cx, cy, cz = center_gltf
        rx, ry, rz = radii_gltf
        tmp = bmesh.new()
        bmesh.ops.create_uvsphere(tmp, u_segments=u_seg, v_segments=v_seg, radius=1.0)
        vmap = {}
        for v in tmp.verts:
            # Map Blender sphere coords cleanly to glTF unit axes (+Y up, +Z fwd)
            gx, gy, gz = v.co.x, v.co.z, -v.co.y
            px, py, pz = gx * rx, gy * ry, gz * rz
            col, ao = rgba, 1.0
            if deform is not None:
                px, py, pz, col, ao = deform(gx, gy, gz, px, py, pz, rgba)
            vmap[v.index] = self._add_vert((cx + px, cy + py, cz + pz), col, ao=ao, apply_mud=apply_mud)
        for f in tmp.faces:
            self.bm.faces.new([vmap[v.index] for v in f.verts])
        tmp.free()

    def add_shard(self, base_gltf, tip_gltf, radius, rgba, sides=6):
        b = Vector(base_gltf)
        t = Vector(tip_gltf)
        right, fwd = self._ortho_basis(t - b)
        ring = []
        for s in range(sides):
            ang = (s / sides) * TAU
            p = b + right * (math.cos(ang) * radius) + fwd * (math.sin(ang) * radius)
            ring.append(self._add_vert(p, lerp_rgba(rgba, (0.08, 0.04, 0.04, 1.0), 0.45), ao=0.82, apply_mud=False))
        tip_v = self._add_vert(t, rgba, ao=0.95, apply_mud=False)
        for s in range(sides):
            s2 = (s + 1) % sides
            self.bm.faces.new((ring[s], ring[s2], tip_v))
        base_c = self._add_vert(b, lerp_rgba(rgba, (0.06, 0.03, 0.03, 1.0), 0.6), ao=0.6, apply_mud=False)
        for s in range(sides):
            s2 = (s + 1) % sides
            self.bm.faces.new((ring[s2], ring[s], base_c))

    def to_object(self, name, mat):
        bmesh.ops.recalc_face_normals(self.bm, faces=self.bm.faces)
        mesh = bpy.data.meshes.new(name)
        self.bm.to_mesh(mesh)
        self.bm.free()

        col_attr = mesh.color_attributes.new(name='Color', type='FLOAT_COLOR', domain='CORNER')
        uv_layer = mesh.uv_layers.new(name='UVMap')
        for poly in mesh.polygons:
            for li in poly.loop_indices:
                vi = mesh.loops[li].vertex_index
                col_attr.data[li].color = self.vcolors[vi]
                co = mesh.vertices[vi].co
                uv_layer.data[li].uv = (
                    (math.atan2(co.x, co.y) / TAU + 0.5) * 2.4,
                    co.z * 2.4,
                )
            poly.use_smooth = True

        mesh.materials.append(mat)
        obj = bpy.data.objects.new(name, mesh)
        bpy.context.collection.objects.link(obj)
        return obj


def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def build_zombie(spec):
    clear_scene()
    s = spec['scale']
    c_skin = hex_to_linear_rgba(spec['skin'])
    c_skin_dark = hex_to_linear_rgba(spec['skin_dark'])
    c_blood = hex_to_linear_rgba(spec['blood'])
    c_shirt = hex_to_linear_rgba(spec['shirt'])
    c_shirt_dark = hex_to_linear_rgba(spec['shirt_dark'])
    c_pants = hex_to_linear_rgba(spec['pants'])
    c_belt = hex_to_linear_rgba(spec['belt'])
    c_boot = hex_to_linear_rgba(spec['boot'])
    c_bone = hex_to_linear_rgba(spec['bone'])
    c_hair = hex_to_linear_rgba(spec['hair'])
    c_mud = hex_to_linear_rgba(0x2a2119)

    nrm_img, rough_img = make_procedural_textures()
    body_mat = make_vcol_material(f"{spec['name']}_mat", nrm_img, rough_img, roughness=0.93, metallic=0.02)
    eye_mat = make_eye_material(f"{spec['name']}_eyes_mat", spec['eye_color'], strength=spec['eye_strength'])

    root = bpy.data.objects.new('zombie_root', None)
    bpy.context.collection.objects.link(root)

    hip_y = 0.88 * s
    shoulder_x = spec['shoulder_x'] * s
    shoulder_y = spec['shoulder_y'] * s
    shoulder_z = spec['hunch_z'] * s
    neck_y = spec['neck_y'] * s
    neck_z = (spec['hunch_z'] + 0.055) * s
    top_h = neck_y - hip_y

    # ── TORSO (adult proportions, cloth folds, tattered jacket hem, crevice AO) ──
    tb = PartBuilder(pivot_world_y=hip_y, mud_color=c_mud)
    w = spec['torso_w'] * s
    d = spec['torso_d'] * s
    hz = spec['hunch_z'] * s

    def torso_ao(pos, ang, t):
        # Darken waist crease, lower hem underside, and armpits.
        ao = 1.0
        if t < 0.25:
            ao *= 0.72 + t * 1.1
        if 0.62 < t < 0.85 and abs(math.cos(ang)) > 0.72:
            ao *= 0.72
        if t > 0.88:
            ao *= 0.78
        return ao

    tb.add_loft([
        ((0, -0.18 * s, -0.005 * s), w * 0.92, d * 0.80, c_pants, 0.03, 0.82),
        ((0, -0.04 * s, 0.0), w * 0.94, d * 0.82, c_pants, 0.04, 0.88),
        ((0, 0.03 * s, 0.005 * s), w * 0.88, d * 0.80, c_belt, 0.02, 0.84),
        ((0, top_h * 0.16, 0.01 * s), w * 0.90, d * 0.83, c_shirt_dark, 0.06, 0.90),  # tattered jacket flare
        ((0, top_h * 0.34, hz * 0.28), w * 0.84, d * 0.78, c_shirt, 0.05, 0.96),
        ((0, top_h * 0.54, hz * 0.52), w * 0.94, d * 0.86, lerp_rgba(c_shirt, c_shirt_dark, 0.15), 0.045, 1.0),
        ((0, top_h * 0.74, hz * 0.82), w * 1.04, d * 0.92, c_shirt, 0.04, 1.0),
        ((0, top_h * 0.88, hz * 0.95), w * 0.90, d * 0.80, lerp_rgba(c_shirt_dark, c_blood, 0.30), 0.04, 0.94),
        ((0, top_h * 0.96, neck_z * 0.9), w * 0.50, d * 0.48, lerp_rgba(c_shirt_dark, c_skin_dark, 0.45), 0.03, 0.82),
        ((0, top_h * 1.08, neck_z), w * 0.30, d * 0.32, c_skin_dark, 0.02, 0.76),
    ], sides=16, wrinkle_freq=6.0, ao_fn=torso_ao)

    # Smoothly integrated sloped deltoid shoulders tucked into torso
    for side in (-1, 1):
        tb.add_sphere(
            (side * w * 0.78, top_h * 0.76, hz * 0.76),
            (w * 0.30, top_h * 0.19, d * 0.50),
            lerp_rgba(c_shirt, c_blood, 0.14 if side == 1 else 0.05),
            u_seg=10, v_seg=8,
        )

    # Rolled collar / tattered lapel opening exposing bruised chest skin & subtle dried stain
    c_collar_hi = (min(1.0, c_skin[0] * 1.08), min(1.0, c_skin[1] * 1.08), min(1.0, c_skin[2] * 1.08), 1.0)
    tb.add_loft([
        ((0, top_h * 0.88, hz * 0.92 + d * 0.62), w * 0.24, d * 0.18, c_collar_hi, 0.03, 0.84),
        ((0, top_h * 0.74, hz * 0.82 + d * 0.78), w * 0.20, d * 0.14, lerp_rgba(c_collar_hi, c_blood, 0.44), 0.04, 0.88),
        ((0, top_h * 0.56, hz * 0.58 + d * 0.78), w * 0.16, d * 0.10, lerp_rgba(c_shirt_dark, c_blood, 0.55), 0.04, 0.84),
    ], sides=8)

    # Subtle weathered dorsal/shoulder bone tears for Brute (organic bone-tan, not white cones)
    if spec.get('bone_tears'):
        for sp_i in range(3):
            by = top_h * (0.42 + sp_i * 0.19)
            bz = -d * 0.78 + hz * (0.35 + sp_i * 0.18)
            tb.add_shard((0.0, by, bz), (0.0, by + 0.09 * s, bz - 0.11 * s), 0.032 * s, c_bone, sides=6)
        for side in (-1, 1):
            tb.add_shard(
                (side * w * 0.92, top_h * 0.82, hz * 0.72),
                (side * w * 1.14, top_h * 0.96, hz * 0.66),
                0.042 * s, c_bone, sides=6,
            )

    torso = tb.to_object('torso', body_mat)
    torso.parent = root
    torso.location = g2b((0.0, hip_y, 0.0))

    # ── HEAD (realistic adult skull ratio, brow/nose/cheekbones, dark sockets, matted hair) ──
    head_world_y = hip_y + top_h * 1.02
    hb = PartBuilder(pivot_world_y=head_world_y, mud_color=c_mud)
    hs = spec['head_scale'] * s
    socket_col = hex_to_linear_rgba(0x110e0e)

    def skull_deform(nx, ny, nz, px, py, pz, base_col):
        col = base_col
        ao = 1.0
        # Slight cranium elongation front-to-back & narrower jaw
        if ny < -0.1:
            px *= 0.86 + (ny + 1.0) * 0.14
        # Dark recessed eye sockets
        if nz > 0.50 and 0.14 < abs(nx) < 0.58 and -0.05 < ny < 0.36:
            pz *= 0.76
            px *= 0.95
            col = socket_col
            ao = 0.42
        # Pronounced brow ridge shading sockets (subtle +8% highlight lift for headshot readability)
        elif nz > 0.45 and 0.36 <= ny < 0.58:
            pz *= 1.10
            col = lerp_rgba(base_col, (base_col[0] * 1.12, base_col[1] * 1.12, base_col[2] * 1.12, 1.0), 0.7)
            ao = 0.95
        # Gaunt hollowed cheeks
        elif abs(nx) > 0.52 and -0.36 < ny < 0.10 and nz > 0.0:
            px *= 0.86
            col = lerp_rgba(base_col, c_skin_dark, 0.38)
            ao = 0.84
        # Lower chin / dried rust blood around mouth
        elif nz > 0.45 and ny < -0.24:
            col = lerp_rgba(base_col, c_blood, 0.62)
            ao = 0.76
        # Under-chin occlusion
        if ny < -0.62:
            ao *= 0.62
        # Matted dark hair crown along top/back of skull
        if ny > 0.50 or (nz < -0.32 and ny > 0.05):
            px *= 1.04
            py *= 1.04
            pz *= 1.05
            col = lerp_rgba(c_hair, c_skin_dark, 0.16)
            ao = 0.84
        return px, py, pz, col, ao

    hb.add_sphere(
        (0.0, 0.145 * hs, 0.015 * hs),
        (0.112 * hs, 0.138 * hs, 0.132 * hs),
        c_skin, u_seg=16, v_seg=12, deform=skull_deform,
    )
    # Sculpted nose bridge
    hb.add_loft([
        ((0.0, 0.165 * hs, 0.128 * hs), 0.018 * hs, 0.016 * hs, c_skin_dark, 0.01, 0.86),
        ((0.0, 0.120 * hs, 0.148 * hs), 0.022 * hs, 0.020 * hs, c_skin, 0.02, 0.96),
        ((0.0, 0.100 * hs, 0.135 * hs), 0.024 * hs, 0.018 * hs, c_skin_dark, 0.01, 0.72),
    ], sides=7)
    # Dark snarling mouth interior & jaw
    hb.add_sphere((0.0, 0.048 * hs, 0.112 * hs), (0.046 * hs, 0.026 * hs, 0.028 * hs), socket_col, u_seg=8, v_seg=6)
    hb.add_loft([
        ((0.0, 0.032 * hs, 0.042 * hs), 0.078 * hs, 0.068 * hs, c_skin_dark, 0.02, 0.78),
        ((0.0, -0.008 * hs, 0.088 * hs), 0.056 * hs, 0.050 * hs, lerp_rgba(c_skin, c_blood, 0.56), 0.03, 0.80),
    ], sides=10)
    # Subtle ears tucked close to head
    for side in (-1, 1):
        hb.add_sphere((side * 0.110 * hs, 0.132 * hs, -0.012 * hs), (0.018 * hs, 0.036 * hs, 0.028 * hs), c_skin_dark, u_seg=7, v_seg=5)
    # Neck cylinder tucked inside collar
    hb.add_loft([
        ((0.0, -0.02 * hs, -0.01 * hs), 0.068 * hs, 0.068 * hs, c_skin_dark, 0.02, 0.68),
        ((0.0, 0.08 * hs, 0.005 * hs), 0.062 * hs, 0.062 * hs, c_skin_dark, 0.02, 0.78),
    ], sides=10)

    head = hb.to_object('head', body_mat)
    head.parent = torso
    head.location = g2b((0.0, top_h * 1.02, neck_z))

    # Recessed realistic eerie eyes (small glint inside dark sockets, not bright bulbs)
    eb = PartBuilder(pivot_world_y=head_world_y, mud_color=c_mud)
    for side in (-1, 1):
        eb.add_sphere(
            (side * 0.039 * hs, 0.158 * hs, 0.116 * hs),
            (0.016 * hs, 0.012 * hs, 0.014 * hs),
            hex_to_linear_rgba(spec['eye_color']), u_seg=8, v_seg=6, apply_mud=False,
        )
    eyes = eb.to_object('eyes', eye_mat)
    eyes.parent = head
    eyes.location = Vector((0.0, 0.0, 0.0))

    # ── ARMS (natural bent predatory reach, rolled cuffs, weathered hands & fingers) ──
    aw = spec['arm_w'] * s
    arm_len = spec['arm_len'] * s
    for side, aname in ((-1, 'armL'), (1, 'armR')):
        ab = PartBuilder(pivot_world_y=hip_y + (shoulder_y - hip_y), mud_color=c_mud)
        out = side * 0.05 * s
        # Slightly varied asymmetrical arm droop for lifelike undead silhouette
        droop = 1.0 if side == -1 else 1.28
        ab.add_loft([
            ((0.0, 0.0, 0.0), aw * 1.06, aw * 1.06, c_shirt, 0.04, 0.86),
            ((out * 0.6, -0.10 * arm_len * droop, 0.16 * arm_len), aw * 0.94, aw * 0.92, c_shirt, 0.06, 0.94),
            ((out * 0.85, -0.19 * arm_len * droop, 0.38 * arm_len), aw * 0.84, aw * 0.84, c_shirt_dark, 0.06, 0.84),  # elbow crease
            ((out * 0.72, -0.21 * arm_len * droop, 0.56 * arm_len), aw * 0.74, aw * 0.74, c_shirt_dark, 0.05, 0.88),  # frayed cuff
            ((out * 0.58, -0.19 * arm_len * droop, 0.72 * arm_len), aw * 0.64, aw * 0.60, lerp_rgba(c_skin_dark, c_blood, 0.25), 0.03, 0.90),
            ((out * 0.42, -0.17 * arm_len * droop, 0.88 * arm_len), aw * 0.56, aw * 0.48, lerp_rgba(c_skin, c_blood, 0.44), 0.03, 0.92),
            ((out * 0.34, -0.17 * arm_len * droop, 0.98 * arm_len), aw * 0.66, aw * 0.34, lerp_rgba(c_skin, c_blood, 0.62), 0.02, 0.88),
        ], sides=12, wrinkle_freq=5.0)
        hand = Vector((out * 0.34, -0.17 * arm_len * droop, 0.98 * arm_len))
        for fi in (-1, -0.3, 0.4, 1.0):
            fx = fi * aw * 0.38
            ab.add_shard(
                (hand.x + fx, hand.y, hand.z - 0.01 * s),
                (hand.x + fx * 1.15, hand.y - 0.05 * s, hand.z + 0.095 * s),
                aw * 0.16, lerp_rgba(c_skin_dark, c_blood, 0.58), sides=5,
            )
        arm = ab.to_object(aname, body_mat)
        arm.parent = torso
        arm.location = g2b((side * shoulder_x, shoulder_y - hip_y, shoulder_z))

    # ── LEGS (slightly bent knees, baggy creased trousers, muddy work boots on y=0) ──
    lw = spec['leg_w'] * s
    hip_x = spec['hip_x'] * s
    for side, lname in ((-1, 'legL'), (1, 'legR')):
        lb = PartBuilder(pivot_world_y=hip_y, mud_color=c_mud)
        knee_z = 0.048 * s if side == -1 else 0.026 * s
        lb.add_loft([
            ((0.0, 0.08 * s, 0.0), lw * 0.86, lw * 0.86, c_pants, 0.02, 0.76),
            ((0.0, -0.04 * s, 0.0), lw * 1.02, lw * 1.00, c_pants, 0.04, 0.86),
            ((0.0, -hip_y * 0.24, knee_z * 0.45), lw * 0.98, lw * 0.98, c_pants, 0.05, 0.92),
            ((0.0, -hip_y * 0.48, knee_z), lw * 0.88, lw * 0.90, lerp_rgba(c_pants, c_mud, 0.22 if side == -1 else 0.12), 0.06, 0.96),
            ((0.0, -hip_y * 0.74, -0.01 * s), lw * 0.78, lw * 0.80, c_pants, 0.06, 0.92),
            ((0.0, -hip_y * 0.90, -0.01 * s), lw * 0.72, lw * 0.74, lerp_rgba(c_pants, c_mud, 0.45), 0.05, 0.86),
            ((0.0, -hip_y * 0.97, 0.005 * s), lw * 0.76, lw * 0.80, c_boot, 0.02, 0.82),
        ], sides=14, wrinkle_freq=5.0)
        # Mud-caked work boot sitting flat at world y = 0
        lb.add_loft([
            ((0.0, -hip_y + 0.052 * s, -0.04 * s), lw * 0.76, 0.052 * s, c_boot, 0.02, 0.74),
            ((0.0, -hip_y + 0.048 * s, 0.07 * s), lw * 0.80, 0.048 * s, c_boot, 0.02, 0.80),
            ((0.0, -hip_y + 0.036 * s, 0.18 * s), lw * 0.62, 0.036 * s, lerp_rgba(c_boot, c_mud, 0.65), 0.02, 0.78),
        ], sides=12)
        leg = lb.to_object(lname, body_mat)
        leg.parent = root
        leg.location = g2b((side * hip_x, hip_y, 0.0))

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
        export_image_format='AUTO',
    )
    print(f"[blender-zombies] Exported {out_path} ({os.path.getsize(out_path) / 1024.0:.1f} KB)")


ZOMBIES = [
    {
        'name': 'shambler',
        'scale': 1.0,
        'torso_w': 0.215,
        'torso_d': 0.135,
        'hunch_z': 0.075,
        'shoulder_x': 0.23,
        'shoulder_y': 1.41,
        'neck_y': 1.50,
        'head_scale': 0.96,
        'arm_w': 0.056,
        'arm_len': 0.66,
        'leg_w': 0.088,
        'hip_x': 0.12,
        'skin': 0x93907c,
        'skin_dark': 0x565445,
        'blood': 0x5c1f1b,
        'shirt': 0x626352,
        'shirt_dark': 0x3e4033,
        'pants': 0x454c54,
        'belt': 0x2f261e,
        'boot': 0x362b22,
        'bone': 0xc8bc9f,
        'hair': 0x2f2820,
        'eye_color': 0xd8d09e,
        'eye_strength': 0.9,
        'bone_tears': False,
    },
    {
        'name': 'runner',
        'scale': 0.96,
        'torso_w': 0.195,
        'torso_d': 0.125,
        'hunch_z': 0.145,
        'shoulder_x': 0.21,
        'shoulder_y': 1.38,
        'neck_y': 1.47,
        'head_scale': 0.95,
        'arm_w': 0.048,
        'arm_len': 0.72,
        'leg_w': 0.078,
        'hip_x': 0.115,
        'skin': 0x968076,
        'skin_dark': 0x58423d,
        'blood': 0x631b1a,
        'shirt': 0x753833,
        'shirt_dark': 0x4a2220,
        'pants': 0x3d3b42,
        'belt': 0x2b231e,
        'boot': 0x332922,
        'bone': 0xc6b89c,
        'hair': 0x29221c,
        'eye_color': 0xecb062,
        'eye_strength': 1.1,
        'bone_tears': False,
    },
    {
        'name': 'brute',
        'scale': 1.24,
        'torso_w': 0.275,
        'torso_d': 0.175,
        'hunch_z': 0.115,
        'shoulder_x': 0.30,
        'shoulder_y': 1.42,
        'neck_y': 1.50,
        'head_scale': 0.96,
        'arm_w': 0.074,
        'arm_len': 0.68,
        'leg_w': 0.106,
        'hip_x': 0.15,
        'skin': 0x8a7666,
        'skin_dark': 0x4e3e33,
        'blood': 0x5f1c18,
        'shirt': 0x4b484f,
        'shirt_dark': 0x302e34,
        'pants': 0x3b3a38,
        'belt': 0x28201a,
        'boot': 0x2e241c,
        'bone': 0xc6b89c,
        'hair': 0x241e19,
        'eye_color': 0xe8a04c,
        'eye_strength': 1.15,
        'bone_tears': True,
    },
]


def main():
    for spec in ZOMBIES:
        build_zombie(spec)


if __name__ == '__main__':
    main()
