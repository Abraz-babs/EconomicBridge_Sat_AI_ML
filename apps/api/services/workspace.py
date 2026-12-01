"""Insurer workspace — the portfolio summary and the case log behind it.

The workspace is the landing page of an insurer account (first: NAIC). It reads
what the platform already measures, state by state, and adds one thing of its
own: the organisation's case log (public.workspace_entries, migration 0064),
where officers record notes, case status, radar reviews and report requests.

Nothing here computes a new figure. Every number in the portfolio comes from a
table another job fills: the pre-season risk round (lga_risk_profile), the
storm engine (storm_events), the daily satellite scan and the cited register
(shock_events), and the ECMWF forecast (ecmwf_forecast).
"""
from __future__ import annotations

import json
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from services.data_source import NOT_SYNTHETIC
from services.risk_profile import summarise
from services.tenants import tenant_schema_name

# The workspace portfolio: Nigeria's pilot areas. An insurer licensed in
# Nigeria does not underwrite Ghana or Senegal, so they stay out of its
# workspace even though partner accounts may open them elsewhere.
NIGERIAN_PILOTS: tuple[str, ...] = (
    "kebbi", "zamfara", "kaduna", "niger", "plateau", "nasarawa", "benue", "fct",
)
STATE_NAMES: dict[str, str] = {
    "kebbi": "Kebbi", "zamfara": "Zamfara", "kaduna": "Kaduna", "niger": "Niger",
    "plateau": "Plateau", "nasarawa": "Nasarawa", "benue": "Benue", "fct": "FCT (Abuja)",
}

SCAN_SOURCE = "shockguard_scan_v1"
REGISTER_SOURCE = "historical_v1"
RISK_METHOD = "risk_profile_v1"
# A forecast day counts as a warning when the ensemble gives at least this
# chance of 25 mm or more over an LGA (ECMWF's own probabilities, not ours).
WARN_CHANCE_25MM = 50.0

CASE_SUBJECTS = frozenset({"cited_event", "radar_signal", "storm", "lga"})
CASE_STATUSES = frozenset({"open", "investigating", "closed"})
REQUEST_STATUSES = frozenset({"requested", "in_progress", "delivered", "declined"})
OPERATOR_REQUEST_STATUSES = frozenset({"in_progress", "delivered", "declined"})
REVIEW_SUBJECTS = frozenset({"radar_signal", "storm", "lga"})
OUTCOMES = frozenset({"water_seen", "no_water", "cannot_tell"})


def portfolio_for(permitted: list[str], *, super_admin: bool) -> list[str]:
    """The Nigerian pilot areas this caller may open, in a stable order."""
    if super_admin:
        return list(NIGERIAN_PILOTS)
    allowed = set(permitted)
    return [t for t in NIGERIAN_PILOTS if t in allowed]


async def _pin(session: AsyncSession, tenant: str) -> None:
    schema = tenant_schema_name(tenant)            # validates the id
    await session.execute(text(f'SET LOCAL search_path TO "{schema}", public'))


async def _exists(session: AsyncSession, table: str) -> bool:
    return bool((await session.execute(
        text("SELECT to_regclass(:t) IS NOT NULL"), {"t": table})).scalar())


async def _risk(session: AsyncSession) -> dict[str, Any] | None:
    if not await _exists(session, "lga_risk_profile"):
        return None
    through = (await session.execute(text(
        "SELECT max(through_season) FROM lga_risk_profile WHERE method = :m"),
        {"m": RISK_METHOD})).scalar()
    if through is None:
        return None
    rows = [dict(r) for r in (await session.execute(text(
        "SELECT lga, band_flood, band_drought, band_rains, figures FROM lga_risk_profile "
        "WHERE through_season = :t AND method = :m"), {"t": through, "m": RISK_METHOD}
    )).mappings().all()]
    for r in rows:
        if isinstance(r["figures"], str):
            r["figures"] = json.loads(r["figures"])
    s = summarise(rows)
    return {
        "through_season": through,
        "lgas": s["lgas"],
        "bands_flood": s["bands"]["flood"],
        "bands_drought": s["bands"]["drought"],
        "cropland_ha": s["cropland_ha"],
        "rp10_cropland_ha": s["rp10_cropland_ha"],
        "people": s.get("people"),
    }


async def _signals(session: AsyncSession) -> dict[str, Any]:
    row = (await session.execute(text(
        "SELECT count(*) FILTER (WHERE source = :scan AND event_type = 'flood'), "
        "       count(*) FILTER (WHERE source = :scan AND event_type = 'drought'), "
        "       count(*) FILTER (WHERE source = :reg), "
        "       max(created_at) FILTER (WHERE source = :scan) "
        f"  FROM shock_events WHERE {NOT_SYNTHETIC}"),
        {"scan": SCAN_SOURCE, "reg": REGISTER_SOURCE})).first()
    return {"radar_flood": int(row[0] or 0), "radar_drought": int(row[1] or 0),
            "cited_events": int(row[2] or 0), "last_scan_at": row[3]}


async def _storms(session: AsyncSession) -> dict[str, Any]:
    if not await _exists(session, "storm_events"):
        return {"storms": 0, "storms_high": 0, "storms_since": None, "storms_7d": 0}
    row = (await session.execute(text(
        "SELECT count(*), count(*) FILTER (WHERE severity IN ('high', 'critical')), "
        "       min(started_at), count(*) FILTER (WHERE started_at >= NOW() - interval '7 days') "
        "  FROM storm_events"))).first()
    return {"storms": int(row[0] or 0), "storms_high": int(row[1] or 0),
            "storms_since": row[2], "storms_7d": int(row[3] or 0)}


async def _forecast(session: AsyncSession) -> dict[str, Any]:
    empty: dict[str, Any] = {"forecast_run_at": None, "forecast_max_rain_mm": None,
                             "forecast_warn_lgas": 0}
    if not await _exists(session, "ecmwf_forecast"):
        return empty
    rows = (await session.execute(text(
        "SELECT run_at, rain_ifs_mm, chance_25mm FROM ecmwf_forecast "
        "WHERE run_at = (SELECT max(run_at) FROM ecmwf_forecast)"))).all()
    if not rows:
        return empty
    peak = 0.0
    warn = 0
    for _run, rain, chance in rows:
        rain = json.loads(rain) if isinstance(rain, str) else (rain or [])
        chance = json.loads(chance) if isinstance(chance, str) else (chance or [])
        peak = max([peak, *[float(v) for v in rain if v is not None]])
        if any(v is not None and float(v) >= WARN_CHANCE_25MM for v in chance):
            warn += 1
    return {"forecast_run_at": rows[0][0], "forecast_max_rain_mm": round(peak, 1),
            "forecast_warn_lgas": warn}


async def state_summary(session: AsyncSession, tenant: str) -> dict[str, Any]:
    """Everything the workspace shows for one state, from existing tables."""
    await _pin(session, tenant)
    out: dict[str, Any] = {"tenant_id": tenant, "name": STATE_NAMES.get(tenant, tenant)}
    out["risk"] = await _risk(session)
    out.update(await _signals(session))
    out.update(await _storms(session))
    out.update(await _forecast(session))
    return out


# ─── The case log ─────────────────────────────────────────────────────────


@dataclass(frozen=True, slots=True)
class OrgRef:
    """An organisation by its database id, registry slug and display name."""

    id: UUID
    slug: str | None
    name: str


async def org_by_id(session: AsyncSession, org_id: UUID) -> OrgRef | None:
    row = (await session.execute(text(
        "SELECT id, org_id, name FROM public.organisations WHERE id = :o"), {"o": org_id})).first()
    return OrgRef(row[0], row[1], row[2]) if row else None


async def org_by_slug(session: AsyncSession, slug: str) -> OrgRef | None:
    row = (await session.execute(text(
        "SELECT id, org_id, name FROM public.organisations WHERE org_id = :s"), {"s": slug})).first()
    return OrgRef(row[0], row[1], row[2]) if row else None


def entry_problem(*, subject_type: str, kind: str, status: str | None,
                  outcome: str | None, body: str | None, operator: bool) -> str | None:
    """Why an entry cannot be filed, in words an officer can act on, or None."""
    text_given = bool(body and body.strip())
    if kind == "note":
        return None if text_given else "Write the note before saving it."
    if kind == "request":
        if subject_type != "report_request":
            return "Report requests are filed as report requests."
        return None if text_given else "Say what the report should cover."
    if kind == "review":
        if subject_type not in REVIEW_SUBJECTS:
            return "Field reviews apply to radar signals, storms and areas."
        return None if outcome in OUTCOMES else "Choose what the field visit found."
    if kind == "status":
        if subject_type == "report_request":
            if not operator:
                return "Bizra updates the status of a report request."
            return None if status in OPERATOR_REQUEST_STATUSES else "Unknown request status."
        return None if status in CASE_STATUSES else "Choose open, investigating or closed."
    return "Unknown entry type."


async def add_entry(session: AsyncSession, *, org: UUID, user: UUID, tenant: str,
                    subject_type: str, subject_key: str, subject_label: str | None,
                    kind: str, status: str | None, outcome: str | None,
                    body: str | None) -> dict[str, Any]:
    """Append one row to the case log. Never updates or deletes."""
    if kind == "request":
        status = "requested"
    row = (await session.execute(text(
        "INSERT INTO public.workspace_entries (org_id, tenant_id, subject_type, subject_key, "
        "  subject_label, kind, status, outcome, body, created_by) "
        "VALUES (:org, :tenant, :st, :sk, :sl, :kind, :status, :outcome, :body, :user) "
        "RETURNING id, created_at"), {
            "org": org, "tenant": tenant, "st": subject_type, "sk": subject_key,
            "sl": subject_label, "kind": kind,
            "status": status if kind in ("status", "request") else None,
            "outcome": outcome if kind == "review" else None,
            "body": (body or "").strip() or None, "user": user,
        })).first()
    return {"id": row[0], "created_at": row[1]}


async def list_entries(session: AsyncSession, *, org: UUID | None,
                       tenant: str | None, limit: int) -> list[dict[str, Any]]:
    """Newest first. org=None (operator only) returns every organisation's log."""
    where = ["TRUE"]
    params: dict[str, Any] = {"limit": limit}
    if org is not None:
        where.append("e.org_id = :org")
        params["org"] = org
    if tenant is not None:
        where.append("e.tenant_id = :tenant")
        params["tenant"] = tenant
    rows = (await session.execute(text(
        "SELECT e.id, e.tenant_id, e.subject_type, e.subject_key, e.subject_label, e.kind, "
        "       e.status, e.outcome, e.body, e.created_at, o.org_id AS org_slug, "
        "       o.name AS org_name, COALESCE(u.full_name, 'Officer') AS author, "
        "       (u.role = 'super_admin') AS by_operator "
        "  FROM public.workspace_entries e "
        "  JOIN public.organisations o ON o.id = e.org_id "
        "  LEFT JOIN public.users u ON u.id = e.created_by "
        f" WHERE {' AND '.join(where)} "
        " ORDER BY e.created_at DESC LIMIT :limit"), params)).mappings().all()
    return [dict(r) for r in rows]


def now() -> datetime:
    return datetime.now(timezone.utc)
