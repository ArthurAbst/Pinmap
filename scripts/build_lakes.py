#!/usr/bin/env python3
"""Lake tiles for the map, from OpenStreetMap water polygons (via the @geo-maps/earth-lakes-10m
npm package, ODbL). Two levels, each cut into cells the browser loads only when they're on screen:

  data/lakes/m/<key>.json  — lakes ≥ 5 km², shores simplified to ~200 m, 30° cells   (zoomed out)
  data/lakes/d/<key>.json  — lakes ≥ 0.25 km², shores simplified to ~20 m, 5° cells  (zoomed in)
  data/lakes/index.json    — which cells exist and the area each one's lakes cover

Cell file: {"q": quantum, "p": [polygon, ...]}, polygon = [ring, ...] (first ring = shore, the rest =
islands), ring = [x0, y0, dx1, dy1, ...] in integer units of q degrees, deltas after the first point.

Lakes the map already draws from Natural Earth (and anything over 500 km², like the Caspian) are left
out, so shores are never drawn twice.

Usage: python3 scripts/build_lakes.py map.geo.json [natural-earth-lakes.geojson] [countries.geojson]   (needs shapely)
"""
import json, math, os, sys
from collections import defaultdict
from shapely.geometry import Polygon, shape as to_shape
from shapely.strtree import STRtree
from shapely.prepared import prep

SRC = sys.argv[1]
OUT = os.path.join(os.path.dirname(__file__), "..", "data", "lakes")
LEVELS = [  # name, min km², simplify tolerance (deg), cell size (deg), quantum (deg)
    ("m", 5.0, 0.002, 30, 1e-3),
    ("d", 0.25, 0.0002, 5, 1e-4),
]


def km2(ring):
    lat = ring[0][1]
    a = sum(ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1] for i in range(len(ring) - 1))
    return abs(a) / 2 * 111.32 * 110.57 * math.cos(math.radians(lat))


def enc(ring, q):
    out, px, py = [], 0, 0
    for i, (x, y) in enumerate(ring[:-1]):          # drop the closing point
        ix, iy = round(x / q), round(y / q)
        if i == 0:
            out += [ix, iy]
        elif ix != px or iy != py:
            out += [ix - px, iy - py]
        else:
            continue
        px, py = ix, iy
    return out if len(out) >= 6 else None


MAX_KM2 = 500


def main():
    polys = json.load(open(SRC))["geometries"][0]["coordinates"]
    ne = []
    if len(sys.argv) > 2:
        for f in json.load(open(sys.argv[2]))["features"]:
            if f.get("geometry"):
                g = to_shape(f["geometry"])
                ne.append(g if g.is_valid else g.buffer(0))
    tree = STRtree(ne) if ne else None
    # land (country shapes): a lake must lie on land — pieces of seas cut into chunks are dropped
    land = []
    if len(sys.argv) > 3:
        for f in json.load(open(sys.argv[3]))["features"]:
            if f.get("geometry"):
                g = to_shape(f["geometry"])
                land.append(g if g.is_valid else g.buffer(0))
    ltree = STRtree(land) if land else None
    lprep = [prep(g) for g in land]

    def on_land(sh):
        if ltree is None:
            return True
        a = sh.area
        if a <= 0:
            return True
        cand = ltree.query(sh)
        if any(lprep[i].contains(sh) for i in cand):     # the usual case, and fast
            return True
        if not sh.is_valid:
            sh = sh.buffer(0)
        try:
            inside = sum(land[i].intersection(sh).area for i in cand)
        except Exception:
            return True                      # can't tell: keep it
        return inside >= 0.8 * a
    skipped = 0
    os.makedirs(OUT, exist_ok=True)
    index = {}
    for name, min_km2, tol, cell, q in LEVELS:
        cells = defaultdict(list)
        boxes = {}
        for p in polys:
            a = km2(p[0])
            if a < min_km2:
                continue
            if a > MAX_KM2:
                skipped += 1
                continue
            shape = Polygon(p[0], p[1:]).simplify(tol, preserve_topology=True)
            if shape.is_empty or shape.geom_type != "Polygon":
                continue
            if (tree is not None and any(ne[i].intersects(shape) for i in tree.query(shape))) or not on_land(shape):
                skipped += 1
                continue
            rings = [enc(list(shape.exterior.coords), q)] + [enc(list(r.coords), q) for r in shape.interiors]
            if rings[0] is None:
                continue
            rings = [r for r in rings if r]
            x0, y0, x1, y1 = shape.bounds
            cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
            key = f"{math.floor(cx / cell) * cell}_{math.floor(cy / cell) * cell}"
            cells[key].append(rings)
            b = boxes.get(key)
            boxes[key] = [min(b[0], x0), min(b[1], y0), max(b[2], x1), max(b[3], y1)] if b else [x0, y0, x1, y1]
        d = os.path.join(OUT, name)
        os.makedirs(d, exist_ok=True)
        for f in os.listdir(d):
            os.remove(os.path.join(d, f))
        total = 0
        for key, ps in cells.items():
            s = json.dumps({"q": q, "p": ps}, separators=(",", ":"))
            open(os.path.join(d, key + ".json"), "w").write(s)
            total += len(s)
        index[name] = {k: [round(v, 3) for v in b] for k, b in boxes.items()}
        print(f"{name}: skipped {skipped} already on the map or too big")
        skipped = 0
        print(f"{name}: {sum(len(v) for v in cells.values())} lakes in {len(cells)} cells, {total / 1e6:.1f} MB")
    json.dump(index, open(os.path.join(OUT, "index.json"), "w"), separators=(",", ":"))


main()
