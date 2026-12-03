"""Copied from the GSAPP assignment-3 project, where it runs from src/ and imports
landscape_history.py and national_screen.py from that folder. Kept here for transparency.

Download Loudoun County building footprints (COL/BaseMapLayers layer 1) to data/raw/loudoun/buildings.geojson.

Run from assignment-3/:  .venv/bin/python src/loudoun_fetch_buildings.py
"""
import json, urllib.parse, urllib.request
from pathlib import Path

URL = "https://logis.loudoun.gov/gis/rest/services/COL/BaseMapLayers/MapServer/1/query"
OUT = Path(__file__).resolve().parents[1] / "data/raw/loudoun/buildings.geojson"

def main():
    feats, last = [], -1
    while True:  # page by OBJECTID (more robust than offsets on large layers)
        q = urllib.parse.urlencode(dict(where=f"OBJECTID>{last}", outFields="OBJECTID,BL_TYPE,BL_UPD_DATE,SHAPE_Area",
                                        outSR=4326, geometryPrecision=7, f="geojson", orderByFields="OBJECTID",
                                        resultRecordCount=2000))
        with urllib.request.urlopen(f"{URL}?{q}", timeout=180) as r:
            page = json.load(r)["features"]
        if not page:
            break
        feats += page
        last = max(f["properties"]["OBJECTID"] for f in page)
        print(len(feats), flush=True)
    OUT.write_text(json.dumps(dict(type="FeatureCollection", features=feats)))

if __name__ == "__main__":
    main()
