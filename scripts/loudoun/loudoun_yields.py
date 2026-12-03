"""Copied from the GSAPP assignment-3 project, where it runs from src/ and imports
landscape_history.py and national_screen.py from that folder. Kept here for transparency.

What each hectare gives back: Loudoun data centers vs flex/warehouses vs subdivisions.

Combines the mapped land-use areas from loudoun_comparison.py with county building
footprints (loudoun_fetch_buildings.py) and published county and BLS figures, listed in
SOURCES below. Writes data/processed/loudoun/yields.json.

Run from assignment-3/:  .venv/bin/python src/loudoun_yields.py
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import geopandas as gpd
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))
from loudoun_comparison import land_uses, RAW, OUT  # noqa: E402

# ---- published figures ---------------------------------------------------------
TAX_RATE = 0.805 / 100  # real property, $ per $ assessed, tax year 2026 (loudoun.gov/6409)
# 2026 taxable real property by commercial type (2026 Real Estate Assessment Presentation, p. 10-12)
ASSESSED_2026 = {"data_center": 51_890_623_290, "warehouse": 4_069_720_460}  # "Data Center", "Flex - Industrial"
DC_PARCELS_2026, DC_PARCELS_WITH_STRUCTURES_2026, DC_SQFT_2026 = 254, 155, 53.4e6
# 2026 countywide average assessment, Class 1 residential (2026 Assessment Summary, "Average Asmnt")
AVG_HOME_2026 = {"sfd": 1_002_702, "sfa": 641_365, "mf": 447_876}  # detached, townhouse, condo (proxy for MF)
DC_TOTAL_TAX_FY2026 = 1.2e9  # real + personal (computer equipment) property tax (Data Center Dashboard)
DC_JOBS_2024 = 1550  # BLS QCEW 2024 annual avg, Loudoun (51107), NAICS 518210, private
DC_JOBS_COUNTY_CLAIM = 17_000  # "direct and indirect", Data Center Dashboard
SOURCES = [
    "Loudoun County Commissioner of the Revenue, 2026 Real Estate Assessment Summary and Presentation",
    "Loudoun County, Data Center Dashboard (loudoun.gov/6439) and Tax Revenues & County Budget (loudoun.gov/6409)",
    "U.S. BLS Quarterly Census of Employment and Wages, 2024 annual averages, Loudoun County VA",
    "Loudoun County GIS, Buildings (COL/BaseMapLayers/1) and Existing Land Use (BuildOut_LandUse)",
]


def exclusive(uses: gpd.GeoDataFrame) -> dict[str, object]:
    """One geometry per use, with overlaps given to data centers > warehouses > subdivisions."""
    g = {u: uses[uses.use == u].geometry.union_all() for u in ["data_center", "warehouse", "suburb"]}
    g["warehouse"] = g["warehouse"].difference(g["data_center"])
    g["suburb"] = g["suburb"].difference(g["data_center"]).difference(g["warehouse"])
    return g


def main() -> None:
    comp = json.loads((OUT / "comparison.json").read_text())["uses"]
    uses = land_uses().to_crs(5070)
    geoms = exclusive(uses)

    b = gpd.read_file(RAW / "buildings.geojson").to_crs(5070)
    b = b[b.geometry.notna() & ~b.geometry.is_empty]
    b["geometry"] = b.geometry.make_valid()
    cover = {}
    for u, geom in geoms.items():
        area_ha = geom.area / 1e4
        hit = b[b.intersects(geom)]
        fp = hit.geometry.intersection(geom).area.sum() / 1e4
        cover[u] = dict(area_ha=round(area_ha, 1), buildings=int(len(hit)), footprint_ha=round(fp, 1),
                        coverage_pct=round(100 * fp / area_ha, 1),
                        mean_building_m2=round(float(hit.geometry.area.mean()), 0))

    sub = gpd.read_file(RAW / "residential_communities.geojson")
    sub = sub[sub["TOTAL_EXIST"] / sub["GIS_ACRE"].clip(lower=0.01) >= 1.0]
    mix = {k: int(sub[f"{k.upper()}_EXIST"].fillna(0).sum()) for k in ["sfd", "sfa", "mf"]}
    sub_value = sum(mix[k] * AVG_HOME_2026[k] for k in mix)

    out = {}
    for u in ["data_center", "warehouse", "suburb"]:
        ha = comp[u]["cells_ha"]  # same 30 m area basis as the rest of the chapter
        value = ASSESSED_2026.get(u, sub_value)
        row = dict(area_ha=ha, real_property_value=round(value), real_property_tax=round(value * TAX_RATE),
                   real_property_tax_per_ha=round(value * TAX_RATE / ha), **{f"bldg_{k}": v for k, v in cover[u].items()})
        out[u] = row
    out["data_center"].update(total_property_tax_fy2026=DC_TOTAL_TAX_FY2026,
                              total_property_tax_per_ha=round(DC_TOTAL_TAX_FY2026 / out["data_center"]["area_ha"]),
                              jobs_naics_518210_2024=DC_JOBS_2024,
                              jobs_per_ha=round(DC_JOBS_2024 / out["data_center"]["area_ha"], 2),
                              jobs_direct_and_indirect_county=DC_JOBS_COUNTY_CLAIM,
                              county_parcels_2026=DC_PARCELS_2026,
                              county_parcels_with_structures_2026=DC_PARCELS_WITH_STRUCTURES_2026,
                              county_floor_sqft_2026=DC_SQFT_2026,
                              mapped_parcels=comp["data_center"]["units"])
    homes = comp["suburb"]["housing_units"]
    out["suburb"].update(homes=homes, homes_per_ha=round(homes / out["suburb"]["area_ha"], 2), housing_mix=mix,
                         value_method="existing units x 2026 countywide Class 1 average assessment by type")
    (OUT / "yields.json").write_text(json.dumps(dict(tax_rate=TAX_RATE, sources=SOURCES, uses=out), indent=1))
    print(json.dumps(out, indent=1))


if __name__ == "__main__":
    main()
