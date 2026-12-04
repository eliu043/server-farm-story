"""(Copied from the GSAPP assignment-3 project; paths are relative to that project.)

WRI Aqueduct 4.0 baseline water stress for the contiguous U.S., and site exposure.

Reads data/raw/aqueduct/ (Aqueduct 4.0 water-risk download, baseline_annual layer), dissolves the
U.S. rows by HydroBASINS level-6 catchment (pfaf_id), simplifies for the web map, and overlays the
644 mapped data-center sites (site centroids) on both this layer and the grid-risk layer
(src/grid_risk.py). Writes dist/data/water_stress.geojson and dist/data/exposure.json.
Run from assignment-3/:  .venv/bin/python src/water_stress.py
"""
from __future__ import annotations

import json
import re
from pathlib import Path

import geopandas as gpd
import pandas as pd
from shapely.geometry import box, mapping

ROOT = Path(__file__).resolve().parents[1]
GDB = ROOT / "data/raw/aqueduct/Aqueduct40_waterrisk_download_Y2023M07D05/GDB/Aq40_Y2023D07M05.gdb"
DIST = ROOT / "sites/server-farm-story/dist/data"
NAT = ROOT / "data/processed/national_sites"
LABELS = {-1: "Arid and low water use", 0: "Low (<10%)", 1: "Low-medium (10-20%)", 2: "Medium-high (20-40%)",
          3: "High (40-80%)", 4: "Extremely high (>80%)"}


def main():
    a = gpd.read_file(GDB, layer="baseline_annual", bbox=(-125, 24, -66.5, 49.5), columns=["gid_0", "pfaf_id", "bws_raw", "bws_cat", "bws_label"])
    a = a[a.gid_0 == "USA"]
    a["geometry"] = a.geometry.make_valid()
    a = a.dissolve(by="pfaf_id", as_index=False, aggfunc="first").to_crs(5070)
    a["geometry"] = a.geometry.simplify(4000).buffer(0)
    a = a[~a.geometry.is_empty]
    a["bws_cat"] = a.bws_cat.fillna(-9).astype(int)
    out = a.to_crs(4326)
    feats = [dict(type="Feature", geometry=mapping(g), properties=dict(c=int(c), r=None if pd.isna(r) else round(float(r), 3)))
             for g, c, r in zip(out.geometry, out.bws_cat, out.bws_raw)]
    s = re.sub(r"(\d+\.\d{3})\d+", r"\1", json.dumps(dict(type="FeatureCollection", features=feats), separators=(",", ":")))
    (DIST / "water_stress.geojson").write_text(s)
    print(f"water_stress.geojson {len(s)/1024:.0f} KB, {len(feats)} catchments")

    sites = gpd.read_file(NAT / "site_screen.gpkg").to_crs(5070)
    sites["farm_ha"] = sites.agriculture_developed_ha + sites.woodland_agriculture_developed_ha
    pts = sites.copy(); pts["geometry"] = sites.geometry.representative_point()
    w = gpd.sjoin(pts, a[["bws_cat", "geometry"]], how="left", predicate="within").drop(columns="index_right")
    grid = gpd.read_file(DIST / "grid_risk.geojson").to_crs(5070)
    g = gpd.sjoin(w, grid[["area", "risk", "geometry"]], how="left", predicate="within")
    g = g[~g.index.duplicated()]
    def tab(col):
        t = g.groupby(col, dropna=False).agg(sites=("record_id", "size"), ha=("sampled_ha", "sum"), farm_ha=("farm_ha", "sum"))
        return {str(k): dict(sites=int(r.sites), ha=round(r.ha, 1), farm_ha=round(r.farm_ha, 1)) for k, r in t.iterrows()}
    hi_w = g.bws_cat >= 3
    hi_g = g.risk == "high"
    exp = dict(sites=len(g), ha=round(g.sampled_ha.sum(), 1),
               water=tab("bws_cat"), grid=tab("risk"), grid_area=tab("area"),
               water_high=dict(sites=int(hi_w.sum()), ha=round(g.sampled_ha[hi_w].sum(), 1)),
               grid_high=dict(sites=int(hi_g.sum()), ha=round(g.sampled_ha[hi_g].sum(), 1)),
               both=dict(sites=int((hi_w & hi_g).sum()), ha=round(g.sampled_ha[hi_w & hi_g].sum(), 1)),
               labels=LABELS)
    reg = pd.read_csv(NAT / "pixel_histories.csv", usecols=["site_id", "region_id"]).drop_duplicates("site_id").set_index("site_id").region_id
    g["region"] = g.record_id.map(reg)
    top = ["31_38", "-1_40", "4_41"]
    exp["clusters"] = {r: dict(sites=int((g.region == r).sum()), grid=g[g.region == r]["area"].mode().iloc[0],
                               water=g[g.region == r].bws_cat.value_counts().to_dict()) for r in top}
    exp["altoona"] = dict(g[g.record_id == "campus:00545730285"][["area", "risk", "bws_cat"]].iloc[0].to_dict())
    (DIST / "exposure.json").write_text(json.dumps(exp, indent=1, default=str))
    (DIST / "site_risk.json").write_text(json.dumps({r: [None if pd.isna(c) else int(c), a if isinstance(a, str) else None]
                                                    for r, c, a in zip(g.record_id, g.bws_cat, g["area"])}, separators=(",", ":")))
    print(json.dumps({k: exp[k] for k in ["water", "grid", "grid_area", "water_high", "grid_high", "both"]}, indent=1))


if __name__ == "__main__":
    main()
