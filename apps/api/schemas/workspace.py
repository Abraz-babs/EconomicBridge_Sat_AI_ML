"""Pydantic models for the insurer workspace (routers/workspace.py)."""
from __future__ import annotations

from datetime import date, datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, Field

SubjectType = Literal["cited_event", "radar_signal", "storm", "lga", "report_request"]
EntryKind = Literal["note", "status", "review", "request"]


class StateRisk(BaseModel):
    """The latest pre-season risk round for one state, in summary."""

    through_season: int
    lgas: int
    bands_flood: dict[str, int]
    bands_drought: dict[str, int]
    cropland_ha: int
    rp10_cropland_ha: int
    people: int | None = None


class PortfolioState(BaseModel):
    """One state in the workspace portfolio: what each feed currently holds."""

    tenant_id: str
    name: str
    risk: StateRisk | None = None
    radar_flood: int = 0
    radar_drought: int = 0
    cited_events: int = 0
    last_scan_at: datetime | None = None
    storms: int = 0
    storms_high: int = 0
    storms_since: datetime | None = None
    storms_7d: int = 0
    forecast_run_at: datetime | None = None
    forecast_max_rain_mm: float | None = None
    forecast_warn_lgas: int = 0
    open_cases: int = 0


class PortfolioData(BaseModel):
    """The workspace header and every state in the caller's portfolio."""

    org_name: str
    org_slug: str | None = None
    operator_view: bool
    as_of: datetime
    states: list[PortfolioState]
    open_requests: int = 0
    forecast_warn_chance_pct: float


class EntryIn(BaseModel):
    """One note, status change, field review or report request."""

    tenant_id: str = Field(min_length=2, max_length=50)
    subject_type: SubjectType
    subject_key: str = Field(min_length=1, max_length=200)
    subject_label: str | None = Field(default=None, max_length=300)
    kind: EntryKind
    status: str | None = Field(default=None, max_length=20)
    outcome: str | None = Field(default=None, max_length=30)
    body: str | None = Field(default=None, max_length=4000)
    # Operator only: file into another organisation's log (e.g. mark NAIC's
    # report request delivered). Insurers always file into their own.
    org_slug: str | None = Field(default=None, max_length=50)


class EntryOut(BaseModel):
    """A case-log row as the workspace shows it."""

    id: UUID
    tenant_id: str
    subject_type: str
    subject_key: str
    subject_label: str | None = None
    kind: str
    status: str | None = None
    outcome: str | None = None
    body: str | None = None
    created_at: datetime
    org_slug: str | None = None
    org_name: str
    author: str
    by_operator: bool = False


class EntryListData(BaseModel):
    """The case log, newest first."""

    entries: list[EntryOut]


class EntryCreated(BaseModel):
    """What was filed."""

    id: UUID
    created_at: datetime


class MapLga(BaseModel):
    """One LGA on the portfolio map: its bands, exposure, storms and outlook."""

    tenant_id: str
    lga: str
    band_flood: str | None = None
    band_drought: str | None = None
    band_rains: str | None = None
    basis: str | None = None
    rp10_crop_ha: float | None = None
    rp10_crop_pct: float | None = None
    rp10_area_pct: float | None = None
    cropland_ha: float | None = None
    cropland_pct: float | None = None
    people: int | None = None
    centroid: list[float] | None = None
    water_label: str | None = None
    water_area_pct: float | None = None
    drought_seasons: int | None = None
    seasons: int | None = None
    failed_rains: int | None = None
    rains_seasons: int | None = None
    storms: int = 0
    storms_high: int = 0
    last_storm_at: datetime | None = None
    wettest_mm: float | None = None
    wettest_at: datetime | None = None
    forecast_total_mm: float | None = None
    forecast_max_mm: float | None = None
    forecast_chance_25mm: float | None = None
    forecast_chance_day: date | None = None


class MapPoint(BaseModel):
    """A cited disaster record or a radar flag on the portfolio map."""

    tenant_id: str
    lga: str | None = None
    kind: Literal["cited", "radar"]
    event_type: str
    severity: str
    date: str
    title: str | None = None
    lon: float | None = None
    lat: float | None = None
    source: str | None = None
    url: str | None = None
    deaths: int | None = None
    affected: int | None = None
    anomaly_db: float | None = None
    rain_30d_mm: float | None = None


class PortfolioMapData(BaseModel):
    """Every LGA in the caller's portfolio, and the points to plot on it."""

    through_season: int | None = None
    storms_since: datetime | None = None
    forecast_run_at: datetime | None = None
    lgas: list[MapLga]
    cited: list[MapPoint]
    radar: list[MapPoint]
