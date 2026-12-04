"""Copied from the GSAPP assignment-3 project, where it runs from src/ and imports
national_screen.py and landscape_history.py from that folder. Kept here for transparency.

Expanded national screen: campus outlines plus building-outline sites.

The campus-only screen (national_screen.py / analyze_national.py) samples the 132 unique
IM3 campus polygons. This run adds the atlas's building polygons that lie outside those
campuses, grouped into sites (buildings within CLUSTER_M of each other form one site).
Building sites are sampled on their footprints only, so they measure the ground under
the buildings, while campus outlines also include parking, yards and open ground.
Point-only records (no area) are still excluded.

Outputs: data/raw/site_pixel_histories/ (index, membership, annual NLCD arrays) and
data/processed/national_sites/ (pixel_histories.csv, site_screen.gpkg, region_screen.geojson,
summary.json). The campus-only outputs are left untouched.

Run from assignment-3/:  .venv/bin/python src/national_sites.py --workers 6
"""
from __future__ import annotations

import argparse
import concurrent.futures
import json
import sys
from pathlib import Path

import geopandas as gpd
import numpy as np
import pandas as pd
import rasterio
from pyproj import Transformer
from rasterio.features import geometry_mask
from rasterio.windows import Window
from shapely.geometry import box

sys.path.insert(0, str(Path(__file__).resolve().parent))
import national_screen as ns  # noqa: E402
from landscape_history import trajectory_metrics, TRAJECTORIES  # noqa: E402

ROOT = ns.ROOT
GPKG = ROOT / "data/raw/im3_us_data_center_locations.gpkg"
CACHE = ROOT / "data/raw/site_pixel_histories"
OUT = ROOT / "data/processed/national_sites"
CLUSTER_M = 250


def _mode(s: pd.Series):
    s = s.dropna()
    return s.mode().iloc[0] if len(s) else None


def sites(crs) -> gpd.GeoDataFrame:
    campus = gpd.read_file(GPKG, layer="campus").to_crs(5070)
    campus["geometry"] = campus.geometry.make_valid()
    campus["record_id"] = "campus:" + campus.id.astype(str)
    campus = campus.dissolve(by="record_id", as_index=False, aggfunc={
        "name": "first", "operator": "first",
        "state_abb": lambda s: ", ".join(sorted(s.dropna().unique())),
        "county": lambda s: ", ".join(sorted(s.dropna().unique()))})
    campus["kind"] = "campus"; campus["buildings"] = np.nan

    b = gpd.read_file(GPKG, layer="building").to_crs(5070).drop_duplicates("id")
    b["geometry"] = b.geometry.make_valid()
    inside = b.geometry.representative_point().within(campus.geometry.union_all())
    b = b[~inside].copy()
    blobs = gpd.GeoDataFrame(geometry=list(b.buffer(CLUSTER_M / 2).union_all().geoms), crs=5070)
    blobs["cluster"] = np.arange(len(blobs))
    b = gpd.sjoin(b, blobs, predicate="intersects").drop_duplicates("id")
    rows = []
    for k, g in b.groupby("cluster"):
        rows.append(dict(record_id=f"site:{k:04d}", name=_mode(g["name"]), operator=_mode(g["operator"]),
                         state_abb=", ".join(sorted(g.state_abb.dropna().unique())),
                         county=", ".join(sorted(g.county.dropna().unique())),
                         kind="buildings", buildings=len(g), geometry=g.geometry.union_all()))
    bsites = gpd.GeoDataFrame(rows, crs=5070)
    keep = ["record_id", "name", "operator", "state_abb", "county", "kind", "buildings", "geometry"]
    return pd.concat([campus[keep], bsites[keep]], ignore_index=True).pipe(gpd.GeoDataFrame, crs=5070).to_crs(crs)


def build_index():
    CACHE.mkdir(parents=True, exist_ok=True)
    entries = ns.source_files()
    with rasterio.Env(**ns.ENV), rasterio.open(entries[0]["url"]) as ds:
        transform, crs, width, height = ds.transform, ds.crs, ds.width, ds.height
        grid = dict(crs_wkt=crs.to_wkt(), transform=list(transform)[:6], width=width, height=height,
                    pixel_area_ha=abs(transform.a * transform.e) / 10000, block_shape=list(ds.block_shapes[0]))
    s = sites(crs)
    members, audit = [], []
    inv = ~transform
    for rec in s.itertuples():
        xmin, ymin, xmax, ymax = rec.geometry.bounds
        c0, r0 = inv * (xmin, ymax); c1, r1 = inv * (xmax, ymin)
        r0, c0 = max(0, int(np.floor(r0))), max(0, int(np.floor(c0)))
        r1, c1 = min(height, int(np.ceil(r1))), min(width, int(np.ceil(c1)))
        n = 0
        if r1 > r0 and c1 > c0:
            local = rasterio.windows.transform(Window(c0, r0, c1 - c0, r1 - r0), transform)
            m = geometry_mask([rec.geometry], out_shape=(r1 - r0, c1 - c0), transform=local, invert=True, all_touched=False)
            rr, cc = np.nonzero(m)
            ids = (rr + r0).astype(np.int64) * width + (cc + c0)
            n = len(ids)
            if n:
                members.append(pd.DataFrame({"pixel_id": ids, "record_id": rec.record_id}))
        audit.append(dict(record_id=rec.record_id, kind=rec.kind, pixel_centres=n, polygon_ha=rec.geometry.area / 1e4))
    membership = pd.concat(members, ignore_index=True).drop_duplicates()
    ids = np.sort(membership.pixel_id.unique()); rows, cols = ids // width, ids % width
    x = transform.c + (cols + 0.5) * transform.a; y = transform.f + (rows + 0.5) * transform.e
    px, py = Transformer.from_crs(crs, 5070, always_xy=True).transform(x, y)
    gx = np.floor(np.array(px) / 50000).astype(int); gy = np.floor(np.array(py) / 50000).astype(int)
    index = pd.DataFrame(dict(pixel_id=ids, row=rows, col=cols, x=x, y=y, gx=gx, gy=gy))
    index["region_id"] = index.gx.astype(str) + "_" + index.gy.astype(str)
    index.to_csv(CACHE / "pixel_index.csv", index=False)
    membership.to_csv(CACHE / "site_membership.csv", index=False)
    pd.DataFrame(audit).to_csv(CACHE / "geometry_audit.csv", index=False)
    s.to_crs(4326).to_file(CACHE / "sites.gpkg", driver="GPKG")
    meta = dict(product="Annual NLCD C1V1", period=[entries[0]["year"], entries[-1]["year"]],
                source="USGS via Kyle Barron / Source Cooperative public mirror", dataset_doi="https://doi.org/10.5066/P94UXNTS",
                pixel_index_sha256=ns.sha256(CACHE / "pixel_index.csv"), inventory_sha256=ns.sha256(GPKG),
                source_files=entries, grid=grid, cluster_m=CLUSTER_M,
                inclusion="Pixel centres within IM3 campus polygons, plus within IM3 building polygons outside campuses "
                          f"(grouped into sites within {CLUSTER_M} m). Point records excluded.")
    (CACHE / "provenance.json").write_text(json.dumps(meta, indent=2))
    return index, meta


def acquire(workers: int):
    if (CACHE / "pixel_index.csv").exists():
        index = pd.read_csv(CACHE / "pixel_index.csv"); meta = json.loads((CACHE / "provenance.json").read_text())
    else:
        index, meta = build_index()
    print(f"{len(index):,} unique site pixels", flush=True)
    ns.CACHE = CACHE  # fetch_year writes beside the index it was given
    with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as pool:
        for f in concurrent.futures.as_completed([pool.submit(ns.fetch_year, e, index, meta) for e in meta["source_files"]]):
            print(*f.result(), flush=True)
    return index, meta


def summarize(frame: pd.DataFrame, pixel_ha: float = 0.09) -> dict:
    confirmed = frame.valid & ~frame.provisional & (frame.final_cover != 0)
    conv = confirmed & frame.trajectory.isin([1, 2, 3])
    date = frame.loc[conv & (frame.first_developed_year > 0), "first_developed_year"]
    ha = lambda m: round(int(m.sum()) * pixel_ha, 2)
    return dict(sampled_ha=round(len(frame) * pixel_ha, 2), provisional_ha=ha(frame.valid & frame.provisional),
                candidate_conversion_ha=ha(conv),
                woodland_agriculture_developed_ha=ha(confirmed & (frame.trajectory == 1)),
                woodland_developed_ha=ha(confirmed & (frame.trajectory == 2)),
                agriculture_developed_ha=ha(confirmed & (frame.trajectory == 3)),
                other_cover_developed_ha=ha(confirmed & (frame.trajectory == 4)),
                developed_at_1985_start_ha=ha(confirmed & (frame.trajectory == 5)),
                not_confirmed_developed_ha=ha(confirmed & (frame.trajectory == 6)),
                median_candidate_first_developed_year=float(date.median()) if len(date) else np.nan)


def analyze(index: pd.DataFrame, meta: dict, persistence: int = 3):
    OUT.mkdir(parents=True, exist_ok=True)
    years = np.array([e["year"] for e in meta["source_files"]])
    raw = np.stack([np.load(CACHE / f"{y}.npy") for y in years])
    m = trajectory_metrics(raw[:, None, :], years, persistence)
    px = index.copy()
    for t, s in [("valid", "valid"), ("trajectory", "trajectory"), ("provisional", "provisional_terminal_change"),
                 ("first_developed_year", "first_developed_year"), ("last_change_year", "last_change_year"),
                 ("years_since_last_change", "years_since_last_confirmed_change"), ("final_cover", "final_confirmed_cover")]:
        px[t] = m[s].reshape(-1)
    px["trajectory_label"] = px.trajectory.map(TRAJECTORIES)
    mem = pd.read_csv(CACHE / "site_membership.csv")
    # one owning site per pixel (campus first) so site totals add up
    own = mem.sort_values("record_id").drop_duplicates("pixel_id")
    px = px.merge(own.rename(columns={"record_id": "site_id"}), on="pixel_id", how="left")
    px.to_csv(OUT / "pixel_histories.csv", index=False)

    s = gpd.read_file(CACHE / "sites.gpkg")
    stats = pd.DataFrame([dict(record_id=k, **summarize(g)) for k, g in px.groupby("site_id")])
    s = s.merge(stats, on="record_id", how="inner")
    s.to_file(OUT / "site_screen.gpkg", driver="GPKG")

    labels = px[["site_id", "region_id"]].merge(s[["record_id", "state_abb", "county"]], left_on="site_id", right_on="record_id")
    rows = []
    for rid, g in px.groupby("region_id"):
        o = labels[labels.region_id == rid]
        gx, gy = map(int, rid.split("_"))
        rows.append(dict(region_id=rid, **summarize(g), mapped_campus_features=o.site_id.nunique(),
                         states="; ".join(sorted(o.state_abb.dropna().unique())),
                         counties="; ".join(sorted(o.county.dropna().unique())),
                         geometry=box(gx * 50000, gy * 50000, (gx + 1) * 50000, (gy + 1) * 50000)))
    reg = gpd.GeoDataFrame(rows, crs=5070).sort_values("candidate_conversion_ha", ascending=False).reset_index(drop=True)
    reg["area_rank"] = np.arange(1, len(reg) + 1)
    reg.to_crs(4326).to_file(OUT / "region_screen.geojson", driver="GeoJSON")
    summary = dict(**summarize(px), sites=len(s), campus_sites=int((s.kind == "campus").sum()),
                   building_sites=int((s.kind == "buildings").sum()), native_pixels=len(px), regions=len(reg),
                   by_kind={k: summarize(px[px.site_id.isin(s.record_id[s.kind == k])]) for k in ["campus", "buildings"]},
                   persistence_years=persistence, inclusion=meta["inclusion"])
    (OUT / "summary.json").write_text(json.dumps(summary, indent=2))
    print(json.dumps(summary, indent=1))


if __name__ == "__main__":
    ap = argparse.ArgumentParser(); ap.add_argument("--workers", type=int, default=6)
    a = ap.parse_args()
    analyze(*acquire(a.workers))
