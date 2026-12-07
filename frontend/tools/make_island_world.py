#!/usr/bin/env python3
"""Generate the island rescue world for the Mavlink3DMap2 island scene.

One seeded island definition -> everything the scene loads:

  public/models/worlds/island_rescue/
    island.json        geometry, grid, tiles, trees, named places
    height.bin         Int16 LE decimetres, (grid_n x grid_n), row = north
                       index from the south edge, column = east index
    tile_<r>_<c>.jpg   top-down colour tiles, r = row from the NORTH edge,
                       c = column from the WEST edge (image top = north)
    detail.jpg         tileable grey detail texture (close camera views)

Frame: local metres, x = north, z = east, y = up; origin = the scene
origin (the boat anchor / first vehicle home). Water level = 0 m.

The island is the viewer's own design until the studio island world
(SL-0254) supplies a coastline. Virtual reference, not a real place.

Usage:  python3 tools/make_island_world.py [--seed 7] [--tile-px 1024]
"""

import argparse
import json
import math
import os

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "..", "public", "models", "worlds", "island_rescue")

# ---------------------------------------------------------------- design
CENTRE = (1750.0, 0.0)          # island centre (north, east) m
R0 = 290.0                      # mean coast radius m
EXTENT = (1150.0, 2350.0, -600.0, 600.0)   # n0, n1, e0, e1 (terrain grid)
GRID_CELLS = 512                # height grid cells per side
TILES = 4                       # tiles per side
SEA_FLOOR = -30.0               # deepest seabed m

BEACH_DIR = math.pi             # polar angle of the beach bay (south = toward the anchor)
BEACH_HALF = math.radians(38)   # half-width of the sandy sector
BEACH_SLOPE = 20.0              # 1:20 beach face (RR-B1 needs 1:22 or steeper)
BEACH_DRY_M = 30.0              # dry sand width above the waterline

PEAK = (1860.0, 70.0, 30.0)     # hill above the plateau (north, east, height m)
PLATEAU = 8.0                   # interior base height m
CLEARING = (1720.0, -40.0, 32.0)   # drop zone / lost group meadow (n, e, radius)
TRACK = [(1468.0, 6.0), (1520.0, 2.0), (1575.0, -14.0), (1635.0, -34.0), (1690.0, -42.0), (1720.0, -40.0)]
TRACK_W = 4.0


def smoothstep(a, b, x):
    t = np.clip((x - a) / (b - a), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


class Noise:
    """Deterministic value-noise fBm (same values at any resolution)."""

    def __init__(self, seed):
        self.lat = np.random.default_rng(seed).random((256, 256))

    def value(self, x, y):
        xi, yi = np.floor(x).astype(np.int64), np.floor(y).astype(np.int64)
        xf, yf = x - xi, y - yi
        u, v = xf * xf * (3 - 2 * xf), yf * yf * (3 - 2 * yf)
        L = self.lat
        a = L[yi & 255, xi & 255]
        b = L[yi & 255, (xi + 1) & 255]
        c = L[(yi + 1) & 255, xi & 255]
        d = L[(yi + 1) & 255, (xi + 1) & 255]
        return (a * (1 - u) + b * u) * (1 - v) + (c * (1 - u) + d * u) * v

    def fbm(self, x, y, scale, octaves=5):
        s, amp, tot, norm = 1.0 / scale, 1.0, 0.0, 0.0
        for i in range(octaves):
            tot = tot + amp * self.value(x * s + 17.3 * i, y * s - 9.1 * i)
            norm += amp
            amp *= 0.5
            s *= 2.0
        return tot / norm          # 0..1, mean ~0.5


class Island:
    def __init__(self, seed):
        self.nz = Noise(seed)
        self.nz2 = Noise(seed + 101)
        rng = np.random.default_rng(seed + 7)
        self.harm = [(k, rng.uniform(0.02, 0.11) / (1 + 0.15 * k), rng.uniform(0, 2 * math.pi))
                     for k in range(2, 9)]

    # polar coast radius and beach weight at polar angle th
    def beachness(self, th):
        dth = np.angle(np.exp(1j * (th - BEACH_DIR)))
        return 1.0 - smoothstep(BEACH_HALF * 0.6, BEACH_HALF, np.abs(dth))

    def coast_r(self, th):
        r = np.full_like(th, R0)
        for k, a, ph in self.harm:
            r = r * 1.0 + R0 * a * np.sin(k * th + ph)
        # small-scale wiggle, periodic in th
        r = r + 18.0 * (self.nz.fbm(np.cos(th) * 40 + 500, np.sin(th) * 40 + 500, 9.0, 4) - 0.5)
        return r - 28.0 * self.beachness(th)          # a gentle bay at the beach

    def fields(self, n, e):
        """Height, signed coast distance (+ inland), beach weight."""
        dn, de = n - CENTRE[0], e - CENTRE[1]
        rho = np.hypot(dn, de)
        th = np.arctan2(de, dn)
        b = self.beachness(th)
        d = self.coast_r(th) - rho

        s = np.maximum(-d, 0.0)                     # offshore distance
        sea_beach = np.where(s < 60.0, s / BEACH_SLOPE, 3.0 + (s - 60.0) / 6.0)
        sea_rock = s / 4.0 + 2.0 * (self.nz.fbm(n, e, 25.0, 3) - 0.5) * smoothstep(0, 10, s)
        depth = np.minimum(sea_rock * (1 - b) + sea_beach * b, -SEA_FLOOR)

        L = np.maximum(d, 0.0)                      # inland distance
        # both shore profiles meet one plateau 110 m inland, so the
        # coast angle leaves no trace in the interior
        land_beach = np.where(L < BEACH_DRY_M, L / BEACH_SLOPE,
                              1.5 + (PLATEAU - 1.5) * smoothstep(BEACH_DRY_M, 110.0, L))
        land_rock = 6.5 * smoothstep(0.0, 14.0, L) + (PLATEAU - 6.5) * smoothstep(14.0, 110.0, L)
        base = land_rock * (1 - b) + land_beach * b
        pk = PEAK[2] * np.exp(-((n - PEAK[0]) ** 2 + (e - PEAK[1]) ** 2) / (2 * 135.0 ** 2))
        hill = pk * smoothstep(10.0, 110.0, L)
        rough = 5.0 * (self.nz.fbm(n, e, 60.0, 5) - 0.5) * smoothstep(15.0, 70.0, L)
        h_land = base + hill + rough
        # flatten the clearing and the track a little
        cl = np.hypot(n - CLEARING[0], e - CLEARING[1])
        flat = 1.0 - smoothstep(CLEARING[2] * 0.6, CLEARING[2] * 1.6, cl)
        h_land = h_land * (1 - 0.35 * flat)
        h = np.where(d >= 0, h_land, -depth)
        return h, d, b

    def track_dist(self, n, e):
        best = np.full_like(n, 1e9)
        for (n0, e0), (n1, e1) in zip(TRACK[:-1], TRACK[1:]):
            vn, ve = n1 - n0, e1 - e0
            t = np.clip(((n - n0) * vn + (e - e0) * ve) / (vn * vn + ve * ve), 0, 1)
            best = np.minimum(best, np.hypot(n - (n0 + t * vn), e - (e0 + t * ve)))
        return best


def hexc(s):
    s = s.lstrip("#")
    return np.array([int(s[i:i + 2], 16) for i in (0, 2, 4)], dtype=np.float64)


def lerp(a, b, t):
    return a + (b - a) * t[..., None]


def colour_tile(isl, n, e, px_m):
    """RGB float image for sample grids n, e (2-D, row 0 = north)."""
    h, d, b = isl.fields(n, e)
    gy, gx = np.gradient(h, px_m)              # rows go south -> dn = -gy
    nrm = np.stack([-gx, np.ones_like(h), gy], -1)   # (east, up, north)
    nrm /= np.linalg.norm(nrm, axis=-1, keepdims=True)
    sun = np.array([-0.5, 0.75, 0.43])         # from north-west, high
    sun /= np.linalg.norm(sun)
    shade = np.clip((nrm * sun).sum(-1), 0, 1)
    slope = np.hypot(gx, gy)

    f1 = isl.nz.fbm(n, e, 9.0, 4)
    f2 = isl.nz2.fbm(n, e, 35.0, 5)
    f3 = isl.nz.fbm(n, e, 2.5, 3)
    img = np.zeros(h.shape + (3,))

    # --- seabed (water surface in the scene tints it blue)
    D = np.maximum(-h, 0)
    sea = lerp(hexc("d9c99b"), hexc("b8b08a"), smoothstep(0.3, 2.0, D))
    sea = lerp(sea, hexc("6f8f78"), smoothstep(1.5, 6.0, D) * (0.6 + 0.4 * f2))    # seagrass
    sea = lerp(sea, hexc("31586a"), smoothstep(6.0, 16.0, D))
    sea = lerp(sea, hexc("1b3549"), smoothstep(16.0, 28.0, D))
    rocks_sea = (1 - b) * smoothstep(0.52, 0.62, f2) * (1 - smoothstep(4, 12, D))
    sea = lerp(sea, hexc("5b5a52"), rocks_sea * 0.8)

    # --- land
    L = np.maximum(d, 0)
    wet = hexc("b49d6c")
    dry = lerp(hexc("e6d7a8"), hexc("d4c08c"), f1)
    sand = lerp(wet, dry, smoothstep(0.5, 3.5, L))
    grass = lerp(hexc("5c8a36"), hexc("88aa4e"), f2)
    grass = lerp(grass, hexc("4a7530"), smoothstep(0.55, 0.75, f1) * 0.5)
    rock = lerp(hexc("7c766c"), hexc("a39b8c"), f3)
    sand_w = b * smoothstep(BEACH_DRY_M + 6, BEACH_DRY_M - 4, L) + (1 - b) * smoothstep(5.0, 1.5, L)
    land = lerp(grass, sand, sand_w)
    land = lerp(land, rock, np.clip(smoothstep(0.45, 0.85, slope) + (1 - b) * smoothstep(3, 0.5, L) * 0.9, 0, 1))
    land = lerp(land, hexc("9a9b5c"), smoothstep(22, 34, h) * 0.5)        # dry hilltop grass
    # forest floor
    forest = smoothstep(0.47, 0.56, f2) * smoothstep(22, 45, L)
    land = lerp(land, hexc("3b6229"), forest * 0.75)
    # clearing meadow + track
    cl = np.hypot(n - CLEARING[0], e - CLEARING[1])
    land = lerp(land, lerp(hexc("a3c066"), hexc("8db255"), f3), 1 - smoothstep(CLEARING[2] - 4, CLEARING[2] + 4, cl))
    td = isl.track_dist(n, e)
    land = lerp(land, lerp(hexc("a28a62"), hexc("8c7552"), f3), (1 - smoothstep(TRACK_W * 0.35, TRACK_W * 0.6, td)) * (d > 0))

    img = np.where((d >= 0)[..., None], land, sea)
    # surf line
    foam = (1 - smoothstep(0.0, 2.2, np.abs(d + 1.0))) * smoothstep(0.35, 0.6, f3 * 0.6 + f1 * 0.4)
    img = lerp(img, hexc("f4f6f2"), foam * 0.9)
    lit = np.where(d >= 0, 0.55 + 0.62 * shade, 0.85 + 0.2 * shade)
    img = img * lit[..., None]
    return np.clip(img, 0, 255), (h, d, b, forest, cl, td)


def place_trees(isl, rng):
    """Tree list [n, e, ground_h, crown_r, height, kind] over forest/grass land."""
    n0, n1, e0, e1 = EXTENT
    cand = 26000
    n = rng.uniform(n0, n1, cand)
    e = rng.uniform(e0, e1, cand)
    h, d, b = isl.fields(n, e)
    f2 = isl.nz2.fbm(n, e, 35.0, 5)
    forest = smoothstep(0.47, 0.56, f2) * smoothstep(22, 45, d)
    scatter = 0.05 * smoothstep(12, 30, d)
    p = np.clip(forest * 0.75 + scatter, 0, 1)
    cl = np.hypot(n - CLEARING[0], e - CLEARING[1])
    td = isl.track_dist(n, e)
    keep = (rng.random(cand) < p) & (d > 8) & (cl > CLEARING[2] + 4) & (td > TRACK_W + 2.5)
    keep &= ~((b > 0.5) & (d < BEACH_DRY_M + 4))
    out = []
    for i in np.nonzero(keep)[0]:
        conifer = h[i] > 18 or rng.random() < 0.3
        r = float(rng.uniform(1.8, 3.6))
        out.append([round(float(n[i]), 2), round(float(e[i]), 2), round(float(h[i]), 2),
                    round(r, 2), round(r * (3.2 if conifer else 2.4) + float(rng.uniform(0, 2)), 2),
                    1 if conifer else 0])
    return out


def draw_canopies(img, trees, n_top, e_left, px_m):
    """Shadows (SE) then crowns with a NW highlight, in a PIL image."""
    dr = ImageDraw.Draw(img, "RGBA")
    W, H = img.size
    vis = [t for t in trees if (n_top + 6 >= t[0] >= n_top - H * px_m - 6) and
           (e_left - 6 <= t[1] <= e_left + W * px_m + 6)]
    for t in vis:
        x, y, r = (t[1] - e_left) / px_m, (n_top - t[0]) / px_m, t[3] / px_m
        o = r * 0.7
        dr.ellipse([x - r + o, y - r + o, x + r + o, y + r + o], fill=(20, 34, 14, 110))
    for t in vis:
        x, y, r = (t[1] - e_left) / px_m, (n_top - t[0]) / px_m, t[3] / px_m
        g = 70 + int((t[0] * 13 + t[1] * 7) % 40)
        base = (34, g, 30) if t[5] else (52, g + 20, 34)
        dr.ellipse([x - r, y - r, x + r, y + r], fill=base + (255,))
        hr = r * 0.55
        dr.ellipse([x - hr - r * 0.25, y - hr - r * 0.25, x + hr - r * 0.25, y + hr - r * 0.25],
                   fill=(base[0] + 25, base[1] + 30, base[2] + 18, 150))


def detail_texture(seed, size=256):
    """Tileable grey noise (FFT-filtered), mean ~0.82."""
    rng = np.random.default_rng(seed)
    w = rng.standard_normal((size, size))
    f = np.fft.fft2(w)
    ky, kx = np.meshgrid(np.fft.fftfreq(size), np.fft.fftfreq(size), indexing="ij")
    k = np.hypot(kx, ky) + 1e-3
    # band-pass: no content below 6 cycles per tile, so the repeat does
    # not show as a regular pattern from height; gentle roll-off above
    band = (1 - np.exp(-(k * size / 6.0) ** 4)) / k ** 0.6
    g = np.real(np.fft.ifft2(f * band))
    g = (g - g.mean()) / g.std()
    v = np.clip(0.86 + 0.06 * g, 0.65, 1.0)
    return Image.fromarray((v * 255).astype(np.uint8), "L")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--seed", type=int, default=7)
    ap.add_argument("--tile-px", type=int, default=1024)
    a = ap.parse_args()
    os.makedirs(OUT, exist_ok=True)
    isl = Island(a.seed)
    n0, n1, e0, e1 = EXTENT
    size_m = n1 - n0
    assert abs((e1 - e0) - size_m) < 1e-6

    # height grid (rows from the south edge)
    gn = GRID_CELLS + 1
    ns = np.linspace(n0, n1, gn)
    es = np.linspace(e0, e1, gn)
    N, E = np.meshgrid(ns, es, indexing="ij")
    H, D, B = isl.fields(N, E)
    hdm = np.clip(np.round(H * 10), -32768, 32767).astype("<i2")
    hdm.tofile(os.path.join(OUT, "height.bin"))

    rng = np.random.default_rng(a.seed + 3)
    trees = place_trees(isl, rng)

    tile_m = size_m / TILES
    px_m = tile_m / a.tile_px
    for r in range(TILES):                     # r = 0 at the north edge
        for c in range(TILES):
            n_top = n1 - r * tile_m
            e_left = e0 + c * tile_m
            rows = n_top - (np.arange(a.tile_px) + 0.5) * px_m
            cols = e_left + (np.arange(a.tile_px) + 0.5) * px_m
            nn, ee = np.meshgrid(rows, cols, indexing="ij")
            rgb, _ = colour_tile(isl, nn, ee, px_m)
            im = Image.fromarray(rgb.astype(np.uint8), "RGB")
            draw_canopies(im, trees, n_top, e_left, px_m)
            im = im.filter(ImageFilter.UnsharpMask(radius=1.2, percent=40, threshold=2))
            im.save(os.path.join(OUT, f"tile_{r}_{c}.jpg"), quality=82, optimize=True)
            print(f"tile {r},{c}")
    detail_texture(a.seed).save(os.path.join(OUT, "detail.jpg"), quality=90)

    # beach landing point: on the beach centre line, at the waterline
    th = np.array([BEACH_DIR])
    rc = float(isl.coast_r(th)[0])
    beach_wl = (CENTRE[0] + rc * math.cos(BEACH_DIR), CENTRE[1] + rc * math.sin(BEACH_DIR))
    land = float((D > 0).mean() * size_m * size_m)
    meta = {
        "schema": "m3d.island/1",
        "name": "island_rescue",
        "generated_by": "frontend/tools/make_island_world.py - do not edit",
        "seed": a.seed,
        "note": "Viewer design until the studio island world (SL-0254) supplies a coastline. "
                "Virtual reference, not a real place.",
        "frame": "local m: x north, z east, y up; origin = scene origin (boat anchor); water level 0",
        "extent_ne_m": {"n0": n0, "n1": n1, "e0": e0, "e1": e1},
        "grid": {"n": gn, "file": "height.bin", "type": "int16le", "unit_m": 0.1,
                 "order": "row = north index from n0, column = east index from e0"},
        "tiles": {"count": TILES, "px": a.tile_px, "pattern": "tile_{r}_{c}.jpg",
                  "order": "r from the north edge, c from the west edge, image top = north",
                  "m_per_px": round(px_m, 4)},
        "detail": {"file": "detail.jpg", "repeat_m": 4.0},
        "sea_floor_m": SEA_FLOOR,
        "places": {
            "centre": list(CENTRE), "peak": list(PEAK),
            "clearing": {"ne": list(CLEARING[:2]), "radius_m": CLEARING[2],
                         "note": "drop zone / lost group meadow"},
            "beach": {"waterline_ne": [round(beach_wl[0], 1), round(beach_wl[1], 1)],
                      "slope": f"1:{BEACH_SLOPE:g}", "dry_width_m": BEACH_DRY_M,
                      "note": "RR-B1 beaches here; it needs 1:22 or steeper"},
            "track": TRACK, "anchor": [0.0, 0.0],
        },
        "land_area_m2": round(land),
        "max_height_m": round(float(H.max()), 1),
        "trees_fields": ["n", "e", "ground_h", "crown_r", "height", "conifer"],
        "trees": trees,
    }
    with open(os.path.join(OUT, "island.json"), "w") as f:
        json.dump(meta, f, separators=(",", ":"))
    print(f"trees {len(trees)}, land {land / 1e4:.1f} ha, peak {H.max():.1f} m, beach waterline {beach_wl}")


if __name__ == "__main__":
    main()
