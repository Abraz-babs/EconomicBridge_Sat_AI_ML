"""EconomicBridge — Satellite Ingestion Service.

Run from `apps/ingestion/` with the shared dev venv:
    python -m uvicorn main:app --host 127.0.0.1 --port 8001

Swagger UI:  http://localhost:8001/api/docs
OpenAPI:     http://localhost:8001/api/openapi.json

What this service does today:
  - POST /api/v1/ingest/firms  — manual NASA FIRMS pull + alert promotion
  - GET  /api/v1/passes/upcoming — live N2YO satellite-pass schedule
  - GET  /api/v1/scheduler/jobs — introspect the in-process scheduler
  - Scheduled: daily 06:00 UTC FIRMS pull for every pilot tenant

When Celery + Redis land the in-process APScheduler moves to Celery beat
and the manual trigger becomes a delay()-fronted 202 Accepted.
"""
from __future__ import annotations

import logging
import sys
import uuid
from contextlib import asynccontextmanager
from pathlib import Path

# Make sibling modules importable when launched directly.
INGESTION_ROOT = Path(__file__).resolve().parent
if str(INGESTION_ROOT) not in sys.path:
    sys.path.insert(0, str(INGESTION_ROOT))

from fastapi import Depends, FastAPI, Request  # noqa: E402
from fastapi.middleware.cors import CORSMiddleware  # noqa: E402
from starlette.middleware.base import BaseHTTPMiddleware  # noqa: E402
from starlette.responses import Response  # noqa: E402

from fastapi.exceptions import RequestValidationError  # noqa: E402
from starlette.exceptions import HTTPException as StarletteHTTPException  # noqa: E402

from config import get_settings  # noqa: E402
from errors import http_exception_handler, validation_exception_handler  # noqa: E402
from auth import require_super_admin, require_user  # noqa: E402
from routers import farm_check, health, imagery, jobs, passes, triggers  # noqa: E402
from scheduler import setup_scheduler  # noqa: E402

settings = get_settings()

logging.basicConfig(
    level=settings.log_level,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)


class TraceIdMiddleware(BaseHTTPMiddleware):
    """Per-request trace_id on request.state + X-Trace-Id response header."""

    async def dispatch(self, request: Request, call_next) -> Response:
        trace_id = uuid.uuid4()
        request.state.trace_id = trace_id
        response = await call_next(request)
        response.headers["X-Trace-Id"] = str(trace_id)
        return response


class UrlPrefixStripMiddleware:
    """Strip a deployment path prefix before routing (pure ASGI).

    Behind the ALB this service is routed by path (e.g. ``/ingestion/*``),
    but ALB listener rules forward the path UNCHANGED — so a request for
    ``/ingestion/api/v1/health`` arrives here while the app serves
    ``/api/v1/health``. This shim strips the configured prefix when present
    and passes everything else through untouched, so direct calls (dev,
    target-group health checks) keep working. Enabled only when
    ``URL_PREFIX`` is set (the ECS task definition sets it; dev never does).
    """

    def __init__(self, app, prefix: str) -> None:
        self.app = app
        self.prefix = "/" + prefix.strip("/")

    async def __call__(self, scope, receive, send) -> None:
        if scope["type"] in ("http", "websocket"):
            path = scope.get("path", "")
            if path == self.prefix or path.startswith(self.prefix + "/"):
                scope = dict(scope)
                scope["path"] = path[len(self.prefix):] or "/"
        await self.app(scope, receive, send)


@asynccontextmanager
async def lifespan(app: FastAPI):
    """Start the scheduler on app boot, stop it on shutdown.

    The scheduler instance is attached to `app.state` so the introspection
    endpoint can read its jobs without holding a module-level singleton.
    """
    scheduler = setup_scheduler()
    scheduler.start()
    app.state.scheduler = scheduler
    log = logging.getLogger(__name__)
    log.info(
        "scheduler started — jobs: %s",
        [j.id for j in scheduler.get_jobs()],
    )
    try:
        yield
    finally:
        scheduler.shutdown(wait=False)
        log.info("scheduler stopped")


app = FastAPI(
    title="EconomicBridge — Satellite Ingestion",
    version=settings.app_version,
    docs_url="/api/docs",
    redoc_url="/api/redoc",
    openapi_url="/api/openapi.json",
    lifespan=lifespan,
)

# Error envelope (CLAUDE.md §7) — Slice 24.
app.add_exception_handler(StarletteHTTPException, http_exception_handler)
app.add_exception_handler(RequestValidationError, validation_exception_handler)

app.add_middleware(TraceIdMiddleware)
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_credentials=False,  # server-to-server only
    allow_methods=["GET", "POST"],
    allow_headers=["*"],
    expose_headers=["X-Trace-Id"],
)
# Added LAST → runs OUTERMOST, so the prefix is gone before anything routes.
if settings.url_prefix:
    app.add_middleware(UrlPrefixStripMiddleware, prefix=settings.url_prefix)

# Sign-in gates (auth.py). Open: health, and the two read-only views the open
# dashboard shows (passes, recent imagery). Operator only: triggers, the
# scheduler, imagery archiving. Any signed-in account: Farm Check; claim
# checks additionally need an insurer account (per-route, farm_check.py).
# tests/test_auth_gate.py fails if a route outside auth.PUBLIC_ROUTES is open.
_operator_only = [Depends(require_super_admin)]
app.include_router(health.router, prefix="/api/v1")
app.include_router(triggers.router, prefix="/api/v1", dependencies=_operator_only)
app.include_router(passes.router, prefix="/api/v1")
app.include_router(jobs.router, prefix="/api/v1", dependencies=_operator_only)
app.include_router(imagery.router, prefix="/api/v1")
app.include_router(farm_check.router, prefix="/api/v1", dependencies=[Depends(require_user)])
