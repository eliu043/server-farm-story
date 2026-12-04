"""(Copied from the GSAPP assignment-3 project; paths are relative to that project.)

Approximate NERC 2025 LTRA assessment areas for the contiguous U.S., with their risk rating.

NERC publishes the risk only as a map (2025 Long-Term Reliability Assessment, Jan 2026, Figure 1 /
Table 1: highest risk in 2026-2030 and the first year it occurs), not as GIS boundaries. This script
rebuilds the U.S. areas from EPA eGRID 2023 subregions, mapped to
assessment areas and split by state where a subregion straddles two areas (e.g. SRVC: Virginia to PJM,
the Carolinas to SERC-East). Boundaries are therefore approximate.

Writes sites/server-farm-story/dist/data/grid_risk.geojson.
Run from assignment-3/:  .venv/bin/python src/grid_risk.py
"""
from __future__ import annotations

import json
import zipfile
from pathlib import Path

import geopandas as gpd
import pandas as pd
from shapely.geometry import mapping

ROOT = Path(__file__).resolve().parents[1]
RAW = ROOT / "data/raw/grid_risk"
OUT = ROOT / "sites/server-farm-story/dist/data/grid_risk.geojson"

# area: (risk, first year at that level), from LTRA 2025 Table 1
RISK = {
    "MISO": ("high", 2028), "PJM": ("high", 2029), "ERCOT": ("high", 2029),
    "WECC-Northwest": ("high", 2029), "WECC-Basin": ("high", 2029),
    "SPP": ("elevated", 2026), "SERC-East": ("elevated", 2027),
    "NPCC-New England": ("elevated", 2029), "NPCC-New York": ("elevated", 2026),
    "SERC-Central": ("normal", None), "SERC-Southeast": ("normal", None), "SERC-Florida Peninsula": ("normal", None),
    "WECC-California": ("normal", None), "WECC-Southwest": ("normal", None), "WECC-Rocky Mountain": ("normal", None),
}
EGRID = {"ERCT": "ERCOT", "FRCC": "SERC-Florida Peninsula", "MROE": "MISO", "MROW": "MISO", "RFCM": "MISO",
         "SRMV": "MISO", "SRMW": "MISO", "NEWE": "NPCC-New England", "NYCW": "NPCC-New York", "NYLI": "NPCC-New York",
         "NYUP": "NPCC-New York", "NWPP": "WECC-Northwest", "RFCE": "PJM", "RFCW": "PJM", "RMPA": "WECC-Rocky Mountain",
         "AZNM": "WECC-Southwest", "CAMX": "WECC-California", "SPNO": "SPP", "SPSO": "SPP",
         "SRSO": "SERC-Southeast", "SRTV": "SERC-Central", "SRVC": "SERC-East"}
# where an eGRID subregion straddles two assessment areas, split it by state
SPLIT = {("MROW", "NE"): "SPP", ("MROW", "KS"): "SPP",
         ("NWPP", "ID"): "WECC-Basin", ("NWPP", "NV"): "WECC-Basin", ("NWPP", "UT"): "WECC-Basin",
         ("NWPP", "WY"): "WECC-Rocky Mountain",
         ("SRVC", "VA"): "PJM", ("SRVC", "MD"): "PJM", ("SRVC", "DC"): "PJM", ("SRVC", "WV"): "PJM"}


def main():
    with zipfile.ZipFile(ROOT / "data/raw/ne_110m_admin_1_states_provinces.zip") as z:
        shp = [n for n in z.namelist() if n.endswith(".shp")][0]
    st = gpd.read_file(f"zip://{ROOT / 'data/raw/ne_110m_admin_1_states_provinces.zip'}!{shp}")
    st = st[(st.iso_a2 == "US") & ~st.postal.isin(["AK", "HI"])].to_crs(5070)[["postal", "geometry"]]
    eg = gpd.read_file(RAW / "egrid2023/eGRID2023_Subregions.shp").to_crs(5070)
    eg = eg[eg.Subregion.isin(EGRID)]
    eg["geometry"] = eg.geometry.make_valid()
    parts = []
    for r in eg.itertuples():
        g = r.geometry
        for (sub, state), area in SPLIT.items():
            if sub != r.Subregion:
                continue
            sg = st[st.postal == state].geometry.union_all().buffer(2000)
            parts.append(dict(area=area, geometry=g.intersection(sg)))
            g = g.difference(sg)
        parts.append(dict(area=EGRID[r.Subregion], geometry=g))
    gdf = gpd.GeoDataFrame(parts, crs=5070).dissolve(by="area", as_index=False)
    # drop slivers from coastline mismatch
    gdf["geometry"] = gdf.geometry.apply(lambda g: g if g.geom_type == "Polygon" else
                                         type(g)([p for p in g.geoms if p.area > 3e8]) if hasattr(g, "geoms") else g)
    gdf["geometry"] = gdf.geometry.simplify(4000)
    gdf["risk"] = gdf["area"].map(lambda a: RISK[a][0])
    gdf["year"] = gdf["area"].map(lambda a: RISK[a][1])
    gdf = gdf.to_crs(4326)
    feats = [dict(type="Feature", geometry=mapping(r[0]),
                  properties=dict(area=r[1], risk=r[2], year=None if pd.isna(r[3]) else int(r[3])))
             for r in gdf[["geometry","area","risk","year"]].itertuples(index=False)]
    s = json.dumps(dict(type="FeatureCollection", features=feats), separators=(",", ":"))
    import re
    s = re.sub(r"(\d+\.\d{3})\d+", r"\1", s)
    OUT.write_text(s)
    print(gdf[["area", "risk", "year"]].to_string(), f"\n{len(s)/1024:.0f} KB")


if __name__ == "__main__":
    main()
