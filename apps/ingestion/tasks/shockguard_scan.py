"""Scheduled ShockGuard flood + drought detector.

Turns the live Sentinel observations into shock_events on a schedule, so the
ShockGuard feed refreshes itself as new satellite passes arrive (previously
events were created only on-demand and went stale).

  * Flood   = Sentinel-1 SAR backscatter well below this LGA's normal for the
    calendar month (open water reflects radar away from the sensor), AND at
    least 25 mm of measured rain in the 30 days before. Judged per LGA only.
    See processors/sar_climatology.py: the rolling-window version read the
    end-of-rains dry-down as flooding (98 false flags, Nov 2026).
  * Drought = Sentinel-2 NDVI well below this LGA's normal for the month.

ROI-level, model-derived risk indicators (requires_human_review=True), honestly
tagged source='shockguard_scan_v1'. Runs for every pilot tenant, daily; each run
replaces the prior scan's events so the feed stays current.
"""
from __future__ import annotations

import json
import logging
import math
from dataclasses import dataclass, field
from datetime import datetime, timezone
from statistics import mean, pstdev
from uuid import uuid4

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from db import PILOT_TENANT_IDS, get_session_factory, set_tenant_schema
from processors.ndvi_climatology import (
    Climatology,
    build_climatology,
    load_climatology_rows,
    seasonal_drought,
)
from processors.sar_climatology import (
    RecentRain,
    load_recent_rain,
    seasonal_flood,
)
from sources.copernicus import CopernicusClient, CopernicusError
from sources.sentinel_statistical import SentinelStatisticalClient
from tasks.encroachment_detector import (
    _fetch_lga_series,
    representative_lga,
    select_lgas,
)

log = logging.getLogger(__name__)

SOURCE = "shockguard_scan_v1"
DETECTOR = "shockguard_satellite_anomaly"
# v2 (2026-12-01): flood judged against its own month + recent rain.
DETECTOR_VERSION = "v2"

RECENT_N = 3
MIN_POINTS = 6
SAR_SCALE = 2.5       # SAR backscatter z-magnitude -> 0..1 saturation
NDVI_SCALE = 2.0
THRESHOLD = 0.55      # confidence at/above this raises an event (serious feed)

# ─── Two gates, both required ─────────────────────────────────────────────
# A z-score alone was the whole test, and with only three baseline points it
# is a fragile one. The old degeneracy guard was `pstdev(base) or 1e-6`, which
# caught an EXACT zero and nothing else — so three near-identical readings
# gave a std of ~0.002 and an ordinary wobble divided out to a colossal z.
# Walking this detector over the REAL banked history in
# public.lga_signal_history produced z of -151 and -210, every one of them
# reported "critical, confidence 1.0". That is not a detection, it is a
# division by almost nothing.
#
# So a drop must now be significant BOTH relative to the baseline (the z-score
# and THRESHOLD below) AND in physical units. This mirrors the two-gate design
# already validated on real data in processors/rainstorm_signal.py, for the
# same reason: one gate alone is gameable by noise.

# Absolute drop a signal must show before its size is even considered. These
# are physics, not tuning knobs — do not lower them to make the feed livelier.
#   flood   : open water is 5-15 dB below dry land on Sentinel-1 VV; saturated
#             soil and partial inundation land around 2-4 dB. Below ~1.5 dB we
#             are looking at speckle and incidence-angle differences.
#   drought : a real vegetation decline moves NDVI by >= 0.10; 0.08 is the
#             conservative edge of that, and well outside the ~0.02
#             measurement uncertainty.
# NOTE: the "drought" entries in the three constants below are now DEAD for the
# drought path — drought is judged by processors/ndvi_climatology.py against a
# per-LGA seasonal normal, not by compute_shock's rolling window. They are kept
# so compute_shock stays a complete, self-consistent function for flood, and so
# the old thresholds remain readable next to the reason they were insufficient.
# Do NOT re-route drought through compute_shock: it measures the season, not the
# drought (435 of 436 LGAs swing more than 0.08 across a normal year).
MIN_ABSOLUTE_DROP = {"flood": 1.5, "drought": 0.08}

# Degeneracy floor only — this exists so nothing divides by ~0, NOT as a
# sensitivity control. A genuinely quiet LGA can have a 0.08 dB baseline over
# three passes and still be flooding a week later.
MIN_BASELINE_STD = {"flood": 0.05, "drought": 0.005}


@dataclass
class ShockSignal:
    event_type: str       # 'flood' | 'drought'
    z: float              # signed; negative = the drop we flag
    confidence: float
    severity: str
    band: str
    # What the reading was judged against, stored with the event so an analyst
    # can see why it was raised (normal for the month, rain that fell, ...).
    extra: dict[str, float] = field(default_factory=dict)


def _severity(c: float) -> str:
    if c >= 0.82:
        return "critical"
    if c >= 0.68:
        return "high"
    return "medium"


def _band(c: float) -> str:
    if c >= 0.75:
        return "HIGH"
    if c >= 0.55:
        return "MEDIUM"
    return "LOW"


def drought_from_climatology(
    ndvi: list[float], climatology: Climatology | None, *,
    tenant: str, lga: str, month: int,
) -> ShockSignal | None:
    """Drought for one LGA, judged against its own normal for this month.

    Replaces `compute_shock(ndvi, "drought", ...)`. That compared the last three
    NDVI readings with the three before them, which in West Africa measures the
    season rather than the drought: 435 of 436 LGAs swing by more than the 0.08
    detection threshold across an ordinary year, and in November 55.9% of LGAs
    fall by 0.08 or more for entirely normal reasons. See
    processors/ndvi_climatology.py for the full measurement.

    Returns None when there is no climatology to judge against. That is
    deliberate — no baseline means no claim, and falling back to the rolling
    window would reintroduce the seasonal blindness.
    """
    if climatology is None or not ndvi:
        return None
    latest = ndvi[-1]
    sig = seasonal_drought(
        latest, climatology, tenant=tenant, lga=lga, month=month,
    )
    if sig is None:
        return None
    return ShockSignal("drought", sig.z, sig.confidence, sig.severity, sig.band)


def flood_from_climatology(
    sar: list[float], climatology: Climatology | None, rain: RecentRain | None, *,
    tenant: str, lga: str, month: int,
) -> ShockSignal | None:
    """Flood for one LGA: low for this month AND water arrived.

    Replaces `compute_shock(sar, "flood", ...)` in the scan. That compared the
    latest passes with the weeks before them, and in November and December it
    flagged a third or more of all LGAs because the land was drying out, not
    flooding. See processors/sar_climatology.py for the measurement.

    Args:
        sar: VV backscatter series (dB), oldest to newest.
        climatology: SAR normals, or None if the history could not be read.
        rain: rain measured over the LGA in the last 30 days, or None.
        tenant: tenant id.
        lga: LGA name.
        month: calendar month of the scan.

    Returns:
        A flood signal, or None. None covers "no baseline" and "no rain
        record" as well as "normal": no claim is made without both.
    """
    if climatology is None or len(sar) < RECENT_N:
        return None
    recent = mean(sar[-RECENT_N:])
    sig = seasonal_flood(recent, climatology, rain, tenant=tenant, lga=lga, month=month)
    if sig is None:
        return None
    return ShockSignal("flood", sig.z, sig.confidence, sig.severity, sig.band, extra={
        "recent_db": round(recent, 3),
        "normal_db": sig.normal_db,
        "anomaly_db": sig.anomaly_db,
        "normal_years": sig.normal_years,
        "rain_30d_mm": sig.rain_30d_mm,
    })


def compute_shock(vals: list[float], event_type: str, scale: float) -> ShockSignal | None:
    """Flag a flood/drought from a DROP in the series. Returns None if quiet.

    Args:
        vals: the satellite series oldest-to-newest (SAR dB for flood, NDVI for
            drought).
        event_type: 'flood' or 'drought'.
        scale: z-magnitude saturation scale for the confidence curve.
    """
    if len(vals) < MIN_POINTS:
        return None
    base, recent = vals[:-RECENT_N], vals[-RECENT_N:]

    # Gate 1 — physical size. A drop must be big enough to mean something in
    # the instrument's own units before we ask how unusual it is.
    absolute_drop = mean(base) - mean(recent)
    if absolute_drop < MIN_ABSOLUTE_DROP.get(event_type, 0.0):
        return None

    # Gate 2 — unusual for this place. Refuse to divide by a baseline with no
    # dispersion: we cannot call a reading unusual for somewhere that shows no
    # variation to be unusual against.
    std = pstdev(base)
    if std < MIN_BASELINE_STD.get(event_type, 0.0):
        return None

    z = (mean(recent) - mean(base)) / std        # negative = drop
    drop = max(0.0, -z)
    c = math.tanh(drop / scale)
    if c < THRESHOLD:
        return None
    return ShockSignal(event_type, round(z, 3), round(c, 4), _severity(c), _band(c))


# ─── Database access ───────────────────────────────────────────────────────


async def _climatology_for(
    session: AsyncSession, tenant: str, *, signal: str = "ndvi",
) -> Climatology | None:
    """Load this tenant's monthly normals. Returns None if there is no history.

    `signal` is 'ndvi' for drought or 'sar_vv_db' for flood. Radar dB values
    are negative by nature, so the NDVI validity floor is not applied to them.

    A missing or thin climatology must NOT fall back to the rolling-window
    comparison — that is the seasonal-blindness bug. No baseline, no drought
    claim; the LGA is simply not judged this run.

    `load_climatology_rows` names public.lga_signal_history explicitly, which
    matters: callers here run under a tenant search_path.
    """
    try:
        rows = await load_climatology_rows(session, tenant_id=tenant, signal=signal)
    except Exception as exc:  # noqa: BLE001 — never let this break the scan
        log.warning("shockguard: %s climatology load failed tenant=%s: %r",
                    signal, tenant, exc)
        return None
    if not rows:
        log.info("shockguard: no %s history for tenant=%s — not evaluated",
                 signal, tenant)
        return None
    if signal == "sar_vv_db":
        clim = build_climatology(rows, min_valid=None)
    else:
        clim = build_climatology(rows)
    log.info(
        "shockguard: %s climatology tenant=%s cells=%d", signal, tenant, len(clim),
    )
    return clim


async def _load_series(session: AsyncSession):
    rows = (await session.execute(text(
        "SELECT ndvi_mean, sar_backscatter_db FROM satellite_observations "
        "WHERE source = 'sentinel_stat_v1' ORDER BY observed_at"
    ))).all()
    ndvi = [r.ndvi_mean for r in rows if r.ndvi_mean is not None]
    sar = [r.sar_backscatter_db for r in rows if r.sar_backscatter_db is not None]
    return ndvi, sar


async def _insert_event(
    session: AsyncSession, *, tenant: str, sig: ShockSignal,
    lga_name: str | None = None, lon: float | None = None,
    lat: float | None = None, scope_label: str = "ROI-level",
) -> None:
    # Per-LGA callers pass the LGA + centroid; the ROI fallback derives one.
    if lga_name is None or lon is None or lat is None:
        lga_name, lon, lat = representative_lga(tenant)
    verb = "flooding" if sig.event_type == "flood" else "vegetation drought"
    where = f" near {lga_name}" if lga_name else ""
    if sig.event_type == "flood" and "anomaly_db" in sig.extra:
        detail = (f"radar {abs(sig.extra['anomaly_db']):.1f} dB below its normal "
                  f"for the month, {sig.extra['rain_30d_mm']:.0f} mm rain in 30 days")
    else:
        detail = (f"{'SAR' if sig.event_type == 'flood' else 'NDVI'} "
                  f"drop {sig.z:.1f}σ")
    zone = f"{verb.capitalize()} signature ({scope_label}){where}: {detail}"
    metrics = {"z": sig.z, "confidence": sig.confidence,
               "signal": "Sentinel-1 SAR" if sig.event_type == "flood" else "Sentinel-2 NDVI",
               **sig.extra}
    await session.execute(text("""
        INSERT INTO shock_events (
            tenant_id, event_type, detector_name, detector_version,
            severity, confidence, confidence_band, requires_human_review,
            projected_onset_hours, affected_area_km2, population_at_risk,
            location, lga, zone_name, metrics, source
        ) VALUES (
            :tenant_id, :etype, :detector, :dver,
            :severity, :confidence, :band, TRUE,
            NULL, NULL, NULL,
            ST_SetSRID(ST_MakePoint(:lon, :lat), 4326),
            :lga, :zone, CAST(:metrics AS JSONB), :source
        )
    """), {
        "tenant_id": tenant, "etype": sig.event_type, "detector": DETECTOR,
        "dver": DETECTOR_VERSION, "severity": sig.severity,
        "confidence": sig.confidence, "band": sig.band, "lon": lon, "lat": lat,
        "lga": lga_name, "zone": zone, "metrics": json.dumps(metrics),
        "source": SOURCE,
    })


NO_DATA_REASON = "no satellite data readable (CDSE quota or rate limit)"


async def _record_run(
    session: AsyncSession, *, tenant: str, written: int,
    started_at: datetime, trigger: str, error: str | None = None,
) -> None:
    """Stamp public.ingestion_runs so the dashboard can show 'last scan'.

    `error` marks the run FAILED, and that matters more than it looks: the
    panel's last-scan query filters on status='succeeded', so a run that could
    not read any satellite data must not advance the timestamp. Stamping such a
    run 'succeeded' made the dashboard report "monitored, no signal" when the
    truth was "could not look" — see run_shockguard_scan.
    """
    await session.execute(text("""
        INSERT INTO public.ingestion_runs (
            id, source, tenant_id, trigger, started_at, finished_at,
            status, records_ingested, error_message, dry_run
        ) VALUES (
            :id, :source, :tenant, :trigger, :started_at, NOW(),
            :status, :written, :error, FALSE
        )
    """), {
        "id": uuid4(), "source": SOURCE, "tenant": tenant, "trigger": trigger,
        "started_at": started_at, "written": written,
        "status": "failed" if error else "succeeded",
        "error": error[:500] if error else None,
    })


async def detect_for_tenant(session: AsyncSession, tenant: str) -> int:
    """Re-scan one tenant; replace its prior scan events with current ones.

    Returns the number of shock events written (0 = scanned, all clear).
    """
    await set_tenant_schema(session, tenant)
    ndvi, sar = await _load_series(session)
    # Idempotent: clear the previous scan's events before writing fresh ones.
    await session.execute(
        text("DELETE FROM shock_events WHERE source = :s"), {"s": SOURCE})
    # Flood is NOT judged on this path. Its normals are per LGA (a ~3 km box)
    # and this series is the whole-state ROI: the two sit at different dB
    # levels, so comparing them would invent or hide floods. The rolling
    # comparison is not an option either (it read the dry-down as flooding).
    del sar
    # Drought: the climatology is keyed per LGA, so use the tenant's
    # representative LGA — the same one this fallback already attributes to.
    climatology = await _climatology_for(session, tenant)
    rep_lga, _lon, _lat = representative_lga(tenant)   # (name | None, lon, lat)
    drought = drought_from_climatology(
        ndvi, climatology, tenant=tenant, lga=rep_lga or "",
        month=datetime.now(timezone.utc).month,
    )
    written = [s for s in (drought,) if s is not None]
    for sig in written:
        await _insert_event(session, tenant=tenant, sig=sig)
    return len(written)


async def detect_per_lga_for_tenant(
    session: AsyncSession, client: SentinelStatisticalClient, tenant: str,
    *, full: bool = False, day: int | None = None,
) -> tuple[int, int]:
    """Per-LGA flood/drought scan: each LGA from its OWN Sentinel-1 SAR +
    Sentinel-2 NDVI series, rolling on the ~6-day revisit cadence. Only the
    scanned LGAs' events are refreshed (a 429/error keeps that LGA's prior
    events), so the statewide picture stays populated between revisits.

    Returns (events_written, lgas_evaluated). The second number is the honest
    one. When CDSE is rate-limited or its monthly quota is spent the client
    returns an EMPTY series rather than raising, so every LGA yields no signal
    and `events` is 0 — identical to a genuine all-clear. Without the evaluated
    count the caller cannot tell "checked, nothing there" from "could not check
    at all", and the dashboard reports the second as the first.
    """
    await set_tenant_schema(session, tenant)
    batch = select_lgas(tenant, full=full, day=day)
    if not batch:
        return await detect_for_tenant(session, tenant), 0  # ROI fallback

    # Built once per tenant, not per LGA: it reads the whole banked history and
    # the per-LGA loop below would otherwise repeat that read for every LGA.
    climatology = await _climatology_for(session, tenant)
    sar_climatology = await _climatology_for(session, tenant, signal="sar_vv_db")
    today = datetime.now(timezone.utc).date()
    scan_month = today.month

    events = 0
    evaluated = 0
    for g in batch:
        # Fetch FIRST — only refresh this LGA on a successful read, so a rate
        # limit / error skips it without wiping its prior shock events.
        try:
            ndvi, sar, _latest = await _fetch_lga_series(client, g["lon"], g["lat"])
        except CopernicusError as exc:
            log.warning("shockguard per-LGA CDSE error tenant=%s lga=%s: %s",
                        tenant, g.get("lga"), exc)
            continue
        # An empty series means the read produced nothing usable — the quota
        # breaker is open, or there was no usable pass in the window. That is
        # NOT a quiet LGA, and must not be counted as one.
        if not sar and not ndvi:
            continue
        evaluated += 1
        rain = await load_recent_rain(session, lga=g["lga"], end_day=today)
        flood = flood_from_climatology(
            sar, sar_climatology, rain, tenant=tenant, lga=g["lga"], month=scan_month,
        )
        drought = drought_from_climatology(
            ndvi, climatology, tenant=tenant, lga=g["lga"], month=scan_month,
        )
        await session.execute(text(
            "DELETE FROM shock_events WHERE source = :s AND lga = :lga"
        ), {"s": SOURCE, "lga": g["lga"]})
        for sig in (s for s in (flood, drought) if s is not None):
            await _insert_event(
                session, tenant=tenant, sig=sig,
                lga_name=g["lga"], lon=g["lon"], lat=g["lat"],
                scope_label="LGA-level",
            )
            events += 1
    return events, evaluated


async def run_shockguard_scan(
    tenants: list[str] | None = None, *, trigger: str = "scheduled",
    full: bool = False,
) -> dict[str, str]:
    """Re-scan every pilot tenant. Failures isolated; one session per tenant.

    Per-LGA flood/drought when CDSE creds are configured (statewide coverage,
    revisit-matched rolling); ROI-level fallback otherwise. `full=True` scans
    every LGA at once (initial seed / on-demand). Every successful tenant scan
    stamps public.ingestion_runs so the panel can show a 'last scan' time.
    """
    target = list(tenants) if tenants is not None else sorted(PILOT_TENANT_IDS)
    factory = get_session_factory()
    client = SentinelStatisticalClient(CopernicusClient())
    per_lga = client.configured
    scan_started = datetime.now(timezone.utc)
    out: dict[str, str] = {}
    for t in target:
        async with factory() as session:
            started = datetime.now(timezone.utc)
            try:
                if per_lga:
                    count, evaluated = await detect_per_lga_for_tenant(
                        session, client, t, full=full)
                else:
                    count, evaluated = await detect_for_tenant(session, t), 1

                # "No signal" and "no data" are different answers. Reporting
                # the second as the first is how a dead feed passes for a
                # healthy one — precisely what hid the CDSE outage. A run that
                # read nothing is recorded FAILED so it cannot advance the
                # panel's last-scan time.
                no_data = per_lga and evaluated == 0
                await _record_run(
                    session, tenant=t, written=count,
                    started_at=started, trigger=trigger,
                    error=NO_DATA_REASON if no_data else None,
                )
                await session.commit()
                if no_data:
                    out[t] = "NOT CHECKED (no satellite data available)"
                elif count == 0:
                    out[t] = f"clear ({evaluated} LGAs checked, no signal)"
                else:
                    out[t] = f"{count} shock event(s) from {evaluated} LGAs"
            except Exception as exc:  # noqa: BLE001 — isolate per tenant
                out[t] = f"failed: {exc!s}"
                log.exception("shockguard scan failed tenant=%s", t)
    from sources.sentinel_statistical import calls_since
    cost = calls_since(scan_started)
    log.info("shockguard scan (mode=%s): %s",
             "per-LGA" if per_lga else "ROI", out)
    # THE number this instrumentation exists for. ShockGuard runs 30 min after
    # encroachment over the SAME rolling LGA slice, so _SERIES_CACHE should make
    # it nearly free. A cost near zero means the cache is working; a cost close
    # to encroachment's means it is not, and that alone would account for the
    # unexplained doubling of the daily CDSE spend.
    log.info("shockguard scan CDSE cost: %d billable Statistical calls "
             "(cache working => near 0; near encroachment's => cache MISSING)",
             cost)
    return out
