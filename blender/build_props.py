"""
Rebuild Golden Coast film-grade 3D props and botanical/rock procedural textures:
1. Procedural textures -> public/assets/textures/:
   - palm-frond-rgba.png (1024x1024 RGBA crisp botanical palm frond cutout)
   - palm-bark.png (512x512 seamless tileable ringed California fan palm bark)
   - sandstone-albedo.png (1024x1024 seamless tileable Torrey Pines stratified sandstone)
   - sandstone-normal.png (1024x1024 seamless tileable tangent-space normal map)
2. Film-grade 3D assets -> public/models/golden-coast-props.glb:
   - TrafficCybercab, TrafficSedan, TrafficCyberSUV (facing +Y front / -Y rear, wheels at Z=0)
   - PalmTreeA, PalmTreeB (ringed trunks, shaggy dried frond skirts, 36 arched UV-mapped fronds)
   - CoastalPine, CoastalBush, CoastalBoulder, CoastalVillaA, CoastalVillaB
3. Visual inspection contact sheet -> blender/renders/props_sheet.png

Run via:
  /Applications/Blender.app/Contents/MacOS/Blender --background --python blender/build_props.py
"""

import json
import math
import os
import random
import struct
import zlib
import numpy as np
import bpy
import bmesh
from mathutils import Vector, Matrix, Euler

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TEX_DIR = os.path.join(ROOT, "public", "assets", "textures")
OUT_GLB = os.path.join(ROOT, "public", "models", "golden-coast-props.glb")
OUT_SHEET = os.path.join(ROOT, "blender", "renders", "props_sheet.png")

os.makedirs(TEX_DIR, exist_ok=True)
os.makedirs(os.path.dirname(OUT_GLB), exist_ok=True)
os.makedirs(os.path.dirname(OUT_SHEET), exist_ok=True)

TEX_PALM_FROND = os.path.join(TEX_DIR, "palm-frond-rgba.png")
TEX_PALM_BARK = os.path.join(TEX_DIR, "palm-bark.png")
TEX_SANDSTONE_ALBEDO = os.path.join(TEX_DIR, "sandstone-albedo.png")
TEX_SANDSTONE_NORMAL = os.path.join(TEX_DIR, "sandstone-normal.png")


# =============================================================================
# PART 1: LOSSLESS PNG I/O (SUB-FILTERED) & PROCEDURAL TEXTURE GENERATION
# =============================================================================

def write_png(path, arr_u8):
    """Write an (H, W, 3) RGB or (H, W, 4) RGBA uint8 numpy array to a crisp lossless PNG (Sub filter)."""
    arr_u8 = np.ascontiguousarray(arr_u8, dtype=np.uint8)
    h, w, c = arr_u8.shape
    assert c in (3, 4), f"Expected 3 or 4 channels, got {c}"
    color_type = 2 if c == 3 else 6

    def chunk(tag, data):
        return struct.pack("!I", len(data)) + tag + data + struct.pack("!I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    ihdr = struct.pack("!IIBBBBB", w, h, 8, color_type, 0, 0, 0)

    # PNG Filter Type 1 (Sub): horizontal delta per channel -> dramatic lossless compression!
    flat = arr_u8.reshape(h, w * c)
    filtered = np.empty((h, w * c + 1), dtype=np.uint8)
    filtered[:, 0] = 1  # Sub filter
    filtered[:, 1:1 + c] = flat[:, :c]
    filtered[:, 1 + c:] = (flat[:, c:].astype(np.int16) - flat[:, :-c].astype(np.int16)) & 0xFF

    compressed = zlib.compress(filtered.tobytes(), level=8)
    with open(path, "wb") as f:
        f.write(b"\x89PNG\r\n\x1a\n")
        f.write(chunk(b"IHDR", ihdr))
        f.write(chunk(b"IDAT", compressed))
        f.write(chunk(b"IEND", b""))


def periodic_value_noise(y_norm, x_norm, py, px, rng):
    """Exact seamless tileable 2D value noise on [0, 1) with integer periods (py, px)."""
    grid = rng.uniform(0.0, 1.0, (py, px)).astype(np.float32)
    gy = (y_norm * py) % py
    gx = (x_norm * px) % px
    iy0 = np.floor(gy).astype(np.int32)
    ix0 = np.floor(gx).astype(np.int32)
    iy1 = (iy0 + 1) % py
    ix1 = (ix0 + 1) % px
    ty = gy - iy0
    tx = gx - ix0
    fy = ty * ty * ty * (ty * (ty * 6.0 - 15.0) + 10.0)
    fx = tx * tx * tx * (tx * (tx * 6.0 - 15.0) + 10.0)

    v00 = grid[iy0, ix0]
    v01 = grid[iy0, ix1]
    v10 = grid[iy1, ix0]
    v11 = grid[iy1, ix1]
    v0 = v00 * (1.0 - fx) + v01 * fx
    v1 = v10 * (1.0 - fx) + v11 * fx
    return v0 * (1.0 - fy) + v1 * fy


def periodic_fbm(y_norm, x_norm, base_py, base_px, octaves, seed, persistence=0.52):
    """Seamless tileable multi-octave FBM in [0, 1]."""
    rng = np.random.default_rng(seed)
    total = np.zeros_like(y_norm, dtype=np.float32)
    amp = 1.0
    norm = 0.0
    py, px = int(base_py), int(base_px)
    for _ in range(octaves):
        total += amp * periodic_value_noise(y_norm, x_norm, py, px, rng)
        norm += amp
        amp *= persistence
        py *= 2
        px *= 2
    return total / norm


def periodic_ridged_fbm(y_norm, x_norm, base_py, base_px, octaves, seed, persistence=0.54):
    """Seamless tileable ridged multifractal noise for rock fissures & bark splits."""
    rng = np.random.default_rng(seed)
    total = np.zeros_like(y_norm, dtype=np.float32)
    amp = 1.0
    norm = 0.0
    py, px = int(base_py), int(base_px)
    for _ in range(octaves):
        n = periodic_value_noise(y_norm, x_norm, py, px, rng)
        r = 1.0 - np.abs(n * 2.0 - 1.0)
        total += amp * (r * r)
        norm += amp
        amp *= persistence
        py *= 2
        px *= 2
    return total / norm


def smoothstep_np(edge0, edge1, x):
    t = np.clip((x - edge0) / (edge1 - edge0 + 1e-8), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def dilate_rgb_from_alpha(rgb, alpha, iterations=14):
    """Bleed foliage RGB colors outward into transparent pixels to prevent mipmap halos."""
    out = rgb.copy()
    mask = alpha > 0.45
    for _ in range(iterations):
        dilated = out.copy()
        new_mask = mask.copy()
        for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1), (-1, -1), (1, 1), (-1, 1), (1, -1)):
            sm = np.roll(np.roll(mask, dy, axis=0), dx, axis=1)
            fill = (~new_mask) & sm
            if np.any(fill):
                src = np.roll(np.roll(out, dy, axis=0), dx, axis=1)
                dilated[fill] = src[fill]
                new_mask |= fill
        out = dilated
        mask = new_mask
    bg = ~mask
    if np.any(bg):
        out[bg] = np.array([64.0 / 255.0, 96.0 / 255.0, 36.0 / 255.0], dtype=np.float32)
    return out


def generate_palm_frond_rgba(path, size=1024):
    """
    Generate crisp 1024x1024 RGBA botanical California palm frond:
    - Stem base at bottom (v=0, row=size-1), tip at top (v=1, row=0), center rachis at u=0.5
    - Tapered golden-olive central rachis
    - 80+ individual narrow tapered V-folded green leaflets fanning gracefully outward/upward
    - Razor-sharp alpha cutout + 14px RGB dilation for zero halo against blue sky!
    """
    H = W = size
    rgb = np.zeros((H, W, 3), dtype=np.float32)
    alpha = np.zeros((H, W), dtype=np.float32)

    u_1d = (np.arange(W, dtype=np.float32) + 0.5) / W
    v_1d = 1.0 - (np.arange(H, dtype=np.float32) + 0.5) / H

    def rachis_u(v):
        return 0.5 + 0.004 * np.sin(v * math.pi * 1.25)

    rng = random.Random(42)

    def draw_leaflet(u0, v0, u1, v1, u2, v2, hw_max, shade_bias, dry_tip, seed_val):
        ts = np.linspace(0.0, 1.0, 29, dtype=np.float32)
        omt = 1.0 - ts
        pu = omt * omt * u0 + 2.0 * omt * ts * u1 + ts * ts * u2
        pv = omt * omt * v0 + 2.0 * omt * ts * v1 + ts * ts * v2

        pad = hw_max + 0.008
        u_min = max(0.0, float(pu.min() - pad))
        u_max = min(1.0, float(pu.max() + pad))
        v_min = max(0.0, float(pv.min() - pad))
        v_max = min(1.0, float(pv.max() + pad))

        c0 = max(0, int(math.floor(u_min * W)))
        c1 = min(W, int(math.ceil(u_max * W)))
        r0 = max(0, int(math.floor((1.0 - v_max) * H)))
        r1 = min(H, int(math.ceil((1.0 - v_min) * H)))
        if c1 <= c0 or r1 <= r0:
            return

        uu = u_1d[c0:c1][None, :]
        vv = v_1d[r0:r1][:, None]
        bh, bw = r1 - r0, c1 - c0

        best_d2 = np.full((bh, bw), 1e9, dtype=np.float32)
        best_s = np.zeros((bh, bw), dtype=np.float32)
        best_signed = np.zeros((bh, bw), dtype=np.float32)

        for k in range(len(ts) - 1):
            ax, ay = float(pu[k]), float(pv[k])
            bx, by = float(pu[k + 1]), float(pv[k + 1])
            abx, aby = bx - ax, by - ay
            ab2 = abx * abx + aby * aby + 1e-12
            apx = uu - ax
            apy = vv - ay
            proj = np.clip((apx * abx + apy * aby) / ab2, 0.0, 1.0)
            dx = apx - proj * abx
            dy = apy - proj * aby
            d2 = dx * dx + dy * dy
            closer = d2 < best_d2
            if np.any(closer):
                inv_len = 1.0 / math.sqrt(ab2)
                signed = (dx * (-aby) + dy * abx) * inv_len
                s_val = float(ts[k]) + proj * float(ts[k + 1] - ts[k])
                best_d2 = np.where(closer, d2, best_d2)
                best_s = np.where(closer, s_val, best_s)
                best_signed = np.where(closer, signed, best_signed)

        dist = np.sqrt(best_d2)
        s = best_s

        base_flare = smoothstep_np(0.0, 0.13, s) * 0.60 + 0.40
        tip_taper = np.power(np.clip(1.0 - s, 0.0, 1.0), 0.76)
        hw = hw_max * base_flare * tip_taper

        # Razor-sharp 1.3px anti-aliased edge -> zero blurry halo!
        px_uv = 1.30 / size
        a_leaf = np.clip((hw - dist) / px_uv + 0.5, 0.0, 1.0)
        a_leaf *= smoothstep_np(0.0, 0.012, 1.0 - s + 0.004)
        active = a_leaf > 0.01
        if not np.any(active):
            return

        n_lat = np.clip(best_signed / (hw + 1e-6), -1.0, 1.0)

        # Rich deep sunlit California coastal palm palette (avoids washout against bright sky!)
        sun_col = np.array([0.36, 0.53, 0.18], dtype=np.float32) * shade_bias
        shd_col = np.array([0.16, 0.29, 0.10], dtype=np.float32) * shade_bias
        midrib_col = np.array([0.55, 0.68, 0.27], dtype=np.float32) * shade_bias
        tip_dry_col = np.array([0.64, 0.57, 0.26], dtype=np.float32)

        half_mix = smoothstep_np(-0.16, 0.16, n_lat)[..., None]
        col = shd_col * (1.0 - half_mix) + sun_col * half_mix

        long_sun = (0.76 + 0.36 * smoothstep_np(0.08, 0.66, s) - 0.10 * smoothstep_np(0.78, 1.0, s))[..., None]
        col *= long_sun

        midrib = np.exp(-((n_lat / 0.15) ** 2))[..., None]
        veins = (0.5 + 0.5 * np.sin(n_lat * 18.0 + seed_val)) * 0.05
        col = col * (1.0 - 0.44 * midrib) + midrib_col * (0.44 * midrib)
        col *= (1.0 + veins[..., None])

        root_ao = (0.64 + 0.36 * smoothstep_np(0.0, 0.13, s))[..., None]
        col *= root_ao

        if dry_tip > 0.0:
            tip_m = (smoothstep_np(0.80, 0.99, s) * dry_tip)[..., None]
            col = col * (1.0 - tip_m) + tip_dry_col * tip_m

        dst_rgb = rgb[r0:r1, c0:c1]
        dst_a = alpha[r0:r1, c0:c1]
        under_ao = 1.0 - 0.20 * a_leaf * (dst_a > 0.5)
        dst_rgb *= under_ao[..., None]

        blend = a_leaf[..., None]
        new_rgb = np.where(
            (dst_a > 0.01)[..., None],
            col * blend + dst_rgb * (1.0 - blend),
            col,
        )
        rgb[r0:r1, c0:c1] = np.where(active[..., None], new_rgb, dst_rgb)
        alpha[r0:r1, c0:c1] = np.where(active, np.maximum(dst_a, a_leaf), dst_a)

    # 41 pairs = 82 lush feathery leaflets fanning gracefully from v=0.075 to v=0.955!
    num_pairs = 41
    for i in range(num_pairs):
        frac = i / (num_pairs - 1)
        v_base_common = 0.075 + frac * 0.880
        # Full graceful California fan/queen palm silhouette envelope
        env = math.sin(math.pow(frac, 0.70) * math.pi * 0.93 + 0.14)
        base_len = 0.17 + 0.325 * (env ** 0.76)

        for side in (-1.0, 1.0):
            v0 = v_base_common + (0.005 if side > 0 else -0.003) + rng.uniform(-0.003, 0.003)
            v0 = max(0.068, min(0.958, v0))
            u0 = float(rachis_u(v0)) + side * 0.002

            L = base_len * rng.uniform(0.90, 1.08)
            ang_deg = 22.0 + 48.0 * (frac ** 1.35) + rng.uniform(-3.6, 3.6)
            ang = math.radians(ang_deg)

            du = side * math.cos(ang) * L
            dv = math.sin(ang) * L

            max_du = (0.980 - u0) if side > 0 else (u0 - 0.020)
            if abs(du) > max_du:
                scale = max_du / (abs(du) + 1e-6)
                du *= scale
                dv *= scale
            if v0 + dv > 0.990:
                scale = (0.990 - v0) / (dv + 1e-6)
                du *= scale
                dv *= scale

            droop = (0.036 + 0.028 * (1.0 - frac)) * (L / 0.44)
            u1 = u0 + du * 0.50
            v1 = v0 + dv * 0.65 + 0.020 * (1.0 - frac)
            u2 = u0 + du
            v2 = max(0.035, min(0.992, v0 + dv - droop))

            hw_max = (0.0076 + 0.0044 * env) * rng.uniform(0.86, 1.14)
            shade_bias = rng.uniform(0.84, 1.16)
            dry_tip = rng.uniform(0.22, 0.60) if rng.random() < 0.45 else 0.0
            draw_leaflet(u0, v0, u1, v1, u2, v2, hw_max, shade_bias, dry_tip, rng.uniform(0, 6.28))

    # Clean slender terminal apical V-spears at top tip (zero clumping)
    for side in (-1.0, 1.0):
        u0 = float(rachis_u(0.955))
        draw_leaflet(
            u0, 0.952,
            u0 + side * 0.024, 0.976,
            u0 + side * 0.052, 0.994,
            hw_max=0.0052,
            shade_bias=1.06,
            dry_tip=0.25,
            seed_val=1.5,
        )

    # Central tapered golden-olive rachis / stem
    uu_full = u_1d[None, :]
    vv_full = v_1d[:, None]
    u_c = rachis_u(vv_full)
    r_hw = 0.0020 + 0.0130 * np.power(np.clip(1.0 - vv_full, 0.0, 1.0), 1.48) + 0.0055 * np.exp(-vv_full * 14.0)
    r_dist = np.abs(uu_full - u_c)
    r_alpha = np.clip((r_hw - r_dist) / (1.3 / size) + 0.5, 0.0, 1.0)
    r_alpha *= smoothstep_np(0.988, 0.962, vv_full)

    r_lat = np.clip((uu_full - u_c) / (r_hw + 1e-6), -1.0, 1.0)
    cyl = np.sqrt(np.clip(1.0 - r_lat * r_lat, 0.0, 1.0))
    sun_side = 0.70 + 0.36 * np.clip(0.35 - r_lat * 0.65, -0.4, 0.7) * cyl
    base_stem = np.array([0.52, 0.46, 0.22], dtype=np.float32)
    upper_stem = np.array([0.41, 0.53, 0.19], dtype=np.float32)
    stem_t = smoothstep_np(0.05, 0.55, vv_full)[..., None]
    stem_col = (base_stem * (1.0 - stem_t) + upper_stem * stem_t) * sun_side[..., None]
    stem_col *= (1.0 + 0.06 * np.sin(r_lat * 14.0 + vv_full * 18.0))[..., None]

    r_mask = r_alpha > 0.01
    rgb = np.where(r_mask[..., None], stem_col * r_alpha[..., None] + rgb * (1.0 - r_alpha[..., None]), rgb)
    alpha = np.maximum(alpha, r_alpha)

    rgb = dilate_rgb_from_alpha(np.clip(rgb, 0.0, 1.0), alpha, iterations=14)

    out = np.empty((H, W, 4), dtype=np.uint8)
    out[..., :3] = np.clip(np.rint(rgb * 255.0), 0, 255).astype(np.uint8)
    out[..., 3] = np.clip(np.rint(alpha * 255.0), 0, 255).astype(np.uint8)
    write_png(path, out)
    print(f"Generated {path} ({W}x{H} RGBA)")


def generate_palm_bark(path, size=512):
    """
    Generate 512x512 seamless tileable authentic California Fan Palm (Washingtonia robusta) bark:
    Rough horizontal fibrous leaf-scar rings with weathered grey-brown & warm tan fibrous texture,
    crisp dark shadow creases, and fine vertical bark fissures (ZERO repetitive scalloped waves!).
    """
    H = W = size
    y = np.linspace(0.0, 1.0, H, endpoint=False, dtype=np.float32)[:, None]
    x = np.linspace(0.0, 1.0, W, endpoint=False, dtype=np.float32)[None, :]
    y_grid = np.broadcast_to(y, (H, W))
    x_grid = np.broadcast_to(x, (H, W))

    # Subtle natural horizontal irregularity + jagged fibrous scar jitter (NO cartoon sine scallops!)
    broad_sag = (periodic_fbm(y_grid, x_grid, 3, 2, 3, seed=111) - 0.5) * 0.024
    jagged_lip = (periodic_fbm(y_grid, x_grid, 16, 12, 4, seed=112) - 0.5) * 0.014
    v_w = (y_grid + broad_sag + jagged_lip) % 1.0

    # 16 uneven horizontal leaf-scar rings via smooth non-uniform phase warp
    ring_phase = v_w * 16.0 + 0.35 * np.sin(v_w * 2.0 * math.pi * 3.0 + 0.6) + 0.20 * np.sin(v_w * 2.0 * math.pi * 7.0)
    frac = ring_phase - np.floor(ring_phase)

    # Sharp dark fibrous overhang shadow crease at base of each ring + rough sloped scar band
    crease_depth = 0.55 + 0.45 * periodic_fbm(y_grid, x_grid, 16, 8, 3, seed=113)
    crease_mask = (1.0 - smoothstep_np(0.0, 0.16, frac)) * crease_depth
    upper_lip = smoothstep_np(0.10, 0.24, frac) * (1.0 - smoothstep_np(0.35, 0.72, frac))

    # Rich horizontal fibrous coir strands + vertical weathered drying cracks + fine bark speckle
    h_fibers = periodic_fbm(y_grid, x_grid, 48, 8, 4, seed=114)
    h_strands = periodic_ridged_fbm(y_grid, x_grid, 64, 10, 3, seed=115)
    v_cracks = periodic_ridged_fbm(y_grid, x_grid, 8, 28, 4, seed=116)
    crack_mask = smoothstep_np(0.60, 0.90, v_cracks)
    patch_var = periodic_fbm(y_grid, x_grid, 5, 4, 3, seed=117)
    micro_grit = np.random.default_rng(118).uniform(0.0, 1.0, (H, W)).astype(np.float32)

    # Authentic coastal SoCal Washingtonia weathered grey-brown & warm fibrous tan palette
    col_crease = np.array([0.11, 0.085, 0.062], dtype=np.float32)   # deep dark shadow groove
    col_bark = np.array([0.33, 0.27, 0.21], dtype=np.float32)       # weathered grey-brown trunk
    col_tan = np.array([0.48, 0.38, 0.27], dtype=np.float32)        # warm dry fibrous tan
    col_silver = np.array([0.52, 0.48, 0.43], dtype=np.float32)     # sun-bleached coastal grey-silver crest

    t_tan = np.clip(h_fibers * 0.62 + patch_var * 0.48 - 0.12, 0.0, 1.0)[..., None]
    col = col_bark * (1.0 - t_tan) + col_tan * t_tan

    # Highlight weathered fibrous horizontal strands & ring lips
    t_silv = np.clip(upper_lip * (0.38 + 0.52 * h_strands), 0.0, 0.68)[..., None]
    col = col * (1.0 - t_silv) + col_silver * t_silv

    # Deepen dark crevices between horizontal leaf-scar rings
    cm = np.clip(crease_mask * 0.92, 0.0, 1.0)[..., None]
    col = col * (1.0 - cm) + col_crease * cm

    # Weathered vertical splits & fibrous shadows
    col *= (1.0 - 0.44 * crack_mask[..., None])
    col *= (0.86 + 0.22 * h_strands[..., None] + 0.08 * (micro_grit[..., None] - 0.5))

    out = np.clip(np.rint(col * 255.0), 0, 255).astype(np.uint8)
    write_png(path, out)
    print(f"Generated {path} ({W}x{H} RGB tileable)")


def generate_sandstone_textures(albedo_path, normal_path, size=1024):
    """
    Generate photographic 1024x1024 seamless tileable San Diego Torrey Pines stratified sandstone:
    - ZERO blocky pixel grid artifacts (true pixel-level sand grain + smooth multi-octave FBM)
    - Uneven natural geological sedimentary strata: sunlit ochre (#d8a769), warm terracotta-buff (#b87c45),
      pale weathered sandstone (#dfd0b2), deep eroded horizontal undercut shadows (#5c3d24)
    - Authentic vertical rainwater erosion rills, blocky sandstone fractures & mineral speckles
    - Matched tangent-space normal map (neutral 128,128,255) directly from the SAME heightfield!
    Returns (albedo_u8, norm_u8) so we can also pack a crisp 512px copy for small boulder GLB weight!
    """
    H = W = size
    y = np.linspace(0.0, 1.0, H, endpoint=False, dtype=np.float32)[:, None]
    x = np.linspace(0.0, 1.0, W, endpoint=False, dtype=np.float32)[None, :]
    y_grid = np.broadcast_to(y, (H, W))
    x_grid = np.broadcast_to(x, (H, W))

    # 1. Organic multi-scale geological bedding warp (broad dip + irregular rock fracture shifts)
    warp_broad = (periodic_fbm(y_grid, x_grid, 2, 2, 4, seed=211) - 0.5) * 0.095
    warp_med = (periodic_fbm(y_grid, x_grid, 8, 6, 4, seed=212) - 0.5) * 0.026
    v_bed = (y_grid + warp_broad + warp_med) % 1.0

    # 2. Authentic uneven sedimentary strata profile using a smooth periodic 1D geological column!
    # Build 2048-sample 1D periodic stratigraphic profile with varied thick sandstone benches & eroded beds
    col_len = 2048
    t1 = np.linspace(0.0, 1.0, col_len, endpoint=False, dtype=np.float32)
    tau1 = 2.0 * math.pi * t1
    # Uneven stepped bedding elevation (thick slabs + thin recessed shale beds)
    bed_elev_1d = (
        0.44 * np.tanh(np.sin(tau1 * 2.0 + 0.3) * 2.2)
        + 0.30 * np.tanh(np.sin(tau1 * 5.0 - 0.9) * 2.8)
        + 0.18 * np.tanh(np.sin(tau1 * 9.0 + 1.7) * 3.1)
        + 0.12 * np.sin(tau1 * 17.0 - 0.4)
        + 0.07 * np.sin(tau1 * 31.0 + 2.1)
    )
    # Uneven geological color-band lookup (ochre, terracotta, pale caliche beds)
    band_terra_1d = smoothstep_np(-0.15, 0.55, np.sin(tau1 * 3.0 - 0.7) * 0.65 + np.sin(tau1 * 8.0 + 0.5) * 0.45)
    band_pale_1d = smoothstep_np(0.42, 0.86, np.sin(tau1 * 2.0 + 1.9) * 0.55 + np.sin(tau1 * 7.0 - 1.2) * 0.55)

    # Undercut horizontal crevice seams occur specifically where bed_elev drops sharply!
    # Combine sharp asymmetric overhang steps + crisp thin eroded bedding fractures!
    d_bed = np.roll(bed_elev_1d, -3) - np.roll(bed_elev_1d, 3)
    overhang_1d = np.clip(-d_bed * 7.5, 0.0, 1.0) ** 1.25
    # Distinct eroded shale bedding seams at irregular geological depths (non-uniform!)
    seam_depths = (0.08, 0.21, 0.31, 0.44, 0.53, 0.67, 0.78, 0.89, 0.96)
    seam_widths = (0.011, 0.016, 0.008, 0.014, 0.009, 0.017, 0.010, 0.013, 0.008)
    seam_1d = np.zeros(col_len, dtype=np.float32)
    for sd, sw in zip(seam_depths, seam_widths):
        # Periodic circular distance on [0, 1)
        dist = np.abs(((t1 - sd + 0.5) % 1.0) - 0.5)
        seam_1d = np.maximum(seam_1d, np.exp(-((dist / sw) ** 2)))
    crevice_1d = np.clip(overhang_1d * 0.78 + seam_1d * 0.92, 0.0, 1.0)

    # Sample 1D geological column seamlessly via linear interpolation on v_bed
    idx_f = v_bed * col_len
    i0 = np.floor(idx_f).astype(np.int32) % col_len
    i1 = (i0 + 1) % col_len
    fr = idx_f - np.floor(idx_f)

    bed_elev = bed_elev_1d[i0] * (1.0 - fr) + bed_elev_1d[i1] * fr
    band_terra = band_terra_1d[i0] * (1.0 - fr) + band_terra_1d[i1] * fr
    band_pale = band_pale_1d[i0] * (1.0 - fr) + band_pale_1d[i1] * fr
    crevice_raw = crevice_1d[i0] * (1.0 - fr) + crevice_1d[i1] * fr

    # Modulate crevices organically horizontally so rock ledges pinch, weather & fracture naturally
    crevice_mod = 0.28 + 0.95 * periodic_fbm(y_grid, x_grid, 8, 8, 4, seed=213)
    crevice_jagged = 0.70 + 0.45 * periodic_fbm(y_grid, x_grid, 24, 18, 3, seed=221)
    crevice_mask = np.clip(crevice_raw * crevice_mod * crevice_jagged, 0.0, 1.0)

    # 3. Torrey Pines vertical badlands rainwater erosion rills / gullies (organic, varied width)
    rill_warp_x = (periodic_fbm(y_grid, x_grid, 4, 4, 3, seed=214) - 0.5) * 0.035
    x_rill = (x_grid + rill_warp_x) % 1.0
    rill_broad = periodic_ridged_fbm(y_grid, x_rill, 3, 14, 4, seed=215)
    rill_fine = periodic_ridged_fbm(y_grid, x_rill, 6, 36, 4, seed=216)
    rill_carve = smoothstep_np(0.36, 0.88, rill_broad * 0.65 + rill_fine * 0.35)

    # 4. Blocky sandstone spalling & weathered irregular rock relief
    rock_macro = periodic_fbm(y_grid, x_grid, 6, 6, 5, seed=217)
    rock_fracture = smoothstep_np(0.72, 0.94, periodic_ridged_fbm(y_grid, x_grid, 8, 10, 4, seed=218))
    rock_med = periodic_fbm(y_grid, x_grid, 24, 24, 4, seed=219)

    # 5. TRUE pixel-level fine sandstone quartz grit (ZERO 4x4 grid artifacts!)
    rng_grit = np.random.default_rng(220)
    grit_hi = periodic_value_noise(y_grid, x_grid, 256, 256, rng_grit)
    grit_px = rng_grit.normal(0.0, 1.0, (H, W)).astype(np.float32)
    grit_sand = (
        grit_px * 0.55
        + 0.1125 * (np.roll(grit_px, 1, 0) + np.roll(grit_px, -1, 0) + np.roll(grit_px, 1, 1) + np.roll(grit_px, -1, 1))
    )

    # --- UNIFIED HEIGHTFIELD H (shared directly between Albedo & Normal Map!) ---
    height = (
        0.58 * bed_elev
        - 0.62 * crevice_mask
        - 0.25 * rill_carve
        + 0.34 * (rock_macro - 0.5)
        - 0.24 * rock_fracture
        + 0.13 * (rock_med - 0.5)
        + 0.036 * (grit_hi - 0.5)
        + 0.012 * np.clip(grit_sand, -2.5, 2.5)
    ).astype(np.float32)

    # --- ALBEDO COLORING (Authentic San Diego Torrey Pines golden sandstone!) ---
    c_ochre = np.array([216.0 / 255.0, 167.0 / 255.0, 105.0 / 255.0], dtype=np.float32)       # #d8a769
    c_terracotta = np.array([184.0 / 255.0, 124.0 / 255.0, 69.0 / 255.0], dtype=np.float32)   # #b87c45
    c_pale = np.array([223.0 / 255.0, 208.0 / 255.0, 178.0 / 255.0], dtype=np.float32)        # #dfd0b2
    c_crevice = np.array([92.0 / 255.0, 61.0 / 255.0, 36.0 / 255.0], dtype=np.float32)        # #5c3d24
    c_deep_ao = np.array([52.0 / 255.0, 33.0 / 255.0, 18.0 / 255.0], dtype=np.float32)

    col = c_ochre * (1.0 - 0.72 * band_terra[..., None]) + c_terracotta * (0.72 * band_terra[..., None])
    mottle = smoothstep_np(0.25, 0.78, rock_macro)
    col = col * (0.88 + 0.20 * mottle[..., None])
    pale_m = np.clip(band_pale * (0.48 + 0.42 * rock_med), 0.0, 0.76)[..., None]
    col = col * (1.0 - pale_m) + c_pale * pale_m

    wash_p = smoothstep_np(0.56, 0.90, rill_broad) * 0.20
    col = col * (1.0 - wash_p[..., None]) + c_pale * wash_p[..., None]
    rill_shd = smoothstep_np(0.38, 0.88, rill_carve) * 0.32
    col = col * (1.0 - rill_shd[..., None]) + c_crevice * rill_shd[..., None]

    # Crisp eroded horizontal overhang crevice shadows (#5c3d24 -> #342112) & fracture cracks!
    crev_m = np.clip(smoothstep_np(0.18, 0.78, crevice_mask) * 0.94 + rock_fracture * 0.62, 0.0, 1.0)[..., None]
    col = col * (1.0 - crev_m) + c_crevice * crev_m
    deep_m = smoothstep_np(0.48, 0.92, crevice_mask)[..., None]
    col = col * (1.0 - 0.65 * deep_m) + c_deep_ao * (0.65 * deep_m)

    speckle = (rock_med - 0.5) * 0.09 + np.clip(grit_sand, -2.5, 2.5) * 0.032
    col = np.clip(col + speckle[..., None], 0.0, 1.0)

    albedo_u8 = np.clip(np.rint(col * 255.0), 0, 255).astype(np.uint8)
    write_png(albedo_path, albedo_u8)
    print(f"Generated {albedo_path} ({W}x{H} RGB tileable)")

    # --- TANGENT-SPACE NORMAL MAP (periodic 3x3 Sobel directly from heightfield) ---
    h_tl = np.roll(np.roll(height, 1, axis=0), 1, axis=1)
    h_tc = np.roll(height, 1, axis=0)
    h_tr = np.roll(np.roll(height, 1, axis=0), -1, axis=1)
    h_ml = np.roll(height, 1, axis=1)
    h_mr = np.roll(height, -1, axis=1)
    h_bl = np.roll(np.roll(height, -1, axis=0), 1, axis=1)
    h_bc = np.roll(height, -1, axis=0)
    h_br = np.roll(np.roll(height, -1, axis=0), -1, axis=1)

    dh_dx = ((h_tr + 2.0 * h_mr + h_br) - (h_tl + 2.0 * h_ml + h_bl)) * 0.125
    dh_dy_row = ((h_bl + 2.0 * h_bc + h_br) - (h_tl + 2.0 * h_tc + h_tr)) * 0.125

    strength = 21.0
    nx = -dh_dx * strength
    ny = dh_dy_row * strength  # OpenGL/glTF/Three.js +Y up tangent space!
    nz = np.ones_like(nx, dtype=np.float32)
    inv_len = 1.0 / np.sqrt(nx * nx + ny * ny + nz * nz)
    nx *= inv_len
    ny *= inv_len
    nz *= inv_len

    norm_u8 = np.empty((H, W, 3), dtype=np.uint8)
    norm_u8[..., 0] = np.clip(np.rint((nx * 0.5 + 0.5) * 255.0), 0, 255).astype(np.uint8)
    norm_u8[..., 1] = np.clip(np.rint((ny * 0.5 + 0.5) * 255.0), 0, 255).astype(np.uint8)
    norm_u8[..., 2] = np.clip(np.rint((nz * 0.5 + 0.5) * 255.0), 0, 255).astype(np.uint8)
    write_png(normal_path, norm_u8)
    print(f"Generated {normal_path} ({W}x{H} RGB tangent-space normal)")
    return albedo_u8, norm_u8


# =============================================================================
# PART 2: BLENDER MATERIALS & GEOMETRY HELPERS
# =============================================================================

def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def srgb_to_linear_tuple(rgb):
    def conv(c):
        return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4
    return (conv(rgb[0]), conv(rgb[1]), conv(rgb[2]))


def make_pbr_mat(
    name,
    color,
    roughness=0.5,
    metallic=0.0,
    coat=0.0,
    coat_roughness=0.05,
    emission=None,
    emission_strength=0.0,
    double_sided=False,
    alpha=1.0,
    is_srgb=False,
):
    mat = bpy.data.materials.new(name=name)
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    col = srgb_to_linear_tuple(color) if is_srgb else color
    bsdf.inputs["Base Color"].default_value = (*col, 1.0)
    bsdf.inputs["Roughness"].default_value = roughness
    bsdf.inputs["Metallic"].default_value = metallic
    if coat > 0.0:
        bsdf.inputs["Coat Weight"].default_value = coat
        bsdf.inputs["Coat Roughness"].default_value = coat_roughness
    if emission is not None and emission_strength > 0.0:
        bsdf.inputs["Emission Color"].default_value = (*emission, 1.0)
        bsdf.inputs["Emission Strength"].default_value = emission_strength
    if alpha < 1.0:
        bsdf.inputs["Alpha"].default_value = alpha
        mat.blend_method = "BLEND"
    mat.use_backface_culling = not double_sided
    return mat


def load_packed_image(filepath, colorspace="sRGB"):
    img = bpy.data.images.load(filepath, check_existing=True)
    img.colorspace_settings.name = colorspace
    img.pack()
    return img


def make_packed_image_from_array(name, arr_u8, colorspace="sRGB"):
    """Create a packed in-memory Blender image (e.g. 512px boulder copy) without extra disk files."""
    h, w, c = arr_u8.shape
    img = bpy.data.images.new(name, width=w, height=h, alpha=(c == 4))
    img.colorspace_settings.name = colorspace
    arr_f = arr_u8[::-1, :, :].astype(np.float32) / 255.0  # flip top-down -> Blender bottom-up
    if c == 3:
        rgba = np.ones((h, w, 4), dtype=np.float32)
        rgba[..., :3] = arr_f
    else:
        rgba = arr_f
    img.pixels.foreach_set(rgba.ravel())
    img.pack()
    return img


def make_textured_mat(
    name,
    albedo_src,
    normal_src=None,
    roughness=0.82,
    metallic=0.0,
    double_sided=False,
    alpha_cutoff=None,
    normal_strength=1.0,
    tint=None,
):
    mat = bpy.data.materials.new(name=name)
    nt = mat.node_tree
    bsdf = nt.nodes.get("Principled BSDF")
    bsdf.inputs["Roughness"].default_value = roughness
    bsdf.inputs["Metallic"].default_value = metallic
    mat.use_backface_culling = not double_sided

    tex_node = nt.nodes.new("ShaderNodeTexImage")
    tex_node.image = load_packed_image(albedo_src, "sRGB") if isinstance(albedo_src, str) else albedo_src
    tex_node.location = (-520, 260)

    if tint is not None:
        mix_node = nt.nodes.new("ShaderNodeMix")
        mix_node.data_type = "RGBA"
        mix_node.blend_type = "MULTIPLY"
        mix_node.inputs["Factor"].default_value = 1.0
        mix_node.inputs[7].default_value = (*tint, 1.0)
        mix_node.location = (-240, 260)
        nt.links.new(tex_node.outputs["Color"], mix_node.inputs[6])
        nt.links.new(mix_node.outputs[2], bsdf.inputs["Base Color"])
    else:
        nt.links.new(tex_node.outputs["Color"], bsdf.inputs["Base Color"])

    if alpha_cutoff is not None:
        # Blender 5.2 glTF exporter detects Math(GREATER_THAN, threshold) -> alphaMode: MASK + alphaCutoff!
        gt = nt.nodes.new("ShaderNodeMath")
        gt.operation = "GREATER_THAN"
        gt.inputs[1].default_value = alpha_cutoff
        gt.location = (-240, -20)
        nt.links.new(tex_node.outputs["Alpha"], gt.inputs[0])
        nt.links.new(gt.outputs["Value"], bsdf.inputs["Alpha"])
        mat.blend_method = "CLIP"
        mat.alpha_threshold = alpha_cutoff

    if normal_src is not None:
        ntex = nt.nodes.new("ShaderNodeTexImage")
        ntex.image = load_packed_image(normal_src, "Non-Color") if isinstance(normal_src, str) else normal_src
        ntex.location = (-520, -220)
        nmap = nt.nodes.new("ShaderNodeNormalMap")
        nmap.inputs["Strength"].default_value = normal_strength
        nmap.location = (-240, -220)
        nt.links.new(ntex.outputs["Color"], nmap.inputs["Color"])
        nt.links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])

    return mat


def make_contact_shadow_mat(name="VehicleContactShadow"):
    """Soft dark contact shadow material (clean UVs 0..1 so Three.js can also swap its own shadow tex)."""
    mat = bpy.data.materials.new(name=name)
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = (0.015, 0.015, 0.018, 1.0)
    bsdf.inputs["Roughness"].default_value = 1.0
    bsdf.inputs["Specular IOR Level"].default_value = 0.0
    bsdf.inputs["Alpha"].default_value = 0.56
    mat.blend_method = "BLEND"
    mat.use_backface_culling = False
    return mat


def finalize_bmesh_to_object(bm, name, mat, smooth=True, sharp_angle_deg=38.0, parent=None):
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    if smooth and sharp_angle_deg is not None:
        rad = math.radians(sharp_angle_deg)
        sharp_edges = [
            e for e in bm.edges
            if len(e.link_faces) == 2 and e.calc_face_angle(0.0) > rad
        ]
        if sharp_edges:
            bmesh.ops.split_edges(bm, edges=sharp_edges)

    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()

    for p in mesh.polygons:
        p.use_smooth = smooth

    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    if isinstance(mat, (list, tuple)):
        for m in mat:
            obj.data.materials.append(m)
    elif mat is not None:
        obj.data.materials.append(mat)
    if parent is not None:
        obj.parent = parent
    return obj


def assign_box_uvs(bm, scale=0.35):
    uv_layer = bm.loops.layers.uv.verify()
    for f in bm.faces:
        n = f.normal
        ax, ay, az = abs(n.x), abs(n.y), abs(n.z)
        for loop in f.loops:
            co = loop.vert.co
            if az >= ax and az >= ay:
                u, v = co.x * scale, co.y * scale
            elif ax >= ay:
                u, v = co.y * scale, co.z * scale
            else:
                u, v = co.x * scale, co.z * scale
            loop[uv_layer].uv = (u, v)


def add_box(bm, center, size, rot_euler=(0.0, 0.0, 0.0), mat_index=0):
    mat = (
        Matrix.Translation(center)
        @ Euler(rot_euler, "XYZ").to_matrix().to_4x4()
        @ Matrix.Diagonal((size[0], size[1], size[2], 1.0))
    )
    ret = bmesh.ops.create_cube(bm, size=1.0, matrix=mat)
    if mat_index != 0:
        vset = set(ret["verts"])
        for f in bm.faces:
            if all(v in vset for v in f.verts):
                f.material_index = mat_index
    return ret["verts"]


def add_strut(bm, p0, p1, radius_x, radius_z, mat_index=0):
    """Add a clean flush structural beam/pillar connecting exact 3D points p0 -> p1."""
    v0 = Vector(p0)
    v1 = Vector(p1)
    diff = v1 - v0
    length = diff.length
    if length < 1e-5:
        return
    mid = (v0 + v1) * 0.5
    tang = diff / length
    ref = Vector((0.0, 0.0, 1.0)) if abs(tang.z) < 0.92 else Vector((1.0, 0.0, 0.0))
    bx = tang.cross(ref).normalized()
    bz = bx.cross(tang).normalized()

    # Build a 4-sided flush prism connecting v0 -> v1
    corners = [(-radius_x, -radius_z), (radius_x, -radius_z), (radius_x, radius_z), (-radius_x, radius_z)]
    r0 = [bm.verts.new(v0 + bx * cx + bz * cz) for cx, cz in corners]
    r1 = [bm.verts.new(v1 + bx * cx + bz * cz) for cx, cz in corners]
    for k in range(4):
        kn = (k + 1) % 4
        f = bm.faces.new((r0[k], r0[kn], r1[kn], r1[k]))
        f.material_index = mat_index
    f0 = bm.faces.new(list(reversed(r0)))
    f1 = bm.faces.new(r1)
    f0.material_index = mat_index
    f1.material_index = mat_index


def create_shadow_plane(name, width, length, mat, parent, z=0.015):
    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.verify()
    hw, hl = width * 0.5, length * 0.5
    v0 = bm.verts.new((-hw, -hl, z))
    v1 = bm.verts.new((hw, -hl, z))
    v2 = bm.verts.new((hw, hl, z))
    v3 = bm.verts.new((-hw, hl, z))
    f = bm.faces.new((v0, v1, v2, v3))
    for loop, uv in zip(f.loops, ((0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0))):
        loop[uv_layer].uv = uv
    return finalize_bmesh_to_object(bm, name, mat, smooth=False, sharp_angle_deg=None, parent=parent)


# =============================================================================
# PART 3: ULTRA-SCULPTED EV TRAFFIC CARS (+Y FRONT, -Y REAR, WHEELS AT Z=0)
# =============================================================================

def build_wheel(name, radius, width, tire_mat, rim_mat, brake_mat, style="cybercab", is_left=True, parent=None, loc=(0, 0, 0)):
    """High-craft multi-material 3D wheel centered at axle (loc) so it spins cleanly around X."""
    bm = bmesh.new()
    segs = 32
    hw = width * 0.5
    sign = -1.0 if is_left else 1.0

    r_outer = radius
    r_shoulder = radius * 0.965
    r_mid = radius * 0.80
    r_rim = radius * (0.64 if style == "cybersuv" else 0.70)

    profile = [
        (-hw * 0.85, r_rim * 0.96),
        (-hw * 0.98, r_mid),
        (-hw * 0.92, r_shoulder),
        (-hw * 0.74, r_outer),
        (0.0, r_outer * 1.005),
        (hw * 0.74, r_outer),
        (hw * 0.92, r_shoulder),
        (hw * 1.00, r_mid),
        (hw * 0.86, r_rim * 1.02),
        (hw * 0.62, r_rim * 0.95),
        (-hw * 0.65, r_rim * 0.95),
    ]

    rings = []
    for x_off, r_val in profile:
        ring = []
        for k in range(segs):
            a = 2.0 * math.pi * k / segs
            r_mod = r_val
            if style == "cybersuv" and abs(r_val - r_shoulder) < 0.015:
                r_mod += 0.008 * (1 if (k % 2 == 0) else -0.4)
            ring.append(bm.verts.new((sign * x_off, math.cos(a) * r_mod, math.sin(a) * r_mod)))
        rings.append(ring)

    n_prof = len(profile)
    for i in range(n_prof):
        r0 = rings[i]
        r1 = rings[(i + 1) % n_prof]
        m_idx = 2 if i >= n_prof - 2 else 0
        for k in range(segs):
            kn = (k + 1) % segs
            f = bm.faces.new((r0[k], r0[kn], r1[kn], r1[k]))
            f.material_index = m_idx

    x_rotor = sign * (hw * 0.14)
    rotor_verts = [
        bm.verts.new((x_rotor, math.cos(2 * math.pi * k / segs) * r_rim * 0.92, math.sin(2 * math.pi * k / segs) * r_rim * 0.92))
        for k in range(segs)
    ]
    f_rot = bm.faces.new(rotor_verts if sign < 0 else list(reversed(rotor_verts)))
    f_rot.material_index = 2

    if style == "cybercab":
        disc_prof = [
            (hw * 0.78, r_rim * 1.01, 2),
            (hw * 0.85, r_rim * 0.96, 1),
            (hw * 0.92, r_rim * 0.78, 1),
            (hw * 0.90, r_rim * 0.34, 1),
            (hw * 0.84, r_rim * 0.24, 2),
            (hw * 0.88, r_rim * 0.18, 1),
        ]
        d_rings = []
        for x_off, rv, _ in disc_prof:
            d_rings.append([
                bm.verts.new((sign * x_off, math.cos(2 * math.pi * k / segs) * rv, math.sin(2 * math.pi * k / segs) * rv))
                for k in range(segs)
            ])
        for i in range(len(disc_prof) - 1):
            r0, r1 = d_rings[i], d_rings[i + 1]
            m_idx = disc_prof[i][2]
            for k in range(segs):
                kn = (k + 1) % segs
                f = bm.faces.new((r0[k], r0[kn], r1[kn], r1[k]))
                f.material_index = m_idx
        f_cap = bm.faces.new(d_rings[-1] if sign < 0 else list(reversed(d_rings[-1])))
        f_cap.material_index = 1

    elif style == "sedan":
        rim_prof = [
            (hw * 0.82, r_rim * 1.01),
            (hw * 0.88, r_rim * 0.97),
            (hw * 0.74, r_rim * 0.89),
            (hw * 0.50, r_rim * 0.89),
        ]
        rr = []
        for x_off, rv in rim_prof:
            rr.append([
                bm.verts.new((sign * x_off, math.cos(2 * math.pi * k / segs) * rv, math.sin(2 * math.pi * k / segs) * rv))
                for k in range(segs)
            ])
        for i in range(len(rim_prof) - 1):
            for k in range(segs):
                kn = (k + 1) % segs
                f = bm.faces.new((rr[i][k], rr[i][kn], rr[i + 1][kn], rr[i + 1][k]))
                f.material_index = 1

        hub_r = r_rim * 0.25
        h_in = [bm.verts.new((sign * hw * 0.35, math.cos(2 * math.pi * k / 16) * hub_r, math.sin(2 * math.pi * k / 16) * hub_r)) for k in range(16)]
        h_out = [bm.verts.new((sign * hw * 0.82, math.cos(2 * math.pi * k / 16) * hub_r * 0.88, math.sin(2 * math.pi * k / 16) * hub_r * 0.88)) for k in range(16)]
        for k in range(16):
            kn = (k + 1) % 16
            f = bm.faces.new((h_in[k], h_in[kn], h_out[kn], h_out[k]))
            f.material_index = 1
        fc = bm.faces.new(h_out if sign < 0 else list(reversed(h_out)))
        fc.material_index = 1

        for s_idx in range(5):
            base_ang = 2.0 * math.pi * s_idx / 5.0
            for pair_off in (-0.15, 0.15):
                ang = base_ang + pair_off
                sp_len = r_rim * 0.72
                sp_r_mid = r_rim * 0.56
                add_box(
                    bm,
                    center=(sign * hw * 0.72, math.cos(ang) * sp_r_mid, math.sin(ang) * sp_r_mid),
                    size=(width * 0.14, sp_len, 0.028),
                    rot_euler=(ang, 0.0, 0.0),
                    mat_index=1,
                )

    elif style == "cybersuv":
        lobes = 7
        c_out = [
            bm.verts.new((sign * hw * 0.90, math.cos(2 * math.pi * k / (lobes * 2)) * r_rim * 0.32, math.sin(2 * math.pi * k / (lobes * 2)) * r_rim * 0.32))
            for k in range(lobes * 2)
        ]
        c_mid = [
            bm.verts.new((sign * hw * 0.86, math.cos(2 * math.pi * k / (lobes * 2)) * r_rim * (1.03 if k % 2 == 0 else 0.86), math.sin(2 * math.pi * k / (lobes * 2)) * r_rim * (1.03 if k % 2 == 0 else 0.86)))
            for k in range(lobes * 2)
        ]
        for k in range(lobes * 2):
            kn = (k + 1) % (lobes * 2)
            f = bm.faces.new((c_mid[k], c_mid[kn], c_out[kn], c_out[k]))
            f.material_index = 1
        fc = bm.faces.new(c_out if sign < 0 else list(reversed(c_out)))
        fc.material_index = 1

        for k in range(lobes):
            ang = 2.0 * math.pi * k / lobes
            sp_r = r_rim * 0.64
            add_box(
                bm,
                center=(sign * hw * 0.93, math.cos(ang) * sp_r, math.sin(ang) * sp_r),
                size=(width * 0.12, r_rim * 0.76, 0.052),
                rot_euler=(ang, 0.0, 0.0),
                mat_index=1,
            )

    obj = finalize_bmesh_to_object(
        bm,
        name,
        [tire_mat, rim_mat, brake_mat],
        smooth=(style != "cybersuv"),
        sharp_angle_deg=34.0,
        parent=parent,
    )
    obj.location = loc
    return obj


def wheel_arch_cutout_z(y, axles, base_sill_z):
    z = base_sill_z
    for y_axle, z_axle, arch_r in axles:
        dy = abs(y - y_axle)
        if dy < arch_r:
            arch_z = z_axle + math.sqrt(max(0.0, arch_r * arch_r - dy * dy))
            if arch_z > z:
                z = arch_z
    return z


def add_wheel_well_liners(bm, axles, track_x, wheel_w, mat_index=0):
    segs = 14
    for y_axle, z_axle, arch_r in axles:
        r_liner = arch_r * 0.97
        for side in (-1.0, 1.0):
            x_outer = side * (track_x + wheel_w * 0.30)
            x_inner = side * (track_x - wheel_w * 1.15)
            outer_pts = []
            inner_pts = []
            for k in range(segs + 1):
                a = math.pi * k / segs
                py = y_axle + math.cos(a) * r_liner
                pz = max(0.14, z_axle + math.sin(a) * r_liner)
                outer_pts.append(bm.verts.new((x_outer, py, pz)))
                inner_pts.append(bm.verts.new((x_inner, py, pz)))
            for k in range(segs):
                f = bm.faces.new((outer_pts[k], outer_pts[k + 1], inner_pts[k + 1], inner_pts[k]))
                f.material_index = mat_index
            f_back = bm.faces.new(inner_pts if side > 0 else list(reversed(inner_pts)))
            f_back.material_index = mat_index


def build_lofted_car_body(stations, axles, sill_z_fn, body_mat, name, parent, sharp_angle_deg=36.0):
    """Build compound-curved automotive lower body shell with smooth wheel-arch cutouts."""
    bm = bmesh.new()
    rings = []

    for st in stations:
        y = st["y"]
        z_sill = sill_z_fn(y, st["z_sill"])
        z_mid = max(st["z_mid"], z_sill + 0.05)
        z_belt = max(st["z_belt"], z_mid + 0.08)
        z_deck = st["z_deck"]

        arch_lift = max(0.0, z_sill - st["z_sill"])
        hw_sill = st["hw_sill"] + min(0.045, arch_lift * 0.12)
        hw_mid = st["hw_mid"]
        hw_belt = st["hw_belt"]
        hw_deck = st["hw_deck"]

        pts = [
            (-hw_sill * 0.78, y, st["z_sill"] - 0.02),
            (-hw_sill, y, z_sill),
            (-hw_mid, y, z_mid),
            (-hw_belt, y, z_belt),
            (-hw_deck, y, z_deck),
            (0.0, y, z_deck + st.get("crown", 0.024)),
            (hw_deck, y, z_deck),
            (hw_belt, y, z_belt),
            (hw_mid, y, z_mid),
            (hw_sill, y, z_sill),
            (hw_sill * 0.78, y, st["z_sill"] - 0.02),
        ]
        rings.append([bm.verts.new(p) for p in pts])

    n_pts = len(rings[0])
    for i in range(len(rings) - 1):
        r0, r1 = rings[i], rings[i + 1]
        for k in range(n_pts):
            kn = (k + 1) % n_pts
            bm.faces.new((r0[k], r1[k], r1[kn], r0[kn]))
    bm.faces.new(list(reversed(rings[0])))
    bm.faces.new(rings[-1])

    assign_box_uvs(bm, scale=0.45)
    return finalize_bmesh_to_object(bm, name, body_mat, smooth=True, sharp_angle_deg=sharp_angle_deg, parent=parent)


def build_canopy_loft(slices, glass_mat, name, parent, sharp_angle_deg=44.0):
    bm = bmesh.new()
    rings = []
    for y, hw_base, hw_roof, z_base, z_roof, crown in slices:
        pts = [
            (-hw_base, y, z_base),
            (-hw_base * 0.90 - hw_roof * 0.10, y, z_base + (z_roof - z_base) * 0.44),
            (-hw_roof, y, z_roof),
            (0.0, y, z_roof + crown),
            (hw_roof, y, z_roof),
            (hw_base * 0.90 + hw_roof * 0.10, y, z_base + (z_roof - z_base) * 0.44),
            (hw_base, y, z_base),
            (0.0, y, z_base - 0.02),
        ]
        rings.append([bm.verts.new(p) for p in pts])

    n_pts = len(rings[0])
    for i in range(len(rings) - 1):
        r0, r1 = rings[i], rings[i + 1]
        for k in range(n_pts):
            kn = (k + 1) % n_pts
            bm.faces.new((r0[k], r1[k], r1[kn], r0[kn]))
    bm.faces.new(list(reversed(rings[0])))
    bm.faces.new(rings[-1])
    return finalize_bmesh_to_object(bm, name, glass_mat, smooth=True, sharp_angle_deg=sharp_angle_deg, parent=parent)


def build_traffic_cybercab(mats):
    """
    Tesla Cybercab fastback robotaxi:
    length ~4.35m, width ~1.88m, height ~1.34m, facing +Y front / -Y rear, wheels at Z=0.
    """
    root = bpy.data.objects.new("TrafficCybercab", None)
    bpy.context.collection.objects.link(root)

    axles = [
        (1.34, 0.34, 0.40),
        (-1.32, 0.34, 0.41),
    ]

    # 20 dense stations (extra resolution around front & rear wheel arches for silky circular openings!)
    stations = [
        {"y": -2.17, "hw_sill": 0.68, "hw_mid": 0.78, "hw_belt": 0.79, "hw_deck": 0.72, "z_sill": 0.30, "z_mid": 0.56, "z_belt": 0.79, "z_deck": 0.81, "crown": 0.015},
        {"y": -2.02, "hw_sill": 0.78, "hw_mid": 0.88, "hw_belt": 0.87, "hw_deck": 0.77, "z_sill": 0.24, "z_mid": 0.56, "z_belt": 0.84, "z_deck": 0.88, "crown": 0.025},
        {"y": -1.78, "hw_sill": 0.86, "hw_mid": 0.94, "hw_belt": 0.91, "hw_deck": 0.79, "z_sill": 0.19, "z_mid": 0.56, "z_belt": 0.89, "z_deck": 0.96, "crown": 0.030},
        {"y": -1.64, "hw_sill": 0.89, "hw_mid": 0.95, "hw_belt": 0.92, "hw_deck": 0.80, "z_sill": 0.18, "z_mid": 0.58, "z_belt": 0.91, "z_deck": 0.99, "crown": 0.030},
        {"y": -1.48, "hw_sill": 0.91, "hw_mid": 0.96, "hw_belt": 0.93, "hw_deck": 0.80, "z_sill": 0.18, "z_mid": 0.60, "z_belt": 0.93, "z_deck": 1.01, "crown": 0.028},
        {"y": -1.32, "hw_sill": 0.91, "hw_mid": 0.96, "hw_belt": 0.94, "hw_deck": 0.80, "z_sill": 0.18, "z_mid": 0.60, "z_belt": 0.94, "z_deck": 1.02, "crown": 0.028},
        {"y": -1.14, "hw_sill": 0.91, "hw_mid": 0.95, "hw_belt": 0.93, "hw_deck": 0.80, "z_sill": 0.18, "z_mid": 0.59, "z_belt": 0.93, "z_deck": 1.01, "crown": 0.026},
        {"y": -0.96, "hw_sill": 0.89, "hw_mid": 0.94, "hw_belt": 0.92, "hw_deck": 0.78, "z_sill": 0.18, "z_mid": 0.56, "z_belt": 0.92, "z_deck": 0.98, "crown": 0.022},
        {"y": -0.45, "hw_sill": 0.87, "hw_mid": 0.92, "hw_belt": 0.90, "hw_deck": 0.77, "z_sill": 0.18, "z_mid": 0.52, "z_belt": 0.89, "z_deck": 0.94, "crown": 0.020},
        {"y": 0.25,  "hw_sill": 0.87, "hw_mid": 0.92, "hw_belt": 0.90, "hw_deck": 0.78, "z_sill": 0.18, "z_mid": 0.52, "z_belt": 0.87, "z_deck": 0.92, "crown": 0.022},
        {"y": 0.82,  "hw_sill": 0.88, "hw_mid": 0.93, "hw_belt": 0.90, "hw_deck": 0.79, "z_sill": 0.18, "z_mid": 0.52, "z_belt": 0.85, "z_deck": 0.89, "crown": 0.024},
        {"y": 1.02,  "hw_sill": 0.89, "hw_mid": 0.94, "hw_belt": 0.90, "hw_deck": 0.79, "z_sill": 0.18, "z_mid": 0.53, "z_belt": 0.83, "z_deck": 0.86, "crown": 0.022},
        {"y": 1.18,  "hw_sill": 0.89, "hw_mid": 0.94, "hw_belt": 0.90, "hw_deck": 0.78, "z_sill": 0.18, "z_mid": 0.53, "z_belt": 0.81, "z_deck": 0.84, "crown": 0.020},
        {"y": 1.34,  "hw_sill": 0.89, "hw_mid": 0.94, "hw_belt": 0.89, "hw_deck": 0.77, "z_sill": 0.18, "z_mid": 0.53, "z_belt": 0.79, "z_deck": 0.82, "crown": 0.018},
        {"y": 1.50,  "hw_sill": 0.88, "hw_mid": 0.93, "hw_belt": 0.88, "hw_deck": 0.76, "z_sill": 0.18, "z_mid": 0.51, "z_belt": 0.76, "z_deck": 0.79, "crown": 0.017},
        {"y": 1.68,  "hw_sill": 0.85, "hw_mid": 0.90, "hw_belt": 0.85, "hw_deck": 0.73, "z_sill": 0.19, "z_mid": 0.48, "z_belt": 0.72, "z_deck": 0.74, "crown": 0.015},
        {"y": 1.90,  "hw_sill": 0.79, "hw_mid": 0.84, "hw_belt": 0.79, "hw_deck": 0.67, "z_sill": 0.21, "z_mid": 0.46, "z_belt": 0.66, "z_deck": 0.68, "crown": 0.013},
        {"y": 2.09,  "hw_sill": 0.70, "hw_mid": 0.76, "hw_belt": 0.72, "hw_deck": 0.60, "z_sill": 0.23, "z_mid": 0.44, "z_belt": 0.61, "z_deck": 0.62, "crown": 0.010},
        {"y": 2.18,  "hw_sill": 0.56, "hw_mid": 0.65, "hw_belt": 0.62, "hw_deck": 0.52, "z_sill": 0.26, "z_mid": 0.42, "z_belt": 0.56, "z_deck": 0.57, "crown": 0.008},
    ]

    build_lofted_car_body(
        stations,
        axles,
        sill_z_fn=lambda y, zs: wheel_arch_cutout_z(y, axles, zs),
        body_mat=mats["cybercab_gold"],
        name="TrafficCybercab_Body",
        parent=root,
        sharp_angle_deg=35.0,
    )

    # Recessed glossy dark panoramic teardrop glass canopy
    canopy_slices = [
        (-1.82, 0.64, 0.44, 0.91, 0.97, 0.025),
        (-1.35, 0.73, 0.54, 0.95, 1.15, 0.044),
        (-0.82, 0.77, 0.61, 0.92, 1.28, 0.054),
        (-0.22, 0.78, 0.62, 0.90, 1.30, 0.042),
        (0.35,  0.77, 0.60, 0.88, 1.22, 0.038),
        (0.95,  0.75, 0.58, 0.85, 1.02, 0.028),
        (1.38,  0.71, 0.54, 0.80, 0.84, 0.016),
    ]
    build_canopy_loft(canopy_slices, mats["car_glass"], "TrafficCybercab_Glass", parent=root)

    # Trim: rockers, liners, tucked diffuser, rear fascia slot, license pocket, front chin vent
    bm_tr = bmesh.new()
    add_wheel_well_liners(bm_tr, axles, track_x=0.84, wheel_w=0.24)
    for sx in (-0.86, 0.86):
        add_box(bm_tr, (sx, 0.0, 0.165), (0.09, 1.84, 0.08))
    # Front chin aero splitter & dark recessed lower intake slit
    add_box(bm_tr, (0.0, 2.02, 0.21), (1.32, 0.30, 0.06))
    add_box(bm_tr, (0.0, 2.15, 0.33), (1.06, 0.06, 0.10))
    # Rear matte-black full-width taillight housing channel + recessed license plate pocket
    add_box(bm_tr, (0.0, -2.14, 0.72), (1.56, 0.07, 0.11))
    add_box(bm_tr, (0.0, -2.165, 0.48), (0.54, 0.04, 0.19))
    # Tucked aerodynamic rear diffuser (cleanly flush under Kammback tail!)
    add_box(bm_tr, (0.0, -1.94, 0.22), (1.36, 0.34, 0.12), rot_euler=(0.14, 0.0, 0.0))
    for fx in (-0.48, -0.24, 0.0, 0.24, 0.48):
        add_box(bm_tr, (fx, -2.01, 0.20), (0.024, 0.18, 0.10), rot_euler=(0.16, 0.0, 0.0))
    # Sleek Cybercab camera-wing mirrors
    for sx in (-1.0, 1.0):
        add_box(bm_tr, (sx * 0.93, 0.66, 0.89), (0.11, 0.085, 0.030), rot_euler=(0.0, 0.0, -sx * 0.25))
    finalize_bmesh_to_object(bm_tr, "TrafficCybercab_Trim", mats["car_trim"], smooth=False, sharp_angle_deg=None, parent=root)

    # Full-width glowing crimson rear LED blade at y=-2.16, z=0.72 + subtle lower red reflector bar
    bm_tl = bmesh.new()
    add_box(bm_tl, (0.0, -2.16, 0.72), (1.50, 0.030, 0.044))
    for sx in (-1.0, 1.0):
        add_box(bm_tl, (sx * 0.76, -2.11, 0.72), (0.038, 0.11, 0.042), rot_euler=(0.0, 0.0, sx * 0.32))
    add_box(bm_tl, (0.0, -2.172, 0.32), (1.06, 0.022, 0.020))
    finalize_bmesh_to_object(bm_tl, "TrafficCybercab_TailLED", mats["tail_led"], smooth=False, sharp_angle_deg=None, parent=root)

    # Front full-width crisp white DRL brow at y=+2.15, z=0.62
    bm_hl = bmesh.new()
    add_box(bm_hl, (0.0, 2.15, 0.62), (1.28, 0.032, 0.034))
    for sx in (-1.0, 1.0):
        add_box(bm_hl, (sx * 0.65, 2.09, 0.62), (0.040, 0.12, 0.032), rot_euler=(0.0, 0.0, -sx * 0.35))
    finalize_bmesh_to_object(bm_hl, "TrafficCybercab_HeadLED", mats["head_led"], smooth=False, sharp_angle_deg=None, parent=root)

    wheel_specs = [
        ("TrafficCybercab_Wheel_FL", (-0.84, 1.34, 0.34), True),
        ("TrafficCybercab_Wheel_FR", (0.84, 1.34, 0.34), False),
        ("TrafficCybercab_Wheel_RL", (-0.84, -1.32, 0.34), True),
        ("TrafficCybercab_Wheel_RR", (0.84, -1.32, 0.34), False),
    ]
    for wname, wloc, is_left in wheel_specs:
        build_wheel(
            wname, radius=0.34, width=0.24,
            tire_mat=mats["tire"], rim_mat=mats["cybercab_aero_rim"], brake_mat=mats["car_trim"],
            style="cybercab", is_left=is_left, parent=root, loc=wloc,
        )

    create_shadow_plane("TrafficCybercab_Shadow", 2.2, 4.7, mats["shadow"], parent=root, z=0.015)
    return root


def build_traffic_sedan(mats):
    """
    Wide-stance futuristic sport EV sedan (Model S / Lucid Air silhouette):
    length ~4.85m, width ~1.94m, height ~1.38m, facing +Y front / -Y rear, wheels at Z=0.
    """
    root = bpy.data.objects.new("TrafficSedan", None)
    bpy.context.collection.objects.link(root)

    axles = [
        (1.48, 0.35, 0.42),
        (-1.44, 0.35, 0.43),
    ]

    # 19 sculpted stations with smooth wheel arches & athletic tapered rear bumper
    stations = [
        {"y": -2.42, "hw_sill": 0.70, "hw_mid": 0.82, "hw_belt": 0.83, "hw_deck": 0.75, "z_sill": 0.28, "z_mid": 0.56, "z_belt": 0.81, "z_deck": 0.84, "crown": 0.016},
        {"y": -2.24, "hw_sill": 0.80, "hw_mid": 0.91, "hw_belt": 0.90, "hw_deck": 0.80, "z_sill": 0.22, "z_mid": 0.56, "z_belt": 0.86, "z_deck": 0.91, "crown": 0.020},
        {"y": -1.96, "hw_sill": 0.88, "hw_mid": 0.95, "hw_belt": 0.93, "hw_deck": 0.81, "z_sill": 0.19, "z_mid": 0.56, "z_belt": 0.90, "z_deck": 0.95, "crown": 0.022},
        {"y": -1.78, "hw_sill": 0.91, "hw_mid": 0.97, "hw_belt": 0.94, "hw_deck": 0.82, "z_sill": 0.18, "z_mid": 0.58, "z_belt": 0.92, "z_deck": 0.97, "crown": 0.022},
        {"y": -1.60, "hw_sill": 0.92, "hw_mid": 0.97, "hw_belt": 0.95, "hw_deck": 0.82, "z_sill": 0.18, "z_mid": 0.59, "z_belt": 0.93, "z_deck": 0.98, "crown": 0.022},
        {"y": -1.44, "hw_sill": 0.93, "hw_mid": 0.97, "hw_belt": 0.95, "hw_deck": 0.82, "z_sill": 0.18, "z_mid": 0.60, "z_belt": 0.94, "z_deck": 0.98, "crown": 0.022},
        {"y": -1.24, "hw_sill": 0.92, "hw_mid": 0.96, "hw_belt": 0.94, "hw_deck": 0.81, "z_sill": 0.18, "z_mid": 0.58, "z_belt": 0.93, "z_deck": 0.97, "crown": 0.020},
        {"y": -1.04, "hw_sill": 0.91, "hw_mid": 0.95, "hw_belt": 0.93, "hw_deck": 0.80, "z_sill": 0.18, "z_mid": 0.55, "z_belt": 0.92, "z_deck": 0.96, "crown": 0.020},
        {"y": -0.45, "hw_sill": 0.90, "hw_mid": 0.95, "hw_belt": 0.92, "hw_deck": 0.80, "z_sill": 0.18, "z_mid": 0.54, "z_belt": 0.90, "z_deck": 0.94, "crown": 0.020},
        {"y": 0.25,  "hw_sill": 0.90, "hw_mid": 0.95, "hw_belt": 0.92, "hw_deck": 0.80, "z_sill": 0.18, "z_mid": 0.54, "z_belt": 0.88, "z_deck": 0.92, "crown": 0.020},
        {"y": 0.85,  "hw_sill": 0.91, "hw_mid": 0.95, "hw_belt": 0.92, "hw_deck": 0.81, "z_sill": 0.18, "z_mid": 0.54, "z_belt": 0.86, "z_deck": 0.90, "crown": 0.022},
        {"y": 1.15,  "hw_sill": 0.92, "hw_mid": 0.96, "hw_belt": 0.92, "hw_deck": 0.81, "z_sill": 0.18, "z_mid": 0.54, "z_belt": 0.85, "z_deck": 0.88, "crown": 0.022},
        {"y": 1.32,  "hw_sill": 0.92, "hw_mid": 0.96, "hw_belt": 0.92, "hw_deck": 0.80, "z_sill": 0.18, "z_mid": 0.54, "z_belt": 0.83, "z_deck": 0.86, "crown": 0.020},
        {"y": 1.48,  "hw_sill": 0.92, "hw_mid": 0.96, "hw_belt": 0.91, "hw_deck": 0.79, "z_sill": 0.18, "z_mid": 0.54, "z_belt": 0.81, "z_deck": 0.84, "crown": 0.020},
        {"y": 1.66,  "hw_sill": 0.91, "hw_mid": 0.95, "hw_belt": 0.90, "hw_deck": 0.77, "z_sill": 0.18, "z_mid": 0.52, "z_belt": 0.78, "z_deck": 0.80, "crown": 0.018},
        {"y": 1.88,  "hw_sill": 0.87, "hw_mid": 0.92, "hw_belt": 0.87, "hw_deck": 0.74, "z_sill": 0.20, "z_mid": 0.49, "z_belt": 0.74, "z_deck": 0.76, "crown": 0.016},
        {"y": 2.14,  "hw_sill": 0.80, "hw_mid": 0.86, "hw_belt": 0.81, "hw_deck": 0.68, "z_sill": 0.21, "z_mid": 0.46, "z_belt": 0.68, "z_deck": 0.69, "crown": 0.014},
        {"y": 2.34,  "hw_sill": 0.70, "hw_mid": 0.77, "hw_belt": 0.73, "hw_deck": 0.61, "z_sill": 0.24, "z_mid": 0.44, "z_belt": 0.60, "z_deck": 0.61, "crown": 0.010},
        {"y": 2.43,  "hw_sill": 0.55, "hw_mid": 0.65, "hw_belt": 0.61, "hw_deck": 0.51, "z_sill": 0.26, "z_mid": 0.42, "z_belt": 0.55, "z_deck": 0.56, "crown": 0.008},
    ]

    build_lofted_car_body(
        stations,
        axles,
        sill_z_fn=lambda y, zs: wheel_arch_cutout_z(y, axles, zs),
        body_mat=mats["sedan_paint"],
        name="TrafficSedan_Body",
        parent=root,
        sharp_angle_deg=35.0,
    )

    canopy_slices = [
        (-1.86, 0.70, 0.50, 0.93, 0.98, 0.022),
        (-1.38, 0.76, 0.58, 0.95, 1.18, 0.035),
        (-0.80, 0.80, 0.64, 0.92, 1.33, 0.042),
        (-0.08, 0.81, 0.65, 0.90, 1.34, 0.040),
        (0.45,  0.80, 0.63, 0.88, 1.28, 0.036),
        (0.95,  0.78, 0.60, 0.87, 1.07, 0.028),
        (1.34,  0.74, 0.56, 0.84, 0.88, 0.016),
    ]
    build_canopy_loft(canopy_slices, mats["car_glass"], "TrafficSedan_Glass", parent=root)

    # Trim: FLUSH A/B/C pillars tracing the exact canopy coordinates (ZERO floating sticks!),
    # mirrors, tucked sport rear diffuser, lip spoiler, front splitter, recessed light housings!
    bm_tr = bmesh.new()
    add_wheel_well_liners(bm_tr, axles, track_x=0.85, wheel_w=0.26)
    for sx in (-0.88, 0.88):
        add_box(bm_tr, (sx, 0.0, 0.165), (0.09, 2.12, 0.08))
    add_box(bm_tr, (0.0, 2.28, 0.21), (1.46, 0.28, 0.06))
    add_box(bm_tr, (0.0, 2.39, 0.34), (1.12, 0.06, 0.13))

    # FLUSH A-pillar, roof-rail arch, B-pillar & C-pillar tracing exact canopy edges!
    for sx in (-1.0, 1.0):
        # Continuous sleek dark arch from cowl -> A-pillar -> roof rail -> C-pillar -> deck
        arch_pts = [
            (sx * 0.72,  1.30, 0.87),
            (sx * 0.62,  0.94, 1.07),
            (sx * 0.64,  0.45, 1.28),
            (sx * 0.66, -0.08, 1.34),
            (sx * 0.65, -0.80, 1.33),
            (sx * 0.60, -1.36, 1.18),
            (sx * 0.55, -1.78, 0.98),
        ]
        for j in range(len(arch_pts) - 1):
            add_strut(bm_tr, arch_pts[j], arch_pts[j + 1], radius_x=0.026, radius_z=0.024)
        # Flush B-pillar connecting side beltline up to roof arch
        add_strut(bm_tr, (sx * 0.805, -0.10, 0.90), (sx * 0.66, -0.10, 1.33), radius_x=0.022, radius_z=0.036)
        # Sleek sculpted side mirrors
        add_box(bm_tr, (sx * 0.97, 0.78, 0.91), (0.15, 0.11, 0.055), rot_euler=(0.0, 0.0, -sx * 0.22))
        add_box(bm_tr, (sx * 0.88, 0.80, 0.88), (0.08, 0.05, 0.035))
        # Recessed dark front headlight bezels
        add_box(bm_tr, (sx * 0.58, 2.33, 0.58), (0.34, 0.07, 0.075), rot_euler=(0.0, 0.0, -sx * 0.26))

    # Integrated matte-black rear trunk lip spoiler
    add_box(bm_tr, (0.0, -2.37, 0.86), (1.42, 0.085, 0.026), rot_euler=(-0.12, 0.0, 0.0))
    # Rear black taillight channel + recessed license pocket + CLEANLY TUCKED rear diffuser!
    add_box(bm_tr, (0.0, -2.39, 0.73), (1.62, 0.07, 0.12))
    add_box(bm_tr, (0.0, -2.415, 0.48), (0.56, 0.04, 0.19))
    add_box(bm_tr, (0.0, -2.18, 0.22), (1.48, 0.34, 0.14), rot_euler=(0.14, 0.0, 0.0))
    for fx in (-0.54, -0.30, -0.09, 0.09, 0.30, 0.54):
        add_box(bm_tr, (fx, -2.26, 0.20), (0.025, 0.18, 0.11), rot_euler=(0.15, 0.0, 0.0))
    finalize_bmesh_to_object(bm_tr, "TrafficSedan_Trim", mats["car_trim"], smooth=False, sharp_angle_deg=None, parent=root)

    # Twin-wing sculpted glowing crimson LED tailbar
    bm_tl = bmesh.new()
    add_box(bm_tl, (0.0, -2.415, 0.735), (1.56, 0.028, 0.028))
    for sx in (-1.0, 1.0):
        add_box(bm_tl, (sx * 0.64, -2.41, 0.75), (0.36, 0.036, 0.056))
        add_box(bm_tl, (sx * 0.80, -2.34, 0.745), (0.048, 0.16, 0.052), rot_euler=(0.0, 0.0, sx * 0.30))
        add_box(bm_tl, (sx * 0.62, -2.41, 0.69), (0.26, 0.028, 0.020))
    finalize_bmesh_to_object(bm_tl, "TrafficSedan_TailLED", mats["tail_led"], smooth=False, sharp_angle_deg=None, parent=root)

    # Dual crisp flush swept-back front LED headlights (tucked neatly inside nose contour!)
    bm_hl = bmesh.new()
    for sx in (-1.0, 1.0):
        add_box(bm_hl, (sx * 0.57, 2.365, 0.585), (0.32, 0.040, 0.042), rot_euler=(0.0, 0.0, -sx * 0.26))
        add_box(bm_hl, (sx * 0.73, 2.28, 0.60), (0.045, 0.14, 0.036), rot_euler=(0.0, 0.0, -sx * 0.44))
    finalize_bmesh_to_object(bm_hl, "TrafficSedan_HeadLED", mats["head_led"], smooth=False, sharp_angle_deg=None, parent=root)

    wheel_specs = [
        ("TrafficSedan_Wheel_FL", (-0.85, 1.48, 0.35), True),
        ("TrafficSedan_Wheel_FR", (0.85, 1.48, 0.35), False),
        ("TrafficSedan_Wheel_RL", (-0.85, -1.44, 0.35), True),
        ("TrafficSedan_Wheel_RR", (0.85, -1.44, 0.35), False),
    ]
    for wname, wloc, is_left in wheel_specs:
        build_wheel(
            wname, radius=0.35, width=0.26,
            tire_mat=mats["tire"], rim_mat=mats["sedan_alloy_rim"], brake_mat=mats["car_trim"],
            style="sedan", is_left=is_left, parent=root, loc=wloc,
        )

    create_shadow_plane("TrafficSedan_Shadow", 2.3, 5.2, mats["shadow"], parent=root, z=0.015)
    return root


def build_traffic_cybersuv(mats):
    """
    Iconic origami faceted stainless-steel EV truck (Cybertruck silhouette):
    length ~5.20m, width ~2.02m, height ~1.72m, flat-shaded crisp creases,
    facing +Y front / -Y rear, wheels at Z=0.
    """
    root = bpy.data.objects.new("TrafficCyberSUV", None)
    bpy.context.collection.objects.link(root)

    axles = [
        (1.64, 0.42, 0.50),
        (-1.62, 0.42, 0.50),
    ]

    # 1. Origami faceted stainless-steel body with trapezoidal wheel-arch cutouts!
    bm = bmesh.new()
    # Dense enough around front (+1.64) and rear (-1.62) axles to form crisp Cybertruck trapezoidal arches!
    body_stations = [
        (-2.58, 0.92, 0.99, 0.93, 0.40, 1.02, 1.24),
        (-2.14, 0.94, 1.00, 0.92, 0.36, 1.04, 1.32),
        (-1.90, 0.94, 1.01, 0.91, 0.85, 1.05, 1.36),  # rear arch rear top corner
        (-1.34, 0.94, 1.01, 0.89, 0.85, 1.06, 1.46),  # rear arch front top corner
        (-1.10, 0.95, 1.01, 0.87, 0.34, 1.07, 1.49),
        (0.18,  0.94, 1.01, 0.72, 0.34, 1.11, 1.72),  # SHARP ROOF APEX (1.72m!)
        (1.12,  0.94, 1.01, 0.86, 0.34, 1.13, 1.38),
        (1.36,  0.94, 1.01, 0.89, 0.85, 1.13, 1.29),  # front arch rear top corner
        (1.92,  0.93, 1.00, 0.92, 0.85, 1.10, 1.13),  # front arch front top corner
        (2.18,  0.92, 0.99, 0.92, 0.36, 1.05, 1.07),
        (2.58,  0.86, 0.95, 0.88, 0.42, 0.95, 0.97),
    ]

    rings = []
    for y, hw_b, hw_c, hw_u, z_b, z_c, z_u in body_stations:
        pts = [
            (-hw_b * 0.84, y, 0.32),
            (-hw_b, y, z_b),
            (-hw_c, y, z_c),
            (-hw_u, y, z_u),
            (hw_u, y, z_u),
            (hw_c, y, z_c),
            (hw_b, y, z_b),
            (hw_b * 0.84, y, 0.32),
        ]
        rings.append([bm.verts.new(p) for p in pts])

    n_pts = len(rings[0])
    for i in range(len(rings) - 1):
        r0, r1 = rings[i], rings[i + 1]
        for k in range(n_pts):
            kn = (k + 1) % n_pts
            bm.faces.new((r0[k], r1[k], r1[kn], r0[kn]))
    bm.faces.new(list(reversed(rings[0])))
    bm.faces.new(rings[-1])

    assign_box_uvs(bm, scale=0.35)
    finalize_bmesh_to_object(bm, "TrafficCyberSUV_Body", mats["cyber_steel"], smooth=False, sharp_angle_deg=None, parent=root)

    # 2. Dark angular triangular greenhouse glass
    bm_gl = bmesh.new()
    bm_gl.faces.new([
        bm_gl.verts.new((-0.87, 1.63, 1.205)),
        bm_gl.verts.new((0.87, 1.63, 1.205)),
        bm_gl.verts.new((0.70, 0.19, 1.732)),
        bm_gl.verts.new((-0.70, 0.19, 1.732)),
    ])
    bm_gl.faces.new([
        bm_gl.verts.new((-0.70, 0.19, 1.732)),
        bm_gl.verts.new((0.70, 0.19, 1.732)),
        bm_gl.verts.new((0.79, -0.68, 1.585)),
        bm_gl.verts.new((-0.79, -0.68, 1.585)),
    ])
    for sx in (-1.0, 1.0):
        sw_pts = [
            bm_gl.verts.new((sx * 0.995, 1.48, 1.15)),
            bm_gl.verts.new((sx * 0.995, -0.96, 1.10)),
            bm_gl.verts.new((sx * 0.855, -0.96, 1.49)),
            bm_gl.verts.new((sx * 0.725, 0.18, 1.695)),
            bm_gl.verts.new((sx * 0.885, 1.22, 1.32)),
        ]
        bm_gl.faces.new(sw_pts if sx > 0 else list(reversed(sw_pts)))
    bmesh.ops.solidify(bm_gl, geom=list(bm_gl.faces), thickness=0.024)
    finalize_bmesh_to_object(bm_gl, "TrafficCyberSUV_Glass", mats["car_glass"], smooth=False, sharp_angle_deg=None, parent=root)

    # 3. Trim: Sloped ribbed tonneau bed cover, trapezoidal fender flares, flush B/C window dividers, heavy bumpers!
    bm_tr = bmesh.new()
    add_wheel_well_liners(bm_tr, axles, track_x=0.88, wheel_w=0.30)

    tonneau_len = 1.92
    tonneau_pitch = math.atan2(1.245 - 1.57, 1.87)
    add_box(bm_tr, (0.0, -1.61, 1.41), (1.60, tonneau_len, 0.045), rot_euler=(-tonneau_pitch, 0.0, 0.0))
    for r_i in range(11):
        t = (r_i + 0.5) / 11.0
        ry = -0.72 - t * 1.78
        rz = 1.575 - t * 0.31
        rw = 1.54 + t * 0.16
        add_box(bm_tr, (0.0, ry, rz), (rw, 0.065, 0.032), rot_euler=(-tonneau_pitch, 0.0, 0.0))

    for y_ax, z_ax, _ in axles:
        for sx in (-1.0, 1.0):
            add_box(bm_tr, (sx * 0.99, y_ax, z_ax + 0.49), (0.14, 0.62, 0.085))
            add_box(bm_tr, (sx * 0.99, y_ax + 0.42, z_ax + 0.25), (0.14, 0.09, 0.54), rot_euler=(0.44, 0.0, 0.0))
            add_box(bm_tr, (sx * 0.99, y_ax - 0.42, z_ax + 0.25), (0.14, 0.09, 0.54), rot_euler=(-0.44, 0.0, 0.0))

    # Flush matte-black B-pillar & C-pillar vertical window dividers on side greenhouse
    for sx in (-1.0, 1.0):
        add_strut(bm_tr, (sx * 1.005, 0.18, 1.13), (sx * 0.735, 0.18, 1.70), radius_x=0.018, radius_z=0.034)
        add_strut(bm_tr, (sx * 1.005, -0.58, 1.11), (sx * 0.825, -0.58, 1.56), radius_x=0.018, radius_z=0.030)

    for sx in (-0.95, 0.95):
        add_box(bm_tr, (sx, 0.0, 0.32), (0.12, 2.26, 0.14))
    # Front angular heavy bumper, recessed lower intake slot & skid plate
    add_box(bm_tr, (0.0, 2.57, 0.48), (1.92, 0.22, 0.26), rot_euler=(0.14, 0.0, 0.0))
    add_box(bm_tr, (0.0, 2.60, 0.72), (1.68, 0.06, 0.06))
    add_box(bm_tr, (0.0, 2.48, 0.32), (1.60, 0.30, 0.10), rot_euler=(0.30, 0.0, 0.0))
    # Rear heavy bumper step + recessed license pocket + black tailgate light channel
    add_box(bm_tr, (0.0, -2.57, 0.46), (1.94, 0.22, 0.28))
    add_box(bm_tr, (0.0, -2.59, 0.68), (0.52, 0.06, 0.22))
    add_box(bm_tr, (0.0, -2.58, 1.21), (1.90, 0.06, 0.085))
    for sx in (-1.0, 1.0):
        add_box(bm_tr, (sx * 1.06, 1.05, 1.15), (0.18, 0.13, 0.095), rot_euler=(0.0, 0.0, -sx * 0.25))
    finalize_bmesh_to_object(bm_tr, "TrafficCyberSUV_Trim", mats["car_trim"], smooth=False, sharp_angle_deg=None, parent=root)

    # 4. Razor-thin full-width glowing crimson rear LED bar
    bm_tl = bmesh.new()
    add_box(bm_tl, (0.0, -2.60, 1.21), (1.86, 0.032, 0.042))
    for sx in (-1.0, 1.0):
        add_box(bm_tl, (sx * 0.94, -2.54, 1.21), (0.03, 0.11, 0.040))
    finalize_bmesh_to_object(bm_tl, "TrafficCyberSUV_TailLED", mats["tail_led"], smooth=False, sharp_angle_deg=None, parent=root)

    # 5. Razor-thin full-width front white LED lightbar
    bm_hl = bmesh.new()
    add_box(bm_hl, (0.0, 2.60, 0.955), (1.84, 0.035, 0.042))
    finalize_bmesh_to_object(bm_hl, "TrafficCyberSUV_HeadLED", mats["head_led"], smooth=False, sharp_angle_deg=None, parent=root)

    wheel_specs = [
        ("TrafficCyberSUV_Wheel_FL", (-0.88, 1.64, 0.42), True),
        ("TrafficCyberSUV_Wheel_FR", (0.88, 1.64, 0.42), False),
        ("TrafficCyberSUV_Wheel_RL", (-0.88, -1.62, 0.42), True),
        ("TrafficCyberSUV_Wheel_RR", (0.88, -1.62, 0.42), False),
    ]
    for wname, wloc, is_left in wheel_specs:
        build_wheel(
            wname, radius=0.42, width=0.30,
            tire_mat=mats["tire"], rim_mat=mats["cybersuv_aero_rim"], brake_mat=mats["car_trim"],
            style="cybersuv", is_left=is_left, parent=root, loc=wloc,
        )

    create_shadow_plane("TrafficCyberSUV_Shadow", 2.4, 5.6, mats["shadow"], parent=root, z=0.015)
    return root


# =============================================================================
# PART 4: ULTRA-REALISTIC CALIFORNIA FAN PALMS (PalmTreeA, PalmTreeB)
# =============================================================================

def build_palm_tree(name, height, lean_x, lean_y, seed, trunk_mat, skirt_mat, frond_mat):
    """
    California Fan Palm (Washingtonia robusta):
    - Curved organic trunk (24 height segs, 12 radial segs, flared base, ring undulations,
      clean cylindrical UVs u=0..1, v=0..8 mapped to palm-bark.png)
    - Shaggy dried golden-brown palm frond skirt / petticoat (26 overlapping weathered blades)
    - Lush multi-tiered fountain-burst crown (36 arched V-folded gently twisted fronds across 4 tiers
      with exact clean UVs u=0..1, v=0..1 mapped to palm-frond-rgba.png!)
    """
    rng = random.Random(seed)
    root = bpy.data.objects.new(name, None)
    bpy.context.collection.objects.link(root)

    # 1. Curved organic ringed trunk with ZERO-SEAM cylindrical UVs (u=0..1, v=0..8)
    bm_t = bmesh.new()
    uv_t = bm_t.loops.layers.uv.verify()
    segs_z = 24
    segs_r = 12
    rings = []
    centers = []

    for i in range(segs_z + 1):
        t = i / segs_z
        z = height * t
        curve = (t ** 1.48) - 0.12 * math.sin(t * math.pi) * t
        x = lean_x * curve
        y = lean_y * curve
        centers.append(Vector((x, y, z)))

        r_base = 0.25 * (1.0 - 0.36 * t) + 0.14 * math.exp(-t * 6.5) + 0.045 * math.exp(-((1.0 - t) * 9.0) ** 2)
        r = r_base * (1.0 + 0.032 * math.sin(i * 2.9 + seed))

        dt = 0.02
        t1 = min(1.0, t + dt)
        t0 = max(0.0, t - dt)
        c1 = (t1 ** 1.48) - 0.12 * math.sin(t1 * math.pi) * t1
        c0 = (t0 ** 1.48) - 0.12 * math.sin(t0 * math.pi) * t0
        tang = Vector((lean_x * (c1 - c0), lean_y * (c1 - c0), height * (t1 - t0))).normalized()
        up_ref = Vector((1.0, 0.0, 0.0)) if abs(tang.x) < 0.8 else Vector((0.0, 1.0, 0.0))
        bx = tang.cross(up_ref).normalized()
        by = tang.cross(bx).normalized()

        ring = []
        for k in range(segs_r):
            a = 2.0 * math.pi * k / segs_r
            pos = Vector((x, y, z)) + (bx * math.cos(a) + by * math.sin(a)) * r
            ring.append(bm_t.verts.new(pos))
        rings.append(ring)

    v_tiles = 8.0
    for i in range(segs_z):
        v0 = (i / segs_z) * v_tiles
        v1 = ((i + 1) / segs_z) * v_tiles
        for k in range(segs_r):
            kn = (k + 1) % segs_r
            u0 = k / segs_r
            u1 = (k + 1) / segs_r
            f = bm_t.faces.new((rings[i][k], rings[i][kn], rings[i + 1][kn], rings[i + 1][k]))
            for loop, uv in zip(f.loops, ((u0, v0), (u1, v0), (u1, v1), (u0, v1))):
                loop[uv_t].uv = uv

    bm_t.faces.new(list(reversed(rings[0])))
    bm_t.faces.new(rings[-1])
    finalize_bmesh_to_object(bm_t, f"{name}_Trunk", trunk_mat, smooth=True, sharp_angle_deg=None, parent=root)

    top_pos = centers[-1]

    # 2. Rich shaggy dried golden-brown palm frond skirt / petticoat (26 overlapping downturned blades in 3 rings)
    bm_sk = bmesh.new()
    skirt_rings = [
        (10, 0.14, 1.05, 0.48),   # upper flared skirt layer tucked right under green crown
        (9,  0.55, 1.00, 0.40),   # mid shaggy thatch layer
        (7,  0.98, 0.88, 0.32),   # lower ragged dried fronds hugging upper 1.5m of trunk
    ]
    for r_i, (count, z_drop, blade_len, flare) in enumerate(skirt_rings):
        for idx in range(count):
            az = (2.0 * math.pi * idx / count) + r_i * 0.34 + rng.uniform(-0.15, 0.15)
            t_sk = max(0.0, 1.0 - z_drop / height)
            seg_f = t_sk * segs_z
            s_i = min(segs_z - 1, int(seg_f))
            s_frac = seg_f - s_i
            base_c = centers[s_i].lerp(centers[s_i + 1], s_frac)

            dir_xy = Vector((math.cos(az), math.sin(az), 0.0))
            perp_xy = Vector((-math.sin(az), math.cos(az), 0.0))
            b_len = blade_len * rng.uniform(0.84, 1.18)
            b_w = rng.uniform(0.18, 0.27)
            b_flare = flare * rng.uniform(0.84, 1.16)

            rows = []
            for s in range(5):
                u = s / 4.0
                r_off = 0.19 + b_flare * math.sin(u * math.pi * 0.58) + 0.06 * u
                z_off = -u * b_len - 0.14 * (u ** 2)
                w = b_w * (0.48 + 0.82 * math.sin(u * math.pi * 0.78)) * (1.0 - 0.52 * (u ** 2.1))
                c_pt = base_c + dir_xy * r_off + Vector((0.0, 0.0, z_off))
                vl = bm_sk.verts.new(c_pt - perp_xy * w - dir_xy * (w * 0.25))
                vc = bm_sk.verts.new(c_pt + dir_xy * 0.05)
                vr = bm_sk.verts.new(c_pt + perp_xy * w - dir_xy * (w * 0.25))
                rows.append((vl, vc, vr))
            for s in range(4):
                l0, c0, r0 = rows[s]
                l1, c1, r1 = rows[s + 1]
                bm_sk.faces.new((l0, c0, c1, l1))
                bm_sk.faces.new((c0, r0, r1, c1))

    assign_box_uvs(bm_sk, scale=1.0)
    finalize_bmesh_to_object(bm_sk, f"{name}_Skirt", skirt_mat, smooth=False, sharp_angle_deg=None, parent=root)

    # 3. Full lush 4-tier California Fan Palm fountain crown: 36 arched V-folded gently twisted fronds!
    bm_f = bmesh.new()
    uv_f = bm_f.loops.layers.uv.verify()

    # 9 + 10 + 10 + 7 = 36 lush full fronds forming an iconic California silhouette!
    tiers = [
        # (count, pitch_rad, length_m, width_m, droop_factor, z_offset)
        (9,  0.10, 3.25, 1.82, -0.82, -0.18),  # drooping lower umbrella fronds
        (10, 0.44, 3.65, 1.98, -0.62, -0.02),  # wide cascading horizontal mid fronds
        (10, 0.82, 3.30, 1.84, -0.44,  0.10),  # soaring graceful arched upper fronds
        (7,  1.15, 2.55, 1.52, -0.26,  0.18),  # central curving crown spears
    ]

    f_segs_v = 10
    u_coords = (0.0, 0.25, 0.50, 0.75, 1.0)

    for tier_idx, (count, pitch_base, length_base, width_base, droop_amt, z_tier) in enumerate(tiers):
        az_offset = tier_idx * 0.47 + rng.uniform(0.0, 0.35)
        for idx in range(count):
            az = az_offset + (2.0 * math.pi * idx / count) + rng.uniform(-0.15, 0.15)
            pitch = pitch_base + rng.uniform(-0.10, 0.10)
            flen = length_base * rng.uniform(0.88, 1.12)
            fwidth = width_base * rng.uniform(0.90, 1.12)
            twist_max = rng.uniform(-0.36, 0.36)
            side_curve = rng.uniform(-0.18, 0.18)

            rad_dir = Vector((math.cos(az), math.sin(az), 0.0))
            lat_dir = Vector((-math.sin(az), math.cos(az), 0.0))
            origin = top_pos + Vector((0.0, 0.0, z_tier)) + rad_dir * 0.05

            spine = []
            for s in range(f_segs_v + 1):
                v = s / f_segs_v
                dist = flen * v
                r_off = math.cos(pitch) * dist * (1.0 - 0.08 * (v ** 1.6))
                z_off = math.sin(pitch) * dist + droop_amt * (v ** 2.0) * flen
                lat_sway = side_curve * (v ** 1.8) * flen * 0.22
                spine.append(origin + rad_dir * r_off + lat_dir * lat_sway + Vector((0.0, 0.0, z_off)))

            grid_verts = []
            for s in range(f_segs_v + 1):
                v = s / f_segs_v
                if s == 0:
                    tang = (spine[1] - spine[0]).normalized()
                elif s == f_segs_v:
                    tang = (spine[s] - spine[s - 1]).normalized()
                else:
                    tang = (spine[s + 1] - spine[s - 1]).normalized()

                right = tang.cross(Vector((0.0, 0.0, 1.0)))
                if right.length < 1e-4:
                    right = lat_dir.copy()
                else:
                    right.normalize()
                up_loc = right.cross(tang).normalized()

                tw = twist_max * (v ** 1.2)
                ct, st_w = math.cos(tw), math.sin(tw)
                right_tw = right * ct + up_loc * st_w
                up_tw = up_loc * ct - right * st_w

                ribbon_scale = 0.72 + 0.34 * math.sin(v * math.pi * 0.85 + 0.22)
                half_w = fwidth * 0.5 * ribbon_scale

                row = []
                for u in u_coords:
                    x_norm = (u - 0.5) * 2.0
                    abs_x = abs(x_norm)
                    fold_z = -0.19 * half_w * (abs_x ** 1.25) + 0.04 * (1.0 - abs_x)
                    pt = spine[s] + right_tw * (x_norm * half_w) + up_tw * fold_z
                    row.append(bm_f.verts.new(pt))
                grid_verts.append(row)

            for s in range(f_segs_v):
                v0 = s / f_segs_v
                v1 = (s + 1) / f_segs_v
                for c in range(len(u_coords) - 1):
                    u0 = u_coords[c]
                    u1 = u_coords[c + 1]
                    f = bm_f.faces.new((
                        grid_verts[s][c],
                        grid_verts[s][c + 1],
                        grid_verts[s + 1][c + 1],
                        grid_verts[s + 1][c],
                    ))
                    for loop, uv in zip(f.loops, ((u0, v0), (u1, v0), (u1, v1), (u0, v1))):
                        loop[uv_f].uv = uv

    finalize_bmesh_to_object(bm_f, f"{name}_Crown", frond_mat, smooth=True, sharp_angle_deg=None, parent=root)
    return root


# =============================================================================
# PART 5: COASTAL CALIFORNIA CLIFFSIDE ENVIRONMENT PROPS
# =============================================================================

def add_tapered_branch(bm, points, radii, segs=7):
    rings = []
    n_pts = len(points)
    for i, (pt, rad) in enumerate(zip(points, radii)):
        if i == 0:
            tang = (points[1] - points[0]).normalized()
        elif i == n_pts - 1:
            tang = (points[i] - points[i - 1]).normalized()
        else:
            tang = (points[i + 1] - points[i - 1]).normalized()
        ref = Vector((1.0, 0.0, 0.0)) if abs(tang.x) < 0.8 else Vector((0.0, 1.0, 0.0))
        bx = tang.cross(ref).normalized()
        by = tang.cross(bx).normalized()
        ring = []
        for k in range(segs):
            a = 2.0 * math.pi * k / segs
            ring.append(bm.verts.new(pt + (bx * math.cos(a) + by * math.sin(a)) * rad))
        rings.append(ring)
    for i in range(n_pts - 1):
        for k in range(segs):
            kn = (k + 1) % segs
            bm.faces.new((rings[i][k], rings[i][kn], rings[i + 1][kn], rings[i + 1][k]))
    bm.faces.new(list(reversed(rings[0])))
    bm.faces.new(rings[-1])


def add_organic_needle_tuft(bm, center, rx, ry, rz, rot_euler, rng, mat_index=0):
    """Voluminous ruffled angular botanical bough clump (craggy billowing canopy, NOT flat pancakes or smooth spheres!)."""
    n_rim = 10
    rot_m = Euler(rot_euler, "XYZ").to_matrix()

    top_c = bm.verts.new(center + rot_m @ Vector((rng.uniform(-0.10, 0.10) * rx, rng.uniform(-0.10, 0.10) * ry, rz * rng.uniform(0.95, 1.22))))
    bot_c = bm.verts.new(center + rot_m @ Vector((0.0, 0.0, -rz * rng.uniform(0.45, 0.68))))

    rim_upper = []
    rim_outer = []
    for k in range(n_rim):
        a = 2.0 * math.pi * k / n_rim + rng.uniform(-0.18, 0.18)
        r_jit = rng.uniform(0.74, 1.26)
        ca, sa = math.cos(a), math.sin(a)
        p_out = Vector((ca * rx * r_jit, sa * ry * r_jit, rng.uniform(-0.22, 0.25) * rz))
        p_up = Vector((ca * rx * r_jit * 0.64, sa * ry * r_jit * 0.64, rz * rng.uniform(0.55, 0.88)))
        rim_outer.append(bm.verts.new(center + rot_m @ p_out))
        rim_upper.append(bm.verts.new(center + rot_m @ p_up))

    for k in range(n_rim):
        kn = (k + 1) % n_rim
        f1 = bm.faces.new((top_c, rim_upper[k], rim_upper[kn]))
        f2 = bm.faces.new((rim_upper[k], rim_outer[k], rim_outer[kn], rim_upper[kn]))
        f3 = bm.faces.new((bot_c, rim_outer[kn], rim_outer[k]))
        f1.material_index = mat_index
        f2.material_index = mat_index
        f3.material_index = mat_index


def build_coastal_pine(mats):
    """
    Wind-sculpted San Diego Torrey Pine (~8.2m tall):
    - CoastalPine_Trunk: gnarled leaning trunk splitting into twisting primary & secondary limbs
    - CoastalPine_Foliage: lush billowing multi-tiered wind-sculpted dark-olive needle canopy pads
    """
    rng = random.Random(77)
    root = bpy.data.objects.new("CoastalPine", None)
    bpy.context.collection.objects.link(root)

    bm_tr = bmesh.new()
    trunk_pts = [
        Vector((0.0, 0.0, -0.35)),
        Vector((0.08, 0.05, 0.6)),
        Vector((0.32, 0.16, 1.75)),
        Vector((0.72, 0.25, 2.95)),
        Vector((1.05, 0.18, 4.15)),
        Vector((1.22, 0.05, 5.25)),
        Vector((1.38, -0.08, 6.20)),
    ]
    trunk_rads = [0.42, 0.34, 0.28, 0.25, 0.21, 0.16, 0.10]
    add_tapered_branch(bm_tr, trunk_pts, trunk_rads, segs=9)

    limb_defs = [
        (Vector((0.68, 0.24, 2.85)), Vector((-0.65, 0.55, 3.65)), Vector((-1.95, 0.82, 4.35)), 0.16, 0.06, 1.95, 1.65, 0.92),
        (Vector((0.92, 0.20, 3.70)), Vector((2.15, 0.85, 4.30)),  Vector((3.25, 1.25, 4.85)),  0.15, 0.055, 2.05, 1.75, 0.98),
        (Vector((1.08, 0.15, 4.35)), Vector((0.35, -1.20, 5.05)), Vector((-0.65, -2.25, 5.55)), 0.14, 0.055, 2.00, 1.70, 0.96),
        (Vector((1.20, 0.06, 5.15)), Vector((2.25, -0.85, 5.75)), Vector((3.10, -1.55, 6.25)), 0.13, 0.05, 1.90, 1.60, 0.90),
        (Vector((1.24, 0.04, 5.40)), Vector((0.15, 1.10, 6.10)),  Vector((-0.95, 1.85, 6.65)), 0.12, 0.05, 2.10, 1.75, 1.02),
        (Vector((1.36, -0.06, 6.10)), Vector((1.55, -0.10, 6.95)), Vector((1.65, 0.05, 7.55)),  0.11, 0.045, 2.40, 2.05, 1.12),
    ]

    pad_anchors = []
    for p0, pm, p1, r0, r1, rx, ry, rz in limb_defs:
        p_q1 = p0.lerp(pm, 0.5) + Vector((rng.uniform(-0.12, 0.12), rng.uniform(-0.12, 0.12), rng.uniform(-0.08, 0.12)))
        p_q2 = pm.lerp(p1, 0.5) + Vector((rng.uniform(-0.14, 0.14), rng.uniform(-0.14, 0.14), rng.uniform(0.0, 0.14)))
        add_tapered_branch(bm_tr, [p0, p_q1, pm, p_q2, p1], [r0, r0 * 0.82, r0 * 0.68, r0 * 0.50, r1], segs=7)
        pad_anchors.append((p1, rx, ry, rz))

        twig_dir = Vector((rng.uniform(-1.0, 1.0), rng.uniform(-1.0, 1.0), rng.uniform(0.25, 0.65))).normalized()
        tw_end = p_q2 + twig_dir * rng.uniform(0.9, 1.45)
        add_tapered_branch(bm_tr, [p_q2, p_q2.lerp(tw_end, 0.55) + Vector((0, 0, 0.12)), tw_end], [r0 * 0.45, r0 * 0.30, 0.03], segs=5)
        pad_anchors.append((tw_end, rx * 0.72, ry * 0.72, rz * 0.80))

    assign_box_uvs(bm_tr, scale=0.6)
    finalize_bmesh_to_object(bm_tr, "CoastalPine_Trunk", mats["pine_bark"], smooth=True, sharp_angle_deg=55.0, parent=root)

    # Voluminous billowing dark-olive Torrey Pine needle canopy pads!
    bm_fol = bmesh.new()
    for center, pad_rx, pad_ry, pad_rz in pad_anchors:
        n_sprays = 13 if pad_rx > 1.6 else 8
        for j in range(n_sprays):
            if j < 2:
                # Upper billowing crown core
                off = Vector((rng.uniform(-0.22, 0.22) * pad_rx, rng.uniform(-0.22, 0.22) * pad_ry, pad_rz * (0.28 + 0.18 * j)))
                sc = 0.72 - 0.10 * j
                m_idx = 2  # sunlit upper needle crown
            elif j < n_sprays - 3:
                # Mid outer fanning pine boughs
                ang = 2.0 * math.pi * (j - 2) / max(1, n_sprays - 5) + rng.uniform(-0.26, 0.26)
                rad = rng.uniform(0.38, 0.78)
                off = Vector((
                    math.cos(ang) * pad_rx * rad,
                    math.sin(ang) * pad_ry * rad,
                    rng.uniform(-0.12, 0.26) * pad_rz,
                ))
                sc = rng.uniform(0.46, 0.68)
                m_idx = 1 if off.z > 0.05 else 0
            else:
                # Deep shaded underside needle tufts for sculptural volume!
                ang = 2.0 * math.pi * j / 3.0 + rng.uniform(-0.3, 0.3)
                off = Vector((math.cos(ang) * pad_rx * 0.36, math.sin(ang) * pad_ry * 0.36, -pad_rz * rng.uniform(0.18, 0.34)))
                sc = rng.uniform(0.42, 0.58)
                m_idx = 0
            rot = (rng.uniform(-0.18, 0.18), rng.uniform(-0.22, 0.10), rng.uniform(0.0, math.tau))
            add_organic_needle_tuft(
                bm_fol,
                center + off,
                rx=pad_rx * sc,
                ry=pad_ry * sc,
                rz=pad_rz * sc * rng.uniform(0.68, 0.96),
                rot_euler=rot,
                rng=rng,
                mat_index=m_idx,
            )

    assign_box_uvs(bm_fol, scale=0.5)
    finalize_bmesh_to_object(
        bm_fol,
        "CoastalPine_Foliage",
        [mats["pine_shadow"], mats["pine_dark"], mats["pine_sunlit"]],
        smooth=False,
        sharp_angle_deg=None,
        parent=root,
    )
    return root


def build_coastal_bush(mats):
    """
    Lush dense clustered California coastal sage / chaparral shrub (~1.95m wide x 1.25m tall):
    Multi-stemmed woody base + ~42 overlapping varied angled ruffled foliage clusters in 3 natural shades.
    """
    rng = random.Random(123)
    root = bpy.data.objects.new("CoastalBush", None)
    bpy.context.collection.objects.link(root)

    bm_st = bmesh.new()
    for i in range(8):
        ang = 2.0 * math.pi * i / 8.0 + rng.uniform(-0.3, 0.3)
        reach = rng.uniform(0.50, 0.88)
        h = rng.uniform(0.45, 0.86)
        p0 = Vector((0.0, 0.0, -0.14))
        p1 = Vector((math.cos(ang) * reach * 0.45, math.sin(ang) * reach * 0.45, h * 0.55))
        p2 = Vector((math.cos(ang) * reach, math.sin(ang) * reach, h))
        add_tapered_branch(bm_st, [p0, p1, p2], [0.050, 0.034, 0.016], segs=5)
    finalize_bmesh_to_object(bm_st, "CoastalBush_Stems", mats["pine_bark"], smooth=False, sharp_angle_deg=None, parent=root)

    bm_f = bmesh.new()
    mounds = [
        (Vector((0.0, 0.0, 0.68)),   0.64, 0.58, 0.52),
        (Vector((0.56, 0.22, 0.52)), 0.56, 0.50, 0.44),
        (Vector((-0.54, 0.28, 0.58)), 0.58, 0.52, 0.48),
        (Vector((-0.30, -0.52, 0.46)), 0.54, 0.48, 0.40),
        (Vector((0.44, -0.44, 0.44)), 0.52, 0.46, 0.38),
        (Vector((0.12, 0.56, 0.48)), 0.50, 0.46, 0.40),
        (Vector((-0.66, -0.22, 0.38)), 0.46, 0.44, 0.34),
    ]
    for m_idx_mound, (mc, mx, my, mz) in enumerate(mounds):
        for k in range(6):
            if k == 0:
                pos = mc + Vector((0.0, 0.0, mz * 0.34))
                rx, ry, rz = mx * 0.72, my * 0.72, mz * 0.66
                mat_i = 0  # sunlit dusty California sage top
            else:
                ang = 2.0 * math.pi * (k - 1) / 5.0 + rng.uniform(-0.35, 0.35)
                pos = mc + Vector((
                    math.cos(ang) * mx * rng.uniform(0.32, 0.74),
                    math.sin(ang) * my * rng.uniform(0.32, 0.74),
                    rng.uniform(-0.26, 0.28) * mz,
                ))
                rx = mx * rng.uniform(0.42, 0.66)
                ry = my * rng.uniform(0.42, 0.66)
                rz = mz * rng.uniform(0.42, 0.66)
                mat_i = 2 if pos.z < 0.36 else ((k + m_idx_mound) % 2)
            rot = (rng.uniform(-0.52, 0.52), rng.uniform(-0.52, 0.52), rng.uniform(0.0, math.tau))
            add_organic_needle_tuft(bm_f, pos, rx, ry, rz, rot, rng, mat_index=mat_i)

    assign_box_uvs(bm_f, scale=1.2)
    finalize_bmesh_to_object(
        bm_f,
        "CoastalBush_Foliage",
        [mats["sage_light"], mats["sage_dark"], mats["pine_shadow"]],
        smooth=False,
        sharp_angle_deg=None,
        parent=root,
    )
    return root


def build_coastal_boulder(mats):
    """
    Craggy angular layered Torrey Pines sandstone cliff rock (~2.3m):
    Fractured angular planes + stepped sedimentary strata + clean box UVs mapped to sandstone textures.
    """
    root = bpy.data.objects.new("CoastalBoulder", None)
    bpy.context.collection.objects.link(root)

    bm = bmesh.new()
    bmesh.ops.create_icosphere(bm, subdivisions=3, radius=1.0)

    fracture_planes = [
        (Vector((0.76, 0.42, 0.49)).normalized(), 0.72),
        (Vector((-0.82, 0.30, 0.48)).normalized(), 0.74),
        (Vector((0.20, -0.85, 0.46)).normalized(), 0.70),
        (Vector((-0.38, -0.60, 0.70)).normalized(), 0.68),
        (Vector((0.55, -0.45, -0.35)).normalized(), 0.80),
        (Vector((-0.55, 0.58, -0.25)).normalized(), 0.82),
        (Vector((0.12, 0.14, 0.98)).normalized(), 0.62),
        (Vector((0.05, 0.88, 0.42)).normalized(), 0.76),
    ]

    for v in bm.verts:
        p = v.co.copy()
        p.x *= 1.24
        p.y *= 0.96
        p.z *= 0.76

        for nrm, dist_lim in fracture_planes:
            d = p.dot(nrm)
            if d > dist_lim:
                p -= nrm * (d - dist_lim) * 0.88

        # Stepped tilted sedimentary sandstone ledges
        bed_z = p.z + p.x * 0.16
        shelf = math.sin(bed_z * 10.5) * 0.056 + math.sin(bed_z * 21.0 + 0.9) * 0.026
        radial = Vector((p.x, p.y, 0.0))
        if radial.length > 0.05:
            p += radial.normalized() * shelf

        crag = (
            math.sin(p.x * 4.5 + p.y * 3.1) * math.cos(p.z * 5.2) * 0.085
            + math.sin(p.y * 8.1 - p.z * 6.5) * 0.042
        )
        p += p.normalized() * crag

        p.z += 0.60
        if p.z < -0.16:
            p.z = -0.16
        v.co = p

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    assign_box_uvs(bm, scale=0.34)
    finalize_bmesh_to_object(
        bm,
        "CoastalBoulder_Mesh",
        mats["sandstone"],
        smooth=True,
        sharp_angle_deg=24.0,
        parent=root,
    )
    return root


def build_villa_window_wall(bm_glass, bm_frame, bm_glow, center, width, height, facing="Y-", n_bays=3):
    """Add a recessed panoramic floor-to-ceiling tinted glass wall with bronze mullions & warm interior glow."""
    cx, cy, cz = center
    if facing == "Y-":
        add_box(bm_glass, (cx, cy, cz), (width - 0.12, 0.04, height - 0.10))
        add_box(bm_glow, (cx, cy + 0.28, cz), (width - 0.24, 0.04, height - 0.22))
        add_box(bm_frame, (cx, cy - 0.03, cz + height * 0.5 - 0.04), (width, 0.11, 0.08))
        add_box(bm_frame, (cx, cy - 0.03, cz - height * 0.5 + 0.04), (width, 0.11, 0.08))
        for i in range(n_bays + 1):
            mx = cx - width * 0.5 + (width * i / n_bays)
            add_box(bm_frame, (mx, cy - 0.03, cz), (0.075, 0.11, height))
    elif facing == "X+":
        add_box(bm_glass, (cx, cy, cz), (0.04, width - 0.12, height - 0.10))
        add_box(bm_glow, (cx - 0.28, cy, cz), (0.04, width - 0.24, height - 0.22))
        add_box(bm_frame, (cx + 0.03, cy, cz + height * 0.5 - 0.04), (0.11, width, 0.08))
        add_box(bm_frame, (cx + 0.03, cy, cz - height * 0.5 + 0.04), (0.11, width, 0.08))
        for i in range(n_bays + 1):
            my = cy - width * 0.5 + (width * i / n_bays)
            add_box(bm_frame, (cx + 0.03, my, cz), (0.11, 0.075, height))


def build_coastal_villa_a(mats):
    """
    Sleek sunlit modern La Jolla hillside villa A (~11.2m x 7.2m x 5.2m):
    BOTH lower & upper panoramic floor-to-ceiling tinted glass walls recessed cleanly
    under cantilevered dark-bronze flat rooflines & warm cedar wood soffits!
    """
    root = bpy.data.objects.new("CoastalVillaA", None)
    bpy.context.collection.objects.link(root)

    bm_stucco = bmesh.new()
    bm_stone = bmesh.new()
    bm_bronze = bmesh.new()
    bm_wood = bmesh.new()
    bm_glass = bmesh.new()
    bm_glow = bmesh.new()

    # 1. Deep sloped-bluff foundation plinth (z=-1.2..0.35) + cantilevered stone terrace
    add_box(bm_stone, (0.0, 0.0, -0.42), (11.0, 7.0, 1.55))
    add_box(bm_stone, (0.0, -2.55, 0.38), (11.2, 2.2, 0.22))

    # 2. Lower warm-ivory stucco pavilion framing recessed panoramic living-room wall
    add_box(bm_stucco, (0.0, 1.55, 1.72), (10.4, 3.6, 2.75))
    add_box(bm_stucco, (-4.25, -0.90, 1.72), (1.95, 2.1, 2.75))
    add_box(bm_stucco, (4.40, -0.75, 1.72), (1.65, 1.8, 2.75))

    # Lower cantilevered dark-bronze flat roof slab & warm cedar soffit
    add_box(bm_bronze, (0.0, -0.35, 3.16), (11.4, 7.1, 0.24))
    add_box(bm_wood, (0.0, -1.75, 3.02), (10.9, 3.4, 0.07))

    # 3. Upper cantilevered second-story pavilion: REAR stucco core cleanly BEHIND the upper glass wall!
    add_box(bm_stucco, (1.15, 1.25, 4.18), (7.6, 3.4, 1.92))    # front face at y = -0.45 -> 100% OPEN upper glazing!
    add_box(bm_stucco, (-2.25, -0.85, 4.18), (0.85, 2.1, 1.92))  # left architectural wing wall
    add_box(bm_stucco, (4.55, -0.85, 4.18), (0.85, 2.1, 1.92))   # right architectural wing wall

    # Upper sleek cantilevered dark-bronze flat roofline + warm cedar soffit!
    add_box(bm_bronze, (1.15, -0.20, 5.22), (8.9, 6.6, 0.22))
    add_box(bm_wood, (1.15, -1.75, 5.09), (8.4, 3.2, 0.06))

    # 4. Recessed panoramic floor-to-ceiling tinted glass walls + warm interior living glow!
    build_villa_window_wall(bm_glass, bm_bronze, bm_glow, (0.15, -1.25, 1.72), width=6.7, height=2.55, facing="Y-", n_bays=4)
    build_villa_window_wall(bm_glass, bm_bronze, bm_glow, (1.15, -1.72, 4.18), width=5.95, height=1.78, facing="Y-", n_bays=3)
    build_villa_window_wall(bm_glass, bm_bronze, bm_glow, (5.16, 1.35, 1.72), width=2.8, height=2.50, facing="X+", n_bays=2)
    build_villa_window_wall(bm_glass, bm_bronze, bm_glow, (4.94, 0.95, 4.18), width=2.9, height=1.75, facing="X+", n_bays=2)

    # 5. Patio & upper rooftop terrace bronze + glass railings
    add_box(bm_bronze, (0.0, -3.56, 1.35), (11.1, 0.055, 0.055))
    add_box(bm_glass, (0.0, -3.56, 0.92), (11.0, 0.025, 0.80))
    for rx in (-5.45, -3.6, -1.8, 0.0, 1.8, 3.6, 5.45):
        add_box(bm_bronze, (rx, -3.56, 0.90), (0.05, 0.05, 0.92))
    add_box(bm_bronze, (-3.95, -3.30, 4.12), (2.9, 0.05, 0.05))
    add_box(bm_bronze, (-5.38, -1.35, 4.12), (0.05, 3.9, 0.05))
    add_box(bm_glass, (-3.95, -3.30, 3.70), (2.85, 0.025, 0.78))
    add_box(bm_glass, (-5.38, -1.35, 3.70), (0.025, 3.85, 0.78))
    for rx in (-5.38, -3.95, -2.55):
        add_box(bm_bronze, (rx, -3.30, 3.68), (0.045, 0.045, 0.88))

    for bm_part in (bm_stucco, bm_stone, bm_bronze, bm_wood):
        assign_box_uvs(bm_part, scale=0.25)

    finalize_bmesh_to_object(bm_stucco, "CoastalVillaA_Stucco", mats["villa_stucco"], smooth=False, sharp_angle_deg=None, parent=root)
    finalize_bmesh_to_object(bm_stone, "CoastalVillaA_Plinth", mats["villa_stone"], smooth=False, sharp_angle_deg=None, parent=root)
    finalize_bmesh_to_object(bm_bronze, "CoastalVillaA_Bronze", mats["villa_bronze"], smooth=False, sharp_angle_deg=None, parent=root)
    finalize_bmesh_to_object(bm_wood, "CoastalVillaA_Wood", mats["villa_wood"], smooth=False, sharp_angle_deg=None, parent=root)
    finalize_bmesh_to_object(bm_glass, "CoastalVillaA_Glass", mats["villa_glass"], smooth=False, sharp_angle_deg=None, parent=root)
    finalize_bmesh_to_object(bm_glow, "CoastalVillaA_Glow", mats["villa_glow"], smooth=False, sharp_angle_deg=None, parent=root)
    return root


def build_coastal_villa_b(mats):
    """
    Second distinct modern La Jolla hillside villa B (~10.6m x 7.6m x 5.3m):
    Stepped L-shaped cliffside residence with buff-sandstone accent wall, vertical cedar louver screen,
    cantilevered view deck, overhanging bronze rooflines, and recessed panoramic glass.
    """
    root = bpy.data.objects.new("CoastalVillaB", None)
    bpy.context.collection.objects.link(root)

    bm_stucco = bmesh.new()
    bm_stone = bmesh.new()
    bm_bronze = bmesh.new()
    bm_wood = bmesh.new()
    bm_glass = bmesh.new()
    bm_glow = bmesh.new()

    add_box(bm_stone, (0.0, 0.0, -0.45), (10.4, 7.2, 1.55))
    add_box(bm_stone, (1.2, -2.55, 0.36), (8.2, 2.3, 0.22))
    add_box(bm_stone, (-3.95, -0.35, 2.45), (2.45, 5.4, 4.35))

    add_box(bm_stucco, (1.15, 1.45, 1.72), (8.1, 3.8, 2.78))
    add_box(bm_stucco, (4.55, -0.75, 1.72), (1.25, 1.9, 2.78))
    add_box(bm_stucco, (-0.85, 0.95, 4.22), (7.9, 4.2, 2.02))  # cleanly behind upper panoramic window!

    add_box(bm_bronze, (0.65, -0.15, 3.16), (9.8, 6.8, 0.22))
    add_box(bm_wood, (0.85, -1.65, 3.03), (9.2, 3.2, 0.06))

    add_box(bm_bronze, (-0.75, -0.05, 5.30), (9.2, 6.5, 0.24))
    add_box(bm_wood, (-0.75, -1.55, 5.16), (8.7, 3.1, 0.06))

    for i in range(8):
        lx = 3.25 + i * 0.24
        add_box(bm_wood, (lx, -1.85, 1.72), (0.06, 0.22, 2.65))

    build_villa_window_wall(bm_glass, bm_bronze, bm_glow, (0.55, -1.25, 1.72), width=5.4, height=2.55, facing="Y-", n_bays=3)
    build_villa_window_wall(bm_glass, bm_bronze, bm_glow, (-0.55, -1.82, 4.22), width=6.4, height=1.84, facing="Y-", n_bays=4)
    build_villa_window_wall(bm_glass, bm_bronze, bm_glow, (5.16, 1.30, 1.72), width=3.1, height=2.50, facing="X+", n_bays=2)
    build_villa_window_wall(bm_glass, bm_bronze, bm_glow, (3.08, 0.85, 4.22), width=3.2, height=1.80, facing="X+", n_bays=2)

    add_box(bm_bronze, (1.20, -3.62, 1.32), (8.1, 0.05, 0.05))
    add_box(bm_glass, (1.20, -3.62, 0.88), (8.0, 0.025, 0.80))
    for rx in (-2.75, -0.8, 1.2, 3.2, 5.15):
        add_box(bm_bronze, (rx, -3.62, 0.88), (0.048, 0.048, 0.90))
    add_box(bm_bronze, (4.35, -3.35, 4.14), (2.2, 0.05, 0.05))
    add_box(bm_bronze, (5.42, -0.95, 4.14), (0.05, 4.8, 0.05))
    add_box(bm_glass, (4.35, -3.35, 3.72), (2.15, 0.025, 0.78))
    add_box(bm_glass, (5.42, -0.95, 3.72), (0.025, 4.75, 0.78))

    for bm_part in (bm_stucco, bm_stone, bm_bronze, bm_wood):
        assign_box_uvs(bm_part, scale=0.25)

    finalize_bmesh_to_object(bm_stucco, "CoastalVillaB_Stucco", mats["villa_stucco_b"], smooth=False, sharp_angle_deg=None, parent=root)
    finalize_bmesh_to_object(bm_stone, "CoastalVillaB_Plinth", mats["villa_stone_b"], smooth=False, sharp_angle_deg=None, parent=root)
    finalize_bmesh_to_object(bm_bronze, "CoastalVillaB_Bronze", mats["villa_bronze"], smooth=False, sharp_angle_deg=None, parent=root)
    finalize_bmesh_to_object(bm_wood, "CoastalVillaB_Wood", mats["villa_wood"], smooth=False, sharp_angle_deg=None, parent=root)
    finalize_bmesh_to_object(bm_glass, "CoastalVillaB_Glass", mats["villa_glass"], smooth=False, sharp_angle_deg=None, parent=root)
    finalize_bmesh_to_object(bm_glow, "CoastalVillaB_Glow", mats["villa_glow"], smooth=False, sharp_angle_deg=None, parent=root)
    return root


# =============================================================================
# PART 6: GLB VERIFICATION & 4-PANEL EEVEE VISUAL INSPECTION SHEET
# =============================================================================

def audit_exported_glb(glb_path, expected_roots):
    file_size = os.path.getsize(glb_path)
    with open(glb_path, "rb") as f:
        magic, version, length = struct.unpack("<4sII", f.read(12))
        assert magic == b"glTF", f"Invalid GLB magic: {magic}"
        chunk_len, chunk_type = struct.unpack("<I4s", f.read(8))
        assert chunk_type == b"JSON"
        gltf = json.loads(f.read(chunk_len).decode("utf-8"))

    nodes = gltf.get("nodes", [])
    scenes = gltf.get("scenes", [])
    root_indices = scenes[0].get("nodes", []) if scenes else []
    root_names = [nodes[i].get("name") for i in root_indices]

    print(f"\n=== GLB AUDIT: {glb_path} ({file_size / 1024:.1f} KB) ===")
    print(f"Top-level scene nodes ({len(root_names)}): {root_names}")
    for name in expected_roots:
        assert name in root_names, f"MISSING expected root node: {name}"

    for idx in root_indices:
        nd = nodes[idx]
        t = nd.get("translation", [0.0, 0.0, 0.0])
        assert all(abs(v) < 1e-5 for v in t), f"Root {nd['name']} has non-zero translation: {t}"
        child_names = [nodes[c].get("name") for c in nd.get("children", [])]
        print(f"  - {nd['name']} (origin OK) -> children ({len(child_names)}): {child_names}")

    print("Embedded images:")
    for img in gltf.get("images", []):
        bv = gltf["bufferViews"][img["bufferView"]]
        print(f"  - {img.get('name')} ({img.get('mimeType')}): {bv['byteLength'] / 1024:.1f} KB")

    print("Alpha/DoubleSided materials:")
    for m in gltf.get("materials", []):
        am = m.get("alphaMode", "OPAQUE")
        ac = m.get("alphaCutoff", None)
        ds = m.get("doubleSided", False)
        if am != "OPAQUE" or ds:
            print(f"  - {m.get('name')}: alphaMode={am}, alphaCutoff={ac}, doubleSided={ds}")


def load_png_rgba(path):
    img = bpy.data.images.load(path, check_existing=False)
    w, h = img.size
    buf = np.empty(w * h * 4, dtype=np.float32)
    img.pixels.foreach_get(buf)
    bpy.data.images.remove(img)
    arr = buf.reshape((h, w, 4))[::-1, :, :]
    return np.clip(np.rint(arr * 255.0), 0, 255).astype(np.uint8)


def setup_showcase_lighting_and_ground():
    scene = bpy.context.scene
    scene.render.engine = "BLENDER_EEVEE"
    scene.view_settings.view_transform = "AgX"
    scene.view_settings.look = "AgX - Medium High Contrast"
    scene.view_settings.exposure = -0.15

    # Crisp blue coastal California sky gradient so palms & sunlit vehicles pop with real contrast!
    world = bpy.data.worlds.new("CoastalShowcaseWorld")
    scene.world = world
    nt = world.node_tree
    bg = nt.nodes.get("Background")
    if bg is None:
        bg = nt.nodes.new("ShaderNodeBackground")
    sky = nt.nodes.new("ShaderNodeTexSky")
    sky.sky_type = "MULTIPLE_SCATTERING"
    sky.sun_elevation = math.radians(22.0)
    sky.sun_rotation = math.radians(48.0)
    sky.air_density = 1.25
    bg.inputs["Strength"].default_value = 0.28
    nt.links.new(sky.outputs["Color"], bg.inputs["Color"])

    # Warm golden-hour California sun
    sun_data = bpy.data.lights.new("GoldenSun", type="SUN")
    sun_data.energy = 4.2
    sun_data.color = (1.0, 0.88, 0.72)
    sun_data.angle = math.radians(1.6)
    sun_obj = bpy.data.objects.new("GoldenSun", sun_data)
    bpy.context.collection.objects.link(sun_obj)
    sun_obj.rotation_euler = Euler((math.radians(56.0), math.radians(10.0), math.radians(-130.0)), "XYZ")

    # Cool Pacific sky rim fill
    fill_data = bpy.data.lights.new("SkyFill", type="SUN")
    fill_data.energy = 1.2
    fill_data.color = (0.64, 0.82, 1.0)
    fill_data.angle = math.radians(12.0)
    fill_obj = bpy.data.objects.new("SkyFill", fill_data)
    bpy.context.collection.objects.link(fill_obj)
    fill_obj.rotation_euler = Euler((math.radians(48.0), math.radians(0.0), math.radians(48.0)), "XYZ")

    bm_g = bmesh.new()
    bmesh.ops.create_grid(bm_g, x_segments=1, y_segments=1, size=160.0, matrix=Matrix.Translation((0.0, 0.0, -0.002)))
    g_mat = make_pbr_mat("ShowcaseGround", (0.24, 0.23, 0.22), roughness=0.92, metallic=0.0, is_srgb=True)
    finalize_bmesh_to_object(bm_g, "_ShowcaseGround", g_mat, smooth=False, sharp_angle_deg=None)


def aim_camera(cam_obj, loc, target, lens=40.0):
    cam_obj.location = Vector(loc)
    direction = Vector(target) - Vector(loc)
    cam_obj.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
    cam_obj.data.lens = lens
    cam_obj.data.clip_end = 400.0


def render_props_contact_sheet(roots_dict, out_path):
    """
    Render crisp 2x2 (1926x1206) EEVEE inspection sheet with generous breathing room:
      TL: Rear 3/4 closeup of TrafficCybercab, TrafficSedan, TrafficCyberSUV (all 3 fully in frame!)
      TR: Front 3/4 closeup of the 3 cars (all 3 fully in frame!)
      BL: PalmTreeA, PalmTreeB + CoastalPine against coastal blue sky
      BR: CoastalVillaA, CoastalVillaB, CoastalBoulder, CoastalBush (all fully in frame!)
    """
    setup_showcase_lighting_and_ground()
    scene = bpy.context.scene
    pw, ph = 960, 600
    scene.render.resolution_x = pw
    scene.render.resolution_y = ph
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGBA"

    cam_data = bpy.data.cameras.new("InspectCam")
    cam_obj = bpy.data.objects.new("InspectCam", cam_data)
    bpy.context.collection.objects.link(cam_obj)
    scene.camera = cam_obj

    # Zone 1: Cars neatly staggered so every car's side & rear/front reads cleanly!
    roots_dict["TrafficCybercab"].location = (-3.35, -0.2, 0.0)
    roots_dict["TrafficSedan"].location = (0.0, 0.0, 0.0)
    roots_dict["TrafficCyberSUV"].location = (3.45, 0.2, 0.0)

    # Zone 2: Botanical trees
    roots_dict["PalmTreeA"].location = (44.0, 0.0, 0.0)
    roots_dict["PalmTreeB"].location = (51.2, 1.2, 0.0)
    roots_dict["CoastalPine"].location = (59.2, 0.4, 0.0)

    # Zone 3: Coastal villas, boulder & bush
    roots_dict["CoastalVillaA"].location = (-67.5, 3.0, 0.0)
    roots_dict["CoastalVillaB"].location = (-54.2, 3.2, 0.0)
    roots_dict["CoastalBoulder"].location = (-63.2, -5.5, 0.0)
    roots_dict["CoastalBush"].location = (-58.2, -5.5, 0.0)

    panels = [
        # TL: Rear 3/4 Hero View (ALL 3 cars completely framed!)
        ((-5.8, -11.4, 2.65), (0.05, -0.25, 0.82), 40.0),
        # TR: Front 3/4 View (ALL 3 cars completely framed!)
        ((6.0, 11.4, 2.65), (-0.05, 0.10, 0.82), 40.0),
        # BL: PalmTreeA, PalmTreeB, CoastalPine full silhouette
        ((51.8, -28.0, 6.4), (51.8, 0.4, 7.2), 36.0),
        # BR: CoastalVillaA, CoastalVillaB, CoastalBoulder, CoastalBush completely framed!
        ((-60.6, -24.5, 4.9), (-60.8, 1.0, 2.2), 35.0),
    ]

    imgs = []
    tmp_path = "/tmp/_nitin_props_panel.png"
    for loc, tgt, lens in panels:
        aim_camera(cam_obj, loc, tgt, lens=lens)
        scene.render.filepath = tmp_path
        bpy.ops.render.render(write_still=True)
        imgs.append(load_png_rgba(tmp_path)[..., :3])
        if os.path.exists(tmp_path):
            os.remove(tmp_path)

    gap = 6
    sheet = np.full((ph * 2 + gap, pw * 2 + gap, 3), 24, dtype=np.uint8)
    sheet[0:ph, 0:pw] = imgs[0]
    sheet[0:ph, pw + gap:pw * 2 + gap] = imgs[1]
    sheet[ph + gap:ph * 2 + gap, 0:pw] = imgs[2]
    sheet[ph + gap:ph * 2 + gap, pw + gap:pw * 2 + gap] = imgs[3]
    write_png(out_path, sheet)
    print(f"Saved 2x2 EEVEE visual inspection sheet -> {out_path} ({sheet.shape[1]}x{sheet.shape[0]})")


# =============================================================================
# MAIN ENTRYPOINT
# =============================================================================

def main():
    print("=== STEP 1: Generating High-Res Procedural Botanical & Sandstone Textures ===")
    generate_palm_frond_rgba(TEX_PALM_FROND, size=1024)
    generate_palm_bark(TEX_PALM_BARK, size=512)
    sand_albedo_1k, sand_normal_1k = generate_sandstone_textures(TEX_SANDSTONE_ALBEDO, TEX_SANDSTONE_NORMAL, size=1024)

    print("\n=== STEP 2: Building High-Craft Blender 3D Assets ===")
    clear_scene()

    # Crisp 512px in-memory sandstone textures for the 2.3m CoastalBoulder inside GLB (keeps GLB super nimble
    # while public/assets/textures/sandstone-*.png stay full 1024x1024 for the massive highway cliffs!)
    sand_alb_512 = make_packed_image_from_array("SandstoneBoulderAlbedo", sand_albedo_1k[::2, ::2, :], "sRGB")
    sand_nrm_512 = make_packed_image_from_array("SandstoneBoulderNormal", sand_normal_1k[::2, ::2, :], "Non-Color")

    mats = {
        # Automotive finishes
        "cybercab_gold": make_pbr_mat("CybercabGoldPaint", (0.81, 0.70, 0.49), roughness=0.20, metallic=0.84, coat=0.85, coat_roughness=0.05, is_srgb=True),
        "cybercab_aero_rim": make_pbr_mat("CybercabAeroRim", (0.72, 0.61, 0.43), roughness=0.28, metallic=0.88, is_srgb=True),
        "sedan_paint": make_pbr_mat("SedanObsidianSlatePaint", (0.18, 0.23, 0.31), roughness=0.16, metallic=0.84, coat=1.0, coat_roughness=0.04, is_srgb=True),
        "sedan_alloy_rim": make_pbr_mat("SedanMachinedAlloy", (0.80, 0.82, 0.85), roughness=0.20, metallic=0.92, is_srgb=True),
        "cyber_steel": make_pbr_mat("CyberSUVStainless", (0.68, 0.71, 0.74), roughness=0.26, metallic=0.92, is_srgb=True),
        "cybersuv_aero_rim": make_pbr_mat("CyberSUVAeroCover", (0.13, 0.14, 0.16), roughness=0.48, metallic=0.22, is_srgb=True),
        "car_glass": make_pbr_mat("AutomotiveTintedGlass", (0.03, 0.045, 0.065), roughness=0.04, metallic=0.18, coat=1.0, coat_roughness=0.03, is_srgb=True),
        "car_trim": make_pbr_mat("AutomotiveMatteTrim", (0.075, 0.08, 0.09), roughness=0.62, metallic=0.08, is_srgb=True),
        "tire": make_pbr_mat("AutomotiveTireRubber", (0.085, 0.09, 0.10), roughness=0.82, metallic=0.02, is_srgb=True),
        "tail_led": make_pbr_mat(
            "CrimsonTailLED",
            (0.95, 0.03, 0.015),
            roughness=0.12,
            metallic=0.0,
            emission=(1.0, 0.08, 0.04),
            emission_strength=6.0,
            is_srgb=False,
        ),
        "head_led": make_pbr_mat(
            "CrispWhiteHeadLED",
            (0.96, 0.98, 1.0),
            roughness=0.12,
            metallic=0.0,
            emission=(0.96, 0.98, 1.0),
            emission_strength=5.2,
            is_srgb=False,
        ),
        "shadow": make_contact_shadow_mat("VehicleContactShadow"),

        # Botanical & geological textured materials
        "palm_bark": make_textured_mat("PalmBark", TEX_PALM_BARK, roughness=0.92, metallic=0.0),
        "palm_skirt": make_pbr_mat("PalmDriedSkirt", (0.44, 0.34, 0.20), roughness=0.94, metallic=0.0, double_sided=True, is_srgb=True),
        "palm_frond_a": make_textured_mat(
            "PalmFrondA",
            TEX_PALM_FROND,
            roughness=0.62,
            metallic=0.0,
            double_sided=True,
            alpha_cutoff=0.38,
        ),
        "palm_frond_b": make_textured_mat(
            "PalmFrondB",
            TEX_PALM_FROND,
            roughness=0.64,
            metallic=0.0,
            double_sided=True,
            alpha_cutoff=0.38,
            tint=(1.06, 0.98, 0.88),
        ),
        "pine_bark": make_pbr_mat("TorreyPineBark", (0.31, 0.23, 0.17), roughness=0.92, metallic=0.0, is_srgb=True),
        "pine_shadow": make_pbr_mat("TorreyPineNeedleShadow", (0.13, 0.20, 0.11), roughness=0.88, metallic=0.0, is_srgb=True),
        "pine_dark": make_pbr_mat("TorreyPineNeedleDark", (0.19, 0.28, 0.15), roughness=0.84, metallic=0.0, is_srgb=True),
        "pine_sunlit": make_pbr_mat("TorreyPineNeedleSunlit", (0.28, 0.38, 0.20), roughness=0.80, metallic=0.0, is_srgb=True),
        "sage_light": make_pbr_mat("CoastalSageLight", (0.37, 0.45, 0.29), roughness=0.86, metallic=0.0, is_srgb=True),
        "sage_dark": make_pbr_mat("CoastalChaparralDark", (0.23, 0.32, 0.18), roughness=0.88, metallic=0.0, is_srgb=True),
        "sandstone": make_textured_mat(
            "TorreySandstone",
            sand_alb_512,
            normal_src=sand_nrm_512,
            roughness=0.90,
            metallic=0.0,
            normal_strength=1.20,
        ),

        # Coastal La Jolla Villa architecture materials
        "villa_stucco": make_pbr_mat("VillaIvoryStucco", (0.91, 0.87, 0.80), roughness=0.86, metallic=0.0, is_srgb=True),
        "villa_stucco_b": make_pbr_mat("VillaWarmSandStucco", (0.86, 0.80, 0.71), roughness=0.87, metallic=0.0, is_srgb=True),
        "villa_stone": make_pbr_mat("VillaLimestonePlinth", (0.73, 0.66, 0.55), roughness=0.90, metallic=0.0, is_srgb=True),
        "villa_stone_b": make_pbr_mat("VillaSandstoneWall", (0.76, 0.64, 0.49), roughness=0.89, metallic=0.0, is_srgb=True),
        "villa_bronze": make_pbr_mat("VillaDarkBronze", (0.18, 0.15, 0.12), roughness=0.38, metallic=0.62, is_srgb=True),
        "villa_wood": make_pbr_mat("VillaCedarSoffit", (0.56, 0.35, 0.19), roughness=0.70, metallic=0.0, is_srgb=True),
        "villa_glass": make_pbr_mat("VillaPanoramicGlass", (0.03, 0.06, 0.095), roughness=0.04, metallic=0.35, coat=1.0, coat_roughness=0.03, alpha=0.78, is_srgb=True),
        "villa_glow": make_pbr_mat(
            "VillaWarmInteriorGlow",
            (0.82, 0.56, 0.30),
            roughness=0.6,
            metallic=0.0,
            emission=(0.95, 0.66, 0.34),
            emission_strength=0.60,
            is_srgb=True,
        ),
    }

    roots = {
        "TrafficCybercab": build_traffic_cybercab(mats),
        "TrafficSedan": build_traffic_sedan(mats),
        "TrafficCyberSUV": build_traffic_cybersuv(mats),
        "PalmTreeA": build_palm_tree(
            "PalmTreeA", height=13.5, lean_x=1.25, lean_y=0.45, seed=11,
            trunk_mat=mats["palm_bark"], skirt_mat=mats["palm_skirt"], frond_mat=mats["palm_frond_a"],
        ),
        "PalmTreeB": build_palm_tree(
            "PalmTreeB", height=10.2, lean_x=-0.95, lean_y=-0.42, seed=29,
            trunk_mat=mats["palm_bark"], skirt_mat=mats["palm_skirt"], frond_mat=mats["palm_frond_b"],
        ),
        "CoastalPine": build_coastal_pine(mats),
        "CoastalBush": build_coastal_bush(mats),
        "CoastalBoulder": build_coastal_boulder(mats),
        "CoastalVillaA": build_coastal_villa_a(mats),
        "CoastalVillaB": build_coastal_villa_b(mats),
    }

    # Guarantee exact (0, 0, 0) root origin on EVERY asset before GLB export!
    for rname, robj in roots.items():
        robj.location = (0.0, 0.0, 0.0)
        robj.rotation_euler = (0.0, 0.0, 0.0)
        robj.scale = (1.0, 1.0, 1.0)

    print("\n=== STEP 3: Exporting golden-coast-props.glb ===")
    bpy.ops.export_scene.gltf(
        filepath=OUT_GLB,
        export_format="GLB",
        export_yup=True,
        export_apply=True,
        export_materials="EXPORT",
        export_texcoords=True,
        export_normals=True,
    )
    audit_exported_glb(OUT_GLB, list(roots.keys()))

    print("\n=== STEP 4: Rendering 2x2 EEVEE Inspection Contact Sheet ===")
    render_props_contact_sheet(roots, OUT_SHEET)


if __name__ == "__main__":
    main()
