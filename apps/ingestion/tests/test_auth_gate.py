"""Sign-in gates on the ingestion service (auth.py).

Two layers: a structural walk that fails if any route outside
auth.PUBLIC_ROUTES is reachable without a sign-in check, and HTTP tests that
the checks answer 401 / 403 / 503 the way the API service does.
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
from uuid import uuid4

import pytest
from fastapi.routing import APIRoute
from fastapi.testclient import TestClient
from jose import jwt

import auth
from config import get_settings
from main import app

pytestmark = pytest.mark.real_auth

KEY = "test-signing-key-not-a-secret"


@pytest.fixture(autouse=True)
def _signing_key(monkeypatch):
    monkeypatch.setattr(get_settings(), "jwt_secret_key", KEY)


@pytest.fixture()
def client():
    return TestClient(app)


def _token(role: str = "tenant_admin", typ: str = "access", key: str = KEY,
           minutes: int = 15) -> str:
    now = datetime.now(timezone.utc)
    return jwt.encode({
        "sub": str(uuid4()), "typ": typ, "role": role, "org": str(uuid4()),
        "tenants": [], "iat": int(now.timestamp()),
        "exp": int((now + timedelta(minutes=minutes)).timestamp()),
    }, key, algorithm="HS256")


def _hdr(tok: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {tok}"}


# ─── Structural: no route is open by accident ───────────────────────────────


def _dependency_calls(dependant) -> set:
    calls = set()
    for sub in dependant.dependencies:
        calls.add(sub.call)
        calls |= _dependency_calls(sub)
    return calls


def _api_routes():
    for r in app.routes:
        if isinstance(r, APIRoute) and r.path.startswith("/api/v1/"):
            for m in sorted(r.methods - {"HEAD", "OPTIONS"}):
                yield m, r


def test_every_route_outside_the_public_list_requires_sign_in():
    open_routes = [
        (m, r.path) for m, r in _api_routes()
        if (m, r.path) not in auth.PUBLIC_ROUTES
        and not (_dependency_calls(r.dependant) & set(auth.AUTH_DEPENDENCIES))
    ]
    assert open_routes == [], f"routes reachable without sign-in: {open_routes}"


def test_public_list_names_only_real_routes():
    real = {(m, r.path) for m, r in _api_routes()}
    assert auth.PUBLIC_ROUTES <= real, auth.PUBLIC_ROUTES - real


def test_operator_only_routes_use_the_operator_check():
    for m, r in _api_routes():
        if r.path.startswith(("/api/v1/scheduler", "/api/v1/ingest")) or r.path == "/api/v1/imagery/download":
            assert auth.require_super_admin in _dependency_calls(r.dependant), (m, r.path)


# ─── HTTP behaviour ─────────────────────────────────────────────────────────

FARM = {"lat": 12.45, "lon": 4.2}
CLAIM = {"lat": 12.45, "lon": 4.2, "loss_date": "2026-09-01"}


def test_health_stays_public(client):
    assert client.get("/api/v1/health").status_code == 200


@pytest.mark.parametrize("method,path,body", [
    ("POST", "/api/v1/cropguard/farm-check", FARM),
    ("POST", "/api/v1/cropguard/claim-check", CLAIM),
    ("POST", "/api/v1/scheduler/jobs/firms_daily_06utc/run", None),
    ("GET", "/api/v1/scheduler/runs/recent", None),
    ("POST", "/api/v1/ingest/firms", {"tenant_id": "kebbi"}),
])
def test_anonymous_gets_401(client, method, path, body):
    r = client.request(method, path, json=body)
    assert r.status_code == 401
    assert r.json()["error"]["code"] == "UNAUTHENTICATED"


@pytest.mark.parametrize("tok", [
    _token(typ="refresh"),          # a refresh token is not a sign-in
    _token(typ="invite"),           # nor is an invite link
    _token(key="some-other-key"),   # forged signature
    _token(minutes=-1),             # expired
    "not-a-jwt",
])
def test_bad_tokens_get_401(client, tok):
    r = client.post("/api/v1/scheduler/jobs/firms_daily_06utc/run", headers=_hdr(tok))
    assert r.status_code == 401


def test_partner_account_cannot_run_jobs(client):
    r = client.post("/api/v1/scheduler/jobs/__probe__/run", headers=_hdr(_token("tenant_admin")))
    assert r.status_code == 403


def test_operator_reaches_the_job_router(client):
    # Unknown job id → 404 from the route itself, i.e. the gate let it through
    # without firing anything.
    r = client.post("/api/v1/scheduler/jobs/__probe__/run", headers=_hdr(_token("super_admin")))
    assert r.status_code == 404


def test_signed_in_partner_passes_the_farm_check_gate(client):
    # An empty body fails validation (422) only after the sign-in check passed.
    r = client.post("/api/v1/cropguard/farm-check", json={}, headers=_hdr(_token("tenant_admin")))
    assert r.status_code == 422


def test_claim_check_refuses_non_insurers(client, monkeypatch):
    async def _ngo(_org_id):
        return "ngo"
    monkeypatch.setattr(auth, "org_category", _ngo)
    r = client.post("/api/v1/cropguard/claim-check", json={}, headers=_hdr(_token("tenant_admin")))
    assert r.status_code == 403


def test_claim_check_admits_insurers(client, monkeypatch):
    async def _insurer(_org_id):
        return auth.INSURER_CATEGORY
    monkeypatch.setattr(auth, "org_category", _insurer)
    r = client.post("/api/v1/cropguard/claim-check", json={}, headers=_hdr(_token("tenant_admin")))
    assert r.status_code == 422


def test_no_signing_key_fails_closed(client, monkeypatch):
    monkeypatch.setattr(get_settings(), "jwt_secret_key", "")
    r = client.post("/api/v1/cropguard/farm-check", json=FARM, headers=_hdr(_token("super_admin")))
    assert r.status_code == 503
    assert r.json()["error"]["code"] == "AUTH_NOT_CONFIGURED"
