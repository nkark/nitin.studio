"""
Build the precision-calibrated Tesla Cybercab interior cabin for nitin.studio.
Camera & geometry mathematically matched to docs/concept-keyart-cybercab.png:
- Passenger camera at Blender (0, 0, 1.20), pitched -3.8 deg down, 56 deg vFOV
  -> Horizon sits cleanly at ~43.7% from top of frame
- 1.5x 21-inch display centered at y=0.55m, z=1.057m (0.540m x 0.308m)
  -> Spans ~52% viewport width, top bezel at ~42% (kissing horizon), bottom at ~94.5%
- Zero steering wheel, zero pedals, zero side mirrors, zero rear-view mirror
- Uninterrupted panoramic glass windshield sweeping past top edge of frustum
- Sculpted Alcantara A-pillars, wrap-around multi-tier brushed-metal dashboard,
  continuous AmbientLED strip, side door cards & recessed grab handles

Run via:
  /Applications/Blender.app/Contents/MacOS/Blender --background --python blender/build_cybercab.py
"""

import math
import os
import bpy
import bmesh
from mathutils import Vector

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_GLB = os.path.join(ROOT, "public", "models", "cybercab-cabin.glb")
OUT_RENDER = os.path.join(ROOT, "blender", "renders", "cybercab_preview.png")
os.makedirs(os.path.dirname(OUT_GLB), exist_ok=True)
os.makedirs(os.path.dirname(OUT_RENDER), exist_ok=True)


def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def make_pbr_mat(name, base_color, roughness=0.6, metallic=0.0, coat=0.0, emission=None, emission_strength=0.0, alpha=1.0):
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = (*base_color, 1.0)
    bsdf.inputs["Roughness"].default_value = roughness
    bsdf.inputs["Metallic"].default_value = metallic
    if "Coat Weight" in bsdf.inputs:
        bsdf.inputs["Coat Weight"].default_value = coat
    if emission is not None and "Emission Color" in bsdf.inputs:
        bsdf.inputs["Emission Color"].default_value = (*emission, 1.0)
        bsdf.inputs["Emission Strength"].default_value = emission_strength
    if alpha < 1.0:
        bsdf.inputs["Alpha"].default_value = alpha
    return mat


def create_mesh_obj(name, bm, mat, smooth=True):
    mesh = bpy.data.meshes.new(name)
    bm.normal_update()
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    if mat:
        obj.data.materials.append(mat)
    if smooth:
        for p in mesh.polygons:
            p.use_smooth = True
    return obj


def loft_profile(name, sections, mat, closed_profile=True, cap_ends=True, smooth=True):
    bm = bmesh.new()
    rings = [[bm.verts.new(Vector(p)) for p in pts] for pts in sections]
    n_pts = len(rings[0])
    for i in range(len(rings) - 1):
        r0, r1 = rings[i], rings[i + 1]
        seg_count = n_pts if closed_profile else n_pts - 1
        for j in range(seg_count):
            jn = (j + 1) % n_pts
            try:
                bm.faces.new((r0[j], r0[jn], r1[jn], r1[j]))
            except ValueError:
                pass
    if cap_ends and closed_profile:
        try:
            bm.faces.new(list(reversed(rings[0])))
        except ValueError:
            pass
        try:
            bm.faces.new(rings[-1])
        except ValueError:
            pass
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return create_mesh_obj(name, bm, mat, smooth=smooth)


def dash_bow_y(x):
    """Smooth wide Cybercab wrap-around arc spanning the full 2.0m cabin width."""
    nx = abs(x) / 0.98
    return 0.08 * (1.0 - nx * nx) - 0.16 * max(0.0, nx - 0.74) ** 1.8


def dash_slope_z(x):
    return -0.022 * (abs(x) / 0.98) ** 2.0


def build_dashboard(mats):
    xs = [(-1.02 + 2.04 * i / 52) for i in range(53)]

    # 1. Wide minimalist Cybercab upper matte charcoal cowl (spans full wide windshield!)
    cowl_sections = []
    for x in xs:
        dy = dash_bow_y(x)
        dz = dash_slope_z(x)
        cowl_sections.append([
            (x, 1.32 + dy, 1.065 + dz),  # deep under windshield glass
            (x, 1.02 + dy, 1.110 + dz),  # soft crest beneath glass
            (x, 0.74 + dy, 1.102 + dz),  # clean horizontal front lip
            (x, 0.715 + dy, 1.084 + dz), # softly radiused nose
            (x, 0.75 + dy, 1.068 + dz),  # recessed top of ambient LED channel
            (x, 0.94 + dy, 1.064 + dz),
        ])
    loft_profile("DashUpperCowl", cowl_sections, mats["dash_dark"])

    # 2. Recessed dark HVAC / LED shadow trough
    vent_sections = []
    for x in xs:
        dy = dash_bow_y(x)
        dz = dash_slope_z(x)
        vent_sections.append([
            (x, 0.92 + dy, 1.072 + dz),
            (x, 0.76 + dy, 1.070 + dz),
            (x, 0.76 + dy, 1.036 + dz),
            (x, 0.92 + dy, 1.036 + dz),
        ])
    loft_profile("DashVentRecess", vent_sections, mats["vent_black"])

    # 3. Sleek brushed champagne-titanium horizontal blade trim (wraps cleanly into wide doors)
    trim_sections = []
    for x in xs:
        dy = dash_bow_y(x)
        dz = dash_slope_z(x)
        trim_sections.append([
            (x, 0.86 + dy, 1.044 + dz),
            (x, 0.700 + dy, 1.040 + dz),
            (x, 0.688 + dy, 1.024 + dz),
            (x, 0.702 + dy, 1.006 + dz),
            (x, 0.85 + dy, 1.002 + dz),
        ])
    loft_profile("DashMetalTrim", trim_sections, mats["brushed_metal"])

    # 4. Clean sculpted lower matte dash curving into 100% open Cybercab footwell (NO center pedestal!)
    lower_sections = []
    for x in xs:
        dy = dash_bow_y(x)
        dz = dash_slope_z(x)
        lower_sections.append([
            (x, 0.86 + dy, 1.006 + dz),
            (x, 0.708 + dy, 1.004 + dz),
            (x, 0.78 + dy, 0.920 + dz),
            (x, 0.96 + dy, 0.760 + dz),
            (x, 1.28 + dy, 0.560 + dz),
            (x, 1.32 + dy, 1.064 + dz),
        ])
    loft_profile("DashLowerBody", lower_sections, mats["dash_charcoal"])

    # 5. Signature horizontal Cybercab warm champagne-white AmbientLED bar across dash & door sills
    led_path = []
    for i in range(14):
        t = i / 13.0
        y = -0.45 + 1.15 * t
        x = -0.96 + 0.08 * t
        z = 0.940 + 0.115 * t
        led_path.append((x, y, z))
    for i in range(1, 44):
        t = i / 43.0
        x = -0.88 + 1.76 * t
        dy = dash_bow_y(x)
        dz = dash_slope_z(x)
        led_path.append((x, 0.728 + dy, 1.055 + dz))
    for i in range(1, 14):
        t = i / 13.0
        y = 0.70 - 1.15 * t
        x = 0.88 + 0.08 * t
        z = 1.055 - 0.115 * t
        led_path.append((x, y, z))

    led_sections = []
    r = 0.0044
    for idx, p in enumerate(led_path):
        v = Vector(p)
        tang = (Vector(led_path[idx + 1]) - v).normalized() if idx < len(led_path) - 1 else (v - Vector(led_path[idx - 1])).normalized()
        side = tang.cross(Vector((0, 0, 1)))
        side = Vector((1, 0, 0)) if side.length < 1e-4 else side.normalized()
        n_up = side.cross(tang).normalized()
        led_sections.append([v + side * (math.cos(2 * math.pi * a / 6) * r) + n_up * (math.sin(2 * math.pi * a / 6) * r) for a in range(6)])
    loft_profile("AmbientLED", led_sections, mats["ambient_led"])

    # 6. Completely open, uninterrupted luxury Cybercab footwell floor + sealed full-width bulkhead
    bm = bmesh.new()
    bm.faces.new((
        bm.verts.new((-1.45, -0.95, 0.48)),
        bm.verts.new((1.45, -0.95, 0.48)),
        bm.verts.new((1.45, 1.50, 0.48)),
        bm.verts.new((-1.45, 1.50, 0.48)),
    ))
    create_mesh_obj("CabinFloor", bm, mats["dash_charcoal"], smooth=False)

    bm_fw = bmesh.new()
    bm_fw.faces.new((
        bm_fw.verts.new((-1.25, 1.08, 0.46)),
        bm_fw.verts.new((1.25, 1.08, 0.46)),
        bm_fw.verts.new((1.25, 1.34, 1.04)),
        bm_fw.verts.new((-1.25, 1.34, 1.04)),
    ))
    create_mesh_obj("FootwellFirewall", bm_fw, mats["dash_dark"], smooth=False)

    # Subtle seamless dark footwell carpet mat spanning the open passenger floor
    bm_mat = bmesh.new()
    w_half = 0.72
    y0, y1 = 0.05, 1.06
    z0, z1 = 0.484, 0.494
    v0 = bm_mat.verts.new((-w_half, y0, z0))
    v1 = bm_mat.verts.new((w_half, y0, z0))
    v2 = bm_mat.verts.new((w_half * 0.94, y1, z0))
    v3 = bm_mat.verts.new((-w_half * 0.94, y1, z0))
    v4 = bm_mat.verts.new((-w_half + 0.018, y0 + 0.018, z1))
    v5 = bm_mat.verts.new((w_half - 0.018, y0 + 0.018, z1))
    v6 = bm_mat.verts.new((w_half * 0.94 - 0.018, y1 - 0.018, z1))
    v7 = bm_mat.verts.new((-w_half * 0.94 + 0.018, y1 - 0.018, z1))
    bm_mat.faces.new((v4, v5, v6, v7))
    bm_mat.faces.new((v0, v1, v5, v4))
    bm_mat.faces.new((v1, v2, v6, v5))
    bm_mat.faces.new((v2, v3, v7, v6))
    bm_mat.faces.new((v3, v0, v4, v7))
    bmesh.ops.recalc_face_normals(bm_mat, faces=bm_mat.faces)
    create_mesh_obj("FloorMat_Open", bm_mat, mats["alcantara"], smooth=False)


def build_a_pillars_and_doors(mats):
    """
    True-proportion wide Tesla Cybercab A-pillars, side doors & sculpted satin-champagne armrests:
    - A-pillar bases sit wide out at x=±0.80m (~3x the screen width!), matching the real Cybercab
      panoramic windshield proportions so generous dash & road views flank both sides of the screen!
    - Sweeping wide doors with low window sills & signature curved metallic Cybercab armrest wings
      frame huge driver & passenger side windows!
    """
    for side_sign, label in [(-1.0, "Left"), (1.0, "Right")]:
        pillar_sections = []
        steps = 22
        for i in range(steps + 1):
            t = i / steps
            x_c = side_sign * (0.80 + 0.095 * math.sin(t * math.pi * 0.78) + 0.04 * t)
            y_c = 1.12 - 1.48 * t
            z_c = 1.04 + 0.78 * t + 0.025 * math.sin(t * math.pi)

            flare = 1.0 + 0.45 * math.exp(-t * 6.0)
            wx = 0.042 * flare
            wy = 0.062 * flare
            profile_2d = [
                (-0.75 * side_sign, -0.85),
                (0.95 * side_sign, -0.95),
                (1.10 * side_sign, 0.35),
                (0.55 * side_sign, 1.05),
                (-0.70 * side_sign, 0.85),
                (-1.00 * side_sign, -0.10),
            ]
            ring = []
            for px, py in profile_2d:
                dx = px * wx
                dy = py * wy * 0.72
                dz = py * wy * 0.46
                ring.append((x_c + dx, y_c + dy, z_c + dz))
            pillar_sections.append(ring)
        loft_profile(f"APillar_{label}", pillar_sections, mats["alcantara"])

        # Wide side door panel + low window sill (opens huge panoramic side windows!)
        door_sections = []
        for i in range(18):
            t = i / 17.0
            y = 1.14 - 1.98 * t
            x_in = side_sign * (0.84 + 0.18 * (t ** 0.85))
            x_out = side_sign * (1.08 + 0.16 * t)
            z_sill = 1.035 - 0.115 * t
            door_sections.append([
                (x_in, y, z_sill),
                (x_out, y, z_sill + 0.018),
                (x_out, y, 0.48),
                (x_in - side_sign * 0.04, y, 0.48),
                (x_in - side_sign * 0.02, y, 0.80),
                (x_in + side_sign * 0.02, y, 0.94),
            ])
        loft_profile(f"DoorPanel_{label}", door_sections, mats["alcantara"])

        # Signature sweeping Cybercab satin-champagne sculpted door armrest / pocket wing
        arm_sections = []
        for i in range(16):
            t = i / 15.0
            y = 0.82 - 1.28 * t
            # Curves cleanly upward at the front near the dash, settling into a sleek horizontal armrest
            curve_up = math.exp(-t * 4.2)
            x_wall = side_sign * (0.85 + 0.15 * (t ** 0.85))
            x_inner = x_wall - side_sign * (0.095 - 0.042 * curve_up)
            z_top = 0.78 + 0.18 * curve_up - 0.03 * t
            z_bot = z_top - (0.075 - 0.025 * curve_up)
            arm_sections.append([
                (x_wall + side_sign * 0.02, y, z_top + 0.012),
                (x_inner, y, z_top),
                (x_inner - side_sign * 0.012, y, z_top - 0.022),
                (x_inner + side_sign * 0.018, y, z_bot),
                (x_wall + side_sign * 0.02, y, z_bot - 0.015),
            ])
        loft_profile(f"DoorArmrest_{label}", arm_sections, mats["brushed_metal"])


def build_floating_display(mats):
    """
    Hero 1.5x Cybercab 21-inch display positioned with mathematical precision:
    From camera (0, 0, 1.20), pitch -3.8 deg, vFOV 56 deg:
      y_screen = 0.55 m -> visible viewport = 1.039m x 0.585m (16:9)
      outer_w = 0.540 m (52.0% width), outer_h = 0.308 m (1.753 ratio)
      z_center = 1.057 m -> top = 1.211m (~41.8% from top, kissing horizon!), bottom = 0.903m (~94.5%)
    """
    y_screen = 0.550
    z_center = 1.057
    outer_w = 0.540
    outer_h = 0.308
    bezel = 0.0048
    depth = 0.011
    tilt_rad = math.radians(-3.8)  # perpendicular to passenger gaze ray for razor-crisp planar UI!

    def rounded_rect_2d(w, h, rad, segs=8):
        hw, hh = w * 0.5, h * 0.5
        r = min(rad, hw * 0.35, hh * 0.35)
        corners = [
            (hw - r, hh - r, 0.0, math.pi * 0.5),
            (-hw + r, hh - r, math.pi * 0.5, math.pi),
            (-hw + r, -hh + r, math.pi, math.pi * 1.5),
            (hw - r, -hh + r, math.pi * 1.5, math.pi * 2.0),
        ]
        pts = []
        for cx, cz, a0, a1 in corners:
            for s in range(segs + 1):
                a = a0 + (a1 - a0) * (s / segs)
                pts.append((cx + math.cos(a) * r, cz + math.sin(a) * r))
        return pts

    def local_to_world(lx, ly, lz):
        ct, st = math.cos(tilt_rad), math.sin(tilt_rad)
        ry = ly * ct - lz * st
        rz = ly * st + lz * ct
        return (lx, y_screen + ry, z_center + rz)

    # Razor-slim dark obsidian anodized aluminum chassis shell (zero chunky silver rim!)
    outline_front = rounded_rect_2d(outer_w, outer_h, 0.015)
    outline_mid = rounded_rect_2d(outer_w + 0.0014, outer_h + 0.0014, 0.0155)
    outline_back = rounded_rect_2d(outer_w - 0.010, outer_h - 0.010, 0.013)
    loft_profile(
        "DisplayChassis",
        [
            [local_to_world(x, 0.0, z) for (x, z) in outline_front],
            [local_to_world(x, 0.0022, z) for (x, z) in outline_mid],
            [local_to_world(x, depth, z) for (x, z) in outline_back],
        ],
        mats["bezel_metal"],
    )

    # Flush piano-black front glass bezel
    bm_bez = bmesh.new()
    bez_pts = rounded_rect_2d(outer_w - 0.0014, outer_h - 0.0014, 0.0145)
    verts = [bm_bez.verts.new(local_to_world(x, -0.0008, z)) for (x, z) in bez_pts]
    bm_bez.faces.new(list(reversed(verts)))
    bmesh.ops.recalc_face_normals(bm_bez, faces=bm_bez.faces)
    create_mesh_obj("DisplayBezelFace", bm_bez, mats["bezel_black"], smooth=False)

    # Exact ScreenQuad (4 corner vertices) for pixel-locked HTML/CSS UI projection in Three.js
    inner_w = outer_w - bezel * 2
    inner_h = outer_h - bezel * 2
    hw, hh = inner_w * 0.5, inner_h * 0.5
    bm_sq = bmesh.new()
    v_bl = bm_sq.verts.new(local_to_world(-hw, -0.0016, -hh))
    v_br = bm_sq.verts.new(local_to_world(hw, -0.0016, -hh))
    v_tr = bm_sq.verts.new(local_to_world(hw, -0.0016, hh))
    v_tl = bm_sq.verts.new(local_to_world(-hw, -0.0016, hh))
    face = bm_sq.faces.new((v_bl, v_tl, v_tr, v_br))
    uv_layer = bm_sq.loops.layers.uv.new("UVMap")
    for loop, uv in zip(face.loops, [(0, 0), (0, 1), (1, 1), (1, 0)]):
        loop[uv_layer].uv = uv
    create_mesh_obj("ScreenQuad", bm_sq, mats["screen_surface"], smooth=False)

    # Hidden rear floating mount neck
    neck_sections = []
    for i in range(6):
        t = i / 5.0
        y = y_screen + depth + 0.14 * t
        z_bot = z_center - 0.12 - 0.04 * t
        z_top = z_center - 0.03 - 0.04 * t
        w = 0.065 + 0.02 * t
        neck_sections.append([(-w, y, z_bot), (w, y, z_bot), (w, y, z_top), (-w, y, z_top)])
    loft_profile("DisplayMount", neck_sections, mats["dash_dark"])


def build_windshield_glass(mats):
    bm = bmesh.new()
    cols, rows = 20, 16
    grid = []
    for r in range(rows + 1):
        v = r / rows
        row_verts = []
        x_half = 0.82 + 0.095 * math.sin(v * math.pi * 0.78) + 0.04 * v
        y_edge = 1.14 - 1.48 * v
        z_edge = 1.04 + 0.78 * v + 0.025 * math.sin(v * math.pi)
        for c in range(cols + 1):
            u = (c / cols) * 2.0 - 1.0
            x = u * x_half
            bow = 0.065 * (1.0 - u * u) * (1.0 - 0.3 * v)
            z_dome = 0.02 * (1.0 - u * u)
            row_verts.append(bm.verts.new((x, y_edge + bow, z_edge + z_dome)))
        grid.append(row_verts)

    uv_layer = bm.loops.layers.uv.new("UVMap")
    for r in range(rows):
        for c in range(cols):
            f = bm.faces.new((grid[r][c], grid[r][c + 1], grid[r + 1][c + 1], grid[r + 1][c]))
            for loop, uv in zip(f.loops, [
                (c / cols, r / rows),
                ((c + 1) / cols, r / rows),
                ((c + 1) / cols, (r + 1) / rows),
                (c / cols, (r + 1) / rows),
            ]):
                loop[uv_layer].uv = uv
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    create_mesh_obj("WindshieldGlass", bm, mats["windshield"])


def render_preview():
    scene = bpy.context.scene
    scene.render.engine = "BLENDER_EEVEE"
    scene.render.resolution_x = 1280
    scene.render.resolution_y = 720
    scene.render.filepath = OUT_RENDER

    world = bpy.data.worlds.new("PreviewWorld")
    scene.world = world
    world.use_nodes = True
    bg = world.node_tree.nodes.get("Background")
    bg.inputs["Color"].default_value = (0.48, 0.68, 0.86, 1.0)
    bg.inputs["Strength"].default_value = 1.15

    sun_data = bpy.data.lights.new("Sun", type="SUN")
    sun_data.energy = 3.5
    sun_data.color = (1.0, 0.90, 0.74)
    sun_obj = bpy.data.objects.new("Sun", sun_data)
    bpy.context.collection.objects.link(sun_obj)
    sun_obj.rotation_euler = (math.radians(65), math.radians(12), math.radians(-38))

    fill_data = bpy.data.lights.new("Fill", type="AREA")
    fill_data.energy = 10.0
    fill_data.size = 1.2
    fill_obj = bpy.data.objects.new("Fill", fill_data)
    bpy.context.collection.objects.link(fill_obj)
    fill_obj.location = (0.0, 0.15, 1.48)

    cam_data = bpy.data.cameras.new("PassengerCam")
    cam_data.lens_unit = "FOV"
    cam_data.sensor_fit = "VERTICAL"
    cam_data.angle = math.radians(56.0)
    cam_obj = bpy.data.objects.new("PassengerCam", cam_data)
    bpy.context.collection.objects.link(cam_obj)
    cam_obj.location = (0.0, 0.0, 1.20)
    # Pitch down 3.8 deg -> horizon at 43.7% from top of frame!
    pitch = math.radians(-3.8)
    direction = Vector((0.0, math.cos(pitch), math.sin(pitch)))
    cam_obj.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
    scene.camera = cam_obj

    bpy.ops.render.render(write_still=True)


def export_glb():
    bpy.ops.object.select_all(action="DESELECT")
    for obj in bpy.data.objects:
        if obj.type == "MESH":
            obj.select_set(True)
    bpy.ops.export_scene.gltf(
        filepath=OUT_GLB,
        export_format="GLB",
        use_selection=True,
        export_yup=True,
        export_apply=True,
        export_materials="EXPORT",
        export_normals=True,
        export_texcoords=True,
    )
    print(f"Exported calibrated Cybercab cabin GLB -> {OUT_GLB}")


def main():
    clear_scene()
    mats = {
        "alcantara": make_pbr_mat("AlcantaraDark", (0.044, 0.048, 0.054), roughness=0.88, metallic=0.0),
        "dash_dark": make_pbr_mat("DashSoftTouch", (0.032, 0.036, 0.042), roughness=0.72, metallic=0.04),
        "dash_charcoal": make_pbr_mat("DashCharcoal", (0.022, 0.025, 0.030), roughness=0.68, metallic=0.05),
        "vent_black": make_pbr_mat("VentBlack", (0.006, 0.007, 0.009), roughness=0.92, metallic=0.0),
        "brushed_metal": make_pbr_mat("BrushedTitanium", (0.34, 0.33, 0.31), roughness=0.34, metallic=0.82, coat=0.15),
        "bezel_metal": make_pbr_mat("BezelRim", (0.28, 0.29, 0.31), roughness=0.25, metallic=0.88),
        "bezel_black": make_pbr_mat("BezelBlack", (0.010, 0.012, 0.016), roughness=0.16, metallic=0.05, coat=0.5),
        "screen_surface": make_pbr_mat("ScreenSurface", (0.02, 0.03, 0.04), roughness=0.15, metallic=0.0),
        "ambient_led": make_pbr_mat("AmbientLEDMat", (1.0, 0.88, 0.68), roughness=0.2, emission=(1.0, 0.85, 0.62), emission_strength=3.5),
        "windshield": make_pbr_mat("WindshieldGlassMat", (0.85, 0.92, 0.98), roughness=0.05, metallic=0.0, alpha=0.04),
    }

    build_dashboard(mats)
    build_a_pillars_and_doors(mats)
    build_floating_display(mats)
    build_windshield_glass(mats)

    export_glb()
    render_preview()
    print(f"Rendered calibrated preview -> {OUT_RENDER}")


if __name__ == "__main__":
    main()
