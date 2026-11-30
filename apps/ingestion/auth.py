"""Sign-in checks for the ingestion service.

Until 2026-11-30 every ingestion route answered anyone: an anonymous caller
could fire any scheduled job (`POST /scheduler/jobs/{id}/run`), trigger pulls,
archive imagery to S3, and run Farm Check / claim checks, each of which spends
the free Copernicus allowance (30k processing units a month). The ALB routes
`/ingestion/*` publicly, so the service must check the caller itself.

The API service issues the tokens (HS256, `apps/api/core/security.py`); this
module verifies them with the same key, injected as JWT_SECRET_KEY from Secrets
Manager. Rules mirror `apps/api/dependencies.py` exactly:
  * only `typ == "access"` tokens count (refresh and invite tokens never do);
  * `super_admin` is the platform operator;
  * insurer accounts are organisations whose registry category is `insurer`.

FAIL CLOSED: with no signing key configured, every protected route answers
503. There is deliberately no development fallback key: the container never
sets APP_ENV, so a "dev only" fallback would be live in production and anyone
could forge a token with the publicly known default. For local work, put a
JWT_SECRET_KEY in the root .env (the API reads the same file).

Route wiring lives in main.py (router-level dependencies) plus per-route
dependencies for the stricter cases. tests/test_auth_gate.py calls every route
anonymously and fails if one outside PUBLIC_ROUTES answers, so a new route is
closed until someone deliberately opens it.
"""
from __future__ import annotations

from dataclasses import dataclass
from uuid import UUID

from fastapi import HTTPException, Request, status
from jose import JWTError, jwt
from sqlalchemy import text

from config import get_settings
from db import get_session_factory

ACCESS_TOKEN_TYPE = "access"
ROLE_SUPER_ADMIN = "super_admin"
INSURER_CATEGORY = "insurer"
JWT_ALGORITHM = "HS256"

# (method, path) pairs that stay open to anonymous visitors. These are the
# read-only views the open dashboard shows today; they close when the full
# login-to-view change ships. Everything else needs a token.
PUBLIC_ROUTES: frozenset[tuple[str, str]] = frozenset({
    ("GET", "/api/v1/health"),
    ("GET", "/api/v1/passes/upcoming"),
    ("GET", "/api/v1/imagery/recent"),
})


@dataclass(frozen=True)
class Caller:
    """Identity decoded from a verified access token (no DB hit)."""

    user_id: UUID
    role: str
    org_id: UUID

    @property
    def is_super_admin(self) -> bool:
        return self.role == ROLE_SUPER_ADMIN


def _unauthenticated(message: str) -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail={"code": "UNAUTHENTICATED", "message": message},
    )


def _forbidden(message: str) -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_403_FORBIDDEN,
        detail={"code": "FORBIDDEN", "message": message},
    )


def _signing_key() -> str:
    key = get_settings().jwt_secret_key
    if not key:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail={"code": "AUTH_NOT_CONFIGURED",
                    "message": "Sign-in is not available on this service right now."},
        )
    return key


def decode_caller(token: str) -> Caller:
    """Verify an access token and return its caller. 401 on anything wrong."""
    key = _signing_key()
    try:
        claims = jwt.decode(token, key, algorithms=[JWT_ALGORITHM])
        if claims.get("typ") != ACCESS_TOKEN_TYPE:
            raise JWTError("not an access token")
        return Caller(
            user_id=UUID(str(claims["sub"])),
            role=str(claims.get("role", "")),
            org_id=UUID(str(claims["org"])),
        )
    except (JWTError, KeyError, ValueError) as exc:
        raise _unauthenticated("Your sign-in has expired or is not valid. Sign in again.") from exc


async def require_user(request: Request) -> Caller:
    """Any signed-in account. 401 without a valid access token."""
    scheme, _, token = request.headers.get("Authorization", "").partition(" ")
    if scheme.lower() != "bearer" or not token.strip():
        raise _unauthenticated("Sign in to use this feature.")
    return decode_caller(token.strip())


async def require_super_admin(request: Request) -> Caller:
    """The platform operator only. 401 if not signed in, 403 otherwise."""
    caller = await require_user(request)
    if not caller.is_super_admin:
        raise _forbidden("Operator access required.")
    return caller


async def org_category(org_id: UUID) -> str | None:
    """Registry category of the caller's organisation (None if unregistered)."""
    factory = get_session_factory()
    async with factory() as session:
        row = (await session.execute(text(
            "SELECT r.tenant_type FROM public.organisations o "
            "JOIN public.tenant_registry r ON r.id = o.org_id WHERE o.id = :o"
        ), {"o": org_id})).first()
    return row[0] if row else None


async def require_insurance_viewer(request: Request) -> Caller:
    """Insurance tools (claim checks): the operator and insurer accounts only."""
    caller = await require_user(request)
    if caller.is_super_admin or await org_category(caller.org_id) == INSURER_CATEGORY:
        return caller
    raise _forbidden("Insurer accounts only.")


AUTH_DEPENDENCIES = (require_user, require_super_admin, require_insurance_viewer)  # conftest overrides these
