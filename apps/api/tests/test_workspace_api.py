"""Insurer workspace: who may see it, what may be written, and that nothing leaves."""
from __future__ import annotations

import asyncio
import importlib.util
import inspect
from datetime import datetime, timezone
from pathlib import Path
from uuid import uuid4

import pytest
from fastapi import HTTPException

from dependencies import CurrentUser
from routers import workspace as router_mod
from schemas.workspace import EntryIn
from services import workspace as ws

ALL_PILOTS = ["kebbi", "benue", "plateau", "kaduna", "niger", "zamfara", "nasarawa", "fct",
              "ghana", "senegal"]


def _user(role: str = "tenant_admin", tenants: list[str] | None = None) -> CurrentUser:
    return CurrentUser(user_id=uuid4(), role=role, org_id=uuid4(),
                       permitted_tenants=ALL_PILOTS if tenants is None else tenants)


# ─── access ──────────────────────────────────────────────────────────────


def test_every_workspace_route_is_for_insurers_and_the_operator() -> None:
    for fn in (router_mod.portfolio, router_mod.portfolio_map, router_mod.entries, router_mod.add_entry):
        assert "require_insurance_viewer" in inspect.getsource(fn)


def test_the_workspace_exports_nothing() -> None:
    """Downloads are paid deliverables (standing rule): the workspace requests
    a report, it never serves one."""
    assert "StreamingResponse" not in inspect.getsource(router_mod)
    paths = {r.path for r in router_mod.router.routes}
    assert paths == {"/workspace/portfolio", "/workspace/map", "/workspace/entries"}
    assert not any("export" in p or p.endswith((".csv", ".pdf")) for p in paths)


def test_the_portfolio_is_nigeria_only_even_for_a_partner_who_sees_everything() -> None:
    assert ws.portfolio_for(ALL_PILOTS, super_admin=False) == list(ws.NIGERIAN_PILOTS)
    assert "ghana" not in ws.portfolio_for(ALL_PILOTS, super_admin=False)
    assert ws.portfolio_for(["kebbi"], super_admin=False) == ["kebbi"]
    assert ws.portfolio_for([], super_admin=True) == list(ws.NIGERIAN_PILOTS)
    assert len(ws.NIGERIAN_PILOTS) == 8


# ─── what may be written ─────────────────────────────────────────────────


@pytest.mark.parametrize("kwargs,ok", [
    (dict(subject_type="lga", kind="note", body="Visited Argungu market."), True),
    (dict(subject_type="lga", kind="note", body="   "), False),
    (dict(subject_type="report_request", kind="request", body="Kebbi 2026 season, flood LGAs."), True),
    (dict(subject_type="lga", kind="request", body="x"), False),
    (dict(subject_type="radar_signal", kind="review", outcome="water_seen"), True),
    (dict(subject_type="radar_signal", kind="review", outcome=None), False),
    (dict(subject_type="cited_event", kind="review", outcome="no_water"), False),
    (dict(subject_type="cited_event", kind="status", status="investigating"), True),
    (dict(subject_type="cited_event", kind="status", status="delivered"), False),
])
def test_entry_rules(kwargs, ok) -> None:
    args = dict(subject_type="lga", kind="note", status=None, outcome=None, body=None, operator=False)
    args.update(kwargs)
    assert (ws.entry_problem(**args) is None) is ok


def test_only_the_operator_moves_a_report_request_along() -> None:
    args = dict(subject_type="report_request", kind="status", outcome=None, body=None)
    assert ws.entry_problem(status="delivered", operator=False, **args) is not None
    assert ws.entry_problem(status="delivered", operator=True, **args) is None
    assert ws.entry_problem(status="requested", operator=True, **args) is not None


def _call_add(monkeypatch, user: CurrentUser, body: EntryIn):
    filed: dict = {}

    async def fake_add(_session, **kw):
        filed.update(kw)
        return {"id": uuid4(), "created_at": datetime.now(timezone.utc)}

    async def fake_slug(_session, slug):
        return ws.OrgRef(uuid4(), slug, slug.upper()) if slug == "naic" else None

    monkeypatch.setattr(ws, "add_entry", fake_add)
    monkeypatch.setattr(ws, "org_by_slug", fake_slug)

    class _Req:
        class state:  # noqa: N801 — mimics starlette's request.state
            trace_id = uuid4()

    out = asyncio.run(router_mod.add_entry(body, _Req(), None, user))
    return out, filed


def _entry(**kw) -> EntryIn:
    base = dict(tenant_id="kebbi", subject_type="lga", subject_key="Argungu", kind="note",
                body="Officer note.")
    base.update(kw)
    return EntryIn(**base)


def test_an_insurer_writes_to_its_own_log(monkeypatch) -> None:
    user = _user()
    _out, filed = _call_add(monkeypatch, user, _entry())
    assert filed["org"] == user.org_id and filed["user"] == user.user_id


def test_an_insurer_cannot_write_to_another_organisations_log(monkeypatch) -> None:
    with pytest.raises(HTTPException) as exc:
        _call_add(monkeypatch, _user(), _entry(org_slug="naic"))
    assert exc.value.status_code == 403


def test_the_operator_can_answer_into_an_organisations_log(monkeypatch) -> None:
    op = _user(role="super_admin", tenants=[])
    _out, filed = _call_add(monkeypatch, op, _entry(
        subject_type="report_request", subject_key="r1", kind="status", status="delivered",
        body=None, org_slug="naic"))
    assert filed["org"] != op.org_id


def test_a_state_outside_the_portfolio_is_refused(monkeypatch) -> None:
    with pytest.raises(HTTPException) as exc:
        _call_add(monkeypatch, _user(), _entry(tenant_id="ghana"))
    assert exc.value.status_code == 403


def test_an_invalid_entry_says_what_to_fix(monkeypatch) -> None:
    with pytest.raises(HTTPException) as exc:
        _call_add(monkeypatch, _user(), _entry(kind="review", subject_type="radar_signal"))
    assert exc.value.status_code == 422
    assert "field visit" in exc.value.detail["message"]


# ─── reading the log ─────────────────────────────────────────────────────


def _e(t, st, sk, kind, status=None):
    return {"tenant_id": t, "subject_type": st, "subject_key": sk, "kind": kind, "status": status}


def test_open_cases_follow_the_latest_status() -> None:
    newest_first = [
        _e("kebbi", "lga", "Argungu", "status", "closed"),
        _e("kebbi", "cited_event", "e1", "note"),
        _e("kebbi", "lga", "Argungu", "status", "investigating"),
        _e("kebbi", "radar_signal", "s1", "review"),
        _e("niger", "lga", "Mokwa", "note"),
        _e("kebbi", "report_request", "r1", "request", "requested"),
    ]
    assert router_mod._open_cases(newest_first, "kebbi") == 2      # e1 and s1; Argungu closed
    assert router_mod._open_cases(newest_first, "niger") == 1


def test_open_requests_follow_the_latest_status() -> None:
    newest_first = [
        _e("kebbi", "report_request", "r1", "status", "delivered"),
        _e("kebbi", "report_request", "r2", "request", "requested"),
        _e("kebbi", "report_request", "r1", "request", "requested"),
    ]
    assert router_mod._open_requests(newest_first) == 1


# ─── the table keeps everything ─────────────────────────────────────────


def test_the_case_log_is_archived_if_anything_ever_removes_or_changes_a_row() -> None:
    path = Path(__file__).resolve().parents[1] / "migrations" / "versions" / "0064_create_workspace_entries.py"
    spec = importlib.util.spec_from_file_location("m0064", path)
    mig = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mig)
    src = inspect.getsource(mig.upgrade)
    assert "AFTER DELETE ON" in src and "AFTER UPDATE ON" in src
    assert "retain_old_row" in src
    assert "DROP TABLE" not in inspect.getsource(mig.downgrade)


def test_the_service_never_updates_or_deletes_entries() -> None:
    src = inspect.getsource(ws).upper()
    assert "UPDATE PUBLIC.WORKSPACE_ENTRIES" not in src
    assert "DELETE FROM PUBLIC.WORKSPACE_ENTRIES" not in src
