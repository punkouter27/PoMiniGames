"""
Headless Blender 5.3 generator for sculpted, weathered first-person PoZombie weapon GLBs:
  - weapon-pistol.glb  (muzzle tip ~(0, 0.044, -0.34))
  - weapon-knife.glb   (combat survival knife held ready in right hand)

Run:
  "C:\\Program Files\\Blender Foundation\\Blender 5.3\\blender.exe" -b -P scripts/pozombie/blender-weapons.py
"""

import math
import os
import bpy
import bmesh
from mathutils import Vector, Matrix

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
OUT_DIR = os.path.normpath(
    os.path.join(SCRIPT_DIR, '..', '..', 'src', 'PoMiniGames.Client', 'wwwroot', 'models', 'pozombie')
)


def g2b(p):
    """glTF viewmodel (x right, y up, z back; barrel -Z) -> Blender (x right, y forward, z up)."""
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


def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def make_pbr(name, color_hex, roughness=0.4, metallic=0.7, emit_hex=None, emit_strength=0.0):
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get('Principled BSDF')
    if bsdf:
        bsdf.inputs['Base Color'].default_value = hex_to_linear_rgba(color_hex)
        bsdf.inputs['Roughness'].default_value = roughness
        bsdf.inputs['Metallic'].default_value = metallic
        if emit_hex is not None and emit_strength > 0.0:
            bsdf.inputs['Emission Color'].default_value = hex_to_linear_rgba(emit_hex)
            bsdf.inputs['Emission Strength'].default_value = emit_strength
    return mat


def add_box(parent, name, center_g, size_g, mat, rot_x_deg=0.0, rot_y_deg=0.0, rot_z_deg=0.0, bevel=0.003):
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    bmesh.ops.scale(bm, vec=Vector((size_g[0], size_g[2], size_g[1])), verts=bm.verts)
    if bevel > 0.0:
        bmesh.ops.bevel(bm, geom=list(bm.edges), offset=bevel, segments=1, affect='EDGES', clamp_overlap=True)
    if abs(rot_x_deg) > 1e-3:
        bmesh.ops.rotate(bm, cent=Vector((0, 0, 0)), matrix=Matrix.Rotation(math.radians(rot_x_deg), 3, 'X'), verts=bm.verts)
    if abs(rot_y_deg) > 1e-3:
        bmesh.ops.rotate(bm, cent=Vector((0, 0, 0)), matrix=Matrix.Rotation(math.radians(rot_y_deg), 3, 'Z'), verts=bm.verts)
    if abs(rot_z_deg) > 1e-3:
        bmesh.ops.rotate(bm, cent=Vector((0, 0, 0)), matrix=Matrix.Rotation(math.radians(-rot_z_deg), 3, 'Y'), verts=bm.verts)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    for p in mesh.polygons:
        p.use_smooth = False
    mesh.materials.append(mat)
    obj = bpy.data.objects.new(name, mesh)
    obj.parent = parent
    obj.location = g2b(center_g)
    bpy.context.collection.objects.link(obj)
    return obj


def add_cyl_z(parent, name, center_g, radius, length, mat, segs=12):
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=segs, radius1=radius, radius2=radius, depth=length)
    bmesh.ops.rotate(bm, cent=Vector((0, 0, 0)), matrix=Matrix.Rotation(math.radians(-90.0), 3, 'X'), verts=bm.verts)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    for p in mesh.polygons:
        p.use_smooth = True
    mesh.materials.append(mat)
    obj = bpy.data.objects.new(name, mesh)
    obj.parent = parent
    obj.location = g2b(center_g)
    bpy.context.collection.objects.link(obj)
    return obj


def export_glb(filename):
    os.makedirs(OUT_DIR, exist_ok=True)
    out_path = os.path.join(OUT_DIR, filename)
    bpy.ops.export_scene.gltf(
        filepath=out_path,
        export_format='GLB',
        export_yup=True,
        export_apply=False,
        export_texcoords=False,
        export_normals=True,
        export_materials='EXPORT',
    )
    print(f"[blender-weapons] Exported {out_path} ({os.path.getsize(out_path) / 1024.0:.1f} KB)")


def build_pistol():
    clear_scene()
    root = bpy.data.objects.new('weapon_pistol', None)
    bpy.context.collection.objects.link(root)

    slide_steel = make_pbr('pistol_slide', 0x454b54, roughness=0.34, metallic=0.80)
    dark_steel = make_pbr('pistol_dark_steel', 0x262a30, roughness=0.40, metallic=0.75)
    polymer = make_pbr('pistol_polymer', 0x222428, roughness=0.80, metallic=0.04)
    tritium = make_pbr('pistol_tritium', 0x67e8f9, roughness=0.18, metallic=0.0, emit_hex=0x5ce1e6, emit_strength=2.2)

    # Parkerized steel slide ending at z = -0.32
    add_box(root, 'slide', (0, 0.044, -0.145), (0.042, 0.046, 0.34), slide_steel, bevel=0.006)
    # Slide rear serrations
    for i in range(5):
        z = -0.025 + i * 0.015
        add_box(root, f'serr_l_{i}', (-0.0215, 0.044, z), (0.004, 0.036, 0.006), dark_steel, bevel=0.001)
        add_box(root, f'serr_r_{i}', (0.0215, 0.044, z), (0.004, 0.036, 0.006), dark_steel, bevel=0.001)
    # Ejection port & top barrel hood
    add_box(root, 'ejection', (0.019, 0.052, -0.145), (0.008, 0.020, 0.088), dark_steel, bevel=0.002)
    # Barrel protruding subtly to z = -0.34
    add_cyl_z(root, 'barrel', (0, 0.044, -0.32), 0.012, 0.052, dark_steel, segs=12)
    # Tritium iron sights (rear notch + glowing front dot)
    add_box(root, 'sight_rl', (-0.012, 0.072, 0.008), (0.009, 0.014, 0.018), dark_steel, bevel=0.002)
    add_box(root, 'sight_rr', (0.012, 0.072, 0.008), (0.009, 0.014, 0.018), dark_steel, bevel=0.002)
    add_box(root, 'dot_rl', (-0.012, 0.074, 0.0175), (0.004, 0.004, 0.002), tritium, bevel=0.0005)
    add_box(root, 'dot_rr', (0.012, 0.074, 0.0175), (0.004, 0.004, 0.002), tritium, bevel=0.0005)
    add_box(root, 'sight_f', (0, 0.072, -0.298), (0.007, 0.014, 0.016), dark_steel, bevel=0.001)
    add_box(root, 'dot_f', (0, 0.075, -0.290), (0.0045, 0.0045, 0.002), tritium, bevel=0.0005)

    # Polymer lower frame & accessory rail
    add_box(root, 'frame', (0, 0.010, -0.140), (0.038, 0.028, 0.31), polymer, bevel=0.004)
    # Trigger guard & trigger
    add_box(root, 'guard_bot', (0, -0.038, -0.10), (0.018, 0.008, 0.085), polymer, bevel=0.002)
    add_box(root, 'guard_fwd', (0, -0.020, -0.142), (0.018, 0.038, 0.010), polymer, bevel=0.002)
    add_box(root, 'trigger', (0, -0.016, -0.092), (0.008, 0.028, 0.010), dark_steel, rot_x_deg=-18, bevel=0.001)
    # Textured angled grip + magazine floorplate
    add_box(root, 'grip', (0, -0.068, -0.005), (0.036, 0.148, 0.066), polymer, rot_x_deg=17, bevel=0.006)
    add_box(root, 'mag_plate', (0, -0.142, 0.018), (0.034, 0.014, 0.068), dark_steel, rot_x_deg=17, bevel=0.002)
    export_glb('weapon-pistol.glb')


def build_knife():
    clear_scene()
    root = bpy.data.objects.new('weapon_knife', None)
    bpy.context.collection.objects.link(root)

    blade_steel = make_pbr('knife_blade', 0x9aa4af, roughness=0.28, metallic=0.88)
    edge_steel = make_pbr('knife_edge', 0xd5dce3, roughness=0.16, metallic=0.95)
    guard_steel = make_pbr('knife_guard', 0x353940, roughness=0.42, metallic=0.76)
    handle_wrap = make_pbr('knife_handle', 0x4b3322, roughness=0.84, metallic=0.02)

    # Create clipped-point bowie/combat blade using explicit verts in glTF coords (pointing -Z, canted slightly inward)
    bm = bmesh.new()
    # Spine along +Y, cutting edge along -Y, tip toward -Z
    pts = [
        # (x, y, z) spine back, middle, clip point, tip, belly, edge back
        g2b((0.0, 0.032, -0.04)),
        g2b((0.0, 0.032, -0.22)),
        g2b((0.0, 0.018, -0.32)),
        g2b((0.0, 0.004, -0.39)),
        g2b((0.0, -0.018, -0.28)),
        g2b((0.0, -0.028, -0.04)),
    ]
    spine_half = [0.005, 0.0045, 0.003, 0.0008, 0.001, 0.0012]
    left_v = [bm.verts.new(p + Vector((-spine_half[i], 0, 0))) for i, p in enumerate(pts)]
    right_v = [bm.verts.new(p + Vector((spine_half[i], 0, 0))) for i, p in enumerate(pts)]
    bm.faces.new(left_v)
    bm.faces.new(list(reversed(right_v)))
    n = len(pts)
    for i in range(n):
        j = (i + 1) % n
        bm.faces.new((left_v[i], right_v[i], right_v[j], left_v[j]))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bmesh.ops.rotate(bm, cent=Vector((0, 0, 0)), matrix=Matrix.Rotation(math.radians(16.0), 3, 'Z'), verts=bm.verts)
    bmesh.ops.rotate(bm, cent=Vector((0, 0, 0)), matrix=Matrix.Rotation(math.radians(-18.0), 3, 'Y'), verts=bm.verts)
    mesh = bpy.data.meshes.new('blade')
    bm.to_mesh(mesh)
    bm.free()
    for p in mesh.polygons:
        p.use_smooth = False
    mesh.materials.append(blade_steel)
    blade_obj = bpy.data.objects.new('blade', mesh)
    blade_obj.parent = root
    bpy.context.collection.objects.link(blade_obj)

    # Polished edge highlight strip & dark fuller groove
    add_box(root, 'fuller', (-0.010, 0.014, -0.17), (0.012, 0.008, 0.16), guard_steel, rot_y_deg=16, rot_z_deg=18, bevel=0.001)
    add_box(root, 'edge_shine', (0.002, -0.022, -0.18), (0.004, 0.007, 0.24), edge_steel, rot_y_deg=16, rot_z_deg=18, bevel=0.001)

    # Steel crossguard
    add_box(root, 'guard', (0.0, 0.002, -0.035), (0.028, 0.088, 0.018), guard_steel, rot_y_deg=16, rot_z_deg=18, bevel=0.003)

    # Stacked leather/rubber survival grip + ribbed rings + steel pommel
    add_box(root, 'handle', (0.0, 0.0, 0.045), (0.028, 0.040, 0.155), handle_wrap, rot_y_deg=16, rot_z_deg=18, bevel=0.007)
    for i in range(4):
        z = -0.005 + i * 0.034
        add_box(root, f'ring_{i}', (0.0, 0.0, z), (0.031, 0.043, 0.009), guard_steel, rot_y_deg=16, rot_z_deg=18, bevel=0.002)
    add_box(root, 'pommel', (0.0, 0.0, 0.130), (0.032, 0.044, 0.022), guard_steel, rot_y_deg=16, rot_z_deg=18, bevel=0.004)
    export_glb('weapon-knife.glb')


def main():
    build_pistol()
    build_knife()


if __name__ == '__main__':
    main()
