"""Authentication and authorisation for operator endpoints.

Public endpoints (health, status, population aggregates) carry no personal data. Operator endpoints require a
Google-signed OIDC ID token whose audience is this service and whose e-mail is on the allow-list. GitHub Actions
obtains such a token through Workload Identity Federation, so nobody manages a key or token by hand.
End-user sign-in (Identity Platform) is a later stage and needs separate approval (see docs)."""
from __future__ import annotations

from dataclasses import dataclass
from typing import Callable, Protocol

from fastapi import HTTPException, Request

from .config import Settings


class Verifier(Protocol):
    def __call__(self, token: str, audience: str) -> dict: ...


def google_verifier(token: str, audience: str) -> dict:
    from google.auth.transport import requests as g_requests
    from google.oauth2 import id_token

    return id_token.verify_oauth2_token(token, g_requests.Request(), audience=audience)


@dataclass(frozen=True)
class Principal:
    email: str


def operator_dependency(settings: Settings, verifier: Callable[[str, str], dict] = google_verifier):
    def require_operator(request: Request) -> Principal:
        if not settings.auth_audiences or not settings.operator_principals:
            raise HTTPException(status_code=503, detail={"code": "AUTH_NOT_CONFIGURED", "message": "Operator access isn't configured."})
        header = request.headers.get("authorization", "")
        if not header.lower().startswith("bearer ") or len(header) < 20:
            raise HTTPException(status_code=401, detail={"code": "UNAUTHENTICATED", "message": "A Google-signed ID token is required."}, headers={"WWW-Authenticate": "Bearer"})
        token = header.split(" ", 1)[1].strip()
        claims = None
        for aud in settings.auth_audiences:
            try:
                claims = verifier(token, aud)
                break
            except Exception:  # noqa: BLE001 — any verification failure is a 401; details aren't leaked
                continue
        if not claims:
            raise HTTPException(status_code=401, detail={"code": "INVALID_TOKEN", "message": "The token couldn't be verified."}, headers={"WWW-Authenticate": "Bearer"})
        email = str(claims.get("email", "")).lower()
        if not claims.get("email_verified", False) or email not in {p.lower() for p in settings.operator_principals}:
            raise HTTPException(status_code=403, detail={"code": "FORBIDDEN", "message": "This identity isn't allowed to use operator endpoints."})
        return Principal(email=email)

    return require_operator
