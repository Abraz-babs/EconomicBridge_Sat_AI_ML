"""Seasonal flood check — radar low for the month, and water to explain it.

Each test pins a decision measured on real data (processors/sar_climatology.py
has the walk over public.lga_signal_history and the rain at the 98 alarms of
November 2026). If the measurement is redone and disagrees, the constants and
these tests move together.
"""
from __future__ import annotations

import asyncio
import inspect
from datetime import date

from processors.ndvi_climatology import build_climatology, load_climatology_rows
from processors.sar_climatology import (
    MIN_DROP_DB,
    MIN_INTERANNUAL_STD_DB,
    MIN_RAIN_DAYS_MEASURED,
    MIN_RAIN_MM,
    RecentRain,
    load_recent_rain,
    seasonal_flood,
)
from tasks import shockguard_scan
from tasks.shockguard_scan import flood_from_climatology

WET = RecentRain(total_mm=140.0, days_measured=28)
DRY = RecentRain(total_mm=3.0, days_measured=28)      # the November median


def _clim(values_by_year: dict[int, float], *, month: int = 11,
          tenant: str = "kebbi", lga: str = "Argungu"):
    rows = [(tenant, lga, y, month, v) for y, v in values_by_year.items()]
    return build_climatology(rows, min_valid=None)


def _judge(recent: float, clim, rain=WET, month: int = 11):
    return seasonal_flood(recent, clim, rain, tenant="kebbi", lga="Argungu", month=month)


# ─── the seasonal question ────────────────────────────────────────────────


def test_a_normal_november_dry_down_does_not_fire() -> None:
    """The defect itself. August VV of -9 dB falling to -12.5 in November is
    the land drying out, and every November looks like that. The rolling
    window called it flooding in 36% of LGA-months; against past Novembers it
    is unremarkable."""
    clim = _clim({2023: -12.4, 2024: -12.6, 2025: -12.5})
    assert _judge(-12.5, clim) is None


def test_radar_far_below_its_own_month_with_rain_fires() -> None:
    clim = _clim({2023: -10.0, 2024: -10.3, 2025: -9.8}, month=8)
    sig = _judge(-15.0, clim, month=8)
    assert sig is not None
    assert sig.anomaly_db < -MIN_DROP_DB
    assert sig.rain_30d_mm == 140.0
    assert sig.normal_years == 3


def test_sar_history_is_negative_db_and_must_not_be_filtered_as_bad_ndvi() -> None:
    """build_climatology drops NDVI below 0.10 by default. Every VV reading is
    negative, so the SAR caller must switch that floor off or no LGA would
    ever have a baseline."""
    rows = [("kebbi", "Argungu", y, 8, -10.0) for y in (2023, 2024, 2025)]
    assert len(build_climatology(rows)) == 0
    assert len(build_climatology(rows, min_valid=None)) == 1


def test_scan_builds_the_sar_climatology_without_the_ndvi_floor() -> None:
    src = inspect.getsource(shockguard_scan._climatology_for)
    assert "min_valid=None" in src


# ─── the water question ──────────────────────────────────────────────────


def test_no_rain_means_no_flood_however_low_the_radar() -> None:
    """93 of the 98 November alarms had under 25 mm in the previous 30 days.
    Less radar than normal with no water is drier-than-usual ground."""
    clim = _clim({2023: -10.0, 2024: -10.3, 2025: -9.8})
    assert _judge(-16.0, clim, rain=DRY) is None
    assert _judge(-16.0, clim, rain=RecentRain(MIN_RAIN_MM - 0.1, 28)) is None
    assert _judge(-16.0, clim, rain=RecentRain(MIN_RAIN_MM, 28)) is not None


def test_an_unreadable_rain_record_is_no_claim_not_a_flood() -> None:
    clim = _clim({2023: -10.0, 2024: -10.3, 2025: -9.8})
    assert _judge(-16.0, clim, rain=None) is None
    thin = RecentRain(total_mm=300.0, days_measured=MIN_RAIN_DAYS_MEASURED - 1)
    assert _judge(-16.0, clim, rain=thin) is None


def test_rain_alone_never_makes_a_flood() -> None:
    clim = _clim({2023: -10.0, 2024: -10.3, 2025: -9.8}, month=8)
    assert _judge(-10.1, clim, rain=RecentRain(400.0, 30), month=8) is None


# ─── baseline quality ────────────────────────────────────────────────────


def test_one_year_of_history_is_not_a_normal() -> None:
    assert _judge(-16.0, _clim({2025: -10.0})) is None


def test_a_month_with_no_history_is_not_judged() -> None:
    clim = _clim({2023: -10.0, 2024: -10.3, 2025: -9.8}, month=8)
    assert _judge(-16.0, clim, month=11) is None


def test_a_sub_noise_drop_never_fires_however_flat_the_baseline() -> None:
    """Three identical years give a spread of zero. The floor stops 1.4 dB
    dividing out to a huge z; the size gate stops it firing at all."""
    clim = _clim({2023: -10.0, 2024: -10.0, 2025: -10.0})
    assert _judge(-10.0 - (MIN_DROP_DB - 0.1), clim) is None


def test_the_spread_is_floored_at_half_a_db() -> None:
    clim = _clim({2023: -10.0, 2024: -10.0, 2025: -10.0})
    sig = _judge(-14.0, clim)
    assert sig is not None
    assert sig.spread_db >= MIN_INTERANNUAL_STD_DB


def test_a_bigger_drop_is_never_less_confident() -> None:
    clim = _clim({2023: -10.0, 2024: -10.4, 2025: -9.7})
    mild = _judge(-13.5, clim)
    severe = _judge(-17.0, clim)
    assert severe is not None
    assert severe.confidence >= (mild.confidence if mild else 0.0)


# ─── the scan wiring ─────────────────────────────────────────────────────


def test_scan_flood_uses_the_mean_of_the_latest_passes() -> None:
    clim = _clim({2023: -10.0, 2024: -10.3, 2025: -9.8}, month=8)
    sar = [-9.0] * 10 + [-15.0, -15.2, -14.8]
    sig = flood_from_climatology(sar, clim, WET, tenant="kebbi", lga="Argungu", month=8)
    assert sig is not None and sig.event_type == "flood"
    assert sig.extra["rain_30d_mm"] == 140.0
    assert sig.extra["normal_years"] == 3
    assert abs(sig.extra["recent_db"] - (-15.0)) < 0.01


def test_scan_flood_needs_a_climatology_and_enough_passes() -> None:
    clim = _clim({2023: -10.0, 2024: -10.3, 2025: -9.8}, month=8)
    assert flood_from_climatology([-15.0] * 5, None, WET,
                                  tenant="kebbi", lga="Argungu", month=8) is None
    assert flood_from_climatology([-15.0, -15.0], clim, WET,
                                  tenant="kebbi", lga="Argungu", month=8) is None


def test_the_per_lga_scan_no_longer_uses_the_rolling_flood_test() -> None:
    src = inspect.getsource(shockguard_scan.detect_per_lga_for_tenant)
    assert 'compute_shock(sar, "flood"' not in src
    assert "flood_from_climatology(" in src
    assert "load_recent_rain(" in src


def test_the_state_wide_fallback_raises_no_floods() -> None:
    """Per-LGA normals cannot judge a whole-state series, and the rolling test
    is what read the dry-down as flooding. The fallback judges drought only."""
    src = inspect.getsource(shockguard_scan.detect_for_tenant)
    assert 'compute_shock(sar, "flood"' not in src
    assert "(drought,)" in src


def test_history_loader_rejects_an_unknown_signal() -> None:
    try:
        asyncio.run(load_climatology_rows(None, signal="ndvi; DROP TABLE x"))  # type: ignore[arg-type]
    except ValueError:
        return
    raise AssertionError("unknown signal was accepted")


# ─── the rain read ───────────────────────────────────────────────────────


class _Nested:
    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc):
        return False


class _Result:
    def __init__(self, row):
        self._row = row

    def first(self):
        return self._row


class _Session:
    def __init__(self, row=None, exc=None):
        self.row, self.exc, self.params = row, exc, None

    def begin_nested(self):
        return _Nested()

    async def execute(self, _sql, params):
        self.params = params
        if self.exc:
            raise self.exc
        return _Result(self.row)


def test_rain_read_covers_the_30_days_to_the_scan() -> None:
    s = _Session(row=(42.5, 28))
    rain = asyncio.run(load_recent_rain(s, lga="Argungu", end_day=date(2026, 12, 1)))
    assert rain == RecentRain(total_mm=42.5, days_measured=28)
    assert s.params["end"] == date(2026, 12, 1)
    assert s.params["start"] == date(2026, 11, 1)


def test_a_failed_rain_read_returns_none_not_zero() -> None:
    from sqlalchemy.exc import ProgrammingError

    s = _Session(exc=ProgrammingError("SELECT", {}, Exception("no table")))
    assert asyncio.run(load_recent_rain(s, lga="Argungu", end_day=date(2026, 12, 1))) is None
