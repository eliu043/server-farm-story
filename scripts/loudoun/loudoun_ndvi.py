"""(Copied from the GSAPP assignment-3 project; paths are relative to that project.)

Summer greenness (Landsat NDVI) in Loudoun County, before and after development. Google Earth Engine.

Landsat Collection 2 Level-2 surface reflectance (TM 5, ETM+ 7, OLI 8/9), 15 June to 15 September, clouds,
shadow and snow masked with QA_PIXEL. OLI NDVI is adjusted to the TM/ETM+ scale with Roy et al. (2016)
OLS coefficients (ETM+ = 0.0235 + 0.9723 x OLI). ETM+ scenes after May 2003 have scan-line gaps; the
seasonal median fills most of them.

Outputs
  - dist/img/loudoun_ndvi_change.png  loss of median summer NDVI (no gains shown), 1995-1999 vs 2022-2024, EPSG:3857, bounds below
  - data/processed/loudoun/ndvi.json and dist/data/ndvi.json: per-year mean NDVI on data-center,
    warehouse and subdivision parcels (Loudoun land-use polygons, loudoun_uses.geojson), and the
    before/after means with the share of each use's area that lost more than 0.15 NDVI.
NDVI measures green vegetation cover. It does not measure habitat quality: lawns and crops score green.
Run from assignment-3/ with a Python that has earthengine-api:  python3 src/loudoun_ndvi.py
"""
from __future__ import annotations

import json
import urllib.request
from pathlib import Path

import ee

ROOT = Path(__file__).resolve().parents[1]
DIST = ROOT / "sites/server-farm-story/dist"
BOUNDS = [-77.64, 38.89, -77.36, 39.11]  # covers the story's Loudoun/Prince William frame
BEFORE, AFTER = (1995, 1999), (2022, 2024)
LOSS = -0.15


def mask(img):
    qa = img.select("QA_PIXEL")
    bad = (1 << 1) | (1 << 2) | (1 << 3) | (1 << 4) | (1 << 5)
    return img.updateMask(qa.bitwiseAnd(bad).eq(0))


def ndvi_tm(img):
    sr = img.select(["SR_B4", "SR_B3"]).multiply(0.0000275).add(-0.2)
    return sr.normalizedDifference(["SR_B4", "SR_B3"]).rename("ndvi").copyProperties(img, ["system:time_start"])


def ndvi_oli(img):
    sr = img.select(["SR_B5", "SR_B4"]).multiply(0.0000275).add(-0.2)
    return sr.normalizedDifference(["SR_B5", "SR_B4"]).multiply(0.9723).add(0.0235).rename("ndvi").copyProperties(img, ["system:time_start"])


def summer(y0, y1, region):
    f = ee.Filter.And(ee.Filter.calendarRange(y0, y1, "year"), ee.Filter.dayOfYear(166, 258))
    tm = (ee.ImageCollection("LANDSAT/LT05/C02/T1_L2").merge(ee.ImageCollection("LANDSAT/LE07/C02/T1_L2"))
          .filterBounds(region).filter(f).map(mask).map(ndvi_tm))
    oli = (ee.ImageCollection("LANDSAT/LC08/C02/T1_L2").merge(ee.ImageCollection("LANDSAT/LC09/C02/T1_L2"))
           .filterBounds(region).filter(f).map(mask).map(ndvi_oli))
    return tm.merge(oli).median().clip(region)


def main():
    ee.Initialize()
    region = ee.Geometry.Rectangle(BOUNDS)
    before, after = summer(*BEFORE, region), summer(*AFTER, region)
    d = after.subtract(before).rename("d")

    # overlay: loss of summer greenness only, on ground that was vegetated before (NDVI > 0.3), water excluded
    water = ee.Image("JRC/GSW1_4/GlobalSurfaceWater").select("occurrence").unmask(0).gt(20)
    vis = d.visualize(min=-0.55, max=-0.08, palette=["5c0a30", "b3122e", "e2492b", "f88f52", "fdd0a2"])
    alpha = d.multiply(-1).subtract(0.08).divide(0.22).clamp(0, 0.92)
    png = vis.updateMask(alpha.multiply(before.gt(0.3)).multiply(water.Not()))
    url = png.getThumbURL(dict(region=region, dimensions=1600, crs="EPSG:3857", format="png"))
    out = DIST / "img/loudoun_ndvi_change.png"
    urllib.request.urlretrieve(url, out)
    print("overlay", out.stat().st_size // 1024, "KB")

    uses = json.loads((DIST / "data/loudoun_uses.geojson").read_text())
    fc = ee.FeatureCollection([ee.Feature(ee.Geometry(f["geometry"], None, False), {"use": f["properties"]["use"]}) for f in uses["features"]])
    stack = before.rename("b").addBands(after.rename("a")).addBands(d.lt(LOSS).rename("loss"))
    rr = stack.reduceRegions(fc, ee.Reducer.mean(), 30).getInfo()
    summary = {f["properties"]["use"]: dict(before=round(f["properties"]["b"], 3), after=round(f["properties"]["a"], 3),
                                            loss_share=round(f["properties"]["loss"], 3)) for f in rr["features"]}
    print(summary)

    years = list(range(1990, 2025))
    imgs = ee.ImageCollection([summer(y, y, region).rename("ndvi").set("year", y) for y in years])
    def per_year(img):
        return img.reduceRegions(fc, ee.Reducer.mean(), 30).map(lambda f: f.set("year", img.get("year")))
    rows = imgs.map(per_year).flatten().getInfo()["features"]
    series = {}
    for f in rows:
        p = f["properties"]
        if p.get("mean") is not None:
            series.setdefault(p["use"], {})[p["year"]] = round(p["mean"], 3)
    res = dict(bounds=BOUNDS, before=list(BEFORE), after=list(AFTER), loss_threshold=LOSS, uses=summary,
               series={u: [series[u].get(y) for y in years] for u in series}, years=years,
               note="Median summer (15 Jun-15 Sep) Landsat NDVI; OLI adjusted to ETM+ (Roy et al. 2016).")
    for p in [ROOT / "data/processed/loudoun/ndvi.json", DIST / "data/ndvi.json"]:
        p.write_text(json.dumps(res, indent=1))
    print({u: res["series"][u][::5] for u in res["series"]})


if __name__ == "__main__":
    main()
