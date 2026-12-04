"""(Copied from the GSAPP assignment-3 project; paths are relative to that project.)

Species recorded inside Loudoun data-center parcels and residential subdivisions (GBIF).

For every data-center parcel and subdivision in data/processed/loudoun/loudoun_uses.geojson, the GBIF
occurrence API is asked which species have records inside the polygon (grouped afterwards by GBIF taxonomy)
(2010-2025, coordinates without geospatial issues, uncertainty not filtered by the API). The API
returns species with record counts (facet=speciesKey), so no raw occurrences are downloaded.

Records follow people: subdivisions have residents and eBird/iNaturalist users, while data-center
parcels are fenced. Richness is therefore also compared at equal effort (rarefied to the same
number of records) and at equal area (a fixed-seed draw of subdivisions matching data-center area).

Writes data/raw/loudoun_gbif/ (cache), data/processed/loudoun/species.json and the story asset
sites/server-farm-story/dist/data/species.json. Data: GBIF.org occurrence search API (CC0/CC BY records).
Run from assignment-3/:  .venv/bin/python src/loudoun_species.py
"""
from __future__ import annotations

import concurrent.futures
import json
import math
import time
import urllib.parse
import urllib.request
from pathlib import Path

import geopandas as gpd
import numpy as np
from shapely.geometry import MultiPolygon, Polygon
from shapely.geometry.polygon import orient

ROOT = Path(__file__).resolve().parents[1]
RAW = ROOT / "data/raw/loudoun_gbif"
OUT = ROOT / "data/processed/loudoun"
STORY = ROOT / "sites/server-farm-story/dist/data"
API = "https://api.gbif.org/v1/occurrence/search"
GROUPS = {"birds": [212], "plants": [6], "insects": [216], "mammals": [359], "reptiles & amphibians": [358, 131], "fungi": [5]}
USES = ["data_center", "suburb"]


def get(url):
    for attempt in range(5):
        try:
            with urllib.request.urlopen(url, timeout=90) as r:
                return json.load(r)
        except Exception:
            time.sleep(1.5 * 2 ** attempt)
    return None


def wkt(g):
    g = g.simplify(0.00008)
    polys = [g] if isinstance(g, Polygon) else list(g.geoms)
    polys = [orient(p.buffer(0) if not p.is_valid else p, 1.0) for p in polys if p.area > 0]
    polys = [Polygon(p.exterior) for p in polys]  # GBIF rejects some holes; parcels rarely have them
    m = polys[0] if len(polys) == 1 else MultiPolygon(polys)
    return m.wkt


def unit_species(args):
    key, geom = args
    path = RAW / f"{key}.json"
    if path.exists():
        return key, json.loads(path.read_text())
    w = wkt(geom)
    q = dict(geometry=w, year="2010,2025", hasCoordinate="true", hasGeospatialIssue="false", limit=0,
             facet="speciesKey", facetLimit=5000)
    r = get(API + "?" + urllib.parse.urlencode(q))
    res = {"records": r["count"] if r else None,
           "species": {c["name"]: c["count"] for c in (r["facets"][0]["counts"] if r and r.get("facets") else [])}}
    if r is not None:
        path.write_text(json.dumps(res))
    return key, res


def group_of(info):
    k, c = str(info.get("kingdomKey")), str(info.get("classKey"))
    if c == "212": return "birds"
    if k == "6": return "plants"
    if c == "216": return "insects"
    if c == "359": return "mammals"
    if c in ("358", "131", "11592253", "11418114"): return "reptiles & amphibians"
    if k == "5": return "fungi"
    return "other"


def rarefy(counts, n):
    """Expected species in a random draw of n records (Hurlbert)."""
    N = sum(counts)
    if n >= N:
        return float(len(counts))
    lg = lambda a, b: math.lgamma(a + 1) - math.lgamma(b + 1) - math.lgamma(a - b + 1)
    base = lg(N, n)
    return sum(1 - math.exp(lg(N - c, n) - base) if N - c >= n else 1 for c in counts)


def main():
    RAW.mkdir(parents=True, exist_ok=True)
    u = gpd.read_file(OUT / "loudoun_uses.geojson").to_crs(4326)
    u = u[u.use.isin(USES)].reset_index(drop=True)
    u["key"] = u.use + "_" + u.unit_id.astype(str).str.replace(r"[^A-Za-z0-9]+", "_", regex=True) + "_" + u.index.astype(str)
    u["ha"] = u.to_crs(5070).area / 1e4
    with concurrent.futures.ThreadPoolExecutor(6) as pool:
        res = dict(pool.map(unit_species, zip(u.key, u.geometry)))
    u["records"] = [res[k]["records"] for k in u.key]
    print("missing", int(u.records.isna().sum()))

    def unit_counts(k):
        r = res[k]
        if "species" in r:
            return r["species"]
        out = {}
        for d in r.get("groups", {}).values():
            for sp, c in d.items():
                out[sp] = out.get(sp, 0) + c
        return out

    names_path = RAW / "_names.json"
    names = json.loads(names_path.read_text()) if names_path.exists() else {}
    allkeys = {sp for k in u.key for sp in unit_counts(k)}
    def nm(k):
        r = get(f"https://api.gbif.org/v1/species/{k}")
        return k, (dict(sci=r.get("canonicalName") or r.get("scientificName"), kingdomKey=r.get("kingdomKey"), classKey=r.get("classKey"))
                   if r else dict(sci=k))
    todo = [k for k in allkeys if k not in names or "kingdomKey" not in names[k]]
    with concurrent.futures.ThreadPoolExecutor(8) as pool:
        names.update(dict(pool.map(nm, todo)))
    names_path.write_text(json.dumps(names))
    grp_of = {k: group_of(names[k]) for k in allkeys}

    def pool_units(sel):
        sp = {}
        for k in sel.key:
            for s_, c in unit_counts(k).items():
                sp[s_] = sp.get(s_, 0) + c
        return sp, grp_of

    rng = np.random.default_rng(2025)
    dc = u[u.use == "data_center"]
    sub = u[u.use == "suburb"].sample(frac=1, random_state=7)
    sub_eq = sub[sub.ha.cumsum() <= dc.ha.sum() * 1.0001]  # equal-area draw of subdivisions
    sets = {"data_center": dc, "suburb": u[u.use == "suburb"], "suburb_equal_area": sub_eq}
    pooled = {k: pool_units(v) for k, v in sets.items()}
    n_min = min(sum(pooled[k][0].values()) for k in ["data_center", "suburb_equal_area"])
    summary = {}
    for k, (sp, grp) in pooled.items():
        sel = sets[k]
        by = {g: sum(1 for s in sp if grp[s] == g) for g in list(GROUPS) + ["other"]}
        summary[k] = dict(units=len(sel), ha=round(float(sel.ha.sum()), 1), records=int(sum(sp.values())),
                          species=len(sp), species_by_group=by,
                          units_with_records=int((sel.records > 0).sum()),
                          rarefied_species=round(rarefy(list(sp.values()), n_min), 1))
    summary["rarefied_to_records"] = n_min

    net = {}
    for k in ["data_center", "suburb_equal_area"]:
        sp, grp = pooled[k]
        net[k] = {g: sorted([[names[s]["sci"], sp[s]] for s in sp if grp[s] == g], key=lambda x: -x[1]) for g in list(GROUPS) + ["other"]}
    out = dict(source="GBIF.org occurrence search API, records 2010–2025", groups=list(GROUPS) + ["other"], summary=summary, network=net)
    (OUT / "species.json").write_text(json.dumps(dict(summary=summary), indent=1))
    STORY.mkdir(parents=True, exist_ok=True)
    (STORY / "species.json").write_text(json.dumps(out, separators=(",", ":")))
    print(json.dumps(summary, indent=1))


if __name__ == "__main__":
    main()
