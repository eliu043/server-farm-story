"""(Copied from the GSAPP assignment-3 project; paths are relative to that project.)

Power and water infrastructure around Meta's Altoona campus, from OpenStreetMap.

Reads data/raw/altoona_infra/osm.json (Overpass extract, 41.55-41.76 N, 93.60-93.33 W, fetched
2026-12-04: power lines, substations, plants, waterways, water bodies, water towers, wastewater plants,
data-center buildings) and writes sites/server-farm-story/dist/data/altoona_infra.geojson with
short properties (k kind, kv voltage, n name), plus summary distances to the campus outline.
Run from assignment-3/:  .venv/bin/python src/altoona_infra.py
"""
from __future__ import annotations

import json
import re
from pathlib import Path

import geopandas as gpd
from shapely.geometry import LineString, Point, Polygon, mapping

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "sites/server-farm-story/dist/data/altoona_infra.geojson"
CAMPUS = "campus:00545730285"


def kind(t):
    if t.get("power") in ("line", "minor_line", "cable"): return "line"
    if t.get("power") in ("substation", "plant"): return t["power"]
    if t.get("waterway"): return "stream" if t["waterway"] in ("stream", "ditch", "canal") else "river"
    if t.get("natural") == "water": return "water"
    if t.get("man_made") in ("water_tower", "reservoir_covered"): return "tower"
    if t.get("man_made") in ("wastewater_plant", "water_works"): return "wastewater"
    if "data_center" in (t.get("building"), t.get("telecom")): return "dc"
    return None


def main():
    d = json.loads((ROOT / "data/raw/altoona_infra/osm.json").read_text())
    rows = []
    for e in d["elements"]:
        t = e.get("tags", {}); k = kind(t)
        if not k: continue
        if e["type"] == "node":
            g = Point(e["lon"], e["lat"])
        elif e["type"] == "way":
            c = [(p["lon"], p["lat"]) for p in e.get("geometry", [])]
            if len(c) < 2: continue
            closed = c[0] == c[-1] and len(c) > 3
            g = Polygon(c) if closed and k not in ("line", "stream", "river") else LineString(c)
        else:  # relation (multipolygon water / plant): keep outer members as polygons
            outer = [m for m in e.get("members", []) if m.get("role") == "outer" and m.get("geometry")]
            polys = [Polygon([(p["lon"], p["lat"]) for p in m["geometry"]]) for m in outer if len(m["geometry"]) > 3 and m["geometry"][0] == m["geometry"][-1]]
            if not polys: continue
            g = max(polys, key=lambda p: p.area)
        kv = max([int(x) // 1000 for x in (t.get("voltage") or "").split(";") if x.isdigit()] or [0])
        if k == "tower": g = g.centroid
        rows.append(dict(k=k, kv=kv, n=t.get("name"), geometry=g))
    gdf = gpd.GeoDataFrame(rows, crs=4326)
    # small ponds and unnamed ditches clutter the frame; keep water bodies over 0.5 ha
    m = gdf.to_crs(5070)
    keep = ~((gdf.k == "water") & (m.area < 5000))
    gdf = gdf[keep].copy()
    gdf["geometry"] = gdf.geometry.simplify(0.00012)
    camp = gpd.read_file(ROOT / "data/processed/national_sites/site_screen.gpkg").to_crs(5070)
    c = camp[camp.record_id == CAMPUS].geometry.iloc[0]
    m = gdf.to_crs(5070)
    lines = m[m.k == "line"]
    summ = dict(campus_ha=round(c.area / 1e4, 1),
                hv_line_km_in_campus=round(lines[lines.kv >= 161].geometry.intersection(c).length.sum() / 1000, 1),
                line_km_within_5km={int(v): round(g.geometry.length.sum() / 1000, 1) for v, g in lines[lines.distance(c) <= 5000].groupby("kv")},
                substations_in_campus=int(((m.k == "substation") & (m.distance(c) == 0)).sum()))
    s = json.dumps(dict(type="FeatureCollection", summary=summ,
                        features=[dict(type="Feature", geometry=mapping(r.geometry), properties={k: v for k, v in dict(k=r.k, kv=int(r.kv), n=r.n).items() if v not in (None, 0)})
                                  for r in gdf.itertuples()]), separators=(",", ":"))
    s = re.sub(r"(\d+\.\d{4})\d+", r"\1", s)
    OUT.write_text(s)
    print(summ, f"{len(s)/1024:.0f} KB", gdf.k.value_counts().to_dict())


if __name__ == "__main__":
    main()
