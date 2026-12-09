"""End-user sign-in for features that touch personal data (the Epic connector).

The browser signs in with "Sign in with Google" (Google Identity Services) and sends the resulting ID token as
`Authorization: Bearer …`. Checks: Google's signature (certificates cached for an hour), audience = one of our OAuth
client IDs, issuer = Google, expiry, a verified e-mail, and the e-mail on the allow-list. Nothing about the person is
stored except a SHA-256 of Google's stable account id (`sub`). Tokens and e-mails are never logged or echoed."""
from __future__ import annotations

import threading
import time
from dataclasses import dataclass
from typing import Callable

from fastapi import HTTPException, Request

GOOGLE_ISSUERS = {"accounts.google.com", "https://accounts.google.com"}
CERTS_URL = "https://www.googleapis.com/oauth2/v1/certs"


@dataclass(frozen=True)
class User:
    sub: str
    email: str


class _Certs:
    def __init__(self, ttl: float = 3600):
        self.ttl, self._at, self._certs, self._lock = ttl, 0.0, None, threading.Lock()

    def get(self) -> dict:
        with self._lock:
            if self._certs is None or time.monotonic() - self._at > self.ttl:
                import requests
                r = requests.get(CERTS_URL, timeout=5)
                r.raise_for_status()
                self._certs, self._at = r.json(), time.monotonic()
            return self._certs


_certs = _Certs()


def google_id_token_verifier(token: str, audiences: tuple[str, ...]) -> dict:
    from google.auth import jwt
    claims = jwt.decode(token, certs=_certs.get(), audience=list(audiences), clock_skew_in_seconds=30)
    if claims.get("iss") not in GOOGLE_ISSUERS:
        raise ValueError("issuer")
    return claims


def _deny(status: int, code: str, message: str) -> HTTPException:
    headers = {"WWW-Authenticate": "Bearer", "Cache-Control": "no-store"} if status == 401 else {"Cache-Control": "no-store"}
    return HTTPException(status_code=status, detail={"code": code, "message": message}, headers=headers)


def user_dependency(client_ids: tuple[str, ...], allowlist: tuple[str, ...],
                    verifier: Callable[[str, tuple[str, ...]], dict] = google_id_token_verifier):
    allowed = {e.lower() for e in allowlist}

    def require_user(request: Request) -> User:
        if not client_ids or not allowed:
            raise _deny(503, "SIGN_IN_NOT_CONFIGURED", "Sign-in isn't set up on this server.")
        header = request.headers.get("authorization", "")
        if not header.lower().startswith("bearer ") or len(header) < 20:
            raise _deny(401, "SIGN_IN_REQUIRED", "Please sign in with Google first.")
        try:
            claims = verifier(header.split(" ", 1)[1].strip(), client_ids)
        except Exception:  # noqa: BLE001 — any failure is a 401; details aren't leaked
            raise _deny(401, "SIGN_IN_INVALID", "Your sign-in couldn't be verified. Please sign in again.") from None
        email = str(claims.get("email", "")).lower()
        if claims.get("email_verified") is not True or not claims.get("sub"):
            raise _deny(403, "EMAIL_NOT_VERIFIED", "This Google account's e-mail isn't verified.")
        if email not in allowed:
            raise _deny(403, "NOT_ON_ALLOWLIST", "This account isn't on the FEMORA demonstration list.")
        return User(sub=str(claims["sub"]), email=email)

    return require_user
