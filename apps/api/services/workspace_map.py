"""The portfolio map: every LGA in an insurer's portfolio, and what each feed holds there.

The workspace opens on this map (operator's request, 2026-12-01). Like the
portfolio summary in services/workspace.py it computes no new figure. Each
LGA's bands and exposure come from the pre-season risk round (lga_risk_profile).
Its storms come from the storm engine (storm_events), and its 15-day outlook
from the latest ECMWF run (ecmwf_forecast). The points on the map are the cited
register and the daily radar scan (shock_events, never a synthetic row).

No outlines are sent. The map draws the static LGA file that every module map
already shares (apps/frontend/public/geo/lga-boundaries-ng.json).
"""
from __future__ import annotations

import json
import math
from datetime import date, datetime, timedelta
from typing import Any

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from services.data_source import NOT_SYNTHETIC
from services.workspace import REGISTER_SOURCE, RISK_METHOD, SCAN_SOURCE, _exists, _pin

# The register holds dozens of rows per state and the scan a handful, so this
# cap is only there to keep one bad day from flooding the map.
MAX_POINTS = 300
# Satellite flood maps (UNOSAT, VIIRS) count as having seen water in an LGA
# from 1% of its area, the same threshold the risk profile uses.
WATER_SEEN_PCT = 1.0


def _json(v: Any) -> Any:
    return json.loads(v) if isinstance(v, str) else v


def _num(v: Any) -> float | None:
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    return f if math.isfinite(f) else None


def _int(v: Any) -> int | None:
    f = _num(v)
    return None if f is None else int(round(f))


def _count(v: Any) -> int | None:
    return len(v) if isinstance(v, list) else None


def risk_fields(f: dict[str, Any]) -> dict[str, Any]:
    """The figures the map shows from one LGA's risk-round record."""
    flood = f.get("flood") or {}
    rain = f.get("rain") or {}
    rains = f.get("rains") or {}
    water: tuple[str, float] | None = None
    mapped = flood.get("mapped") or {}
    for key in sorted(mapped, reverse=True):          # 'YYYY-MM': newest map first
        m = mapped[key] or {}
        pct = _num(m.get("area_pct"))
        if pct is not None and pct >= WATER_SEEN_PCT:
            water = (str(m.get("label") or key), pct)
            break
    c = f.get("centroid")
    centroid = ([float(c[0]), float(c[1])]
                if isinstance(c, list) and len(c) == 2 and _num(c[0]) is not None and _num(c[1]) is not None
                else None)
    first, last = _int(rain.get("first_year")), _int(rain.get("last_year"))
    return {
        "basis": flood.get("basis") or "farmland",
        "rp10_crop_ha": _num(flood.get("rp10_crop_ha")),
        "rp10_crop_pct": _num(flood.get("rp10_crop_pct")),
        "rp10_area_pct": _num(flood.get("rp10_area_pct")),
        "cropland_ha": _num(f.get("cropland_ha")),
        "cropland_pct": _num(f.get("cropland_pct")),
        "people": _int((f.get("exposure") or {}).get("people")),
        "centroid": centroid,
        "water_label": water[0] if water else None,
        "water_area_pct": water[1] if water else None,
        "drought_seasons": _count(rain.get("drought_seasons")),
        "seasons": (last - first + 1) if first and last and last >= first else None,
        "failed_rains": _count(rains.get("failed_seasons")),
        "rains_seasons": _count(rains.get("years")),
    }


def forecast_fields(first_day: date | None, rain: Any, chance: Any) -> dict[str, Any]:
    """One LGA's 15-day ECMWF outlook: total, wettest day, best chance of 25 mm."""
    mm = [_num(v) for v in (_json(rain) or [])]
    pc = [_num(v) for v in (_json(chance) or [])]
    days = [v for v in mm if v is not None]
    # The first day the chance peaks, not the last of a tie.
    best = max(((v, i) for i, v in enumerate(pc) if v is not None),
               key=lambda vi: (vi[0], -vi[1]), default=None)
    return {
        "forecast_total_mm": round(sum(days), 1) if days else None,
        "forecast_max_mm": round(max(days), 1) if days else None,
        "forecast_chance_25mm": round(best[0], 1) if best else None,
        "forecast_chance_day": (first_day + timedelta(days=best[1])
                                if best and best[0] > 0 and first_day else None),
    }


def point_row(tenant: str, kind: str, r: dict[str, Any]) -> dict[str, Any]:
    """A cited disaster record or a radar flag, as the map plots it."""
    m = _json(r.get("metrics")) or {}
    created: datetime = r["created_at"]
    when = m.get("event_date") if kind == "cited" else None
    return {
        "tenant_id": tenant, "lga": r.get("lga"), "kind": kind,
        "event_type": r["event_type"], "severity": r["severity"],
        "date": str(when) if when else created.date().isoformat(),
        "title": m.get("title") or r.get("zone_name"),
        "lon": _num(r.get("lon")), "lat": _num(r.get("lat")),
        "source": m.get("source"), "url": m.get("source_url"),
        "deaths": _int(m.get("deaths")), "affected": _int(m.get("people_affected")),
        "anomaly_db": _num(m.get("anomaly_db")), "rain_30d_mm": _num(m.get("rain_30d_mm")),
    }


async def _risk(session: AsyncSession) -> tuple[int | None, dict[str, dict[str, Any]]]:
    if not await _exists(session, "lga_risk_profile"):
        return None, {}
    through = (await session.execute(text(
        "SELECT max(through_season) FROM lga_risk_profile WHERE method = :m"),
        {"m": RISK_METHOD})).scalar()
    if through is None:
        return None, {}
    rows = (await session.execute(text(
        # The outline is the bulk of each record and the map has its own.
        "SELECT lga, band_flood, band_drought, band_rains, figures - 'outline' AS f "
        "  FROM lga_risk_profile WHERE through_season = :t AND method = :m"),
        {"t": through, "m": RISK_METHOD})).mappings().all()
    out = {}
    for r in rows:
        out[r["lga"]] = {"band_flood": r["band_flood"], "band_drought": r["band_drought"],
                         "band_rains": r["band_rains"], **risk_fields(_json(r["f"]) or {})}
    return int(through), out


async def _storms(session: AsyncSession) -> tuple[datetime | None, dict[str, dict[str, Any]]]:
    if not await _exists(session, "storm_events"):
        return None, {}
    rows = (await session.execute(text(
        "SELECT lga, count(*) AS n, "
        "       count(*) FILTER (WHERE severity IN ('high', 'critical')) AS high, "
        "       min(started_at) AS first_at, max(started_at) AS last_at, max(total_mm) AS wettest_mm, "
        "       (array_agg(started_at ORDER BY total_mm DESC NULLS LAST))[1] AS wettest_at "
        "  FROM storm_events GROUP BY lga"))).mappings().all()
    since = min((r["first_at"] for r in rows if r["first_at"]), default=None)
    return since, {r["lga"]: {
        "storms": int(r["n"]), "storms_high": int(r["high"] or 0), "last_storm_at": r["last_at"],
        "wettest_mm": _num(r["wettest_mm"]), "wettest_at": r["wettest_at"],
    } for r in rows}


async def _forecast(session: AsyncSession) -> tuple[datetime | None, dict[str, dict[str, Any]]]:
    if not await _exists(session, "ecmwf_forecast"):
        return None, {}
    rows = (await session.execute(text(
        "SELECT lga, run_at, first_day, rain_ifs_mm, chance_25mm FROM ecmwf_forecast "
        "WHERE run_at = (SELECT max(run_at) FROM ecmwf_forecast)"))).mappings().all()
    run = rows[0]["run_at"] if rows else None
    return run, {r["lga"]: forecast_fields(r["first_day"], r["rain_ifs_mm"], r["chance_25mm"])
                 for r in rows}


async def _points(session: AsyncSession, tenant: str, kind: str) -> list[dict[str, Any]]:
    rows = (await session.execute(text(
        "SELECT lga, event_type, severity, zone_name, metrics, created_at, "
        "       ST_X(location) AS lon, ST_Y(location) AS lat "
        f"  FROM shock_events WHERE source = :src AND {NOT_SYNTHETIC} "
        " ORDER BY created_at DESC LIMIT :n"),
        {"src": REGISTER_SOURCE if kind == "cited" else SCAN_SOURCE, "n": MAX_POINTS})).mappings().all()
    return [point_row(tenant, kind, dict(r)) for r in rows]


async def state_map(session: AsyncSession, tenant: str) -> dict[str, Any]:
    """Every LGA of one state with its bands, storms and outlook, and its points."""
    await _pin(session, tenant)
    through, risk = await _risk(session)
    since, storms = await _storms(session)
    run, outlook = await _forecast(session)
    names = sorted(set(risk) | set(storms) | set(outlook))
    lgas = [{"tenant_id": tenant, "lga": n, **risk.get(n, {}), **storms.get(n, {}), **outlook.get(n, {})}
            for n in names]
    return {
        "through_season": through, "storms_since": since, "forecast_run_at": run, "lgas": lgas,
        "cited": await _points(session, tenant, "cited"),
        "radar": await _points(session, tenant, "radar"),
    }
