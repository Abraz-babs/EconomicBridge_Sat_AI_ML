"""Seasonal flood check: is the radar low FOR THIS MONTH, and was there water?

WHY THIS EXISTS
---------------
The ShockGuard flood path compared the last three Sentinel-1 VV readings in an
LGA with the readings before them (`compute_shock`). Radar backscatter has a
strong season of its own: wet soil and full canopy return more signal, and the
end-of-rains dry-down and harvest return less. A rolling window reads that
dry-down as a sudden drop, and a drop is what it calls a flood.

Measured 2026-12-01 over the real banked history (public.lga_signal_history,
signal 'sar_vv_db': 447 LGAs, Jan 2023 - Jun 2026, 18,695 monthly readings):

  * Seasonal amplitude per LGA (wettest month - driest month):
        median 3.0 dB, p10 0.9, p90 6.1 dB
    313 of 447 LGAs swing by more than the 1.5 dB flood threshold in an
    ordinary year.

  * The rolling comparison walked over that history fires in
        Nov 36.1%   Dec 44.9%   Jan 22.9%   of LGA-months
    against 0.5 - 1.1% from May to September, when floods actually happen.

  * Live, 2026-12-01: 98 "flooding signatures" stood on the ShockGuard map, all
    raised between 11 Nov and 1 Dec. In the 30 days before each one, its LGA
    had a median of 3 mm of rain (NASA IMERG); 93 of the 98 had under 25 mm.

THE FIX: TWO TESTS, BOTH REQUIRED
---------------------------------
1. Low for the time of year. The recent radar reading is judged against the
   same LGA's normal for the SAME CALENDAR MONTH in other years, so the season
   cancels. Leave-one-year-out over the history (a year never judged against a
   normal that includes itself):

       rolling   9.8% of LGA-months fired, by month 0.5% - 44.9%
       seasonal  1.0% fired, by month 0.2% - 2.0%, highest May - Sep
       severity  medium 117 > high 51 > critical 20

2. Water arrived. A drop that is unusual for the month still cannot tell
   "flooded" from "drier than usual": both return less radar. A rolling-drop
   test does not separate them either; added on top of the seasonal one it
   kept the dry-season fires and dropped the rainy-season ones, because an
   early dry-down is both sudden and unusual. What separates them physically
   is water, so the LGA must have had at least 25 mm of rain (NASA IMERG,
   area-averaged, public record in rain_measured_daily) in the 30 days to the
   scan. Checked every 15 days from June to mid-October 2026, every Nigerian
   LGA cleared it every time. Below it: Senegal LGAs until the rains reach
   them in July, and southern Ghana in its August break. By late November
   almost every LGA in the north is below it, which is the point.

HONEST LIMITS
-------------
* There is no flood ground truth here. What is shown is that the seasonal
  artefact is gone, not that the detections that remain are floods. Against
  the cited 2024 Kebbi floods the monthly history shows 3 of 16 affected LGAs
  low for August (Augie, Argungu, Aleiro) and none in September; the Lower
  Volta dam spill of Oct 2023 shows HIGHER radar, not lower. Never quote an
  accuracy figure for this check.
* A river flood that arrives from upstream (a dam release) into an LGA that
  had little local rain will not be raised by test 2.
* The history ends where the backfill stopped (June 2026), so July - December
  normals rest on three years and lose one to leave-one-year-out in the walk.

No baseline, no rain record: no claim. There is deliberately no fallback to
the rolling window. This module holds the maths only, so it can be
revalidated offline at no satellite cost.
"""
from __future__ import annotations

import logging
import math
from dataclasses import dataclass
from datetime import date, timedelta

from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from processors.ndvi_climatology import Climatology

log = logging.getLogger(__name__)

# ─── Constants, each tied to the measurement above ────────────────────────

# Physical size before anything else is asked. Open water is 5-15 dB below
# dry land on Sentinel-1 VV; saturated soil and partial inundation sit around
# 2-4 dB. Under ~1.5 dB is speckle and viewing-angle difference. Same value as
# the old rolling gate; what changed is what it is measured AGAINST.
MIN_DROP_DB = 1.5

# Floor on the z-score denominator. The interannual spread of a monthly VV
# mean is median 0.31 dB per LGA-month (p10 0.10); a spread estimated from two
# or three years is not trustworthy below ~0.5 dB, and dividing by less is how
# a flat baseline once manufactured "critical, confidence 1.0".
MIN_INTERANNUAL_STD_DB = 0.5

# Severity saturation. 5.0 is where the severity ladder becomes a pyramid on
# the real history (medium 117 > high 51 > critical 20). At 2.5, the old
# rolling-window scale, 217 of 380 fires came back "critical".
SAR_SCALE = 5.0
THRESHOLD = 0.55

# Distinct years of the same month needed before an LGA is judged.
MIN_CLIMATOLOGY_YEARS = 2

# Test 2: water. 30 days covers the three recent passes (~18 days) plus the
# rain that fills the ground before them.
RAIN_WINDOW_DAYS = 30
MIN_RAIN_MM = 25.0
# IMERG Late lands ~2 days behind; a window with fewer measured days than this
# cannot show there was no rain, so it cannot show there was some either.
MIN_RAIN_DAYS_MEASURED = 20


@dataclass(frozen=True, slots=True)
class RecentRain:
    """Rain measured over an LGA in the window before a scan."""

    total_mm: float
    days_measured: int

    @property
    def readable(self) -> bool:
        return self.days_measured >= MIN_RAIN_DAYS_MEASURED


@dataclass(frozen=True, slots=True)
class SeasonalFlood:
    """A radar reading that is low for its month, with water to explain it."""

    z: float                  # signed; negative = less radar than normal
    anomaly_db: float         # recent reading minus this month's normal
    confidence: float
    severity: str
    band: str
    normal_db: float
    spread_db: float          # the denominator actually used
    normal_years: int
    rain_30d_mm: float


def _severity(c: float) -> str:
    if c >= 0.82:
        return "critical"
    if c >= 0.68:
        return "high"
    return "medium"


def _band(c: float) -> str:
    return "HIGH" if c >= 0.75 else "MEDIUM"


def seasonal_flood(
    recent_db: float, climatology: Climatology, rain: RecentRain | None, *,
    tenant: str, lga: str, month: int,
) -> SeasonalFlood | None:
    """Judge one LGA's recent radar against its own month, then ask for water.

    Args:
        recent_db: mean VV backscatter (dB) of the latest passes.
        climatology: SAR normals built with `build_climatology(min_valid=None)`.
        rain: rain measured over the LGA in the window, or None if unknown.
        tenant: tenant id the climatology is keyed by.
        lga: LGA name the climatology is keyed by.
        month: calendar month of the scan.

    Returns:
        None when the reading is normal for the month, when there is no usable
        baseline, and when there is no rain record or too little rain. Each of
        those is "no claim", never "no flood".
    """
    cell = climatology.cell(tenant, lga, month)
    if cell is None or cell.years < MIN_CLIMATOLOGY_YEARS:
        return None

    anomaly = recent_db - cell.mean
    if -anomaly < MIN_DROP_DB:                         # physically too small
        return None

    spread = max(climatology.spread(tenant, month, cell.std), MIN_INTERANNUAL_STD_DB)
    z = anomaly / spread
    confidence = math.tanh(max(0.0, -z) / SAR_SCALE)
    if confidence < THRESHOLD:                         # not unusual here
        return None

    if rain is None or not rain.readable or rain.total_mm < MIN_RAIN_MM:
        return None                                    # no water, no flood

    return SeasonalFlood(
        z=round(z, 3),
        anomaly_db=round(anomaly, 3),
        confidence=round(confidence, 4),
        severity=_severity(confidence),
        band=_band(confidence),
        normal_db=round(cell.mean, 3),
        spread_db=round(spread, 3),
        normal_years=cell.years,
        rain_30d_mm=round(rain.total_mm, 1),
    )


async def load_recent_rain(
    session: AsyncSession, *, lga: str, end_day: date,
) -> RecentRain | None:
    """Rain NASA IMERG measured over one LGA in the 30 days to `end_day`.

    Reads the tenant's rain_measured_daily, so the caller must have set the
    tenant search_path. One value per day: if two products ever sit side by
    side for a day, the larger is taken, so a second product can never halve
    or double the total. Runs in a SAVEPOINT so a missing table cannot abort
    the scan's transaction.

    Returns:
        The total and how many days were measured, or None if the read failed.
    """
    try:
        async with session.begin_nested():
            row = (await session.execute(text(
                "SELECT COALESCE(SUM(rain), 0), COUNT(*) FROM ("
                "  SELECT day, MAX(rain_mm) AS rain FROM rain_measured_daily"
                "   WHERE lga = :lga AND day > :start AND day <= :end"
                "   GROUP BY day) AS d"
            ), {
                "lga": lga,
                "start": end_day - timedelta(days=RAIN_WINDOW_DAYS),
                "end": end_day,
            })).first()
    except SQLAlchemyError as exc:
        log.warning("flood rain check failed lga=%s: %r", lga, exc)
        return None
    if row is None:
        return None
    return RecentRain(total_mm=float(row[0] or 0.0), days_measured=int(row[1] or 0))
