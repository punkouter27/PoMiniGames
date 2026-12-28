"""
Headless Blender 5.3 generator for PBR-textured, weathered first-person PoZombie weapon GLBs:
  - weapon-pistol.glb  (muzzle tip ~(0, 0.044, -0.34))
  - weapon-knife.glb   (combat survival knife aligned as one solid canted assembly)

Run:
  "C:\\Program Files\\Blender Foundation\\Blender 5.3\\blender.exe" -b -P scripts/pozombie/blender-weapons.py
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


def _periodic_noise(size, freq, rng):
    grid = rng.random((freq, freq), dtype=np.float32)
    coords = np.linspace(0.0, freq, size, endpoint=False, dtype=np.float32)
    i0 = np.floor(coords).astype(np.int32) % freq
    i1 = (i0 + 1) % freq
    f = coords - np.floor(coords)
    s = f * f * (3.0 - 2.0 * f)
    sy, sx = s[:, None], s[None, :]
    return ((grid[i0[:, None], i0[None, :]] * (1.0 - sx) + grid[i0[:, None], i1[None, :]] * sx) * (1.0 - sy)
            + (grid[i1[:, None], i0[None, :]] * (1.0 - sx) + grid[i1[:, None], i1[None, :]] * sx) * sy)


def fbm(size, base_freq=8, octaves=4, seed=1):
    rng = np.random.default_rng(seed)
    out = np.zeros((size, size), dtype=np.float32)
    amp, norm, freq = 0.5, 0.0, base_freq
    for _ in range(octaves):
        if freq > size // 2:
            break
        out += amp * _periodic_noise(size, freq, rng)
        norm += amp
        amp *= 0.5
        freq *= 2
    return out / max(norm, 1e-5)


def height_to_normal(h, strength=1.5):
    dx = (np.roll(h, -1, axis=1) - np.roll(h, 1, axis=1)) * strength
    dy = (np.roll(h, -1, axis=0) - np.roll(h, 1, axis=0)) * strength
    dz = np.ones_like(h)
    inv = 1.0 / np.sqrt(dx * dx + dy * dy + dz * dz)
    out = np.empty((h.shape[0], h.shape[1], 4), dtype=np.float32)
    out[..., 0] = -dx * inv * 0.5 + 0.5
    out[..., 1] = -dy * inv * 0.5 + 0.5
    out[..., 2] = dz * inv * 0.5 + 0.5
    out[..., 3] = 1.0
    return out


def make_img(name, arr, non_color=False):
    h, w, _ = arr.shape
    img = bpy.data.images.new(name, width=w, height=h, alpha=False)
    img.colorspace_settings.name = 'Non-Color' if non_color else 'sRGB'
    img.pixels.foreach_set(np.clip(arr, 0.0, 1.0).ravel().astype(np.float32))
    img.pack()
    return img


def make_rgba(rgb):
    out = np.empty((rgb.shape[0], rgb.shape[1], 4), dtype=np.float32)
    out[..., :3] = rgb
    out[..., 3] = 1.0
    return out


def make_gray(arr):
    return make_rgba(np.stack([arr, arr, arr], axis=-1))


def make_tex_pbr(name, alb_img, nrm_img, rgh_img, metallic=0.8, nrm_strength=0.45):
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    nt = mat.node_tree
    bsdf = nt.nodes.get('Principled BSDF')
    if bsdf:
        bsdf.inputs['Metallic'].default_value = metallic
        ta = nt.nodes.new('ShaderNodeTexImage')
        ta.image = alb_img
        nt.links.new(ta.outputs['Color'], bsdf.inputs['Base Color'])
        tn = nt.nodes.new('ShaderNodeTexImage')
        tn.image = nrm_img
        nm = nt.nodes.new('ShaderNodeNormalMap')
        nm.inputs['Strength'].default_value = nrm_strength
        nt.links.new(tn.outputs['Color'], nm.inputs['Color'])
        nt.links.new(nm.outputs['Normal'], bsdf.inputs['Normal'])
        tr = nt.nodes.new('ShaderNodeTexImage')
        tr.image = rgh_img
        nt.links.new(tr.outputs['Color'], bsdf.inputs['Roughness'])
    return mat


def make_emit_pbr(name, color_hex, roughness=0.18, emit_hex=0x5ce1e6, emit_strength=2.2):
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get('Principled BSDF')
    if bsdf:
        bsdf.inputs['Base Color'].default_value = hex_to_linear_rgba(color_hex)
        bsdf.inputs['Roughness'].default_value = roughness
        bsdf.inputs['Metallic'].default_value = 0.0
        bsdf.inputs['Emission Color'].default_value = hex_to_linear_rgba(emit_hex)
        bsdf.inputs['Emission Strength'].default_value = emit_strength
    return mat


def make_metal_textures(name, base_rgb, rgh_lo, rgh_hi, size=256, seed=10, blood_wear=False):
    # Silky bead-blasted / parkerized gunmetal (ZERO harsh corduroy bars!)
    fine = fbm(size, base_freq=32, octaves=3, seed=seed)
    scuff = fbm(size, base_freq=6, octaves=4, seed=seed + 2)
    rng = np.random.default_rng(seed + 5)
    micro_brush = np.repeat((rng.random((size, 1), dtype=np.float32) - 0.5) * 0.09, size, axis=1)
    height = 0.55 * fine + 0.35 * scuff + 0.10 * (micro_brush + 0.5)
    var = 0.88 + 0.20 * scuff + 0.08 * fine + micro_brush * 0.35
    rgb = np.stack([base_rgb[0] * var, base_rgb[1] * var, base_rgb[2] * var], axis=-1)
    rgh = rgh_lo + (rgh_hi - rgh_lo) * (1.0 - 0.55 * scuff - 0.2 * fine)
    if blood_wear:
        stain = np.clip((fbm(size, base_freq=5, octaves=4, seed=seed + 9) - 0.60) * 3.0, 0.0, 1.0)
        rgb[..., 0] = rgb[..., 0] * (1.0 - 0.60 * stain) + 0.26 * 0.60 * stain
        rgb[..., 1] *= (1.0 - 0.80 * stain)
        rgb[..., 2] *= (1.0 - 0.80 * stain)
        rgh = np.clip(rgh + 0.20 * stain, 0.12, 0.88)
    return (
        make_img(f'{name}_alb', make_rgba(rgb), non_color=False),
        make_img(f'{name}_nrm', height_to_normal(height, 1.35), non_color=True),
        make_img(f'{name}_rgh', make_gray(np.clip(rgh, rgh_lo, 0.90)), non_color=True),
    )


def make_stipple_polymer_textures(name, base_rgb, size=256, seed=30):
    # Fine pebble tactical grip stippling (NO horizontal corduroy stripes!)
    pebble = fbm(size, base_freq=48, octaves=3, seed=seed)
    grime = fbm(size, base_freq=6, octaves=4, seed=seed + 2)
    height = 0.68 * pebble + 0.32 * grime
    var = 0.84 + 0.20 * grime + 0.10 * pebble
    rgb = np.stack([base_rgb[0] * var, base_rgb[1] * var, base_rgb[2] * var], axis=-1)
    rgh = 0.72 + 0.16 * (1.0 - grime)
    return (
        make_img(f'{name}_alb', make_rgba(rgb), non_color=False),
        make_img(f'{name}_nrm', height_to_normal(height, 1.55), non_color=True),
        make_img(f'{name}_rgh', make_gray(np.clip(rgh, 0.68, 0.92)), non_color=True),
    )


def make_leather_handle_textures(name, base_rgb, size=256, seed=50):
    pebble = fbm(size, base_freq=28, octaves=3, seed=seed)
    patina = fbm(size, base_freq=6, octaves=4, seed=seed + 3)
    height = 0.58 * pebble + 0.42 * patina
    var = 0.74 + 0.34 * patina - 0.08 * (1.0 - pebble)
    rgb = np.stack([base_rgb[0] * var, base_rgb[1] * var, base_rgb[2] * var], axis=-1)
    rgh = 0.56 + 0.26 * (1.0 - patina)
    return (
        make_img(f'{name}_alb', make_rgba(rgb), non_color=False),
        make_img(f'{name}_nrm', height_to_normal(height, 2.0), non_color=True),
        make_img(f'{name}_rgh', make_gray(np.clip(rgh, 0.50, 0.86)), non_color=True),
    )


def apply_box_uvs(mesh, uv_scale=6.5):
    uv_l = mesh.uv_layers.new(name='UVMap')
    for poly in mesh.polygons:
        n = poly.normal
        ax, ay, az = abs(n.x), abs(n.y), abs(n.z)
        for li in poly.loop_indices:
            co = mesh.vertices[mesh.loops[li].vertex_index].co
            if az > ax and az > ay:
                uv_l.data[li].uv = (co.x * uv_scale, co.y * uv_scale)
            elif ax > ay:
                uv_l.data[li].uv = (co.y * uv_scale, co.z * uv_scale)
            else:
                uv_l.data[li].uv = (co.x * uv_scale, co.z * uv_scale)


def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def add_box(parent, name, center_g, size_g, mat, rot_x_deg=0.0, bevel=0.003, uv_scale=6.0):
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    bmesh.ops.scale(bm, vec=Vector((size_g[0], size_g[2], size_g[1])), verts=bm.verts)
    if bevel > 0.0:
        bmesh.ops.bevel(bm, geom=list(bm.edges), offset=bevel, segments=1, affect='EDGES', clamp_overlap=True)
    if abs(rot_x_deg) > 1e-3:
        bmesh.ops.rotate(bm, cent=Vector((0, 0, 0)), matrix=Matrix.Rotation(math.radians(rot_x_deg), 3, 'X'), verts=bm.verts)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    apply_box_uvs(mesh, uv_scale)
    for p in mesh.polygons:
        p.use_smooth = False
    mesh.materials.append(mat)
    obj = bpy.data.objects.new(name, mesh)
    obj.parent = parent
    obj.location = g2b(center_g)
    bpy.context.collection.objects.link(obj)
    return obj


def add_cyl_z(parent, name, center_g, radius, length, mat, segs=16, uv_scale=7.0):
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=segs, radius1=radius, radius2=radius, depth=length)
    bmesh.ops.rotate(bm, cent=Vector((0, 0, 0)), matrix=Matrix.Rotation(math.radians(-90.0), 3, 'X'), verts=bm.verts)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    apply_box_uvs(mesh, uv_scale)
    for p in mesh.polygons:
        p.use_smooth = True
    mesh.materials.append(mat)
    obj = bpy.data.objects.new(name, mesh)
    obj.parent = parent
    obj.location = g2b(center_g)
    bpy.context.collection.objects.link(obj)
    return obj


def export_glb(filename):
    os.makedirs(BLEND_DIR, exist_ok=True)
    stem = os.path.splitext(filename)[0]
    blend_path = os.path.join(BLEND_DIR, f'{stem}.blend')
    bpy.ops.file.pack_all()
    bpy.ops.wm.save_as_mainfile(filepath=blend_path, compress=True)
    print(f"[blender-weapons] Saved master {blend_path} ({os.path.getsize(blend_path) / 1024.0:.1f} KB)")

    os.makedirs(OUT_DIR, exist_ok=True)
    out_path = os.path.join(OUT_DIR, filename)
    bpy.ops.export_scene.gltf(
        filepath=out_path,
        export_format='GLB',
        export_yup=True,
        export_apply=False,
        export_texcoords=True,
        export_normals=True,
        export_materials='EXPORT',
        export_image_format='WEBP',
        export_image_quality=85,
    )
    print(f"[blender-weapons] Exported {out_path} ({os.path.getsize(out_path) / 1024.0:.1f} KB)")


def build_pistol():
    clear_scene()
    root = bpy.data.objects.new('weapon_pistol', None)
    bpy.context.collection.objects.link(root)

    s_alb, s_nrm, s_rgh = make_metal_textures('pistol_slide', (0.31, 0.34, 0.38), 0.28, 0.44, seed=11)
    d_alb, d_nrm, d_rgh = make_metal_textures('pistol_dark', (0.16, 0.17, 0.20), 0.34, 0.50, seed=19)
    p_alb, p_nrm, p_rgh = make_stipple_polymer_textures('pistol_poly', (0.16, 0.17, 0.19), seed=27)

    slide_steel = make_tex_pbr('pistol_slide_mat', s_alb, s_nrm, s_rgh, metallic=0.84, nrm_strength=0.45)
    dark_steel = make_tex_pbr('pistol_dark_mat', d_alb, d_nrm, d_rgh, metallic=0.78, nrm_strength=0.42)
    polymer = make_tex_pbr('pistol_poly_mat', p_alb, p_nrm, p_rgh, metallic=0.04, nrm_strength=0.48)
    tritium = make_emit_pbr('pistol_tritium', 0x67e8f9, roughness=0.14, emit_hex=0x5ce1e6, emit_strength=2.2)

    # Chamfered parkerized steel slide spanning z in [-0.315, +0.025]
    add_box(root, 'slide', (0, 0.044, -0.145), (0.042, 0.046, 0.34), slide_steel, bevel=0.006, uv_scale=4.5)
    # Flush rear & front cocking serrations strictly inside slide span
    for i in range(5):
        z = -0.056 + i * 0.015
        add_box(root, f'rserr_l_{i}', (-0.0205, 0.044, z), (0.0035, 0.032, 0.005), dark_steel, rot_x_deg=0, bevel=0.0005)
        add_box(root, f'rserr_r_{i}', (0.0205, 0.044, z), (0.0035, 0.032, 0.005), dark_steel, rot_x_deg=0, bevel=0.0005)
    for i in range(3):
        z = -0.272 + i * 0.014
        add_box(root, f'fserr_l_{i}', (-0.0205, 0.044, z), (0.0035, 0.030, 0.005), dark_steel, rot_x_deg=0, bevel=0.0005)
        add_box(root, f'fserr_r_{i}', (0.0205, 0.044, z), (0.0035, 0.030, 0.005), dark_steel, rot_x_deg=0, bevel=0.0005)

    # Recessed ejection port + barrel + recoil guide rod
    add_box(root, 'ejection', (0.019, 0.052, -0.145), (0.008, 0.020, 0.088), dark_steel, bevel=0.002)
    add_cyl_z(root, 'barrel', (0, 0.044, -0.318), 0.0125, 0.054, dark_steel, segs=16)
    add_cyl_z(root, 'recoil_rod', (0, 0.018, -0.312), 0.0065, 0.030, slide_steel, segs=10)
    # 3-dot tritium iron sights
    add_box(root, 'sight_rl', (-0.012, 0.072, 0.004), (0.009, 0.014, 0.018), dark_steel, bevel=0.002)
    add_box(root, 'sight_rr', (0.012, 0.072, 0.004), (0.009, 0.014, 0.018), dark_steel, bevel=0.002)
    add_box(root, 'dot_rl', (-0.012, 0.074, 0.0135), (0.004, 0.004, 0.002), tritium, bevel=0.0005)
    add_box(root, 'dot_rr', (0.012, 0.074, 0.0135), (0.004, 0.004, 0.002), tritium, bevel=0.0005)
    add_box(root, 'sight_f', (0, 0.072, -0.296), (0.007, 0.014, 0.016), dark_steel, bevel=0.001)
    add_box(root, 'dot_f', (0, 0.075, -0.288), (0.0045, 0.0045, 0.002), tritium, bevel=0.0005)

    # Stippled polymer lower frame, dust-cover rail slots, beaver-tail tang, contoured grip + flush mag base
    add_box(root, 'frame', (0, 0.010, -0.140), (0.038, 0.028, 0.31), polymer, bevel=0.004, uv_scale=6.0)
    for i in range(2):
        add_box(root, f'rail_s_{i}', (0, -0.006, -0.23 - i * 0.032), (0.034, 0.005, 0.014), dark_steel, bevel=0.001)
    add_box(root, 'beavertail', (0, 0.016, 0.020), (0.032, 0.016, 0.040), polymer, rot_x_deg=-10, bevel=0.004)
    add_box(root, 'guard_bot', (0, -0.036, -0.088), (0.018, 0.008, 0.112), polymer, bevel=0.002)
    add_box(root, 'guard_fwd', (0, -0.014, -0.140), (0.018, 0.048, 0.010), polymer, bevel=0.002)
    add_box(root, 'trigger', (0, -0.014, -0.092), (0.008, 0.030, 0.010), dark_steel, rot_x_deg=18, bevel=0.001)
    # Ergonomic backward-raked grip (negative Blender X rot tilts bottom toward +Z rear!)
    add_box(root, 'grip', (0, -0.062, -0.002), (0.036, 0.142, 0.064), polymer, rot_x_deg=-16, bevel=0.006, uv_scale=7.5)
    add_box(root, 'mag_plate', (0, -0.130, 0.018), (0.038, 0.012, 0.066), dark_steel, rot_x_deg=-16, bevel=0.002)
    export_glb('weapon-pistol.glb')


def build_knife():
    clear_scene()
    root = bpy.data.objects.new('weapon_knife', None)
    bpy.context.collection.objects.link(root)

    # Single shared parent Empty applies the ready right-hand cant to ALL parts uniformly (ZERO floating drift!)
    asm = bpy.data.objects.new('knife_assembly', None)
    asm.parent = root
    asm.rotation_euler = (0.0, math.radians(-18.0), math.radians(16.0))
    bpy.context.collection.objects.link(asm)

    b_alb, b_nrm, b_rgh = make_metal_textures('knife_blade', (0.60, 0.64, 0.68), 0.22, 0.38, seed=41, blood_wear=True)
    e_alb, e_nrm, e_rgh = make_metal_textures('knife_edge', (0.86, 0.89, 0.92), 0.12, 0.22, seed=43)
    g_alb, g_nrm, g_rgh = make_metal_textures('knife_guard', (0.20, 0.22, 0.25), 0.36, 0.54, seed=49)
    h_alb, h_nrm, h_rgh = make_leather_handle_textures('knife_handle', (0.31, 0.20, 0.13), seed=55)

    blade_steel = make_tex_pbr('knife_blade_mat', b_alb, b_nrm, b_rgh, metallic=0.90, nrm_strength=0.45)
    edge_steel = make_tex_pbr('knife_edge_mat', e_alb, e_nrm, e_rgh, metallic=0.95, nrm_strength=0.25)
    guard_steel = make_tex_pbr('knife_guard_mat', g_alb, g_nrm, g_rgh, metallic=0.78, nrm_strength=0.40)
    handle_wrap = make_tex_pbr('knife_handle_mat', h_alb, h_nrm, h_rgh, metallic=0.03, nrm_strength=0.65)

    # All knife geometry authored straight along -Z in asm local space!
    bm = bmesh.new()
    pts = [
        g2b((0.0, 0.032, -0.04)),
        g2b((0.0, 0.032, -0.22)),
        g2b((0.0, 0.017, -0.32)),
        g2b((0.0, 0.004, -0.39)),
        g2b((0.0, -0.019, -0.28)),
        g2b((0.0, -0.029, -0.04)),
    ]
    spine_half = [0.0055, 0.0048, 0.0032, 0.0008, 0.0010, 0.0012]
    left_v = [bm.verts.new(p + Vector((-spine_half[i], 0, 0))) for i, p in enumerate(pts)]
    right_v = [bm.verts.new(p + Vector((spine_half[i], 0, 0))) for i, p in enumerate(pts)]
    bm.faces.new(left_v)
    bm.faces.new(list(reversed(right_v)))
    n = len(pts)
    for i in range(n):
        j = (i + 1) % n
        bm.faces.new((left_v[i], right_v[i], right_v[j], left_v[j]))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new('blade')
    bm.to_mesh(mesh)
    bm.free()
    apply_box_uvs(mesh, 4.5)
    for p in mesh.polygons:
        p.use_smooth = False
    mesh.materials.append(blade_steel)
    blade_obj = bpy.data.objects.new('blade', mesh)
    blade_obj.parent = asm
    bpy.context.collection.objects.link(blade_obj)

    # Flush fuller groove, honed cutting edge strip, spine jimping notches
    add_box(asm, 'fuller', (0.0, 0.014, -0.165), (0.0105, 0.008, 0.16), guard_steel, bevel=0.001)
    add_box(asm, 'edge_shine', (0.0, -0.025, -0.165), (0.0032, 0.007, 0.235), edge_steel, bevel=0.0008)
    for i in range(4):
        add_box(asm, f'jimp_{i}', (0.0, 0.032, -0.068 - i * 0.014), (0.011, 0.0045, 0.005), guard_steel, bevel=0.0005)

    # Solid machined crossguard + stacked leather grip + steel spacer rings + pommel
    add_box(asm, 'guard', (0.0, 0.002, -0.036), (0.028, 0.088, 0.016), guard_steel, bevel=0.003)
    add_box(asm, 'handle', (0.0, 0.0, 0.044), (0.028, 0.040, 0.154), handle_wrap, bevel=0.007, uv_scale=7.5)
    for i in range(4):
        z = -0.006 + i * 0.034
        add_box(asm, f'ring_{i}', (0.0, 0.0, z), (0.031, 0.043, 0.007), guard_steel, bevel=0.0015)
    add_box(asm, 'pommel', (0.0, 0.0, 0.128), (0.032, 0.044, 0.020), guard_steel, bevel=0.004)
    export_glb('weapon-knife.glb')


def main():
    build_pistol()
    build_knife()


if __name__ == '__main__':
    main()
