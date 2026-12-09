"""SMART on FHIR standalone patient launch against Epic: discovery, PKCE, authorize URL, code exchange, refresh,
id_token verification. Network calls go through an injectable httpx client so tests run without Epic."""
from __future__ import annotations

import base64
import hashlib
import json
import secrets
import time
from dataclasses import dataclass
from urllib.parse import urlencode, urlsplit

import httpx

from .config import SANDBOX_HOSTS, SCOPE, EpicSettings


class EpicError(Exception):
    """code is safe to show and log; it never contains tokens or clinical content."""

    def __init__(self, code: str, status: int = 502):
        super().__init__(code)
        self.code, self.status = code, status


def b64url(b: bytes) -> str:
    return base64.urlsafe_b64encode(b).rstrip(b"=").decode()


def pkce_pair() -> tuple[str, str]:
    verifier = b64url(secrets.token_bytes(64))                        # 86 chars, within RFC 7636's 43–128
    return verifier, b64url(hashlib.sha256(verifier.encode()).digest())


def _epic_url(url: str) -> str:
    u = urlsplit(url or "")
    if u.scheme != "https" or u.hostname not in SANDBOX_HOSTS:
        raise EpicError("DISCOVERY_UNTRUSTED_ENDPOINT")
    return url


@dataclass(frozen=True)
class Discovery:
    authorize: str
    token: str
    issuer: str
    jwks_uri: str
    pkce_s256: bool
    fetched_at: float


@dataclass
class TokenSet:
    access_token: str
    expires_at: float
    scope: str
    patient: str
    refresh_token: str = ""
    id_token_claims: dict | None = None


class SmartClient:
    def __init__(self, settings: EpicSettings, http: httpx.AsyncClient):
        self.s, self.http = settings, http
        self._disc: Discovery | None = None
        self._jwks: tuple[float, dict] = (0.0, {})

    async def discovery(self) -> Discovery:
        if self._disc and time.time() - self._disc.fetched_at < 3600:
            return self._disc
        try:
            r = await self.http.get(f"{self.s.fhir_base}/.well-known/smart-configuration", headers={"Accept": "application/json"})
        except httpx.HTTPError:
            raise EpicError("DISCOVERY_UNREACHABLE") from None
        if r.status_code != 200:
            raise EpicError("DISCOVERY_FAILED")
        d = r.json()
        self._disc = Discovery(authorize=_epic_url(d.get("authorization_endpoint")), token=_epic_url(d.get("token_endpoint")),
                               issuer=d.get("issuer", ""), jwks_uri=_epic_url(d.get("jwks_uri")) if d.get("jwks_uri") else "",
                               pkce_s256="S256" in (d.get("code_challenge_methods_supported") or []), fetched_at=time.time())
        return self._disc

    async def authorize_url(self, state: str, challenge: str, nonce: str) -> str:
        d = await self.discovery()
        q = {"response_type": "code", "client_id": self.s.client_id, "redirect_uri": self.s.redirect_uri, "scope": SCOPE,
             "state": state, "aud": self.s.fhir_base, "nonce": nonce}
        if d.pkce_s256:
            q |= {"code_challenge": challenge, "code_challenge_method": "S256"}
        return f"{d.authorize}?{urlencode(q)}"

    async def _token(self, form: dict) -> dict:
        d = await self.discovery()
        form = {**form, "client_id": self.s.client_id}
        if self.s.client_secret:
            form["client_secret"] = self.s.client_secret
        try:
            r = await self.http.post(d.token, data=form, headers={"Accept": "application/json"})
        except httpx.HTTPError:
            raise EpicError("TOKEN_ENDPOINT_UNREACHABLE") from None
        if r.status_code != 200:
            # Epic returns {"error": "invalid_grant", ...}; only the standard error code is kept.
            try:
                err = str(r.json().get("error", ""))[:40]
            except ValueError:
                err = ""
            raise EpicError(f"TOKEN_{err.upper() or r.status_code}", 401 if r.status_code in (400, 401) else 502)
        return r.json()

    async def exchange(self, code: str, verifier: str, nonce: str, pkce: bool) -> TokenSet:
        form = {"grant_type": "authorization_code", "code": code, "redirect_uri": self.s.redirect_uri}
        if pkce:
            form["code_verifier"] = verifier
        return await self._tokenset(await self._token(form), nonce)

    async def refresh(self, ts: TokenSet) -> TokenSet:
        if not (self.s.allow_refresh and ts.refresh_token):
            raise EpicError("REFRESH_NOT_ALLOWED", 401)
        j = await self._token({"grant_type": "refresh_token", "refresh_token": ts.refresh_token})
        j.setdefault("patient", ts.patient)
        new = await self._tokenset(j, None)
        new.refresh_token = new.refresh_token or ts.refresh_token
        return new

    async def _tokenset(self, j: dict, nonce: str | None) -> TokenSet:
        if j.get("token_type", "").lower() != "bearer" or not j.get("access_token"):
            raise EpicError("TOKEN_RESPONSE_INVALID")
        if not j.get("patient"):
            raise EpicError("NO_PATIENT_CONTEXT")      # standalone patient launch must return the patient
        claims = await self.verify_id_token(j["id_token"], nonce) if j.get("id_token") else None
        return TokenSet(access_token=j["access_token"], expires_at=time.time() + min(int(j.get("expires_in", 3600)), 3600),
                        scope=str(j.get("scope", "")), patient=str(j["patient"]),
                        refresh_token=str(j.get("refresh_token", "")) if self.s.allow_refresh else "", id_token_claims=claims)

    async def verify_id_token(self, token: str, nonce: str | None) -> dict:
        """Signature (Epic JWKS), issuer, audience, expiry and nonce."""
        from google.auth import exceptions, jwt

        d = await self.discovery()
        try:
            header = json.loads(base64.urlsafe_b64decode(token.split(".")[0] + "=="))
        except (ValueError, IndexError):
            raise EpicError("ID_TOKEN_INVALID") from None
        keys = await self._keys(d)
        pem = keys.get(header.get("kid")) or (next(iter(keys.values())) if len(keys) == 1 else None)
        if not pem:
            raise EpicError("ID_TOKEN_KEY_UNKNOWN")
        try:
            claims = jwt.decode(token, certs={header.get("kid") or "k": pem}, audience=self.s.client_id, clock_skew_in_seconds=60)
        except (ValueError, exceptions.GoogleAuthError):
            raise EpicError("ID_TOKEN_INVALID") from None
        if d.issuer and claims.get("iss") != d.issuer:
            raise EpicError("ID_TOKEN_ISSUER")
        if nonce is not None and claims.get("nonce") not in (None, nonce):
            raise EpicError("ID_TOKEN_NONCE")          # Epic echoes the nonce when one was sent
        return {k: claims[k] for k in ("iss", "sub", "aud", "exp", "fhirUser") if k in claims}

    async def _keys(self, d: Discovery) -> dict[str, str]:
        if time.time() - self._jwks[0] < 3600 and self._jwks[1]:
            return self._jwks[1]
        if not d.jwks_uri:
            raise EpicError("ID_TOKEN_NO_JWKS")
        try:
            r = await self.http.get(d.jwks_uri)
            r.raise_for_status()
        except httpx.HTTPError:
            raise EpicError("JWKS_UNREACHABLE") from None
        from cryptography.hazmat.primitives import serialization
        from cryptography.hazmat.primitives.asymmetric.rsa import RSAPublicNumbers

        out = {}
        for k in r.json().get("keys", []):
            if k.get("kty") != "RSA":
                continue
            n = int.from_bytes(base64.urlsafe_b64decode(k["n"] + "=="), "big")
            e = int.from_bytes(base64.urlsafe_b64decode(k["e"] + "=="), "big")
            out[k.get("kid", "")] = RSAPublicNumbers(e, n).public_key().public_bytes(
                serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo).decode()
        self._jwks = (time.time(), out)
        return out
