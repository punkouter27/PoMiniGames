"""
Headless Blender 5.2 asset pipeline for PoMarbleRace (#18).

Builds 5 modular, UV-unwrapped, smooth-shaded PBR kit assets with emissive trim slots,
saves the editable master scene to assets/blender/pomarblerace/marblerace_kit.blend,
and exports individual optimized .glb files to:
    src/PoMiniGames.Client/wwwroot/models/pomarblerace/

Run:
    blender --background --python scripts/blender/build-marblerace-assets.py
"""
import math
import os
import bpy
import bmesh
from mathutils import Matrix, Vector

REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
BLEND_DIR = os.path.join(REPO_ROOT, "assets", "blender", "pomarblerace")
GLB_DIR = os.path.join(REPO_ROOT, "src", "PoMiniGames.Client", "wwwroot", "models", "pomarblerace")
os.makedirs(BLEND_DIR, exist_ok=True)
os.makedirs(GLB_DIR, exist_ok=True)


def reset_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def make_pbr_mat(name, base_color, metallic=0.4, roughness=0.45, emission=None, emission_strength=0.0):
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    if bsdf:
        bsdf.inputs["Base Color"].default_value = (*base_color, 1.0)
        bsdf.inputs["Metallic"].default_value = metallic
        bsdf.inputs["Roughness"].default_value = roughness
        if emission is not None and "Emission Color" in bsdf.inputs:
            bsdf.inputs["Emission Color"].default_value = (*emission, 1.0)
            bsdf.inputs["Emission Strength"].default_value = emission_strength
    return mat


def box_project_uv(obj):
    """Simple deterministic cubic UV projection for clean PBR/lightmap texels without GUI."""
    mesh = obj.data
    if not mesh.uv_layers:
        mesh.uv_layers.new(name="UVMap")
    uv_layer = mesh.uv_layers.active.data
    for poly in mesh.polygons:
        n = poly.normal
        ax, ay, az = abs(n.x), abs(n.y), abs(n.z)
        for loop_idx in poly.loop_indices:
            v = mesh.vertices[mesh.loops[loop_idx].vertex_index].co
            if az >= ax and az >= ay:
                uv_layer[loop_idx].uv = (v.x * 0.25 + 0.5, v.y * 0.25 + 0.5)
            elif ax >= ay:
                uv_layer[loop_idx].uv = (v.y * 0.25 + 0.5, v.z * 0.25 + 0.5)
            else:
                uv_layer[loop_idx].uv = (v.x * 0.25 + 0.5, v.z * 0.25 + 0.5)


def set_smooth(obj):
    mesh = obj.data
    if len(mesh.polygons) > 0:
        mesh.polygons.foreach_set("use_smooth", [True] * len(mesh.polygons))
    mesh.update()


def add_box(bm, size, center=(0, 0, 0), rot_euler=(0, 0, 0)):
    sx, sy, sz = size
    mat = (
        Matrix.Translation(Vector(center))
        @ Matrix.Rotation(rot_euler[0], 4, "X")
        @ Matrix.Rotation(rot_euler[1], 4, "Y")
        @ Matrix.Rotation(rot_euler[2], 4, "Z")
        @ Matrix.Diagonal((sx, sy, sz, 1.0))
    )
    res = bmesh.ops.create_cube(bm, size=1.0, matrix=mat)
    return res["verts"]


def add_cylinder(bm, radius_bottom, radius_top, depth, segments=16, center=(0, 0, 0), rot_euler=(0, 0, 0)):
    mat = (
        Matrix.Translation(Vector(center))
        @ Matrix.Rotation(rot_euler[0], 4, "X")
        @ Matrix.Rotation(rot_euler[1], 4, "Y")
        @ Matrix.Rotation(rot_euler[2], 4, "Z")
    )
    res = bmesh.ops.create_cone(
        bm,
        cap_ends=True,
        cap_tris=False,
        segments=segments,
        radius1=radius_bottom,
        radius2=radius_top,
        depth=depth,
        matrix=mat,
    )
    return res["verts"]


def make_mesh_obj(name, bm, mat, col, smooth=True):
    mesh = bpy.data.meshes.new(name)
    bm.normal_update()
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    obj.data.materials.append(mat)
    col.objects.link(obj)
    box_project_uv(obj)
    if smooth:
        set_smooth(obj)
    return obj


def ensure_collection(name):
    col = bpy.data.collections.new(name)
    bpy.context.scene.collection.children.link(col)
    return col


def build_start_gantry(col, mats):
    """Normalized overhead racing gantry spanning [-1, 1] X, height 1.0."""
    objs = []
    bm = bmesh.new()
    # Twin tapered truss towers
    for side in (-1, 1):
        x = side * 1.0
        add_box(bm, (0.08, 0.09, 1.06), (x, 0.0, 0.53))
        add_box(bm, (0.14, 0.14, 0.08), (x, 0.0, 0.04))
        add_box(bm, (0.04, 0.04, 0.38), (x - side * 0.08, 0.0, 0.85), (0.0, side * 0.55, 0.0))
        # Pennant mast on top of each tower
        add_cylinder(bm, 0.015, 0.008, 0.24, 8, (x, 0.0, 1.18))
    # Overhead truss beam
    add_box(bm, (2.12, 0.11, 0.11), (0.0, 0.0, 1.0))
    add_box(bm, (2.10, 0.06, 0.05), (0.0, -0.06, 1.08))
    for i in range(-4, 5):
        add_box(bm, (0.025, 0.05, 0.12), (i * 0.22, -0.03, 1.03), (0.0, 0.45 if i % 2 == 0 else -0.45, 0.0))
    # Central lamp shroud
    add_box(bm, (0.58, 0.10, 0.20), (0.0, -0.04, 0.89))
    objs.append(make_mesh_obj("Gantry_Frame", bm, mats["dark_steel"], col, smooth=False))

    bm_trim = bmesh.new()
    add_box(bm_trim, (1.96, 0.025, 0.02), (0.0, -0.06, 0.94))
    for side in (-1, 1):
        add_box(bm_trim, (0.02, 0.02, 0.84), (side * 0.955, -0.05, 0.5))
    objs.append(make_mesh_obj("Gantry_Trim", bm_trim, mats["cyan_glow"], col, smooth=False))
    return objs


def build_checkpoint_arch(col, mats):
    """Swept aero half-arch spanning radius 1.0 in XY (exported upright Z-up)."""
    objs = []
    segs = 22
    bm = bmesh.new()
    bm_glow = bmesh.new()
    rings = []
    for i in range(segs + 1):
        a = math.pi * (i / segs)
        cx, cz = math.cos(a), math.sin(a)
        nx, nz = cx, cz
        tx, tz = -cz, cx
        # Tapered aero rib profile
        w = 0.055 + 0.022 * (1.0 - math.sin(a))
        d = 0.065
        verts = []
        for su, sv in ((-1, -1), (1, -1), (1, 1), (-1, 1)):
            vx = cx + nx * (su * w)
            vy = sv * d
            vz = cz + nz * (su * w)
            verts.append(bm.verts.new((vx, vy, vz)))
        rings.append(verts)
        if 1 <= i <= segs - 1:
            add_box(bm_glow, (0.02, 0.025, 0.08), (cx * 0.935, -0.068, cz * 0.935), (0.0, -a + math.pi * 0.5, 0.0))
    for i in range(segs):
        r0, r1 = rings[i], rings[i + 1]
        for k in range(4):
            kn = (k + 1) % 4
            bm.faces.new((r0[k], r0[kn], r1[kn], r1[k]))
    # Base plinths
    for side in (-1, 1):
        add_box(bm, (0.17, 0.22, 0.12), (side * 1.0, 0.0, 0.06))
    objs.append(make_mesh_obj("Arch_Body", bm, mats["titanium"], col, smooth=True))
    objs.append(make_mesh_obj("Arch_Glow", bm_glow, mats["violet_glow"], col, smooth=False))
    return objs


def build_trophy_podium(col, mats):
    """Three-tier marble-race winner podium with a golden crystal trophy chalice."""
    objs = []
    bm = bmesh.new()
    add_box(bm, (2.4, 1.9, 1.6), (0.0, 0.0, 0.8))     # 1st
    add_box(bm, (2.2, 1.8, 1.1), (-2.3, 0.0, 0.55))   # 2nd
    add_box(bm, (2.2, 1.8, 0.75), (2.3, 0.0, 0.375))  # 3rd
    objs.append(make_mesh_obj("Podium_Steps", bm, mats["titanium"], col, smooth=False))

    bm_gold = bmesh.new()
    add_cylinder(bm_gold, 0.45, 0.38, 0.18, 20, (0, 0, 1.69))
    add_cylinder(bm_gold, 0.16, 0.12, 0.55, 16, (0, 0, 2.02))
    add_cylinder(bm_gold, 0.28, 0.62, 0.82, 24, (0, 0, 2.66))
    add_cylinder(bm_gold, 0.64, 0.64, 0.08, 24, (0, 0, 3.06))
    objs.append(make_mesh_obj("Podium_Trophy", bm_gold, mats["gold"], col, smooth=True))

    bm_trim = bmesh.new()
    add_box(bm_trim, (2.44, 1.94, 0.06), (0.0, 0.0, 1.59))
    add_box(bm_trim, (2.24, 1.84, 0.06), (-2.3, 0.0, 1.09))
    add_box(bm_trim, (2.24, 1.84, 0.06), (2.3, 0.0, 0.74))
    objs.append(make_mesh_obj("Podium_Trim", bm_trim, mats["amber_glow"], col, smooth=False))
    return objs


def export_collection_glb(col, filename):
    bpy.ops.object.select_all(action="DESELECT")
    for obj in col.objects:
        obj.select_set(True)
    out_path = os.path.join(GLB_DIR, filename)
    bpy.ops.export_scene.gltf(
        filepath=out_path,
        export_format="GLB",
        use_selection=True,
        export_apply=True,
        export_yup=True,
        export_materials="EXPORT",
    )
    size = os.path.getsize(out_path)
    print(f"[blender-kit] exported {filename} ({size} bytes)")


def main():
    reset_scene()
    mats = {
        "dark_steel": make_pbr_mat("DarkSteel", (0.14, 0.16, 0.21), metallic=0.82, roughness=0.38),
        "titanium": make_pbr_mat("Titanium", (0.28, 0.31, 0.38), metallic=0.72, roughness=0.34),
        "forged_iron": make_pbr_mat("ForgedIron", (0.19, 0.18, 0.20), metallic=0.88, roughness=0.42),
        "copper": make_pbr_mat("Copper", (0.78, 0.42, 0.22), metallic=0.92, roughness=0.28),
        "gold": make_pbr_mat("Gold", (0.98, 0.78, 0.24), metallic=0.95, roughness=0.18),
        "cyan_glow": make_pbr_mat("CyanGlow", (0.13, 0.83, 0.93), metallic=0.1, roughness=0.2, emission=(0.13, 0.83, 0.93), emission_strength=3.0),
        "violet_glow": make_pbr_mat("VioletGlow", (0.68, 0.38, 0.98), metallic=0.1, roughness=0.2, emission=(0.68, 0.38, 0.98), emission_strength=3.2),
        "amber_glow": make_pbr_mat("AmberGlow", (0.99, 0.62, 0.12), metallic=0.1, roughness=0.2, emission=(0.99, 0.62, 0.12), emission_strength=2.6),
    }

    kits = [
        ("StartGantryKit", "start_gantry.glb", build_start_gantry, (0, 0, 0)),
        ("CheckpointArchKit", "checkpoint_arch.glb", build_checkpoint_arch, (8, 0, 0)),
        ("TrophyPodiumKit", "trophy_podium.glb", build_trophy_podium, (16, 0, 0)),
    ]

    for col_name, glb_name, builder, preview_offset in kits:
        col = ensure_collection(col_name)
        objs = builder(col, mats)
        # Export centered at world origin first
        export_collection_glb(col, glb_name)
        # Offset in saved .blend scene so artists opening it see all 5 kit pieces lined up cleanly
        for obj in objs:
            obj.location.x += preview_offset[0]
            obj.location.y += preview_offset[1]
            obj.location.z += preview_offset[2]

    blend_path = os.path.join(BLEND_DIR, "marblerace_kit.blend")
    bpy.ops.wm.save_as_mainfile(filepath=blend_path)
    print(f"[blender-kit] saved editable master scene: {blend_path}")


if __name__ == "__main__":
    main()
