"""/v1/epic/* — Epic SMART on FHIR sandbox connector.

Flow (standalone patient launch, Authorization Code + PKCE, tokens never reach the browser):
  1. POST /v1/epic/connect      browser → API, with explicit consent. Returns Epic's authorize URL + a pending ID the
                                browser keeps in sessionStorage.
  2. Epic sign-in (MyChart sandbox test patient) → GET /v1/epic/callback?code&state on this API. State is checked
     (single use, 10 min), the code is exchanged with the PKCE verifier, the id_token is verified, tokens are sealed in
     memory. The browser is redirected to the web app with a single-use hand-off code in the URL fragment.
  3. POST /v1/epic/session      hand-off code + the pending ID from step 1 → a session handle (header
                                X-Femora-Epic-Session). Binding to the pending ID stops a hand-off code being used by
                                any browser other than the one that started the flow.
  4. GET /v1/epic/profile       normalised profile for THIS session only. No endpoint accepts a patient ID.
  5. POST /v1/epic/disconnect   erases tokens and profile immediately.

Logs carry event names and outcome codes only: no tokens, codes, patient IDs, names or clinical content."""
from __future__ import annotations

import logging
import secrets
import time
from urllib.parse import urlencode

import httpx
from fastapi import APIRouter, Depends, Header, HTTPException, Request
from fastapi.responses import JSONResponse, RedirectResponse
from pydantic import BaseModel, ConfigDict, Field

from .config import RESOURCES, SCOPE, EpicSettings
from .fhir import FhirClient
from .normalise import build_profile, coverage_dict
from .smart import EpicError, SmartClient, pkce_pair
from .store import EpicStore

log = logging.getLogger("femora")
CONSENT_VERSION = "epic-sandbox-2026-12"
NO_STORE = {"Cache-Control": "no-store", "Pragma": "no-cache", "Referrer-Policy": "no-referrer"}
CALLBACK_ERRORS = {"access_denied", "invalid_request", "unauthorized_client", "invalid_scope", "server_error",
                   "temporarily_unavailable", "STATE_INVALID", "EXCHANGE_FAILED", "CAPACITY"}


class Consent(BaseModel):
    model_config = ConfigDict(extra="forbid")
    version: str = Field(max_length=40)
    sandbox_synthetic_only: bool
    read_only_resources: bool


class ConnectBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    consent: Consent


class SessionBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    handoff: str = Field(min_length=20, max_length=100)
    pending_id: str = Field(min_length=20, max_length=100)


def audit(event: str, outcome: str = "ok") -> None:
    log.info("epic", extra={"event": f"epic_{event}", "outcome": outcome})


def _fail(status: int, code: str, message: str):
    raise HTTPException(status, {"code": code, "message": message}, headers=NO_STORE)


class EpicRuntime:
    def __init__(self, settings: EpicSettings, http: httpx.AsyncClient | None = None):
        self.s = settings
        self.http = http or httpx.AsyncClient(timeout=httpx.Timeout(20, connect=5), follow_redirects=False)
        self.smart = SmartClient(settings, self.http)
        self.store = EpicStore(settings.session_ttl_s, settings.max_connections)
        self.killed = False

    @property
    def available(self) -> bool:
        return self.s.ready and not self.killed


def build(rt: EpicRuntime, operator=None) -> APIRouter:
    r = APIRouter(prefix="/v1/epic", tags=["epic"])

    def require_available():
        if not rt.s.enabled:
            _fail(503, "EPIC_DISABLED", "The Epic connector is not enabled on this server.")
        if rt.killed:
            _fail(503, "EPIC_SUSPENDED", "The Epic connector has been switched off by an operator.")
        if not rt.s.ready:
            _fail(503, "EPIC_NOT_CONFIGURED", "The Epic sandbox app registration is not configured yet.")

    def session(x_femora_epic_session: str = Header(default="")):
        c = rt.store.get(x_femora_epic_session)
        if not c:
            _fail(401, "EPIC_NOT_CONNECTED", "No active Epic connection for this browser. Connect again.")
        return x_femora_epic_session, c

    @r.get("/status")
    async def status():
        return JSONResponse({
            "mode": rt.s.mode, "enabled": rt.s.enabled, "ready": rt.s.ready, "suspended": rt.killed,
            "problems": rt.s.problems() if rt.s.enabled else [],
            "environment": "epic-sandbox", "synthetic_only": True, "production_mychart": "disabled",
            "fhir_base": rt.s.fhir_base, "resources": list(RESOURCES), "scope": SCOPE,
            "redirect_uri": rt.s.redirect_uri or None, "consent_version": CONSENT_VERSION,
            "refresh_tokens": rt.s.allow_refresh, "session_ttl_s": rt.s.session_ttl_s,
        }, headers=NO_STORE)

    @r.post("/connect")
    async def connect(body: ConnectBody):
        require_available()
        c = body.consent
        if c.version != CONSENT_VERSION or not (c.sandbox_synthetic_only and c.read_only_resources):
            _fail(400, "CONSENT_REQUIRED", "Please read and accept the sandbox consent first.")
        verifier, challenge = pkce_pair()
        nonce = secrets.token_urlsafe(24)
        try:
            disc = await rt.smart.discovery()
            state, pending_id = rt.store.begin(verifier, nonce, disc.pkce_s256)
            url = await rt.smart.authorize_url(state, challenge, nonce)
        except EpicError as e:
            audit("connect", e.code)
            _fail(502, e.code, "Epic's sandbox could not be reached. Try again shortly.")
        except OverflowError:
            _fail(503, "CAPACITY", "Too many connections in progress. Try again shortly.")
        audit("connect_started")
        return JSONResponse({"authorize_url": url, "pending_id": pending_id, "pkce": disc.pkce_s256}, headers=NO_STORE)

    @r.get("/callback")
    async def callback(code: str = "", state: str = "", error: str = ""):
        def back(**frag) -> RedirectResponse:
            return RedirectResponse(f"{rt.s.app_return_url}#{urlencode(frag)}", status_code=303, headers=NO_STORE)

        if not rt.available:
            return back(epic_error="temporarily_unavailable")
        p = rt.store.take_pending(state[:200])
        if error:
            audit("callback", "denied")
            return back(epic_error=error if error in CALLBACK_ERRORS else "server_error")
        if not p or not code or len(code) > 2000:
            audit("callback", "STATE_INVALID")
            return back(epic_error="STATE_INVALID")
        try:
            ts = await rt.smart.exchange(code, p.verifier, p.nonce, p.pkce)
            handoff = rt.store.connect(p, ts)
        except EpicError as e:
            audit("callback", e.code)
            return back(epic_error="EXCHANGE_FAILED")
        except OverflowError:
            return back(epic_error="CAPACITY")
        audit("connected")
        return back(epic="connected", handoff=handoff)

    @r.post("/session")
    async def redeem(body: SessionBody):
        require_available()
        got = rt.store.redeem(body.handoff, body.pending_id)
        if not got:
            audit("session", "HANDOFF_INVALID")
            _fail(400, "HANDOFF_INVALID", "This sign-in link has expired or was already used. Connect again.")
        audit("session_started")
        return JSONResponse({"session": got[0], "expires_at": int(got[1])}, headers=NO_STORE)

    @r.get("/profile")
    async def profile(refresh: bool = False, s=Depends(session)):
        require_available()
        handle, c = s
        if c.profile is not None and not refresh:
            return JSONResponse(c.profile, headers=NO_STORE)
        if refresh and c.synced_at and time.time() - c.synced_at < 30:
            _fail(429, "SYNC_TOO_SOON", "Records were refreshed a moment ago. Try again in 30 seconds.")
        ts = c.tokens()
        if ts.expires_at - time.time() < 60:
            try:
                ts = await rt.smart.refresh(ts)
                rt.store.update_tokens(handle, ts)
            except EpicError:
                rt.store.delete(handle)
                audit("sync", "TOKEN_EXPIRED")
                _fail(401, "EPIC_SESSION_EXPIRED", "Your Epic sandbox session has expired. Connect again.")
        fc = FhirClient(rt.s.fhir_base, ts.access_token, rt.http, rt.s.max_pages, rt.s.max_entries)
        try:
            patient, data, outcomes = await fc.collect(ts.patient)
        except EpicError as e:
            if e.status == 401:
                rt.store.delete(handle)
                audit("sync", e.code)
                _fail(401, "EPIC_SESSION_EXPIRED", "Epic no longer accepts this session. Connect again.")
            audit("sync", e.code)
            _fail(502, e.code, "Epic's sandbox did not return the records. Try again shortly.")
        c.profile = build_profile(patient, data, coverage_dict(outcomes), source_kind="epic-sandbox",
                                  source_label="Epic on FHIR developer sandbox (synthetic test patient)",
                                  fhir_base=rt.s.fhir_base, organisation="Epic on FHIR sandbox")
        c.profile["granted_scope"] = ts.scope
        c.synced_at = time.time()
        audit("sync", "ok")
        return JSONResponse(c.profile, headers=NO_STORE)

    @r.post("/disconnect")
    async def disconnect(x_femora_epic_session: str = Header(default="")):
        erased = rt.store.delete(x_femora_epic_session)
        audit("disconnected", "erased" if erased else "none")
        return JSONResponse({"erased": erased,
                             "revoke": "FEMORA has deleted its copy of the access token and records. To remove the "
                                       "authorisation at Epic too, sign in to MyChart and remove FEMORA under "
                                       "Linked Apps and Devices (in the sandbox the token also expires within an hour)."},
                            headers=NO_STORE)

    if operator is not None:
        @r.post("/kill", dependencies=[Depends(operator)])
        async def kill():
            rt.killed = True
            n = rt.store.clear()
            audit("kill_switch", f"erased_{n}")
            return JSONResponse({"suspended": True, "connections_erased": n}, headers=NO_STORE)

    return r
