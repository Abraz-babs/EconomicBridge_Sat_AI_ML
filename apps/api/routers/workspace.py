"""Insurer workspace — an insurer's own landing page, and its case log.

GET  /api/v1/workspace/portfolio  every state in the caller's portfolio, in summary
GET  /api/v1/workspace/map        every LGA in the portfolio, for the map Today opens on
GET  /api/v1/workspace/entries    the organisation's case log, newest first
POST /api/v1/workspace/entries    add a note, status, field review or report request

Insurer accounts and the platform operator only (require_insurance_viewer).
An insurer reads and writes its OWN organisation's log; the operator reads
every organisation's and may file into one (to answer a report request).
Nothing here exports data: a report is REQUESTED here and delivered by Bizra,
because every download is a paid deliverable (standing rule).
"""
from __future__ import annotations

from datetime import datetime, timezone
from typing import Annotated
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from sqlalchemy.ext.asyncio import AsyncSession

from db.engine import get_session
from dependencies import CurrentUser, require_insurance_viewer
from schemas.envelope import ResponseMeta, SuccessResponse
from schemas.workspace import (
    EntryCreated,
    EntryIn,
    EntryListData,
    EntryOut,
    MapLga,
    MapPoint,
    PortfolioData,
    PortfolioMapData,
    PortfolioState,
)
from services import workspace as ws
from services import workspace_map as wsmap

router = APIRouter(prefix="/workspace", tags=["workspace"])

MAX_ENTRIES = 500


def _meta(request: Request) -> ResponseMeta:
    return ResponseMeta(tenant_id=None, trace_id=getattr(request.state, "trace_id", uuid4()),
                        timestamp=datetime.now(timezone.utc), pagination=None)


def _deny(message: str, code: int = status.HTTP_403_FORBIDDEN) -> HTTPException:
    return HTTPException(status_code=code, detail={"code": "FORBIDDEN" if code == 403
                                                   else "INVALID_ENTRY", "message": message})


def _open_cases(entries: list[dict], tenant: str) -> int:
    """Cases whose latest status is not closed (cases without a status are open)."""
    latest: dict[tuple[str, str], str | None] = {}
    for e in reversed(entries):                    # oldest first, so newest wins
        if e["tenant_id"] != tenant or e["subject_type"] == "report_request":
            continue
        key = (e["subject_type"], e["subject_key"])
        if e["kind"] == "status":
            latest[key] = e["status"]
        else:
            latest.setdefault(key, None)
    return sum(1 for s in latest.values() if s != "closed")


def _open_requests(entries: list[dict]) -> int:
    latest: dict[str, str | None] = {}
    for e in reversed(entries):
        if e["subject_type"] == "report_request" and e["kind"] in ("request", "status"):
            latest[e["subject_key"]] = e["status"]
    return sum(1 for s in latest.values() if s in ("requested", "in_progress"))


@router.get("/portfolio", response_model=SuccessResponse[PortfolioData],
            summary="Every state in the caller's insurance portfolio, in summary")
async def portfolio(
    request: Request,
    session: Annotated[AsyncSession, Depends(get_session)],
    user: Annotated[CurrentUser, Depends(require_insurance_viewer)],
) -> SuccessResponse[PortfolioData]:
    org = await ws.org_by_id(session, user.org_id)
    tenants = ws.portfolio_for(user.permitted_tenants, super_admin=user.is_super_admin)
    entries = await ws.list_entries(
        session, org=None if user.is_super_admin else user.org_id, tenant=None, limit=MAX_ENTRIES)
    states = []
    for t in tenants:
        s = await ws.state_summary(session, t)
        s["open_cases"] = _open_cases(entries, t)
        states.append(PortfolioState(**s))
    data = PortfolioData(
        org_name=org.name if org and not user.is_super_admin else "Insurer workspace",
        org_slug=org.slug if org else None,
        operator_view=user.is_super_admin,
        as_of=ws.now(),
        states=states,
        open_requests=_open_requests(entries),
        forecast_warn_chance_pct=ws.WARN_CHANCE_25MM,
    )
    return SuccessResponse(data=data, meta=_meta(request))


@router.get("/map", response_model=SuccessResponse[PortfolioMapData],
            summary="Every LGA in the caller's portfolio: bands, storms, outlook and points")
async def portfolio_map(
    request: Request,
    session: Annotated[AsyncSession, Depends(get_session)],
    user: Annotated[CurrentUser, Depends(require_insurance_viewer)],
) -> SuccessResponse[PortfolioMapData]:
    lgas: list[MapLga] = []
    cited: list[MapPoint] = []
    radar: list[MapPoint] = []
    through: list[int] = []
    since: list[datetime] = []
    runs: list[datetime] = []
    for t in ws.portfolio_for(user.permitted_tenants, super_admin=user.is_super_admin):
        m = await wsmap.state_map(session, t)
        lgas += [MapLga(**r) for r in m["lgas"]]
        cited += [MapPoint(**r) for r in m["cited"]]
        radar += [MapPoint(**r) for r in m["radar"]]
        through += [m["through_season"]] if m["through_season"] else []
        since += [m["storms_since"]] if m["storms_since"] else []
        runs += [m["forecast_run_at"]] if m["forecast_run_at"] else []
    data = PortfolioMapData(
        through_season=max(through, default=None), storms_since=min(since, default=None),
        forecast_run_at=max(runs, default=None), lgas=lgas, cited=cited, radar=radar)
    return SuccessResponse(data=data, meta=_meta(request))


@router.get("/entries", response_model=SuccessResponse[EntryListData],
            summary="The organisation's case log, newest first")
async def entries(
    request: Request,
    session: Annotated[AsyncSession, Depends(get_session)],
    user: Annotated[CurrentUser, Depends(require_insurance_viewer)],
    tenant: Annotated[str | None, Query(max_length=50)] = None,
    limit: Annotated[int, Query(ge=1, le=MAX_ENTRIES)] = 200,
) -> SuccessResponse[EntryListData]:
    if tenant is not None and tenant not in ws.portfolio_for(
            user.permitted_tenants, super_admin=user.is_super_admin):
        raise _deny("That state is not in your portfolio.")
    rows = await ws.list_entries(
        session, org=None if user.is_super_admin else user.org_id, tenant=tenant, limit=limit)
    return SuccessResponse(data=EntryListData(entries=[EntryOut(**r) for r in rows]),
                           meta=_meta(request))


@router.post("/entries", response_model=SuccessResponse[EntryCreated],
             status_code=status.HTTP_201_CREATED,
             summary="Add a note, status, field review or report request")
async def add_entry(
    body: EntryIn,
    request: Request,
    session: Annotated[AsyncSession, Depends(get_session)],
    user: Annotated[CurrentUser, Depends(require_insurance_viewer)],
) -> SuccessResponse[EntryCreated]:
    if body.tenant_id not in ws.portfolio_for(
            user.permitted_tenants, super_admin=user.is_super_admin):
        raise _deny("That state is not in your portfolio.")
    org_id = user.org_id
    if body.org_slug is not None:
        if not user.is_super_admin:
            raise _deny("You can only write to your own organisation's log.")
        target = await ws.org_by_slug(session, body.org_slug)
        if target is None:
            raise _deny("Unknown organisation.", status.HTTP_404_NOT_FOUND)
        org_id = target.id
    problem = ws.entry_problem(
        subject_type=body.subject_type, kind=body.kind, status=body.status,
        outcome=body.outcome, body=body.body, operator=user.is_super_admin)
    if problem:
        raise _deny(problem, 422)
    created = await ws.add_entry(
        session, org=org_id, user=user.user_id, tenant=body.tenant_id,
        subject_type=body.subject_type, subject_key=body.subject_key,
        subject_label=body.subject_label, kind=body.kind, status=body.status,
        outcome=body.outcome, body=body.body)
    return SuccessResponse(data=EntryCreated(**created), meta=_meta(request))
