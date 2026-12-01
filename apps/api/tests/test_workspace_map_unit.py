"""The portfolio map behind the workspace's Today view (GET /workspace/map)."""
from __future__ import annotations

import asyncio
import inspect
from datetime import date, datetime, timezone
from uuid import uuid4

from dependencies import CurrentUser
from routers import workspace as router_mod
from services import workspace_map as wsmap

UTC = timezone.utc


# ─── one LGA's figures ───────────────────────────────────────────────────


def _figures(**over):
    f = {
        "cropland_ha": 41000.0, "cropland_pct": 38.5, "centroid": [4.41, 12.74],
        "exposure": {"villages": 120, "people": 312000.4, "under5": 50000},
        "flood": {"basis": "farmland", "rp10_crop_ha": 12345.6, "rp10_crop_pct": 30.1,
                  "rp10_area_pct": 9.0,
                  "mapped": {"2022-10": {"label": "Oct 2022", "area_pct": 4.0},
                             "2024-09": {"label": "Sep 2024", "area_pct": 8.2}}},
        "rain": {"drought_seasons": [1997, 2011, 2021], "first_year": 1991, "last_year": 2025},
        "rains": {"years": list(range(1998, 2026)), "failed_seasons": [2011, 2021]},
    }
    f.update(over)
    return f


def test_risk_fields_reads_the_round_without_the_outline() -> None:
    r = wsmap.risk_fields(_figures())
    assert r["rp10_crop_ha"] == 12345.6 and r["basis"] == "farmland"
    assert r["people"] == 312000
    assert r["centroid"] == [4.41, 12.74]
    assert (r["drought_seasons"], r["seasons"]) == (3, 35)
    assert (r["failed_rains"], r["rains_seasons"]) == (2, 28)


def test_water_seen_is_the_newest_satellite_map_past_one_percent() -> None:
    assert wsmap.risk_fields(_figures())["water_label"] == "Sep 2024"
    faint = _figures(flood={"mapped": {"2024-09": {"label": "Sep 2024", "area_pct": 0.4},
                                       "2022-10": {"label": "Oct 2022", "area_pct": 3.1}}})
    r = wsmap.risk_fields(faint)
    assert (r["water_label"], r["water_area_pct"]) == ("Oct 2022", 3.1)
    none = wsmap.risk_fields(_figures(flood={"mapped": {"2024-09": {"area_pct": 0.2}}}))
    assert none["water_label"] is None and none["water_area_pct"] is None


def test_missing_figures_stay_missing_rather_than_zero() -> None:
    r = wsmap.risk_fields({})
    assert r["rp10_crop_ha"] is None and r["people"] is None and r["centroid"] is None
    assert r["seasons"] is None and r["drought_seasons"] is None and r["failed_rains"] is None
    assert wsmap.risk_fields({"centroid": ["x", 1]})["centroid"] is None


# ─── the outlook ─────────────────────────────────────────────────────────


def test_forecast_fields_total_wettest_day_and_best_chance() -> None:
    f = wsmap.forecast_fields(date(2026, 12, 1), [0.1, 0.0, None, 2.4] + [0.0] * 11,
                              [0.0, 0.0, 12.0, 61.0, 61.0, None, 0.0, 0.0, 0.0, 0.0])
    assert f["forecast_total_mm"] == 2.5 and f["forecast_max_mm"] == 2.4
    assert f["forecast_chance_25mm"] == 61.0
    assert f["forecast_chance_day"] == date(2026, 12, 4)     # the first day it peaks


def test_a_dry_outlook_names_no_day() -> None:
    f = wsmap.forecast_fields(date(2026, 12, 1), "[0.0, 0.1]", "[0.0, 0.0]")
    assert f["forecast_chance_25mm"] == 0.0 and f["forecast_chance_day"] is None
    empty = wsmap.forecast_fields(None, None, None)
    assert all(v is None for v in empty.values())


# ─── points ──────────────────────────────────────────────────────────────


def _row(**over):
    r = {"lga": "Argungu", "event_type": "flood", "severity": "high", "zone_name": "Argungu",
         "metrics": {}, "created_at": datetime(2026, 11, 30, 7, 30, tzinfo=UTC), "lon": 4.5, "lat": 12.7}
    r.update(over)
    return r


def test_a_cited_record_keeps_its_own_date_title_and_source() -> None:
    p = wsmap.point_row("kebbi", "cited", _row(metrics={
        "event_date": "2024-09-10", "title": "Kebbi floods", "source": "NEMA",
        "source_url": "https://example.org/r", "deaths": 4, "people_affected": 1200}))
    assert (p["date"], p["title"], p["source"]) == ("2024-09-10", "Kebbi floods", "NEMA")
    assert (p["deaths"], p["affected"], p["kind"]) == (4, 1200, "cited")


def test_a_radar_flag_is_dated_by_the_scan() -> None:
    p = wsmap.point_row("kebbi", "radar", _row(metrics='{"anomaly_db": -2.4, "rain_30d_mm": 61.0, "event_date": "2020-01-01"}'))
    assert p["date"] == "2026-11-30" and p["title"] == "Argungu"
    assert (p["anomaly_db"], p["rain_30d_mm"]) == (-2.4, 61.0)


# ─── the whole state, through a stand-in database ────────────────────────


class _Result:
    def __init__(self, rows):
        self._rows = rows

    def scalar(self):
        return next(iter(self._rows[0].values())) if self._rows else None

    def mappings(self):
        return self

    def all(self):
        return self._rows


class _Session:
    """Answers each query the map makes by what it asks for."""

    def __init__(self):
        self.sql: list[str] = []

    async def execute(self, stmt, params=None):
        q = str(stmt)
        self.sql.append(q)
        if "to_regclass" in q:
            return _Result([{"x": True}])
        if "max(through_season)" in q:
            return _Result([{"t": 2025}])
        if "FROM lga_risk_profile" in q:
            return _Result([{"lga": "Argungu", "band_flood": "high", "band_drought": "low",
                             "band_rains": "moderate", "f": _figures()}])
        if "FROM storm_events" in q:
            return _Result([{"lga": "Argungu", "n": 6, "high": 1,
                             "first_at": datetime(2026, 9, 2, tzinfo=UTC),
                             "last_at": datetime(2026, 10, 20, tzinfo=UTC),
                             "wettest_mm": 54.2, "wettest_at": datetime(2026, 9, 12, tzinfo=UTC)},
                            {"lga": "Augie", "n": 2, "high": 0,
                             "first_at": datetime(2026, 9, 5, tzinfo=UTC),
                             "last_at": datetime(2026, 9, 30, tzinfo=UTC),
                             "wettest_mm": 20.0, "wettest_at": datetime(2026, 9, 5, tzinfo=UTC)}])
        if "FROM ecmwf_forecast" in q:
            return _Result([{"lga": "Argungu", "run_at": datetime(2026, 12, 1, 6, tzinfo=UTC),
                             "first_day": date(2026, 12, 1), "rain_ifs_mm": [0.1] * 15,
                             "chance_25mm": [0.0] * 10}])
        if "FROM shock_events" in q:
            src = (params or {}).get("src")
            return _Result([_row(metrics={"event_date": "2024-09-10", "title": "Kebbi floods"})]
                           if src == "historical_v1" else [])
        if "search_path" in q:
            return _Result([])
        raise AssertionError(f"unexpected query: {q}")


def test_state_map_joins_every_feed_by_lga() -> None:
    s = _Session()
    m = asyncio.run(wsmap.state_map(s, "kebbi"))
    by = {r["lga"]: r for r in m["lgas"]}
    assert set(by) == {"Argungu", "Augie"}                     # Augie: storms but no risk row
    a = by["Argungu"]
    assert (a["band_flood"], a["storms"], a["storms_high"], a["wettest_mm"]) == ("high", 6, 1, 54.2)
    assert a["forecast_total_mm"] == 1.5 and a["rp10_crop_ha"] == 12345.6
    assert by["Augie"].get("band_flood") is None and by["Augie"]["storms"] == 2
    assert m["through_season"] == 2025 and m["storms_since"] == datetime(2026, 9, 2, tzinfo=UTC)
    assert [p["title"] for p in m["cited"]] == ["Kebbi floods"] and m["radar"] == []
    assert s.sql[0].startswith('SET LOCAL search_path TO "tenant_kebbi"')
    risk_sql = next(q for q in s.sql if "FROM lga_risk_profile" in q and "figures" in q)
    assert "figures - 'outline'" in risk_sql                  # never ships the geometry twice


def test_the_map_route_is_for_insurers_and_the_operator_and_only_in_the_portfolio(monkeypatch) -> None:
    assert "require_insurance_viewer" in inspect.getsource(router_mod.portfolio_map)
    seen: list[str] = []

    async def fake_state_map(_session, tenant):
        seen.append(tenant)
        return {"through_season": 2025, "storms_since": None, "forecast_run_at": None,
                "lgas": [{"tenant_id": tenant, "lga": "X"}], "cited": [], "radar": []}

    monkeypatch.setattr(wsmap, "state_map", fake_state_map)

    class _Req:
        class state:  # noqa: N801 — mimics starlette's request.state
            trace_id = uuid4()

    partner = CurrentUser(user_id=uuid4(), role="tenant_admin", org_id=uuid4(),
                          permitted_tenants=["kebbi", "ghana", "benue"])
    out = asyncio.run(router_mod.portfolio_map(_Req(), None, partner))
    assert seen == ["kebbi", "benue"]                          # Nigeria only, never Ghana
    assert {r.tenant_id for r in out.data.lgas} == {"kebbi", "benue"}
    assert out.data.through_season == 2025
