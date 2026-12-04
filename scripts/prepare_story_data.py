"""Build the browser assets in data/ from the national conversion screen outputs.

The analysis inputs live outside this repository (the GSAPP assignment-3 project):
  <source>/data/processed/national_sites/*       expanded site screen outputs (src/national_sites.py)
  <source>/data/raw/site_pixel_histories/*.npy   annual NLCD class arrays

Run from the repository root (needs geopandas, shapely, pyproj, pandas, numpy):
  python scripts/prepare_story_data.py --source "/path/to/assignment-3"
"""
from __future__ import annotations

import json
from collections import defaultdict
from pathlib import Path

import geopandas as gpd
import numpy as np
import pandas as pd
from pyproj import Transformer
from shapely.geometry import box, mapping
from shapely.ops import transform, unary_union

import argparse
import os

HERE = Path(__file__).resolve().parent
_ap = argparse.ArgumentParser()
_ap.add_argument("--source", default=os.environ.get("SERVER_FARM_SOURCE",
                 str(Path.home() / "Documents/GSAPP/Fall 2026/GIS for Design Practices/assignment-3")))
_ap.add_argument("--out", default=str(HERE.parent / "data"))
_args, _ = _ap.parse_known_args()
ROOT = Path(_args.source)
NAT = ROOT / "data/processed/national_sites"  # campus outlines + building-outline sites
RAW = ROOT / "data/raw/site_pixel_histories"
OUT = Path(_args.out)
OUT.mkdir(parents=True, exist_ok=True)

PIXEL_HA = 0.09
HALF = 15.0  # native 30 m cell, coordinates are pixel centres (EPSG:5070)
N_DOTS = 1000
STORY_REGIONS = ["31_38", "4_41", "-1_40"]  # Loudoun/Prince William, Des Moines, Omaha

# Five simplified classes. Provisional histories are folded into "unresolved".
CLASSES = [
    ("farm", "Farmland before development"),
    ("wood", "Woodland before development"),
    ("other", "Other cover before development"),
    ("dev85", "Already developed by 1985"),
    ("open", "Not yet developed or unresolved"),
]
CODE = {k: i for i, (k, _) in enumerate(CLASSES)}


def classify(traj: np.ndarray, prov: np.ndarray) -> np.ndarray:
    out = np.full(traj.shape, CODE["open"], dtype=np.int8)
    ok = ~prov
    out[ok & np.isin(traj, [1, 3])] = CODE["farm"]
    out[ok & (traj == 2)] = CODE["wood"]
    out[ok & (traj == 4)] = CODE["other"]
    out[ok & (traj == 5)] = CODE["dev85"]
    return out


def rnd(geom, nd=6):
    return transform(lambda x, y, z=None: (np.round(x, nd), np.round(y, nd)), geom)


def main() -> None:
    px = pd.read_csv(NAT / "pixel_histories.csv")
    px["provisional"] = px["provisional"].astype(str).str.lower().eq("true")
    px["cls"] = classify(px["trajectory"].to_numpy(), px["provisional"].to_numpy())
    # first persistent developed year only meaningful for confirmed conversions
    px["year"] = np.where(px["cls"].isin([CODE["farm"], CODE["wood"], CODE["other"]]),
                          px["first_developed_year"].clip(lower=0), 0).astype(int)

    # farmland split: NLCD class the year before persistent development (81 pasture/hay, 82 crops)
    raw = {y: np.load(RAW / f"{y}.npy") for y in range(1985, 2025)}
    fy = px["first_developed_year"].to_numpy()
    prior = np.array([raw[y - 1][i] if 1985 < y <= 2024 else 0 for i, y in enumerate(fy)])
    is_farm = px["cls"].to_numpy() == CODE["farm"]
    px["p"] = np.where(is_farm & (prior == 81), 1, np.where(is_farm & (prior == 82), 2, 0)).astype(int)

    to_ll = Transformer.from_crs(5070, 4326, always_xy=True)
    lon, lat = to_ll.transform(px["x"].to_numpy(), px["y"].to_numpy())
    px["lon"], px["lat"] = lon, lat

    # ---- class totals (hectares) --------------------------------------
    total_ha = len(px) * PIXEL_HA
    counts = px["cls"].value_counts().reindex(range(len(CLASSES)), fill_value=0)
    classes = [dict(key=k, label=lab, ha=round(int(counts[i]) * PIXEL_HA, 2),
                    pct=round(100 * int(counts[i]) / len(px), 1))
               for i, (k, lab) in enumerate(CLASSES)]

    # ---- 1,000 dots: systematic sample in class order -----------------
    # within farmland, also ordered by pasture/crops so the regrouping step keeps class proportions
    reg0 = gpd.read_file(NAT / "region_screen.geojson")
    top5 = reg0.sort_values("candidate_conversion_ha", ascending=False)["region_id"].head(5).tolist()
    px["g"] = px["region_id"].map({r: i for i, r in enumerate(top5)}).fillna(len(top5)).astype(int)
    rng = np.random.default_rng(1985)
    order = px.assign(r=rng.random(len(px))).sort_values(["cls", "p", "r"]).reset_index(drop=True)
    idx = ((np.arange(N_DOTS) + 0.5) * len(order) / N_DOTS).astype(int)
    dots = order.loc[idx, ["lon", "lat", "cls", "p", "g"]]
    (OUT / "dots.json").write_text(json.dumps(dict(
        ha_per_dot=round(total_ha / N_DOTS, 2), groups=top5,
        dots=[[round(a, 5), round(b, 5), int(c), int(pp), int(g)] for a, b, c, pp, g in dots.itertuples(index=False)],
    ), separators=(",", ":")))

    # ---- dissolved 30 m cells by region / class / year ----------------
    proj = Transformer.from_crs(5070, 4326, always_xy=True).transform
    feats = []
    for (reg, c, y, pp), g in px.groupby(["region_id", "cls", "year", "p"]):
        geom = unary_union([box(x - HALF, yy - HALF, x + HALF, yy + HALF)
                            for x, yy in zip(g["x"], g["y"])])
        geom = rnd(transform(proj, geom))
        feats.append(dict(type="Feature", geometry=mapping(geom),
                          properties=dict(r=reg, c=int(c), y=int(y), p=int(pp), ha=round(len(g) * PIXEL_HA, 2))))
    (OUT / "cells.geojson").write_text(json.dumps(dict(type="FeatureCollection", features=feats), separators=(",", ":")))

    # ---- campuses ------------------------------------------------------
    camp = gpd.read_file(NAT / "site_screen.gpkg").to_crs(4326)
    bio = pd.read_csv(ROOT / "data/processed/national/campus_biodiversity_context.csv")[["record_id", "range_bird_richness_2015", "range_bird_richness_2015_cell"]]
    camp = camp.merge(bio, on="record_id", how="left")
    cfeats = []
    for r in camp.itertuples():
        cfeats.append(dict(type="Feature", geometry=mapping(rnd(r.geometry)), properties=dict(
            id=r.record_id, kind=r.kind, buildings=int(r.buildings) if pd.notna(r.buildings) else None,
            name=r.name if isinstance(r.name, str) and r.name else (r.operator if isinstance(r.operator, str) and r.operator else "Unnamed site"),
            place=f"{r.county}, {r.state_abb}", ha=round(r.sampled_ha, 1),
            farm=round(r.agriculture_developed_ha + r.woodland_agriculture_developed_ha, 1),
            wood=round(r.woodland_developed_ha, 1), conv=round(r.candidate_conversion_ha, 1),
            year=int(r.median_candidate_first_developed_year) if pd.notna(r.median_candidate_first_developed_year) else None,
            birds=int(r.range_bird_richness_2015) if pd.notna(r.range_bird_richness_2015) else None,
            birdcell=r.range_bird_richness_2015_cell if isinstance(r.range_bird_richness_2015_cell, str) else None,
        )))
    (OUT / "campuses.geojson").write_text(json.dumps(dict(type="FeatureCollection", features=cfeats), separators=(",", ":")))

    # ---- regions: proportional symbols at cell centroid ----------------
    reg = gpd.read_file(NAT / "region_screen.geojson")
    reg_c = reg.to_crs(5070).centroid.to_crs(4326)
    rfeats = []
    for r, pt in zip(reg.itertuples(), reg_c):
        rfeats.append(dict(type="Feature", geometry=mapping(rnd(pt, 4)), properties=dict(
            id=r.region_id, conv=round(r.candidate_conversion_ha, 1),
            farm=round(r.agriculture_developed_ha + r.woodland_agriculture_developed_ha, 1),
            wood=round(r.woodland_developed_ha, 1), sampled=round(r.sampled_ha, 1),
            rank=int(r.area_rank), states=r.states, counties=r.counties,
            campuses=int(r.mapped_campus_features))))
    (OUT / "regions.geojson").write_text(json.dumps(dict(type="FeatureCollection", features=rfeats), separators=(",", ":")))

    # ---- story-region detail: bounds, timeline, stats ------------------
    story = {}
    for rid in STORY_REGIONS:
        g = px[px["region_id"] == rid]
        # frame the core cluster: 10th-90th percentile, padded
        lo = g[["lon", "lat"]].quantile(0.10).to_numpy(); hi = g[["lon", "lat"]].quantile(0.90).to_numpy()
        conv = g[g["year"] > 0]
        by_year = conv.groupby("year").size().reindex(range(1985, 2025), fill_value=0) * PIXEL_HA
        row = reg[reg["region_id"] == rid].iloc[0]
        story[rid] = dict(
            bounds=[round(lo[0], 4), round(lo[1], 4), round(hi[0], 4), round(hi[1], 4)],
            center=[round(float(g["lon"].mean()), 4), round(float(g["lat"].mean()), 4)],
            sampled_ha=round(len(g) * PIXEL_HA, 1),
            classes={k: round(int((g["cls"] == i).sum()) * PIXEL_HA, 1) for i, (k, _) in enumerate(CLASSES)},
            converted_by_year=[round(v, 2) for v in by_year.tolist()],
            median_year=int(conv["year"].median()) if len(conv) else None,
            counties=row.counties, states=row.states, campuses=int(row.mapped_campus_features),
            rank=int(row.area_rank),
        )

    def split(g):
        return dict(pasture=round(int((g["p"] == 1).sum()) * PIXEL_HA, 1), crops=round(int((g["p"] == 2).sum()) * PIXEL_HA, 1))
    top5 = reg.sort_values("candidate_conversion_ha", ascending=False)["region_id"].head(5).tolist()
    farm_split = dict(all=split(px), regions={rid: split(px[px["region_id"] == rid]) for rid in top5})

    (OUT / "story.json").write_text(json.dumps(dict(
        farm_split=farm_split,
        total_ha=round(total_ha, 2), pixels=int(len(px)), campuses=int(len(camp)),
        campus_sites=int((camp.kind == "campus").sum()), building_sites=int((camp.kind == "buildings").sum()),
        by_kind={k: {c: round(int(((px.cls == i) & px.site_id.isin(camp.record_id[camp.kind == k])).sum()) * PIXEL_HA, 1) for i, (c, _) in enumerate(CLASSES)} for k in ["campus", "buildings"]},
        classes=classes, regions=story, years=[1985, 2024],
    ), indent=1))

    # ---- Loudoun three-way comparison (src/loudoun_comparison.py outputs) ----
    lou = ROOT / "data/processed/loudoun"
    if (lou / "comparison.json").exists():
        comp = json.loads((lou / "comparison.json").read_text())
        keep = ["units", "cells_ha", "converted_ha", "class_ha", "farmland_share_of_converted",
                "pasture_share_of_farmland", "median_first_year", "impervious_2024_mean_converted",
                "impervious_ge75_pct_converted", "housing_units"]
        yields = json.loads((lou / "yields.json").read_text()) if (lou / "yields.json").exists() else None
        (OUT / "loudoun.json").write_text(json.dumps(dict(
            as_of=comp["land_use_as_of"], classes=comp["classes"],
            uses={u: {k: r[k] for k in keep} for u, r in comp["uses"].items()},
            yields=yields["uses"] if yields else None), indent=1))
        lu = gpd.read_file(lou / "loudoun_uses.geojson").to_crs(5070)
        lu["geometry"] = lu.geometry.simplify(3)
        lu = lu.dissolve(by="use", as_index=False)[["use", "geometry"]].to_crs(4326)
        lu["geometry"] = lu.geometry.apply(lambda g: rnd(g, 5))
        (OUT / "loudoun_uses.geojson").write_text(lu.to_json(drop_id=True, separators=(",", ":")))

    for f in sorted(OUT.iterdir()):
        print(f"{f.name:20s} {f.stat().st_size/1024:8.1f} KB")
    print(json.dumps(classes, indent=1))


if __name__ == "__main__":
    main()
