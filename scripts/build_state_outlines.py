"""Build public/geo/state-outlines-ng.json from the LGA outlines the maps already ship.

The insurer workspace opens on a map of its portfolio (the eight Nigerian pilot
areas). It draws each state's border and dims everything outside the portfolio,
so it needs the states as shapes, not just their LGAs. They are made here, once,
from public/geo/lga-boundaries-ng.json (geoBoundaries ADM2, CC BY 4.0), so the
borders sit exactly on the LGAs the map colours:

* one feature per state: the union of its LGAs, with a label point inside it
  (the pole of inaccessibility, so a name never lands on a neighbour);
* one "outside" feature: a wide box with the whole portfolio cut out of it,
  which the map paints as a veil over the rest of the region.

The LGA shapes were simplified one by one, so neighbours do not meet exactly;
a 150 m buffer out and back in closes the slivers before the union. Holes are
filled and specks dropped: the LGA file leaves two gaps (about 2,100 km2 inside
Zamfara and 1,400 km2 inside Benue, where no LGA shape was matched), and a
border or veil must not trace them as if they were outside the state.

Run (API venv, which has shapely):
    apps/api/.venv/Scripts/python.exe scripts/build_state_outlines.py
"""
from __future__ import annotations

import json
from pathlib import Path

from shapely.geometry import MultiPolygon, Polygon, box, mapping, shape
from shapely.ops import polylabel, unary_union

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / "apps" / "frontend" / "public" / "geo" / "lga-boundaries-ng.json"
OUT = ROOT / "apps" / "frontend" / "public" / "geo" / "state-outlines-ng.json"

STATE_NAMES = {
    "kebbi": "Kebbi", "zamfara": "Zamfara", "kaduna": "Kaduna", "niger": "Niger",
    "plateau": "Plateau", "nasarawa": "Nasarawa", "benue": "Benue", "fct": "FCT",
}
CLOSE_DEG = 0.0015          # ~150 m: closes the gaps between separately simplified LGAs
SIMPLIFY_DEG = 0.002        # ~200 m: plenty for a border drawn at state scale
VEIL_BOX = (-30.0, -25.0, 50.0, 40.0)   # far past anything the map can frame
DIGITS = 4                  # ~10 m
MIN_PART_DEG2 = 1e-4        # ~1.2 km2: drop slivers the union leaves behind


def _round(geom: dict) -> dict:
    def r(c):
        return [round(c[0], DIGITS), round(c[1], DIGITS)] if isinstance(c[0], float) else [r(x) for x in c]
    return {"type": geom["type"], "coordinates": r(geom["coordinates"])}


def _solid(geom):
    """The outer edge of every real part: holes filled, slivers dropped."""
    parts = [Polygon(p.exterior) for p in getattr(geom, "geoms", [geom]) if p.area >= MIN_PART_DEG2]
    return parts[0] if len(parts) == 1 else MultiPolygon(parts)


def _largest(geom):
    return max(getattr(geom, "geoms", [geom]), key=lambda g: g.area)


def main() -> None:
    fc = json.loads(SRC.read_text("utf-8"))
    by_state: dict[str, list] = {}
    for f in fc["features"]:
        by_state.setdefault(f["properties"]["tenant"], []).append(shape(f["geometry"]))

    features = []
    states = []
    for tenant, name in STATE_NAMES.items():
        parts = by_state.get(tenant)
        if not parts:
            raise SystemExit(f"no LGAs for {tenant} in {SRC.name}")
        merged = _solid(unary_union([p.buffer(CLOSE_DEG) for p in parts]).buffer(-CLOSE_DEG))
        merged = merged.simplify(SIMPLIFY_DEG, preserve_topology=True)
        states.append(merged)
        label = polylabel(_largest(merged), tolerance=0.01)
        w, s, e, n = merged.bounds
        features.append({
            "type": "Feature",
            "properties": {
                "tenant": tenant, "name": name, "lgas": len(parts),
                "label": [round(label.x, DIGITS), round(label.y, DIGITS)],
                "bbox": [round(w, DIGITS), round(s, DIGITS), round(e, DIGITS), round(n, DIGITS)],
            },
            "geometry": _round(mapping(merged)),
        })

    portfolio = _solid(unary_union([s.buffer(CLOSE_DEG) for s in states]).buffer(-CLOSE_DEG))
    veil = box(*VEIL_BOX).difference(portfolio).simplify(SIMPLIFY_DEG, preserve_topology=True)
    features.append({
        "type": "Feature",
        "properties": {"tenant": "_outside", "name": "Outside the portfolio"},
        "geometry": _round(mapping(veil)),
    })

    out = {
        "type": "FeatureCollection",
        "attribution": fc.get("attribution", "geoBoundaries (CC BY 4.0)"),
        "note": "Built by scripts/build_state_outlines.py from lga-boundaries-ng.json.",
        "features": features,
    }
    OUT.write_text(json.dumps(out, separators=(",", ":")), "utf-8")
    print(f"wrote {OUT.relative_to(ROOT)}: {len(features) - 1} states + veil, "
          f"{OUT.stat().st_size / 1024:.0f} KB")


if __name__ == "__main__":
    main()
