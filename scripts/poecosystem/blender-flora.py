"""
Headless Blender 5.2 generator for PoEcosystem layered organic flora GLB.

Run:
  "C:\\Program Files\\Blender Foundation\\Blender 5.2\\blender.exe" -b -P scripts/poecosystem/blender-flora.py

Outputs:
  src/PoMiniGames.Client/wwwroot/models/poecosystem/flora.glb

Preserves all 14 required mesh/node names and strictly obeys TRUNK_RADIUS = 0.26 below y = 0.9
for trees so creatures never walk through rendered trunks.
"""
import json
import math
import os
import random
import struct
import bpy
import bmesh
from mathutils import Vector

TAU = math.pi * 2.0
TRUNK_RADIUS = 0.26
SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
OUT_PATH = os.path.normpath(os.path.join(SCRIPT_DIR, '..', '..', 'src', 'PoMiniGames.Client', 'wwwroot', 'models', 'poecosystem', 'flora.glb'))


def g2b(p):
    """glTF (x, y up, z forward) -> Blender (x, y back, z up)."""
    return Vector((float(p[0]), -float(p[2]), float(p[1])))


def hex_to_linear_rgba(h):
    def lin(c):
        return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4
    return (
        lin(((h >> 16) & 255) / 255.0),
        lin(((h >> 8) & 255) / 255.0),
        lin((h & 255) / 255.0),
        1.0,
    )


def lerp_rgba(a, b, t):
    return (a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t, 1.0)


class PlantBuilder:
    def __init__(self, name, foliage_from=0.0):
        self.name = name
        self.foliage_from = foliage_from
        self.bm = bmesh.new()
        self.vert_color = []

    def add_limb(self, start_g, end_g, ra, rb, sides, col_a, col_b, skew=0.0, rng=None, cap_top=False):
        s = Vector(start_g)
        e = Vector(end_g)
        d = (e - s)
        if d.length < 1e-5:
            return
        d.normalize()
        hint = Vector((1, 0, 0)) if abs(d.y) > 0.9 else Vector((0, 1, 0))
        u = hint.cross(d).normalized()
        v = d.cross(u).normalized()
        ca = hex_to_linear_rgba(col_a)
        cb = hex_to_linear_rgba(col_b)

        ring_a = []
        for k in range(sides):
            ang = (k / float(sides)) * TAU
            rr = ra * (1.0 - skew + (rng.random() * skew * 2.0 if rng else 0.0))
            pt = s + u * (math.cos(ang) * rr) + v * (math.sin(ang) * rr)
            ring_a.append(self.bm.verts.new(g2b(pt)))
            self.vert_color.append(ca)

        if rb <= 0.001:
            tip = self.bm.verts.new(g2b(e))
            self.vert_color.append(cb)
            for k in range(sides):
                n = (k + 1) % sides
                try:
                    self.bm.faces.new((ring_a[k], ring_a[n], tip))
                except ValueError:
                    pass
        else:
            ring_b = []
            for k in range(sides):
                ang = (k / float(sides)) * TAU
                pt = e + u * (math.cos(ang) * rb) + v * (math.sin(ang) * rb)
                ring_b.append(self.bm.verts.new(g2b(pt)))
                self.vert_color.append(cb)
            for k in range(sides):
                n = (k + 1) % sides
                try:
                    self.bm.faces.new((ring_a[k], ring_a[n], ring_b[n], ring_b[k]))
                except ValueError:
                    pass
            if cap_top:
                cv = self.bm.verts.new(g2b(e))
                self.vert_color.append(cb)
                for k in range(sides):
                    n = (k + 1) % sides
                    try:
                        self.bm.faces.new((ring_b[k], ring_b[n], cv))
                    except ValueError:
                        pass

        # Underside cap so looking up into canopy feels solid
        cb_pt = self.bm.verts.new(g2b(s))
        self.vert_color.append(ca)
        for k in range(sides):
            n = (k + 1) % sides
            try:
                self.bm.faces.new((ring_a[n], ring_a[k], cb_pt))
            except ValueError:
                pass

    def add_blob(self, center_g, radii_g, rng, dark_hex, light_hex, segs=7, rings=4, lumpy=0.22):
        c = Vector(center_g)
        rx, ry, rz = radii_g
        c_dark = hex_to_linear_rgba(dark_hex)
        c_light = hex_to_linear_rgba(light_hex)
        grid = []
        for r_i in range(rings + 1):
            phi = (r_i / float(rings)) * math.pi
            sp, cp = math.sin(phi), math.cos(phi)
            row = []
            for s_i in range(segs):
                theta = (s_i / float(segs)) * TAU
                jitter = 1.0 + (rng.random() * 2.0 - 1.0) * lumpy
                dx = sp * math.cos(theta) * rx * jitter
                dy = cp * ry * jitter
                dz = sp * math.sin(theta) * rz * jitter
                row.append(self.bm.verts.new(g2b((c.x + dx, c.y + dy, c.z + dz))))
                # Vertex-baked canopy ambient occlusion (cool dark underside, sunlit crown)
                ao = max(0.0, min(1.0, cp * 0.5 + 0.5))
                self.vert_color.append(lerp_rgba(c_dark, c_light, ao))
            grid.append(row)
        for r_i in range(rings):
            for s_i in range(segs):
                n_i = (s_i + 1) % segs
                try:
                    self.bm.faces.new((grid[r_i][s_i], grid[r_i][n_i], grid[r_i + 1][n_i], grid[r_i + 1][s_i]))
                except ValueError:
                    pass

    def to_object(self, mat):
        bmesh.ops.recalc_face_normals(self.bm, faces=self.bm.faces)
        self.bm.verts.ensure_lookup_table()
        mesh = bpy.data.meshes.new(self.name)
        self.bm.to_mesh(mesh)
        self.bm.free()

        col_attr = mesh.color_attributes.new(name='Color', type='FLOAT_COLOR', domain='CORNER')
        for poly in mesh.polygons:
            for li in poly.loop_indices:
                vi = mesh.loops[li].vertex_index
                col_attr.data[li].color = self.vert_color[vi]
            poly.use_smooth = False

        mesh.materials.append(mat)
        obj = bpy.data.objects.new(self.name, mesh)
        bpy.context.collection.objects.link(obj)

        # Compute glTF-space stats
        height = 0.0
        reach = 0.0
        for v in mesh.vertices:
            # Blender (x, y, z) -> glTF (x, z, -y)
            gy = v.co.z
            gx, gz = v.co.x, -v.co.y
            height = max(height, gy)
            reach = max(reach, math.hypot(gx, gz))
        return obj, {'height': round(height, 2), 'reach': round(reach, 2), 'foliageFrom': round(self.foliage_from, 2)}


def make_pine(name, seed, height=5.6, tiers=3, spread=1.45):
    rng = random.Random(seed)
    p = PlantBuilder(name, foliage_from=height * 0.28)
    lean_x = (rng.random() - 0.5) * 0.14
    lean_z = (rng.random() - 0.5) * 0.14
    p.add_limb((0, 0, 0), (lean_x, height * 0.85, lean_z), 0.22, 0.07, 7, 0x4f3622, 0x6b4b32)
    for t in range(tiers):
        f = t / float(max(1, tiers - 1))
        y0 = height * (0.25 + f * 0.48)
        y1 = y0 + height * (0.34 - f * 0.08)
        rad = spread * (1.0 - f * 0.48)
        p.add_limb((lean_x * f, y0, lean_z * f), (lean_x * f, y1, lean_z * f),
                   rad, 0.0 if t == tiers - 1 else rad * 0.18, 7,
                   0x1d4d2c, 0x3b7a42, skew=0.2, rng=rng)
    return p


def make_broadleaf(name, seed, height=4.9, crown=1.55):
    rng = random.Random(seed)
    p = PlantBuilder(name, foliage_from=height * 0.42)
    mid = ((rng.random() - 0.5) * 0.18, height * 0.48, (rng.random() - 0.5) * 0.18)
    p.add_limb((0, 0, 0), mid, 0.24, 0.15, 7, 0x523926, 0x6e4f34)
    # 3 organic forked branches + multi-lobe foliage canopy
    for k in range(3):
        ang = (k / 3.0) * TAU + rng.random() * 0.5
        bx = mid[0] + math.cos(ang) * crown * 0.48
        bz = mid[2] + math.sin(ang) * crown * 0.48
        by = height * (0.68 + rng.random() * 0.12)
        p.add_limb(mid, (bx, by, bz), 0.11, 0.05, 5, 0x5e422b, 0x6e4f34)
        p.add_blob((bx, by + 0.35, bz), (crown * 0.62, crown * 0.48, crown * 0.60), rng, 0x225629, 0x6ea645, segs=7, rings=4, lumpy=0.22)
    p.add_blob((mid[0], height * 0.86, mid[2]), (crown * 0.72, crown * 0.56, crown * 0.70), rng, 0x2c6b31, 0x82b84f, segs=8, rings=4, lumpy=0.2)
    return p


def make_palm(name, seed, height=5.4):
    rng = random.Random(seed)
    p = PlantBuilder(name, foliage_from=height * 0.78)
    cx, cz = (rng.random() - 0.5) * 0.45, (rng.random() - 0.5) * 0.45
    prev = (0, 0, 0)
    for s in range(1, 5):
        t = s / 4.0
        nxt = (cx * t * t, height * t, cz * t * t)
        p.add_limb(prev, nxt, 0.22 - t * 0.09, 0.20 - t * 0.09, 6, 0x7c5a3c, 0x9c7852)
        prev = nxt
    top = prev
    for k in range(6):
        ang = (k / 6.0) * TAU + rng.random() * 0.2
        mid = (top[0] + math.cos(ang) * 0.95, top[1] + 0.32, top[2] + math.sin(ang) * 0.95)
        tip = (top[0] + math.cos(ang) * 1.95, top[1] - 0.35, top[2] + math.sin(ang) * 1.95)
        p.add_limb(top, mid, 0.14, 0.24, 4, 0x2f6b2f, 0x5ca33f)
        p.add_limb(mid, tip, 0.22, 0.0, 4, 0x5ca33f, 0x89c452)
    return p


def make_snag(name, seed):
    rng = random.Random(seed)
    p = PlantBuilder(name, foliage_from=3.5)
    top = ((rng.random() - 0.5) * 0.22, 3.1 + rng.random() * 0.7, (rng.random() - 0.5) * 0.22)
    p.add_limb((0, 0, 0), top, 0.22, 0.09, 6, 0x292524, 0x44403c)
    for k in range(2):
        ang = rng.random() * TAU
        base = (top[0] * 0.6, 1.5 + k * 0.7, top[2] * 0.6)
        tip = (base[0] + math.cos(ang) * 0.75, base[1] + 0.55, base[2] + math.sin(ang) * 0.75)
        p.add_limb(base, tip, 0.09, 0.02, 5, 0x2c2826, 0x4a443f)
    return p


def make_bush(name, seed, berries=False):
    rng = random.Random(seed)
    p = PlantBuilder(name, foliage_from=0.05)
    p.add_blob((0, 0.38, 0), (0.52, 0.42, 0.50), rng, 0x1f5626, 0x538c38, segs=7, rings=4, lumpy=0.22)
    p.add_blob((0.28, 0.26, 0.14), (0.36, 0.30, 0.34), rng, 0x1d4f24, 0x4c8533, segs=6, rings=3, lumpy=0.2)
    p.add_blob((-0.26, 0.28, -0.16), (0.34, 0.28, 0.34), rng, 0x225c28, 0x5b963d, segs=6, rings=3, lumpy=0.2)
    if berries:
        for _ in range(9):
            ang = rng.random() * TAU
            y = 0.25 + rng.random() * 0.42
            r = 0.36 + rng.random() * 0.18
            p.add_blob((math.cos(ang) * r, y, math.sin(ang) * r), (0.065, 0.065, 0.065), rng, 0xb91c1c, 0xf87171, segs=5, rings=3, lumpy=0.05)
    return p


def patch_glb_extras(glb_path, extras_obj):
    with open(glb_path, 'rb') as f:
        data = f.read()
    magic, version, total_len = struct.unpack_from('<III', data, 0)
    json_len, json_type = struct.unpack_from('<II', data, 12)
    json_bytes = data[20:20 + json_len]
    bin_rest = data[20 + json_len:]
    doc = json.loads(json_bytes.decode('utf-8'))
    doc.setdefault('asset', {})['extras'] = extras_obj
    doc['asset']['generator'] = 'PoMiniGames scripts/poecosystem/blender-flora.py (Blender 5.2)'
    new_json = json.dumps(doc, separators=(',', ':')).encode('utf-8')
    pad = (4 - (len(new_json) % 4)) % 4
    if pad:
        new_json += b' ' * pad
    new_total = 12 + 8 + len(new_json) + len(bin_rest)
    with open(glb_path, 'wb') as f:
        f.write(struct.pack('<III', magic, version, new_total))
        f.write(struct.pack('<II', len(new_json), 0x4E4F534A))
        f.write(new_json)
        f.write(bin_rest)


def main():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    mat = bpy.data.materials.new(name='vertex-colour')
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get('Principled BSDF')
    if bsdf:
        bsdf.inputs['Roughness'].default_value = 0.9
        bsdf.inputs['Metallic'].default_value = 0.0
        vc = mat.node_tree.nodes.new('ShaderNodeVertexColor')
        vc.layer_name = 'Color'
        mat.node_tree.links.new(vc.outputs['Color'], bsdf.inputs['Base Color'])

    plants = [
        make_pine('pine-a', 11, height=5.6, tiers=3),
        make_pine('pine-b', 12, height=6.6, tiers=4, spread=1.3),
        make_pine('pine-c', 13, height=4.5, tiers=3, spread=1.6),
        make_broadleaf('broadleaf-a', 21),
        make_broadleaf('broadleaf-b', 22, height=5.5, crown=1.7),
        make_broadleaf('broadleaf-c', 23, height=4.2, crown=1.35),
        make_palm('palm-a', 31),
        make_palm('palm-b', 32, height=6.1),
        make_snag('snag-a', 41),
        make_snag('snag-b', 42),
        make_bush('bush-a', 51, False),
        make_bush('bush-b', 52, False),
        make_bush('berry-a', 51, True),
        make_bush('berry-b', 52, True),
    ]

    flora_meta = {}
    for p in plants:
        _, meta = p.to_object(mat)
        flora_meta[p.name] = meta

    os.makedirs(os.path.dirname(OUT_PATH), exist_ok=True)
    bpy.ops.export_scene.gltf(
        filepath=OUT_PATH,
        export_format='GLB',
        export_yup=True,
        export_vertex_color='ACTIVE',
        export_materials='EXPORT',
        export_normals=True,
    )
    patch_glb_extras(OUT_PATH, {'poecosystem': {'flora': flora_meta, 'trunkRadius': TRUNK_RADIUS, 'source': 'blender-5.2'}})
    size_kb = os.path.getsize(OUT_PATH) / 1024.0
    print(f'[blender_flora] wrote flora.glb ({len(plants)} plants, {size_kb:.1f} KB)')


if __name__ == '__main__':
    main()
