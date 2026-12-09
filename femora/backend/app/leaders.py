"""Public sign-in for cloud inference: "Sign in with Google" ID tokens, verified here. Anyone with a Google account whose
e-mail Google has verified may use Muse's cloud replies, within the usage limits (app/quota.py). There is no invitation
list. Anonymous or unauthenticated inference is never allowed.

Checks on every request: Google's RS256 signature, issuer (accounts.google.com), audience (our OAuth client ID), expiry
(30 s clock skew), a subject, and email_verified == true. Google rotates its signing keys: certificates are cached for an
hour, and a token signed with a key ID the cache doesn't know triggers ONE refresh, at most once a minute per instance,
so forged key IDs can't make this service hammer Google. Nothing about the person is stored; logs carry only a short
salted hash for diagnostics. Tokens and e-mails are never logged or echoed.
(MERGE NOTE: the Epic branch's app/signin.py holds an allow-list variant of this check; consolidate on merge.)"""
from __future__ import annotations

import hashlib
import json
import os
import threading
import time
from base64 import urlsafe_b64decode
from dataclasses import dataclass
from typing import Callable

from fastapi import HTTPException, Request

from .config import Settings

GOOGLE_ISSUERS = {"accounts.google.com", "https://accounts.google.com"}
CERTS_URL = "https://www.googleapis.com/oauth2/v1/certs"
_SALT = os.urandom(16)   # per instance: hashes can't be linked across restarts or to an e-mail


@dataclass(frozen=True)
class GoogleUser:
    sub: str            # Google's stable account id: the key for limits and isolation
    email: str

    @property
    def bucket(self) -> str:
        return hashlib.sha256(_SALT + self.sub.encode()).hexdigest()[:10]


def _fetch_google_certs() -> dict:
    import requests
    r = requests.get(CERTS_URL, timeout=5)
    r.raise_for_status()
    return r.json()


class CertCache:
    """Google's signing certificates. Refreshed when older than `ttl`, or once on an unknown key ID, but never more than
    once per `min_refresh` seconds (protection against forged key IDs)."""

    def __init__(self, fetch: Callable[[], dict] = _fetch_google_certs, ttl: float = 3600, min_refresh: float = 60,
                 clock: Callable[[], float] = time.monotonic):
        self.fetch, self.ttl, self.min_refresh, self.clock = fetch, ttl, min_refresh, clock
        self._certs: dict | None = None
        self._at = -1e18
        self._lock = threading.Lock()
        self.fetches = 0

    def _load(self) -> None:
        self._certs, self._at = self.fetch(), self.clock()
        self.fetches += 1

    def get(self, kid: str | None = None) -> dict:
        with self._lock:
            now = self.clock()
            if self._certs is None or now - self._at > self.ttl:
                self._load()
            elif kid and kid not in self._certs and now - self._at >= self.min_refresh:
                self._load()          # key rotation: one refresh, rate-limited
            return self._certs


_certs = CertCache()


def _kid(token: str) -> str | None:
    try:
        head = token.split(".", 1)[0]
        return json.loads(urlsafe_b64decode(head + "=" * (-len(head) % 4))).get("kid")
    except Exception:  # noqa: BLE001
        return None


def google_id_token_verifier(token: str, audiences: tuple[str, ...], certs: CertCache = _certs) -> dict:
    """Verifies signature (RS256, Google's certificates), expiry and audience with google-auth, then the issuer."""
    from google.auth import jwt
    kid = _kid(token)
    keys = certs.get(kid)
    if kid not in keys:
        raise ValueError("unknown key id")
    claims = jwt.decode(token, certs={kid: keys[kid]}, audience=list(audiences), clock_skew_in_seconds=30)
    if claims.get("iss") not in GOOGLE_ISSUERS:
        raise ValueError("issuer")
    return claims


def _deny(status: int, code: str, message: str) -> HTTPException:
    headers = {"WWW-Authenticate": "Bearer"} if status == 401 else None
    return HTTPException(status_code=status, detail={"code": code, "message": message}, headers=headers)


def google_user_dependency(settings: Settings, verifier: Callable[[str, tuple[str, ...]], dict] = google_id_token_verifier):
    def require_google_user(request: Request) -> GoogleUser:
        if not settings.google_client_ids:
            raise _deny(503, "SIGN_IN_NOT_CONFIGURED", "Sign-in isn't set up on this server.")
        header = request.headers.get("authorization", "")
        if not header.lower().startswith("bearer ") or len(header) < 20 or len(header) > 4096:
            raise _deny(401, "SIGN_IN_REQUIRED", "Please sign in with Google to use FEMORA's cloud AI.")
        try:
            claims = verifier(header.split(" ", 1)[1].strip(), settings.google_client_ids)
        except Exception:  # noqa: BLE001 — any failure is a 401; details aren't leaked
            raise _deny(401, "SIGN_IN_INVALID", "Your sign-in couldn't be verified. Please sign in again.") from None
        if claims.get("email_verified") is not True or not claims.get("sub") or not claims.get("email"):
            raise _deny(403, "EMAIL_NOT_VERIFIED", "This Google account's e-mail isn't verified.")
        return GoogleUser(sub=str(claims["sub"]), email=str(claims["email"]).lower())

    return require_google_user
