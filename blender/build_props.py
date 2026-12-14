"""
Build sculpted San Diego Golden Coast props in Blender -> public/models/golden-coast-props.glb:
- PalmTreeA / PalmTreeB: California Fan Palms (Washingtonia robusta) with gracefully curved
  ringed trunks and lush arched frond crowns.
- CoastalPine: Torrey Pine silhouette for cliffside variety.
- SleekCar: Minimalist futuristic traffic coupe for ambient highway motion.

Run via:
  /Applications/Blender.app/Contents/MacOS/Blender --background --python blender/build_props.py
"""

import math
import os
import random
import bpy
import bmesh
from mathutils import Vector, Matrix

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_GLB = os.path.join(ROOT, "public", "models", "golden-coast-props.glb")
os.makedirs(os.path.dirname(OUT_GLB), exist_ok=True)


def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def make_mat(name, color, roughness=0.75, metallic=0.0, double_sided=False):
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = (*color, 1.0)
    bsdf.inputs["Roughness"].default_value = roughness
    bsdf.inputs["Metallic"].default_value = metallic
    mat.use_backface_culling = not double_sided
    return mat


def build_palm_tree(name, height, lean_x, lean_y, seed, trunk_mat, frond_mat):
    rng = random.Random(seed)
    # 1. Curved slightly tapered trunk with subtle bark ridges
    bm_t = bmesh.new()
    segs_z = 16
    segs_r = 8
    rings = []
    top_pos = Vector((0, 0, height))
    for i in range(segs_z + 1):
        t = i / segs_z
        z = height * t
        # Graceful organic lean curve
        x = lean_x * (t ** 1.6)
        y = lean_y * (t ** 1.6)
        # Base flare -> slim upper trunk + tiny bark ring oscillation
        r = (0.30 * (1.0 - 0.56 * t) + 0.10 * math.exp(-t * 7.0)) * (1.0 + 0.04 * math.sin(i * 3.1))
        ring = []
        for k in range(segs_r):
            a = 2 * math.pi * k / segs_r
            ring.append(bm_t.verts.new((x + math.cos(a) * r, y + math.sin(a) * r, z)))
        rings.append(ring)
        if i == segs_z:
            top_pos = Vector((x, y, z))
    for i in range(segs_z):
        for k in range(segs_r):
            kn = (k + 1) % segs_r
            bm_t.faces.new((rings[i][k], rings[i][kn], rings[i + 1][kn], rings[i + 1][k]))
    bmesh.ops.recalc_face_normals(bm_t, faces=bm_t.faces)
    m_t = bpy.data.meshes.new(name + "_Trunk")
    bm_t.to_mesh(m_t)
    bm_t.free()
    for p in m_t.polygons:
        p.use_smooth = True
    obj_t = bpy.data.objects.new(name + "_Trunk", m_t)
    bpy.context.collection.objects.link(obj_t)
    obj_t.data.materials.append(trunk_mat)

    # 2. Lush arched palm crown (22 fronds across 3 tiers with serrated V-fold cross section)
    bm_f = bmesh.new()
    tiers = [
        (8, 0.35, 3.0, -0.55),   # lower drooping fronds
        (8, 0.72, 3.2, -0.35),   # mid wide fanning fronds
        (6, 1.15, 2.5, -0.15),   # upper upright crown fronds
    ]
    for count, pitch_base, length_base, droop_amt in tiers:
        for idx in range(count):
            az = (2 * math.pi * idx / count) + rng.uniform(-0.18, 0.18)
            pitch = pitch_base + rng.uniform(-0.12, 0.12)
            flen = length_base * rng.uniform(0.88, 1.12)
            f_segs = 8
            spine_pts = []
            for s in range(f_segs + 1):
                u = s / f_segs
                dist = flen * u
                # Arch up then droop gracefully outward
                z_off = math.sin(pitch) * dist + droop_amt * (u ** 2.1) * flen
                r_off = math.cos(pitch) * dist * (1.0 - 0.12 * u)
                cx = top_pos.x + math.cos(az) * r_off
                cy = top_pos.y + math.sin(az) * r_off
                cz = top_pos.z + z_off
                # Frond width envelope (fan-shaped palm leaflet sweep)
                w = (0.58 * math.sin(u * math.pi) ** 0.75) * (1.0 - 0.18 * (u ** 2))
                # Perpendicular vector in XY
                px, py = -math.sin(az), math.cos(az)
                # V-folded frond (center rib raised slightly)
                v_l = bm_f.verts.new((cx - px * w, cy - py * w, cz - w * 0.22))
                v_c = bm_f.verts.new((cx, cy, cz + 0.04))
                v_r = bm_f.verts.new((cx + px * w, cy + py * w, cz - w * 0.22))
                spine_pts.append((v_l, v_c, v_r))
            for s in range(f_segs):
                l0, c0, r0 = spine_pts[s]
                l1, c1, r1 = spine_pts[s + 1]
                bm_f.faces.new((l0, c0, c1, l1))
                bm_f.faces.new((c0, r0, r1, c1))
    bmesh.ops.recalc_face_normals(bm_f, faces=bm_f.faces)
    m_f = bpy.data.meshes.new(name + "_Crown")
    bm_f.to_mesh(m_f)
    bm_f.free()
    for p in m_f.polygons:
        p.use_smooth = True
    obj_f = bpy.data.objects.new(name + "_Crown", m_f)
    bpy.context.collection.objects.link(obj_f)
    obj_f.data.materials.append(frond_mat)

    # Parent under an empty root at ground origin
    root = bpy.data.objects.new(name, None)
    bpy.context.collection.objects.link(root)
    obj_t.parent = root
    obj_f.parent = root
    return root


def build_sleek_car(name, body_mat, glass_mat, tail_mat):
    """Minimalist futuristic EV coupe silhouette for subtle distant highway traffic."""
    bm = bmesh.new()
    # Sculpted streamlined coupe profile along Y (length ~4.4m, width ~1.88m, height ~1.34m)
    # 5 longitudinal slices
    slices = [
        (-2.20, 0.72, 0.30, 0.62),  # rear bumper
        (-1.55, 0.92, 0.26, 0.96),  # rear haunch
        (-0.30, 0.94, 0.24, 1.32),  # cabin apex
        (0.95, 0.92, 0.25, 0.92),   # windshield base / hood
        (2.15, 0.76, 0.28, 0.58),   # front nose
    ]
    rings = []
    for y, hw, z_bot, z_top in slices:
        # 6-point cross-section (sleek tapered greenhouse)
        z_belt = z_bot + (z_top - z_bot) * 0.56
        hw_top = hw * (0.68 if z_top > 1.0 else 0.82)
        ring = [
            bm.verts.new((-hw * 0.92, y, z_bot)),
            bm.verts.new((hw * 0.92, y, z_bot)),
            bm.verts.new((hw, y, z_belt)),
            bm.verts.new((hw_top, y, z_top)),
            bm.verts.new((-hw_top, y, z_top)),
            bm.verts.new((-hw, y, z_belt)),
        ]
        rings.append(ring)
    for i in range(len(rings) - 1):
        r0, r1 = rings[i], rings[i + 1]
        for k in range(6):
            kn = (k + 1) % 6
            bm.faces.new((r0[k], r0[kn], r1[kn], r1[k]))
    bm.faces.new(list(reversed(rings[0])))
    bm.faces.new(rings[-1])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new(name + "_Body")
    bm.to_mesh(mesh)
    bm.free()
    for p in mesh.polygons:
        p.use_smooth = True
    body = bpy.data.objects.new(name + "_Body", mesh)
    bpy.context.collection.objects.link(body)
    body.data.materials.append(body_mat)

    # Continuous glowing rear taillight bar (cyber-minimalist!)
    bm_t = bmesh.new()
    bmesh.ops.create_cube(bm_t, size=1.0, matrix=Matrix.Translation((0, -2.21, 0.56)) @ Matrix.Diagonal((1.42, 0.04, 0.055, 1.0)))
    m_t = bpy.data.meshes.new(name + "_Taillight")
    bm_t.to_mesh(m_t)
    bm_t.free()
    tail = bpy.data.objects.new(name + "_Taillight", m_t)
    bpy.context.collection.objects.link(tail)
    tail.data.materials.append(tail_mat)

    root = bpy.data.objects.new(name, None)
    bpy.context.collection.objects.link(root)
    body.parent = root
    tail.parent = root
    return root


def main():
    clear_scene()
    trunk_mat = make_mat("PalmTrunk", (0.29, 0.24, 0.19), roughness=0.90)
    frond_mat = make_mat("PalmFrond", (0.16, 0.27, 0.14), roughness=0.72, double_sided=True)
    frond_mat_b = make_mat("PalmFrondWarm", (0.20, 0.30, 0.15), roughness=0.70, double_sided=True)
    car_body = make_mat("TrafficCarBody", (0.68, 0.70, 0.74), roughness=0.22, metallic=0.65)
    car_glass = make_mat("TrafficCarGlass", (0.04, 0.05, 0.07), roughness=0.1, metallic=0.2)
    car_tail = make_mat("TrafficTaillight", (1.0, 0.14, 0.08), roughness=0.2)
    car_tail.node_tree.nodes["Principled BSDF"].inputs["Emission Color"].default_value = (1.0, 0.15, 0.08, 1.0)
    car_tail.node_tree.nodes["Principled BSDF"].inputs["Emission Strength"].default_value = 5.0

    p1 = build_palm_tree("PalmTreeA", height=11.5, lean_x=0.85, lean_y=0.30, seed=11, trunk_mat=trunk_mat, frond_mat=frond_mat)
    p2 = build_palm_tree("PalmTreeB", height=9.2, lean_x=-0.65, lean_y=-0.35, seed=29, trunk_mat=trunk_mat, frond_mat=frond_mat_b)
    p2.location = (8.0, 0, 0)  # will be reset on clone in Three.js

    car = build_sleek_car("TrafficCar", car_body, car_glass, car_tail)
    car.location = (16.0, 0, 0)

    bpy.ops.export_scene.gltf(
        filepath=OUT_GLB,
        export_format="GLB",
        export_yup=True,
        export_apply=True,
        export_materials="EXPORT",
    )
    print(f"Exported Golden Coast props GLB -> {OUT_GLB}")


if __name__ == "__main__":
    main()
