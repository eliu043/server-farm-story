"""(Copied from the GSAPP assignment-3 project, src/altoona_naip_frames.py; run it there, beside loudoun_naip_frames.py.)

Before/after NAIP frames for the story's opening: Meta's Altoona, Iowa campus.

Same method as loudoun_naip_frames.py (USDA NAIP via Planetary Computer), one 2.6 km square
centred on the IM3 campus outline: the latest NAIP year up to 2012 and the latest available.

Run from assignment-3/:  .venv/bin/python src/altoona_naip_frames.py OUT_DIR
"""
from __future__ import annotations

import json
import sys
import urllib.request
from pathlib import Path

import geopandas as gpd
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parent))
import loudoun_naip_frames as lf  # noqa: E402

ROOT = lf.ROOT
CAMPUS = "campus:00545730285"
lf.SIZE_M, lf.PX = 2600, 1100
YEARS = [(2009, 2012), (2023, 2025)]


def main(out_dir: Path):
    out_dir.mkdir(parents=True, exist_ok=True)
    token = json.load(urllib.request.urlopen(lf.SAS, timeout=30))["token"]
    s = gpd.read_file(ROOT / "data/processed/national_sites/site_screen.gpkg")
    g = s[s.record_id == CAMPUS]
    c = g.to_crs(5070).geometry.iloc[0].centroid
    lon, lat = gpd.GeoSeries([c], crs=5070).to_crs(4326).iloc[0].coords[0]
    shots = {}
    for yrs in YEARS:
        year, img = lf.frame(lon, lat, yrs, token)
        name = f"altoona_{year}.jpg"
        Image.fromarray(img).save(out_dir / name, quality=80, optimize=True)
        shots[year] = name
        print(year, name, flush=True)
    meta = dict(id=CAMPUS, center=[round(lon, 5), round(lat, 5)], size_m=lf.SIZE_M, images=shots)
    (out_dir / "altoona.json").write_text(json.dumps(meta, indent=1))


if __name__ == "__main__":
    main(Path(sys.argv[1]))
