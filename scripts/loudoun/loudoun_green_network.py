"""(Copied from the GSAPP assignment-3 project, src/loudoun_green_network.py; run it there.)

Unsealed-ground networks inside Loudoun data-center parcels and residential subdivisions.

A habitat-connectivity proxy, not a species survey. For every land-use unit (src/loudoun_comparison.py
inputs), 30 m cells whose 2024 Annual NLCD fractional impervious cover is below SEALED_MAX % are
"unsealed". Touching unsealed cells (8-neighbour) form patches; two patches are linked when they lie
within LINK_M of each other, a short gap that small birds, pollinators and small mammals cross routinely.
Overlaps follow the comparison's priority: data center > warehouse > subdivision.

Writes data/processed/loudoun/green_network.json and the story asset sites/server-farm-story/dist/data/eco.json
(two exemplar units drawn over the 1.2 km NAIP frames, plus per-use totals).
Run from assignment-3/:  .venv/bin/python src/loudoun_green_network.py
"""
from __future__ import annotations

import json
from pathlib import Path

import geopandas as gpd
import numpy as np
from affine import Affine
from pyproj import CRS, Transformer
from rasterio.features import rasterize
from scipy import ndimage

ROOT = Path(__file__).resolve().parents[1]
WIN = ROOT / "data/raw/loudoun/nlcd_window"
OUT = ROOT / "data/processed/loudoun"
STORY = ROOT / "sites/server-farm-story/dist"
SEALED_MAX = 25
LINK_M = 90
CELL = 30
ORDER = ["suburb", "warehouse", "data_center"]  # later overwrites earlier
EXEMPLARS = {"data_center": "203354208000", "suburb": "ALDIE ESTATES"}


def unit_network(mask_unit, imp):
    """Patches and links for one unit. Returns patch labels, sizes, centroids (row, col), edge list."""
    open_ = mask_unit & (imp < SEALED_MAX)
    lab, n = ndimage.label(open_, structure=np.ones((3, 3)))
    if n == 0:
        return lab, np.array([]), np.zeros((0, 2)), [], open_
    idx = np.arange(1, n + 1)
    sizes = ndimage.sum(np.ones_like(lab), lab, idx)
    cents = np.array(ndimage.center_of_mass(np.ones_like(lab), lab, idx))
    r = LINK_M // CELL
    st = np.ones((2 * r + 1, 2 * r + 1), bool)
    edges = set()
    for k, sl in enumerate(ndimage.find_objects(lab), start=1):
        r0, c0 = max(sl[0].start - r, 0), max(sl[1].start - r, 0)
        sub = lab[r0:sl[0].stop + r, c0:sl[1].stop + r]
        grown = ndimage.binary_dilation(sub == k, st)
        for o in np.unique(sub[grown]):
            if o and o != k:
                edges.add((int(min(k, o)), int(max(k, o))))
    return lab, sizes, cents, sorted(edges), open_


def largest_network_share(n, sizes, edges):
    parent = list(range(n + 1))
    def f(a):
        while parent[a] != a:
            parent[a] = parent[parent[a]]; a = parent[a]
        return a
    for a, b in edges:
        parent[f(a)] = f(b)
    comp = {}
    for k in range(1, n + 1):
        comp[f(k)] = comp.get(f(k), 0) + sizes[k - 1]
    return max(comp.values()) / sizes.sum() if comp else 0.0


def main():
    meta = json.loads((WIN / "window.json").read_text())
    tr = Affine(*meta["transform"])
    imp = np.load(WIN / "imp_2024.npy").astype(float)
    crs = CRS.from_wkt(meta["crs_wkt"])
    uses = gpd.read_file(OUT / "loudoun_uses.geojson").to_crs(crs)
    uses["uid"] = np.arange(1, len(uses) + 1)
    owner = np.zeros(imp.shape, np.int32)
    for u in ORDER:
        g = uses[uses.use == u]
        r = rasterize(zip(g.geometry, g.uid), out_shape=imp.shape, transform=tr, fill=0, dtype="int32")
        owner = np.where(r > 0, r, owner)
    use_of = dict(zip(uses.uid, uses.use))

    totals = {u: dict(cells=0, unsealed=0, patches=0, links=0, linked_cells=0) for u in ORDER}
    objs = ndimage.find_objects(owner)
    for uid, sl in enumerate(objs, start=1):
        if sl is None:
            continue
        m = owner[sl] == uid
        lab, sizes, cents, edges, open_ = unit_network(m, imp[sl])
        t = totals[use_of[uid]]
        t["cells"] += int(m.sum()); t["unsealed"] += int(open_.sum())
        t["patches"] += len(sizes); t["links"] += len(edges)
        linked = {a for e in edges for a in e}
        t["linked_cells"] += int(sum(sizes[k - 1] for k in linked))
    per_use = {}
    for u, t in totals.items():
        ha = t["cells"] * 0.09
        per_use[u] = dict(ha=round(ha, 1), unsealed_pct=round(100 * t["unsealed"] / t["cells"], 1),
                          patches_per_10ha=round(10 * t["patches"] / ha, 2), links_per_10ha=round(10 * t["links"] / ha, 2),
                          unsealed_linked_pct=round(100 * t["linked_cells"] / max(t["unsealed"], 1), 1))

    # exemplars, in 1.2 km frame coordinates (0-1, origin top-left), matching img/frames.json
    frames = {f["use"]: f for f in json.loads((STORY / "img/frames.json").read_text())}
    to_ll = Transformer.from_crs(crs, 4326, always_xy=True)
    ex = {}
    for u, unit in EXEMPLARS.items():
        rows = uses[(uses.use == u) & (uses.unit_id == unit)]
        mask = np.isin(owner, rows.uid.to_numpy())
        rr, cc = np.nonzero(mask)
        sl = (slice(rr.min(), rr.max() + 1), slice(cc.min(), cc.max() + 1))
        lab, sizes, cents, edges, open_ = unit_network(mask[sl], imp[sl])
        lon0, lat0 = frames[u]["center"]; S = frames[u]["size_m"]
        kx = 111320 * np.cos(np.radians(lat0)); ky = 110540
        def frac(r, c):
            x, y = tr * (c + sl[1].start + 0.5, r + sl[0].start + 0.5)
            lon, lat = to_ll.transform(x, y)
            return [round(0.5 + (lon - lon0) * kx / S, 4), round(0.5 - (lat - lat0) * ky / S, 4)]
        sealed = [frac(r, c) for r, c in zip(*np.nonzero(mask[sl] & ~open_[...]))]
        nodes = [dict(p=frac(*cents[k]), ha=round(sizes[k] * 0.09, 2)) for k in range(len(sizes))]
        ex[u] = dict(unit=unit, image=frames[u]["images"]["2025"], size_m=S,
                     cells=int(mask.sum()), unsealed=int(open_.sum()),
                     nodes=nodes, edges=[[a - 1, b - 1] for a, b in edges], sealed=sealed,
                     largest_network_pct=round(100 * largest_network_share(len(sizes), sizes, edges), 1) if len(sizes) else 0)
        print(u, unit, "cells", ex[u]["cells"], "unsealed", ex[u]["unsealed"], "patches", len(nodes), "links", len(edges))
    res = dict(sealed_max_pct=SEALED_MAX, link_m=LINK_M, per_use=per_use, exemplars=ex)
    (OUT / "green_network.json").write_text(json.dumps(dict(sealed_max_pct=SEALED_MAX, link_m=LINK_M, per_use=per_use), indent=1))
    (STORY / "data/eco.json").write_text(json.dumps(res, separators=(",", ":")))
    print(json.dumps(per_use, indent=1))


if __name__ == "__main__":
    main()
