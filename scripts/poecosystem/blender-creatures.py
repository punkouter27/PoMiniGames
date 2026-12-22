"""
Headless Blender 5.2 generator for PoEcosystem organic skinned creature GLBs.

Run:
  "C:\\Program Files\\Blender Foundation\\Blender 5.2\\blender.exe" -b -P scripts/poecosystem/blender-creatures.py

Outputs:
  src/PoMiniGames.Client/wwwroot/models/poecosystem/{rabbit,deer,wolf,human}.glb

Conventions:
  - Uses helper g2b(x, y, z) -> (x, -z, y) so glTF export_yup=True yields exact
    +Y up, +Z forward, feet on y = 0 matching render/creatureMeshes.js RIGS.
  - Preserves exact bone names for render/creatureModels.js ragdoll part matching:
      quadruped: root, body, neck, head, earL, earR, tail, fl_up/lo, fr_up/lo, bl_up/lo, br_up/lo
      human:     root, pelvis, chest, head, armL_up/lo, armR_up/lo, legL_up/lo, legR_up/lo
  - Uses organic rounded lofted segments (elliptical cross-sections + bevel/taper)
    with rich linear vertex colors (COLOR_0) including belly gradients, ear tips,
    muzzle accents, hooves/paws, and branching deer antlers.
  - Patches asset.extras.poecosystem.clips ({ walk, run } stride/cadence) into the GLB JSON chunk.
"""
import json
import math
import os
import struct
import bpy
import bmesh
from mathutils import Vector, Euler, Matrix

TAU = math.pi * 2.0
SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
OUT_DIR = os.path.normpath(os.path.join(SCRIPT_DIR, '..', '..', 'src', 'PoMiniGames.Client', 'wwwroot', 'models', 'poecosystem'))


def g2b(p):
    """glTF (x, y up, z forward) -> Blender (x, y back, z up)."""
    return Vector((float(p[0]), -float(p[2]), float(p[1])))


def hex_to_linear_rgba(h, alpha=1.0):
    def lin(c):
        return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4
    r = lin(((h >> 16) & 255) / 255.0)
    g = lin(((h >> 8) & 255) / 255.0)
    b = lin((h & 255) / 255.0)
    return (r, g, b, alpha)


def lerp_rgba(a, b, t):
    return (
        a[0] + (b[0] - a[0]) * t,
        a[1] + (b[1] - a[1]) * t,
        a[2] + (b[2] - a[2]) * t,
        1.0,
    )


def wave(t, phase=0.0):
    return math.sin((t + phase) * TAU)


def pulse(t, at, width):
    d = abs(t - at)
    d = min(d, 1.0 - d)
    if d >= width:
        return 0.0
    return 0.5 + 0.5 * math.cos((d / width) * math.pi)


class CreatureBuilder:
    def __init__(self, name):
        self.name = name
        self.joints = []
        self.joint_map = {}
        self.bm = bmesh.new()
        self.vert_color = []
        self.vert_group = []

    def joint(self, name, parent, at_gltf):
        idx = len(self.joints)
        self.joint_map[name] = idx
        self.joints.append({'name': name, 'parent': parent, 'at': Vector(at_gltf)})
        return self

    def at(self, name):
        return self.joints[self.joint_map[name]]['at']

    def has(self, name):
        return name in self.joint_map

    def add_organic_limb(self, joint_name, start_g, end_g, radii_a, radii_b,
                         col_hex, tip_hex=None, under_hex=None,
                         sides=8, rings=3, bulge=1.08, up_g=(0, 1, 0), taper_tip=False):
        """Add an organic multi-ring elliptical loft bound to one joint with vertex color shading."""
        start = Vector(start_g)
        end = Vector(end_g)
        d = end - start
        length = d.length
        if length < 1e-5:
            return self
        d.normalize()
        up = Vector(up_g)
        if abs(d.dot(up)) > 0.94:
            up = Vector((0, 0, 1)) if abs(d.z) < 0.9 else Vector((1, 0, 0))
        right = up.cross(d).normalized()
        top = d.cross(right).normalized()

        c_base = hex_to_linear_rgba(col_hex)
        c_tip = hex_to_linear_rgba(tip_hex if tip_hex is not None else col_hex)
        c_under = hex_to_linear_rgba(under_hex) if under_hex is not None else None

        ring_verts = []
        for r_i in range(rings + 1):
            t = r_i / float(rings)
            center = start.lerp(end, t)
            bell = math.sin(t * math.pi)
            mid_scale = 1.0 + (bulge - 1.0) * bell
            rx = (radii_a[0] + (radii_b[0] - radii_a[0]) * t) * mid_scale
            ry = (radii_a[1] + (radii_b[1] - radii_a[1]) * t) * mid_scale
            if taper_tip and r_i == rings:
                rx = max(0.002, rx * 0.15)
                ry = max(0.002, ry * 0.15)
            verts_this = []
            for s_i in range(sides):
                ang = (s_i / float(sides)) * TAU
                ca = math.cos(ang)
                sa = math.sin(ang)
                pt_g = center + right * (ca * rx) + top * (sa * ry)
                v = self.bm.verts.new(g2b(pt_g))
                col = lerp_rgba(c_base, c_tip, t)
                if c_under is not None and sa < -0.15:
                    col = lerp_rgba(col, c_under, min(1.0, (-sa - 0.15) / 0.85))
                # Subtle organic dorsal-ventral AO darkening
                shade = 0.86 + 0.18 * (sa * 0.5 + 0.5)
                col = (col[0] * shade, col[1] * shade, col[2] * shade, 1.0)
                verts_this.append(v)
                self.vert_color.append(col)
                self.vert_group.append(joint_name)
            ring_verts.append(verts_this)

        for r_i in range(rings):
            a_ring = ring_verts[r_i]
            b_ring = ring_verts[r_i + 1]
            for s_i in range(sides):
                n_i = (s_i + 1) % sides
                try:
                    self.bm.faces.new((a_ring[s_i], a_ring[n_i], b_ring[n_i], b_ring[s_i]))
                except ValueError:
                    pass

        # End caps
        for cap_ring, cap_pt, cap_col, rev in (
            (ring_verts[0], start, c_base, True),
            (ring_verts[-1], end, c_tip, False),
        ):
            cv = self.bm.verts.new(g2b(cap_pt))
            self.vert_color.append(cap_col)
            self.vert_group.append(joint_name)
            for s_i in range(sides):
                n_i = (s_i + 1) % sides
                try:
                    tri = (cv, cap_ring[n_i], cap_ring[s_i]) if rev else (cv, cap_ring[s_i], cap_ring[n_i])
                    self.bm.faces.new(tri)
                except ValueError:
                    pass
        return self

    def add_sphere_part(self, joint_name, center_g, radii_g, col_hex, under_hex=None, segs=8, rings=5):
        """Organic rounded ellipsoid for skulls, rumps, chests, ears, and paws."""
        center = Vector(center_g)
        rx, ry, rz = radii_g
        c_base = hex_to_linear_rgba(col_hex)
        c_under = hex_to_linear_rgba(under_hex) if under_hex is not None else None
        grid = []
        for r_i in range(rings + 1):
            phi = (r_i / float(rings)) * math.pi
            sp = math.sin(phi)
            cp = math.cos(phi)
            row = []
            for s_i in range(segs):
                theta = (s_i / float(segs)) * TAU
                dx = sp * math.cos(theta) * rx
                dy = cp * ry
                dz = sp * math.sin(theta) * rz
                v = self.bm.verts.new(g2b((center.x + dx, center.y + dy, center.z + dz)))
                col = c_base
                if c_under is not None and cp < -0.1:
                    col = lerp_rgba(c_base, c_under, min(1.0, (-cp - 0.1) / 0.9))
                shade = 0.85 + 0.2 * (cp * 0.5 + 0.5)
                col = (col[0] * shade, col[1] * shade, col[2] * shade, 1.0)
                row.append(v)
                self.vert_color.append(col)
                self.vert_group.append(joint_name)
            grid.append(row)
        for r_i in range(rings):
            for s_i in range(segs):
                n_i = (s_i + 1) % segs
                try:
                    self.bm.faces.new((grid[r_i][s_i], grid[r_i][n_i], grid[r_i + 1][n_i], grid[r_i + 1][s_i]))
                except ValueError:
                    pass
        return self

    def build_and_export(self, clips, out_path):
        bpy.ops.wm.read_factory_settings(use_empty=True)

        # Ensure outward normals on bmesh
        bmesh.ops.recalc_face_normals(self.bm, faces=self.bm.faces)
        self.bm.verts.ensure_lookup_table()
        self.bm.faces.ensure_lookup_table()

        mesh = bpy.data.meshes.new(self.name)
        self.bm.to_mesh(mesh)
        self.bm.free()

        # Assign linear corner color attribute (COLOR_0 in Blender 5.2 glTF exporter)
        col_attr = mesh.color_attributes.new(name='Color', type='FLOAT_COLOR', domain='CORNER')
        for poly in mesh.polygons:
            for li in poly.loop_indices:
                vi = mesh.loops[li].vertex_index
                col_attr.data[li].color = self.vert_color[vi]
            poly.use_smooth = True

        # Create simple vertex-color material so glTF binds COLOR_0 properly
        mat = bpy.data.materials.new(name='vertex-colour')
        mat.use_nodes = True
        bsdf = mat.node_tree.nodes.get('Principled BSDF')
        if bsdf:
            bsdf.inputs['Roughness'].default_value = 0.88
            bsdf.inputs['Metallic'].default_value = 0.0
            vcol_node = mat.node_tree.nodes.new('ShaderNodeVertexColor')
            vcol_node.layer_name = 'Color'
            mat.node_tree.links.new(vcol_node.outputs['Color'], bsdf.inputs['Base Color'])
        mesh.materials.append(mat)

        # Mesh object
        mesh_obj = bpy.data.objects.new(self.name, mesh)
        bpy.context.collection.objects.link(mesh_obj)

        # Build armature in Blender coords matching glTF bind positions
        arm_data = bpy.data.armatures.new(self.name + '_arm')
        arm_obj = bpy.data.objects.new('Armature', arm_data)
        bpy.context.collection.objects.link(arm_obj)
        bpy.context.view_layer.objects.active = arm_obj
        bpy.ops.object.mode_set(mode='EDIT')

        edit_bones = {}
        for j in self.joints:
            b = arm_data.edit_bones.new(j['name'])
            head_b = g2b(j['at'])
            b.head = head_b
            b.tail = head_b + Vector((0, 0, 0.12))
            if j['parent'] is not None:
                b.parent = edit_bones[j['parent']]
                b.use_connect = False
            edit_bones[j['name']] = b
        bpy.ops.object.mode_set(mode='OBJECT')

        # Create vertex groups with strict 1.0 weight per rigid-sculpted organic segment
        vgroups = {j['name']: mesh_obj.vertex_groups.new(name=j['name']) for j in self.joints}
        for vi, gname in enumerate(self.vert_group):
            vgroups[gname].add([vi], 1.0, 'REPLACE')

        mod = mesh_obj.modifiers.new(name='Armature', type='ARMATURE')
        mod.object = arm_obj
        mesh_obj.parent = arm_obj

        # Author animations as separate Actions
        arm_obj.animation_data_create()
        fps = 24
        bpy.context.scene.render.fps = fps
        clip_extras = {}

        for clip_name, clip in clips.items():
            action = bpy.data.actions.new(name=clip_name)
            action.use_fake_user = True
            arm_obj.animation_data.action = action
            frames = clip['frames']
            seconds = clip['seconds']
            dur_frames = max(2, int(round(seconds * fps)))
            for f_i in range(frames + 1):
                frac = (f_i % frames) / float(frames)
                frame_num = 1 + frac * dur_frames
                pose_dict = clip['pose'](frac)
                for j in self.joints:
                    pb = arm_obj.pose.bones[j['name']]
                    pb.rotation_mode = 'XYZ'
                    entry = pose_dict.get(j['name'])
                    if entry and 'r' in entry:
                        rx, ry, rz = entry['r']
                        # Convert glTF XYZ Euler angles into Blender bone-local rotation
                        # glTF (x, y, z) -> Blender (x, -z, y)
                        pb.rotation_euler = Euler((rx, -rz, ry), 'XYZ')
                    else:
                        pb.rotation_euler = Euler((0.0, 0.0, 0.0), 'XYZ')
                    if entry and 'p' in entry:
                        px, py, pz = entry['p']
                        pb.location = Vector((px, -pz, py))
                    else:
                        pb.location = Vector((0.0, 0.0, 0.0))
                    pb.keyframe_insert(data_path='rotation_euler', frame=frame_num)
                    if entry and 'p' in entry:
                        pb.keyframe_insert(data_path='location', frame=frame_num)

            # Push action into an NLA track so Blender glTF exporter outputs every clip cleanly
            track = arm_obj.animation_data.nla_tracks.new()
            track.name = clip_name
            strip = track.strips.new(clip_name, 1, action)
            strip.name = clip_name
            if 'stride' in clip:
                clip_extras[clip_name] = {'stride': clip['stride'], 'cadence': clip['cadence']}

        arm_obj.animation_data.action = None

        os.makedirs(os.path.dirname(out_path), exist_ok=True)
        bpy.ops.export_scene.gltf(
            filepath=out_path,
            export_format='GLB',
            export_yup=True,
            export_apply=False,
            export_skins=True,
            export_animations=True,
            export_animation_mode='NLA_TRACKS',
            export_vertex_color='ACTIVE',
            export_materials='EXPORT',
            export_normals=True,
            export_optimize_animation_size=True,
        )

        # Patch asset.extras.poecosystem.clips into the GLB JSON chunk
        patch_glb_extras(out_path, {'poecosystem': {'clips': clip_extras, 'source': 'blender-5.2'}})
        size_kb = os.path.getsize(out_path) / 1024.0
        print(f'[blender_creatures] wrote {os.path.basename(out_path)} ({len(mesh.polygons)} polys, {len(self.joints)} joints, {size_kb:.1f} KB)')


def patch_glb_extras(glb_path, extras_obj):
    with open(glb_path, 'rb') as f:
        data = f.read()
    magic, version, total_len = struct.unpack_from('<III', data, 0)
    assert magic == 0x46546C67 and version == 2
    json_len, json_type = struct.unpack_from('<II', data, 12)
    assert json_type == 0x4E4F534A
    json_bytes = data[20:20 + json_len]
    bin_rest = data[20 + json_len:]

    doc = json.loads(json_bytes.decode('utf-8'))
    doc.setdefault('asset', {})['extras'] = extras_obj
    doc['asset']['generator'] = 'PoMiniGames scripts/poecosystem/blender-creatures.py (Blender 5.2)'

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


def build_quadruped(P):
    b = CreatureBuilder(P['name'])
    sy, ln, w, h = P['sy'], P['len'], P['w'], P['h']
    legX, legZf, legZb, legW, hip = P['legX'], P['legZf'], P['legZb'], P['legW'], P['hip']
    neck_base = Vector((0, sy + h * 0.22, ln / 2 - 0.04))
    neck_dir = Vector((0, math.sin(P['neckAngle']), math.cos(P['neckAngle'])))
    head_at = neck_base + neck_dir * P['neckLen']
    knee = hip * 0.52
    H = P['head']
    C = P['colours']

    b.joint('root', None, (0, 0, 0))
    b.joint('body', 'root', (0, sy, 0))
    b.joint('neck', 'body', neck_base)
    b.joint('head', 'neck', head_at)
    b.joint('earL', 'head', head_at + Vector((-H['w'] * 0.34, H['h'] * 0.42, -0.02)))
    b.joint('earR', 'head', head_at + Vector((H['w'] * 0.34, H['h'] * 0.42, -0.02)))
    b.joint('tail', 'body', (0, sy + h * 0.25, -ln / 2))
    for leg, x, z in (('fl', -legX, legZf), ('fr', legX, legZf), ('bl', -legX, legZb), ('br', legX, legZb)):
        b.joint(f'{leg}_up', 'body', (x, hip, z))
        b.joint(f'{leg}_lo', f'{leg}_up', (x, knee, z))

    # Sculpted rounded torso with rump haunches and deeper chest
    b.add_organic_limb('body', (0, sy, -ln * 0.52), (0, sy + h * 0.04, 0.02),
                       (w * 0.44, h * 0.46), (w * 0.54, h * 0.53),
                       C['coat'], under_hex=C['belly'], sides=10, rings=3, bulge=1.08)
    b.add_organic_limb('body', (0, sy + h * 0.04, -0.02), (0, sy + h * 0.05, ln * 0.5),
                       (w * 0.53, h * 0.53), (w * 0.46, h * 0.52),
                       C['coat'], under_hex=C['belly'], sides=10, rings=3, bulge=1.06)
    # Shoulder/rump fullness
    b.add_sphere_part('body', (0, sy + h * 0.02, -ln * 0.38), (w * 0.48, h * 0.44, ln * 0.24), C['coat'], C['belly'], segs=8, rings=4)
    b.add_sphere_part('body', (0, sy + h * 0.08, ln * 0.34), (w * 0.46, h * 0.48, ln * 0.24), C['coat'], C['belly'], segs=8, rings=4)

    # Organic neck with slight mane/ruff thickness for wolves
    ruff = 1.18 if P.get('ruff') else 1.0
    b.add_organic_limb('neck', neck_base - neck_dir * 0.08, head_at,
                       (P['neckW'] * 0.56 * ruff, P['neckW'] * 0.65 * ruff),
                       (P['neckW'] * 0.42, P['neckW'] * 0.48),
                       C['coat'], under_hex=C['belly'], sides=8, rings=2, bulge=1.06, up_g=(0, 0, -1))

    # Rounded skull, tapered snout, nose & eyes
    skull_front = head_at + Vector((0, H['h'] * 0.02, H['len'] * 0.32))
    muzzle = skull_front + Vector((0, -H['h'] * 0.14, H['snout']))
    b.add_sphere_part('head', head_at + Vector((0, H['h'] * 0.05, 0.02)),
                      (H['w'] * 0.54, H['h'] * 0.54, H['len'] * 0.56), C['coat'], C['belly'], segs=10, rings=5)
    b.add_organic_limb('head', skull_front, muzzle,
                       (H['w'] * 0.36, H['h'] * 0.34), (H['w'] * 0.22, H['h'] * 0.21),
                       C['coat'], tip_hex=C['dark'] if P.get('darkMuzzle') else C['coat'], sides=8, rings=2, bulge=1.02)
    b.add_sphere_part('head', muzzle + Vector((0, H['h'] * 0.02, 0.01)),
                      (H['w'] * 0.14, H['h'] * 0.12, 0.035), C['dark'], segs=6, rings=3)
    for side in (-1, 1):
        eye_pos = skull_front + Vector((side * H['w'] * 0.46, H['h'] * 0.18, -H['len'] * 0.12))
        b.add_sphere_part('head', eye_pos, (0.022, 0.022, 0.022), 0x111010, segs=6, rings=3)

    # Ears
    for ear, side in (('earL', -1), ('earR', 1)):
        base = b.at(ear)
        tip = base + Vector((side * P['ears']['out'], P['ears']['len'], P['ears']['back']))
        b.add_organic_limb(ear, base, tip, (P['ears']['w'] * 0.5, P['ears']['w'] * 0.22),
                           (0.015, 0.012), C['coat'], tip_hex=C['ear'], sides=6, rings=2, bulge=1.22, up_g=(0, 0, 1))

    # Branching organic antlers for deer
    if P.get('antlers'):
        for side in (-1, 1):
            base = head_at + Vector((side * H['w'] * 0.22, H['h'] * 0.46, -0.02))
            mid = base + Vector((side * 0.12, 0.24, -0.06))
            tip = mid + Vector((side * 0.09, 0.22, -0.04))
            brow = mid + Vector((side * 0.05, 0.12, 0.14))
            b.add_organic_limb('head', base, mid, (0.024, 0.024), (0.018, 0.018), C['extra'], sides=6, rings=2)
            b.add_organic_limb('head', mid, tip, (0.018, 0.018), (0.006, 0.006), C['extra'], sides=5, rings=2, taper_tip=True)
            b.add_organic_limb('head', mid, brow, (0.015, 0.015), (0.005, 0.005), C['extra'], sides=5, rings=1, taper_tip=True)

    # Muscular upper thighs + tapered lower shanks + hooves/paws
    for leg in ('fl', 'fr', 'bl', 'br'):
        top = b.at(f'{leg}_up')
        mid = b.at(f'{leg}_lo')
        rear = leg[0] == 'b'
        b.add_organic_limb(f'{leg}_up', top + Vector((0, legW * 0.45, 0)), mid,
                           (legW * (0.85 if rear else 0.72), legW * (1.02 if rear else 0.78)),
                           (legW * 0.52, legW * 0.55), C['coat'], sides=7, rings=2, bulge=1.14, up_g=(0, 0, 1))
        b.add_organic_limb(f'{leg}_lo', mid, (mid.x, 0.025, mid.z + P['foot']),
                           (legW * 0.5, legW * 0.52), (legW * 0.44, legW * 0.48),
                           C['coat'], tip_hex=C['dark'], sides=7, rings=2, bulge=1.0, up_g=(0, 0, 1))
        b.add_sphere_part(f'{leg}_lo', (mid.x, 0.028, mid.z + P['foot'] + 0.01),
                          (legW * 0.5, 0.032, legW * 0.56), C['dark'], segs=6, rings=3)

    # Tail
    tail_at = b.at('tail')
    tail_dir = Vector((0, math.sin(P['tail']['angle']), -math.cos(P['tail']['angle'])))
    if P['tail'].get('blunt'):
        b.add_sphere_part('tail', tail_at + tail_dir * 0.06,
                          (P['tail']['w'] * 0.65, P['tail']['w'] * 0.62, P['tail']['w'] * 0.68), C['tail'], segs=8, rings=4)
    else:
        b.add_organic_limb('tail', tail_at, tail_at + tail_dir * P['tail']['len'],
                           (P['tail']['w'] * 0.52, P['tail']['w'] * 0.52), (0.02, 0.02),
                           C['coat'], tip_hex=C['tail'], sides=7, rings=3, bulge=1.28, taper_tip=True)
    return b


def quadruped_clips(P):
    G = P['gait']
    legs = ['fl', 'fr', 'bl', 'br']

    def stepping(t, g):
        pose = {}
        for k, leg in enumerate(legs):
            ph = t + g['phase'][k]
            swing = wave(ph) * g['swing']
            rear = leg[0] == 'b'
            pose[f'{leg}_up'] = {'r': (-swing * (1.1 if rear else 1.0), 0, 0)}
            pose[f'{leg}_lo'] = {'r': (g['fold'] * max(0.0, math.cos(ph * TAU)) * (0.85 if rear else 1.0), 0, 0)}
        return pose

    return {
        'idle': {
            'seconds': 3.6, 'frames': 24,
            'pose': lambda t: {
                'body': {'p': (0, 0.008 * wave(t * 2), 0)},
                'neck': {'r': (0.05 * wave(t), 0.28 * wave(t, 0.15), 0)},
                'head': {'r': (-0.05 * wave(t), 0.26 * wave(t, 0.25), 0)},
                'tail': {'r': (0, 0.5 * wave(t * 4) * pulse(t, 0.55, 0.2), 0)},
                'earL': {'r': (0, 0, 0.35 * pulse(t, 0.22, 0.05))},
                'earR': {'r': (0, 0, -0.35 * pulse(t, 0.72, 0.05))},
            },
        },
        'walk': {
            'seconds': 1.0, 'frames': 16, 'stride': G['walk']['stride'], 'cadence': G['walk']['cadence'],
            'pose': lambda t: {
                **stepping(t, G['walk']),
                'body': {'p': (0, G['walk']['rise'] * abs(wave(t)), 0), 'r': (G['walk']['pitch'] * wave(t, 0.1), 0, 0.025 * wave(t))},
                'neck': {'r': (0.07 * wave(t * 2, 0.1), 0, 0)},
                'head': {'r': (-0.06 * wave(t * 2, 0.1), 0, 0)},
                'tail': {'r': (0.06 * wave(t * 2), 0.18 * wave(t), 0)},
            },
        },
        'run': {
            'seconds': 1.0, 'frames': 16, 'stride': G['run']['stride'], 'cadence': G['run']['cadence'],
            'pose': lambda t: {
                **stepping(t, G['run']),
                'body': {'p': (0, G['run']['rise'] * max(0.0, wave(t, 0.1)), 0), 'r': (G['run']['pitch'] * wave(t, 0.3), 0, 0)},
                'neck': {'r': (G['run']['reach'] + 0.08 * wave(t, 0.4), 0, 0)},
                'head': {'r': (-G['run']['reach'] * 0.6, 0, 0)},
                'tail': {'r': (-0.45 + 0.15 * wave(t, 0.2), 0, 0)},
                'earL': {'r': (-0.5, 0, 0)}, 'earR': {'r': (-0.5, 0, 0)},
            },
        },
        'feed': {
            'seconds': 2.4, 'frames': 20,
            'pose': lambda t: {
                'body': {'r': (0.05, 0, 0)},
                'neck': {'r': (P['feedNeck'] + 0.04 * wave(t), 0.1 * wave(t, 0.2), 0)},
                'head': {'r': (P['feedHead'] + 0.09 * wave(t * 5), 0, 0)},
                'fl_up': {'r': (-0.1, 0, 0)}, 'fr_up': {'r': (-0.1, 0, 0)},
                'tail': {'r': (0, 0.4 * wave(t * 3) * pulse(t, 0.4, 0.2), 0)},
                'earL': {'r': (0, 0, 0.3 * pulse(t, 0.6, 0.06))},
            },
        },
        'rest': {
            'seconds': 4.0, 'frames': 16,
            'pose': lambda t: {
                'body': {'p': (0, -P['restDrop'] + 0.008 * wave(t), 0), 'r': (0, 0, 0.05)},
                'fl_up': {'r': (-1.2, 0, 0)}, 'fr_up': {'r': (-1.2, 0, 0)},
                'fl_lo': {'r': (2.5, 0, 0)}, 'fr_lo': {'r': (2.5, 0, 0)},
                'bl_up': {'r': (-1.0, 0, 0)}, 'br_up': {'r': (-1.0, 0, 0)},
                'bl_lo': {'r': (2.2, 0, 0)}, 'br_lo': {'r': (2.2, 0, 0)},
                'neck': {'r': (P['restNeck'] + 0.03 * wave(t), 0.5, 0)},
                'head': {'r': (-P['restNeck'] * 0.5, 0.25, 0)},
                'tail': {'r': (0.3, 0.2, 0)},
                'earL': {'r': (0, 0, 0.3 * pulse(t, 0.5, 0.04))},
            },
        },
    }


def build_human():
    b = CreatureBuilder('human')
    C = {'tunic': 0xc7d2fe, 'kilt': 0x7c8cc8, 'cloak': 0x5c6896, 'skin': 0xd8a47f, 'hair': 0x3b2a1f, 'sole': 0x453528}
    b.joint('root', None, (0, 0, 0))
    b.joint('pelvis', 'root', (0, 0.98, 0))
    b.joint('chest', 'pelvis', (0, 1.12, 0))
    b.joint('head', 'chest', (0, 1.68, 0))
    for side, x in (('L', -1), ('R', 1)):
        b.joint(f'arm{side}_up', 'chest', (x * 0.27, 1.6, 0))
        b.joint(f'arm{side}_lo', f'arm{side}_up', (x * 0.29, 1.3, 0))
        b.joint(f'leg{side}_up', 'pelvis', (x * 0.11, 0.95, 0))
        b.joint(f'leg{side}_lo', f'leg{side}_up', (x * 0.11, 0.5, 0))

    # Pelvis / kilt + chest / tunic / shoulder mantle
    b.add_organic_limb('pelvis', (0, 0.80, 0), (0, 1.14, 0), (0.19, 0.13), (0.17, 0.12), C['kilt'], sides=10, rings=2, bulge=1.08, up_g=(0, 0, 1))
    b.add_organic_limb('chest', (0, 1.10, 0), (0, 1.64, 0), (0.16, 0.11), (0.24, 0.13), C['tunic'], sides=10, rings=3, bulge=1.06, up_g=(0, 0, 1))
    b.add_sphere_part('chest', (0, 1.56, -0.05), (0.26, 0.12, 0.14), C['cloak'], segs=8, rings=4)

    # Neck, sculpted head, hair & nose
    b.add_organic_limb('head', (0, 1.62, 0), (0, 1.72, 0.01), (0.06, 0.06), (0.06, 0.06), C['skin'], sides=8, rings=1, up_g=(0, 0, 1))
    b.add_sphere_part('head', (0, 1.84, 0.01), (0.12, 0.14, 0.13), C['skin'], segs=10, rings=5)
    b.add_sphere_part('head', (0, 1.92, -0.03), (0.13, 0.09, 0.135), C['hair'], segs=8, rings=4)
    b.add_sphere_part('head', (0, 1.82, 0.14), (0.022, 0.03, 0.03), C['skin'], segs=6, rings=3)

    for side, x in (('L', -1), ('R', 1)):
        sh = b.at(f'arm{side}_up')
        el = b.at(f'arm{side}_lo')
        b.add_organic_limb(f'arm{side}_up', sh + Vector((0, 0.03, 0)), el, (0.072, 0.072), (0.054, 0.054), C['tunic'], sides=8, rings=2, bulge=1.08, up_g=(0, 0, 1))
        b.add_organic_limb(f'arm{side}_lo', el, (el.x, 0.96, 0), (0.05, 0.05), (0.04, 0.04), C['skin'], sides=8, rings=2, bulge=1.04, up_g=(0, 0, 1))
        b.add_sphere_part(f'arm{side}_lo', (el.x, 0.92, 0.01), (0.045, 0.055, 0.042), C['skin'], segs=6, rings=3)
        hip = b.at(f'leg{side}_up')
        kn = b.at(f'leg{side}_lo')
        b.add_organic_limb(f'leg{side}_up', hip, kn, (0.088, 0.092), (0.064, 0.068), C['kilt'], tip_hex=C['skin'], sides=8, rings=2, bulge=1.08, up_g=(0, 0, 1))
        b.add_organic_limb(f'leg{side}_lo', kn, (kn.x, 0.06, 0), (0.062, 0.065), (0.048, 0.052), C['skin'], sides=8, rings=2, bulge=1.06, up_g=(0, 0, 1))
        b.add_organic_limb(f'leg{side}_lo', (kn.x, 0.04, -0.05), (kn.x, 0.04, 0.17), (0.055, 0.04), (0.048, 0.032), C['sole'], sides=7, rings=1)
    return b


def human_clips():
    def limbs(t, leg, knee, arm, elbow):
        pose = {}
        for side, ph in (('L', 0.0), ('R', 0.5)):
            s = wave(t + ph)
            pose[f'leg{side}_up'] = {'r': (-s * leg, 0, 0)}
            pose[f'leg{side}_lo'] = {'r': (knee * max(0.0, math.cos((t + ph) * TAU)), 0, 0)}
            pose[f'arm{side}_up'] = {'r': (s * arm, 0, 0)}
            pose[f'arm{side}_lo'] = {'r': (-elbow - 0.15 * max(0.0, -s), 0, 0)}
        return pose

    def swing(t):
        if t < 0.55:
            return 0.5 - 0.5 * math.cos((t / 0.55) * math.pi)
        if t < 0.7:
            return 1.0 - (t - 0.55) / 0.15
        return 0.0

    return {
        'idle': {
            'seconds': 4.0, 'frames': 20,
            'pose': lambda t: {
                'pelvis': {'p': (0.012 * wave(t), 0, 0)},
                'chest': {'p': (0, 0.008 * wave(t * 2), 0), 'r': (0.02 * wave(t * 2), 0.08 * wave(t), 0)},
                'head': {'r': (0.04 * wave(t, 0.3), 0.35 * wave(t, 0.1), 0)},
                'armL_up': {'r': (0.05 * wave(t), 0, 0.06)}, 'armR_up': {'r': (-0.05 * wave(t), 0, -0.06)},
                'armL_lo': {'r': (-0.12, 0, 0)}, 'armR_lo': {'r': (-0.12, 0, 0)},
            },
        },
        'walk': {
            'seconds': 1.0, 'frames': 16, 'stride': 1.25, 'cadence': 2.0,
            'pose': lambda t: {
                **limbs(t, 0.5, 0.75, 0.42, 0.2),
                'pelvis': {'p': (0, 0.02 * abs(wave(t)), 0)},
                'chest': {'r': (0.05, 0.09 * wave(t), 0)},
                'head': {'r': (-0.03, -0.06 * wave(t), 0)},
            },
        },
        'run': {
            'seconds': 1.0, 'frames': 16, 'stride': 2.3, 'cadence': 2.6,
            'pose': lambda t: {
                **limbs(t, 0.95, 1.35, 0.85, 1.35),
                'pelvis': {'p': (0, 0.05 * abs(wave(t)), 0)},
                'chest': {'r': (0.24, 0.12 * wave(t), 0)},
                'head': {'r': (-0.16, -0.06 * wave(t), 0)},
            },
        },
        'feed': {
            'seconds': 2.4, 'frames': 18,
            'pose': lambda t: {
                'pelvis': {'p': (0, -0.3, -0.06)},
                'chest': {'r': (0.95 + 0.05 * wave(t), 0.08 * wave(t), 0)},
                'head': {'r': (-0.4, 0, 0)},
                'legL_up': {'r': (-1.15, 0, 0)}, 'legR_up': {'r': (-1.05, 0, 0)},
                'legL_lo': {'r': (1.75, 0, 0)}, 'legR_lo': {'r': (1.65, 0, 0)},
                'armL_up': {'r': (-0.75 + 0.22 * wave(t * 2), 0, 0)},
                'armR_up': {'r': (-0.75 - 0.22 * wave(t * 2), 0, 0)},
                'armL_lo': {'r': (-0.35, 0, 0)}, 'armR_lo': {'r': (-0.35, 0, 0)},
            },
        },
        'rest': {
            'seconds': 4.0, 'frames': 16,
            'pose': lambda t: {
                'pelvis': {'p': (0, -0.62, 0)},
                'chest': {'r': (0.14 + 0.04 * wave(t), 0.06 * wave(t), 0)},
                'head': {'r': (0.12, 0.25 * wave(t, 0.2), 0)},
                'legL_up': {'r': (-1.35, 0.15, 0)}, 'legR_up': {'r': (-1.35, -0.15, 0)},
                'legL_lo': {'r': (1.85, 0, 0)}, 'legR_lo': {'r': (1.85, 0, 0)},
                'armL_up': {'r': (-0.85, 0, 0.12)}, 'armR_up': {'r': (-0.85, 0, -0.12)},
                'armL_lo': {'r': (-0.55, 0, 0)}, 'armR_lo': {'r': (-0.55, 0, 0)},
            },
        },
        'work': {
            'seconds': 1.6, 'frames': 18,
            'pose': lambda t: {
                'chest': {'r': (0.35 * swing(t) - 0.12, -0.22 * (1.0 - swing(t)), 0)},
                'head': {'r': (-0.1, 0, 0)},
                'armL_up': {'r': (-2.1 + 1.55 * swing(t), 0, 0.22)},
                'armR_up': {'r': (-2.1 + 1.55 * swing(t), 0, -0.22)},
                'armL_lo': {'r': (-0.45, 0, 0)}, 'armR_lo': {'r': (-0.45, 0, 0)},
                'legL_up': {'r': (-0.18, 0, 0)}, 'legR_up': {'r': (0.18, 0, 0)},
            },
        },
    }


RABBIT = {
    'name': 'rabbit',
    'colours': {'coat': 0xd9c8a9, 'belly': 0xf3ebda, 'dark': 0x7d634f, 'ear': 0xe8b2a8, 'tail': 0xfaf6ee},
    'sy': 0.5, 'len': 0.74, 'w': 0.46, 'h': 0.4, 'hip': 0.4, 'legX': 0.17, 'legZf': 0.26, 'legZb': -0.24, 'legW': 0.11, 'foot': 0.07,
    'neckAngle': 0.75, 'neckLen': 0.16, 'neckW': 0.26,
    'head': {'len': 0.3, 'w': 0.3, 'h': 0.28, 'snout': 0.1},
    'ears': {'len': 0.42, 'w': 0.12, 'out': 0.04, 'back': -0.1},
    'tail': {'len': 0.13, 'w': 0.16, 'angle': 0.5, 'blunt': True},
    'feedNeck': 0.7, 'feedHead': -0.1, 'restDrop': 0.27, 'restNeck': 0.25,
    'gait': {
        'walk': {'phase': [0, 0.04, 0.5, 0.54], 'swing': 0.55, 'fold': 0.8, 'rise': 0.07, 'pitch': 0.08, 'stride': 0.9, 'cadence': 3.2},
        'run': {'phase': [0, 0.03, 0.42, 0.45], 'swing': 0.95, 'fold': 1.3, 'rise': 0.2, 'pitch': 0.2, 'reach': 0.2, 'stride': 1.7, 'cadence': 3.6},
    },
}

DEER = {
    'name': 'deer',
    'colours': {'coat': 0x9c6c40, 'belly': 0xdcb88e, 'dark': 0x2c2018, 'ear': 0xc89a70, 'tail': 0xf4ead9, 'extra': 0xd9cdb4},
    'sy': 0.66, 'len': 0.9, 'w': 0.42, 'h': 0.4, 'hip': 0.56, 'legX': 0.16, 'legZf': 0.32, 'legZb': -0.32, 'legW': 0.085, 'foot': 0.02,
    'neckAngle': 1.05, 'neckLen': 0.4, 'neckW': 0.19,
    'head': {'len': 0.3, 'w': 0.2, 'h': 0.22, 'snout': 0.2},
    'ears': {'len': 0.2, 'w': 0.1, 'out': 0.11, 'back': -0.03},
    'tail': {'len': 0.14, 'w': 0.09, 'angle': -0.5, 'blunt': False},
    'antlers': True,
    'feedNeck': 1.5, 'feedHead': -0.55, 'restDrop': 0.4, 'restNeck': 0.2,
    'gait': {
        'walk': {'phase': [0, 0.5, 0.5, 0], 'swing': 0.42, 'fold': 0.7, 'rise': 0.015, 'pitch': 0.012, 'stride': 1.25, 'cadence': 2.4},
        'run': {'phase': [0, 0.1, 0.5, 0.6], 'swing': 0.85, 'fold': 1.25, 'rise': 0.1, 'pitch': 0.13, 'reach': 0.4, 'stride': 2.9, 'cadence': 2.8},
    },
}

WOLF = {
    'name': 'wolf', 'ruff': True,
    'colours': {'coat': 0x6b7280, 'belly': 0xc0c5cf, 'dark': 0x1b1c22, 'ear': 0x3e424c, 'tail': 0x363a42},
    'sy': 0.62, 'len': 1.0, 'w': 0.4, 'h': 0.38, 'hip': 0.54, 'legX': 0.15, 'legZf': 0.35, 'legZb': -0.36, 'legW': 0.1, 'foot': 0.05,
    'neckAngle': 0.5, 'neckLen': 0.3, 'neckW': 0.24,
    'head': {'len': 0.32, 'w': 0.27, 'h': 0.25, 'snout': 0.24},
    'ears': {'len': 0.17, 'w': 0.11, 'out': 0.02, 'back': -0.02},
    'tail': {'len': 0.52, 'w': 0.14, 'angle': -0.6, 'blunt': False},
    'darkMuzzle': True,
    'feedNeck': 0.95, 'feedHead': -0.2, 'restDrop': 0.36, 'restNeck': 0.55,
    'gait': {
        'walk': {'phase': [0, 0.5, 0.5, 0], 'swing': 0.45, 'fold': 0.75, 'rise': 0.012, 'pitch': 0.012, 'stride': 1.3, 'cadence': 2.5},
        'run': {'phase': [0, 0.12, 0.5, 0.62], 'swing': 0.9, 'fold': 1.3, 'rise': 0.08, 'pitch': 0.12, 'reach': 0.3, 'stride': 2.8, 'cadence': 3.0},
    },
}


def main():
    for spec in (RABBIT, DEER, WOLF):
        build_quadruped(spec).build_and_export(quadruped_clips(spec), os.path.join(OUT_DIR, f"{spec['name']}.glb"))
    build_human().build_and_export(human_clips(), os.path.join(OUT_DIR, 'human.glb'))


if __name__ == '__main__':
    main()
