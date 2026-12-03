"""Copied from the GSAPP assignment-3 project, where it runs from src/ and imports
landscape_history.py and national_screen.py from that folder. Kept here for transparency.

Loudoun pilot: data centers vs warehouses/flex vs suburban subdivisions.

Same Annual NLCD C1V1 record and three-year persistence rule as the national
campus screen, applied to every 30 m cell inside three county-defined land uses:

  data_center  Loudoun Existing Parcels, LU_USE = COM_DATA_CENTER
  warehouse    Loudoun Existing Parcels, LU_USE = COM_LIGHT_IND_FLEX (light industrial / flex)
  suburb       Loudoun Residential Communities, residential projects with >= 1 existing
               housing unit per gross acre (subdivision boundaries include internal streets)

Land-use layers: Loudoun County BuildOut_LandUse MapServer, as of 2025-07-01.
Cover change beneath a use is not attributed to that use's construction date.

Run from assignment-3/:  .venv/bin/python src/loudoun_comparison.py [--workers 6]
"""
from __future__ import annotations

import argparse
import concurrent.futures
import json
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path

import geopandas as gpd
import numpy as np
import pandas as pd
import rasterio
from rasterio.features import rasterize
from rasterio.windows import Window, from_bounds

sys.path.insert(0, str(Path(__file__).resolve().parent))
from landscape_history import trajectory_metrics  # noqa: E402
from national_screen import ENV, source_files, BASE  # noqa: E402

ROOT = Path(__file__).resolve().parents[1]
RAW = ROOT / "data/raw/loudoun"
OUT = ROOT / "data/processed/loudoun"
SVC = "https://logis.loudoun.gov/gis/rest/services/Projects/BuildOut_LandUse/MapServer"
YEARS = list(range(1985, 2025))
PIXEL_HA = 0.09
USES = ["data_center", "warehouse", "suburb"]
USE_CODE = {u: i + 1 for i, u in enumerate(USES)}
SUBURB_MIN_UNITS_PER_ACRE = 1.0


# ---------------------------------------------------------------- land use layers
def fetch_layer(layer: int, where: str, name: str) -> gpd.GeoDataFrame:
    path = RAW / f"{name}.geojson"
    if path.exists():
        return gpd.read_file(path)
    feats, offset = [], 0
    while True:
        q = urllib.parse.urlencode(dict(where=where, outFields="*", outSR=4326, f="geojson",
                                        resultOffset=offset, resultRecordCount=1000, orderByFields="OBJECTID"))
        with urllib.request.urlopen(f"{SVC}/{layer}/query?{q}", timeout=120) as r:
            page = json.load(r)
        feats += page["features"]
        if len(page["features"]) < 1000:
            break
        offset += 1000
    RAW.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(dict(type="FeatureCollection", features=feats)))
    return gpd.read_file(path)


def land_uses() -> gpd.GeoDataFrame:
    dc = fetch_layer(1, "LU_USE='COM_DATA_CENTER'", "parcels_data_center")
    wh = fetch_layer(1, "LU_USE='COM_LIGHT_IND_FLEX'", "parcels_light_ind_flex")
    sub = fetch_layer(2, "PROJECT_TYPE='Residential'", "residential_communities")
    sub = sub[sub["TOTAL_EXIST"] / sub["GIS_ACRE"].clip(lower=0.01) >= SUBURB_MIN_UNITS_PER_ACRE].copy()
    frames = []
    for use, g, name_col in [("data_center", dc, "LU_PIN"), ("warehouse", wh, "LU_PIN"), ("suburb", sub, "MARKET_NAME")]:
        f = g.copy()
        f["use"] = use
        f["unit_id"] = f[name_col].astype(str)
        f["units"] = f["TOTAL_EXIST"] if use == "suburb" else np.nan
        f["floor_sqft"] = f["LU_NON_RES_SQ_FT"] if use != "suburb" else np.nan
        f["acres"] = f["GIS_ACRE"] if use == "suburb" else f["LU_GIS_ACRE"]
        f["as_of"] = f["CURRENT_DATE_"] if use == "suburb" else f["LU_AS_OF_DATE"]
        frames.append(f[["use", "unit_id", "units", "floor_sqft", "acres", "as_of", "geometry"]])
    out = gpd.GeoDataFrame(pd.concat(frames, ignore_index=True), crs=4326)
    out.geometry = out.geometry.make_valid()
    return out[~out.geometry.is_empty]


# -------------------------------------------------------------------- NLCD window
def entries(kind: str) -> dict[int, str]:
    files = {e["year"]: e["url"] for e in source_files()}  # land cover
    if kind == "LndCov":
        return files
    return {y: u.replace("LndCov", kind) for y, u in files.items()}


def read_year(url: str, window: Window, path: Path) -> np.ndarray:
    if path.exists():
        return np.load(path)
    for attempt in range(3):
        try:
            with rasterio.Env(**ENV), rasterio.open(url) as ds:
                a = ds.read(1, window=window)
            tmp = path.with_suffix(".tmp.npy"); np.save(tmp, a); tmp.replace(path)
            return a
        except Exception:
            if attempt == 2:
                raise
            time.sleep(2)


def nlcd_window(bounds_4326, workers: int):
    first = entries("LndCov")[1985]
    with rasterio.Env(**ENV), rasterio.open(first) as ds:
        crs, transform = ds.crs, ds.transform
        b = gpd.GeoSeries.from_xy([bounds_4326[0], bounds_4326[2]], [bounds_4326[1], bounds_4326[3]], crs=4326).to_crs(crs)
        xmin, xmax = sorted(b.x); ymin, ymax = sorted(b.y)
        win = from_bounds(xmin - 600, ymin - 600, xmax + 600, ymax + 600, transform).round_offsets().round_lengths()
        wtransform = ds.window_transform(win)
    cache = RAW / "nlcd_window"; cache.mkdir(parents=True, exist_ok=True)
    lc_urls, imp_urls = entries("LndCov"), entries("FctImp")
    jobs = {(k, y): (u, cache / f"{k}_{y}.npy") for k, urls in [("lc", lc_urls), ("imp", imp_urls)]
            for y, u in urls.items() if k == "lc" or y in (1985, 2024)}
    out = {}
    with concurrent.futures.ThreadPoolExecutor(workers) as pool:
        fut = {pool.submit(read_year, u, win, p): key for key, (u, p) in jobs.items()}
        for f in concurrent.futures.as_completed(fut):
            out[fut[f]] = f.result()
    lc = np.stack([out[("lc", y)] for y in YEARS])
    meta = dict(crs_wkt=crs.to_wkt(), transform=list(wtransform)[:6], window=[win.col_off, win.row_off, win.width, win.height],
                lc_source=lc_urls[1985].rsplit("/", 1)[0], products=["LndCov", "FctImp"])
    (cache / "window.json").write_text(json.dumps(meta, indent=1))
    return lc, out[("imp", 1985)], out[("imp", 2024)], crs, wtransform


# ----------------------------------------------------------------------- analysis
def main(workers: int):
    OUT.mkdir(parents=True, exist_ok=True)
    uses = land_uses()
    print(uses.groupby("use").agg(n=("unit_id", "size"), acres=("acres", "sum")), flush=True)
    lc, imp85, imp24, crs, tr = nlcd_window(uses.total_bounds, workers)
    print("window", lc.shape, flush=True)

    m = trajectory_metrics(lc, YEARS, persistence=3)
    traj, first, prov = m["trajectory"], m["first_developed_year"], m["provisional_terminal_change"]

    # prior class (raw NLCD code) in the year before persistent development
    yi = np.clip(first - 1986, 0, len(YEARS) - 1)
    prior = np.take_along_axis(lc, yi[None].astype(np.intp), 0)[0]
    prior[first <= 1985] = 0

    uses_n = uses.to_crs(crs).reset_index(drop=True)
    uses_n["idx"] = np.arange(len(uses_n)) + 1
    # priority: data centers > warehouses > subdivisions where polygons overlap
    order = uses_n.sort_values("use", key=lambda s: s.map({"suburb": 0, "warehouse": 1, "data_center": 2}))
    label = rasterize(((g, i) for g, i in zip(order.geometry, order.idx)), out_shape=traj.shape,
                      transform=tr, fill=0, dtype="int32")
    use_of = np.zeros(len(uses_n) + 1, np.uint8); use_of[uses_n.idx] = uses_n.use.map(USE_CODE)
    use_px = use_of[label]

    conf = ~prov
    cls = np.full(traj.shape, 5, np.uint8)  # 5 unresolved / not developed
    cls[conf & (traj == 5)] = 4            # developed by 1985
    cls[conf & (traj == 4)] = 3            # other prior cover
    cls[conf & (traj == 2)] = 2            # woodland
    cls[conf & np.isin(traj, [1, 3]) & (prior == 81)] = 0  # pasture/hay
    cls[conf & np.isin(traj, [1, 3]) & (prior != 81)] = 1  # crops (82) or other farm code
    CLS = ["pasture", "crops", "woodland", "other", "dev1985", "unresolved"]

    rows, per_unit = {}, []
    for use in USES:
        sel = use_px == USE_CODE[use]
        n = int(sel.sum())
        conv = sel & np.isin(cls, [0, 1, 2, 3])
        conv_n = int(conv.sum())
        shares = {c: round(100 * int((sel & (cls == i)).sum()) / n, 1) for i, c in enumerate(CLS)}
        conv_ha = {c: round(int((sel & (cls == i)).sum()) * PIXEL_HA, 1) for i, c in enumerate(CLS)}
        imp_conv = imp24[conv].astype(float)
        imp_all = imp24[sel].astype(float)
        u = uses_n[uses_n.use == use]
        floor = u.floor_sqft.sum() * 0.092903  # m2
        rows[use] = dict(
            units=len(u), acres=round(float(u.acres.sum()), 1), cells_ha=round(n * PIXEL_HA, 1),
            converted_ha=round(conv_n * PIXEL_HA, 1),
            converted_pct=round(100 * conv_n / n, 1),
            class_pct=shares, class_ha=conv_ha,
            farmland_share_of_converted=round(100 * (conv_ha["pasture"] + conv_ha["crops"]) / max(conv_n * PIXEL_HA, 1e-9), 1),
            pasture_share_of_farmland=round(100 * conv_ha["pasture"] / max(conv_ha["pasture"] + conv_ha["crops"], 1e-9), 1),
            median_first_year=int(np.median(first[conv])) if conv_n else None,
            impervious_2024_mean_converted=round(float(imp_conv.mean()), 1),
            impervious_2024_mean_all=round(float(imp_all.mean()), 1),
            impervious_ge75_pct_converted=round(100 * float((imp_conv >= 75).mean()), 1),
            impervious_1985_mean_all=round(float(imp85[sel].mean()), 1),
            housing_units=int(u.units.sum()) if use == "suburb" else None,
            housing_units_per_ha=round(float(u.units.sum()) / (n * PIXEL_HA), 2) if use == "suburb" else None,
            floor_area_m2=round(floor) if use != "suburb" else None,
            floor_area_m2_per_ha=round(floor / (n * PIXEL_HA)) if use != "suburb" else None,
            converted_by_year={int(y): round(int((conv & (first == y)).sum()) * PIXEL_HA, 2) for y in range(1986, 2025)},
        )
        # grain and pace per mapped unit (parcel or subdivision)
        for r in u.itertuples():
            s = (label == r.idx) & conv
            k = int(s.sum())
            if k < 10:
                continue
            ys = first[s]
            per_unit.append(dict(use=use, unit_id=r.unit_id, converted_ha=round(k * PIXEL_HA, 2),
                                 first_p10=int(np.percentile(ys, 10)), first_p90=int(np.percentile(ys, 90)),
                                 span_years=int(np.percentile(ys, 90) - np.percentile(ys, 10)),
                                 impervious_mean=round(float(imp24[s].mean()), 1),
                                 median_first=int(np.median(ys)),
                                 pasture_pct=round(100 * int((s & (cls == 0)).sum()) / k, 1),
                                 woodland_pct=round(100 * int((s & (cls == 2)).sum()) / k, 1),
                                 # share of the unit's converted cells still pasture/hay in 2012 (NAIP "before" year)
                                 pasture_2012_pct=round(100 * int((s & (lc[YEARS.index(2012)] == 81)).sum()) / k, 1)))
    pu = pd.DataFrame(per_unit)
    pu.to_csv(OUT / "per_unit.csv", index=False)
    for use in USES:
        d = pu[pu.use == use]
        rows[use]["grain"] = dict(units_with_conversion=int(len(d)),
                                  median_converted_ha_per_unit=round(float(d.converted_ha.median()), 2),
                                  p90_converted_ha_per_unit=round(float(d.converted_ha.quantile(0.9)), 2),
                                  median_buildout_span_years=float(d.span_years.median()))

    summary = dict(
        county="Loudoun County, VA", land_use_as_of="2025-07-01", product="Annual NLCD C1V1 LndCov + FctImp",
        years=[1985, 2024], persistence_years=3, suburb_min_units_per_acre=SUBURB_MIN_UNITS_PER_ACRE,
        classes=CLS, uses=rows,
        notes=["Parcels exclude public streets; subdivision boundaries include internal streets.",
               "Converted = persistent developed cover entered 1986-2024 from woodland, farmland or other cover (non-provisional).",
               "Pasture/hay and crops split by NLCD class in the year before persistent development.",
               "First developed year is not a construction date."])
    (OUT / "comparison.json").write_text(json.dumps(summary, indent=1))

    # map layer: converted cells by use and prior class, dissolved, for the story
    from rasterio.features import shapes
    lay = np.where(use_px > 0, use_px.astype(np.int16) * 10 + cls, 0).astype(np.int16)
    feats = [dict(type="Feature", geometry=g, properties=dict(u=USES[int(v) // 10 - 1], c=int(v) % 10))
             for g, v in shapes(lay, mask=lay > 0, transform=tr)]
    g = gpd.GeoDataFrame.from_features(feats, crs=crs).to_crs(4326)
    g = g.dissolve(by=["u", "c"], as_index=False)
    g.to_file(OUT / "loudoun_use_cells.geojson", driver="GeoJSON")
    uses.to_file(OUT / "loudoun_uses.geojson", driver="GeoJSON")
    print(json.dumps({u: {k: v for k, v in r.items() if k != "converted_by_year"} for u, r in rows.items()}, indent=1))


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--workers", type=int, default=6)
    main(ap.parse_args().workers)
