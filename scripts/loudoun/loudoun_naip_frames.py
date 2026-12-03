"""Copied from the GSAPP assignment-3 project, where it runs from src/ and imports
landscape_history.py and national_screen.py from that folder. Kept here for transparency.

Fixed-scale before/after NAIP frames for the Loudoun three-way comparison.

Each frame is the same 1.2 km square, centred on one exemplar unit (a data-center
parcel, a light-industrial/flex parcel and a residential subdivision), cut from
USDA NAIP imagery (public domain) via the Microsoft Planetary Computer STAC API.

Run from assignment-3/:  .venv/bin/python src/loudoun_naip_frames.py OUT_DIR
"""
from __future__ import annotations

import json
import sys
import urllib.request
from pathlib import Path

import geopandas as gpd
import numpy as np
import rasterio
from PIL import Image
from rasterio.enums import Resampling
from rasterio.merge import merge
from rasterio.warp import transform_bounds

ROOT = Path(__file__).resolve().parents[1]
STAC = "https://planetarycomputer.microsoft.com/api/stac/v1/search"
SAS = "https://planetarycomputer.microsoft.com/api/sas/v1/token/naip"
SIZE_M = 1200
PX = 900
EXEMPLARS = [  # chosen from data/processed/loudoun/per_unit.csv: converted after 2012 (first_p10 >= 2013)
    # (use, unit id, caption: 2012 cover of the unit's converted cells, from per_unit.csv)
    ("data_center", "203354208000", "86% pasture/hay in 2012"),
    ("warehouse", "122407896000", "wooded in 2012"),  # no flex parcel was converted from pasture after 2012
    ("suburb", "ALDIE ESTATES", "88% pasture/hay in 2012"),
]
YEARS = [(2011, 2012), (2025, 2025)]


def post(url, body):
    req = urllib.request.Request(url, json.dumps(body).encode(), {"Content-Type": "application/json"})
    return json.load(urllib.request.urlopen(req, timeout=60))


def frame(lon, lat, years, token):
    bbox_ll = None
    items = post(STAC, {"collections": ["naip"], "intersects": {"type": "Point", "coordinates": [lon, lat]},
                        "datetime": f"{years[0]}-01-01/{years[1]}-12-31", "limit": 20})["features"]
    if not items:
        raise RuntimeError(f"No NAIP for {lon},{lat} in {years}")
    year = items[0]["properties"]["datetime"][:4]
    items = [i for i in items if i["properties"]["datetime"][:4] == year]
    hrefs = [i["assets"]["image"]["href"] + "?" + token for i in items]
    with rasterio.open(hrefs[0]) as ds:
        crs = ds.crs
    from pyproj import Transformer
    x, y = Transformer.from_crs(4326, crs, always_xy=True).transform(lon, lat)
    h = SIZE_M / 2
    bounds = (x - h, y - h, x + h, y + h)
    srcs = [rasterio.open(u) for u in hrefs]
    try:
        arr, _ = merge(srcs, bounds=bounds, res=SIZE_M / PX, indexes=[1, 2, 3], resampling=Resampling.bilinear)
    finally:
        for s in srcs:
            s.close()
    return year, np.moveaxis(arr, 0, -1).astype(np.uint8)


def main(out_dir: Path):
    out_dir.mkdir(parents=True, exist_ok=True)
    token = json.load(urllib.request.urlopen(SAS, timeout=30))["token"]
    uses = gpd.read_file(ROOT / "data/processed/loudoun/loudoun_uses.geojson")
    meta = []
    for use, uid, note in EXEMPLARS:
        g = uses[(uses.use == use) & (uses.unit_id == uid)]
        c = g.to_crs(5070).geometry.union_all().centroid
        lon, lat = gpd.GeoSeries([c], crs=5070).to_crs(4326).iloc[0].coords[0]
        shots = {}
        for yrs in YEARS:
            year, img = frame(lon, lat, yrs, token)
            name = f"{use}_{year}.jpg"
            Image.fromarray(img).save(out_dir / name, quality=82, optimize=True)
            shots[year] = name
        outline = g.to_crs(4326).geometry.union_all()
        meta.append(dict(use=use, unit_id=uid, center=[round(lon, 5), round(lat, 5)], size_m=SIZE_M, images=shots,
                         acres=round(float(g.acres.sum()), 1), note=note))
        print(use, uid, shots, flush=True)
    (out_dir / "frames.json").write_text(json.dumps(meta, indent=1))


if __name__ == "__main__":
    main(Path(sys.argv[1]))
