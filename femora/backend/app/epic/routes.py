"""/v1/epic/* — Epic SMART on FHIR sandbox connector.

Flow (standalone patient launch, Authorization Code + PKCE; tokens never reach the browser; every call except
/status requires Google sign-in by an allow-listed account):
  1. POST /v1/epic/connect   consent → Epic authorize URL + a pending ID the browser keeps in sessionStorage.
  2. Epic sign-in, then Epic sends the browser to the WEB APP's static page …/epic-callback.html?code&state. That
     page removes code and state from the address bar at once and hands them to the app in sessionStorage.
     This API is never the redirect URI, so the code and state never appear in a Cloud Run request URL or log.
  3. POST /v1/epic/callback  {code, state, pending_id} in the BODY. The state is consumed (single use, 10 min,
     atomic across instances); it must belong to the signed-in person AND match the pending ID held by the browser
     that started the flow. The code is exchanged with the PKCE verifier, the id_token is verified, the tokens are
     sealed with Cloud KMS and stored; the browser gets an opaque session handle.
  4. GET  /v1/epic/profile   session handle (header) + the same signed-in person → records fetched from Epic now,
     normalised and returned. Nothing clinical is stored. No endpoint accepts a patient ID.
  5. POST /v1/epic/disconnect  erases everything FEMORA holds for the signed-in person.
  Operators: GET/POST /v1/epic/control — the persistent kill switch (absent = OFF; OFF erases all connections).

Logs carry event names and outcome codes only: no tokens, codes, state, patient IDs, names or clinical content."""
from __future__ import annotations

import logging
import secrets
import time
from dataclasses import replace

import httpx
from fastapi import APIRouter, Depends, Header, HTTPException
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field

from .config import RESOURCES, SCOPE, EpicSettings
from .docs import StoreError
from .fhir import FhirClient
from .normalise import build_profile, coverage_dict
from .smart import EpicError, SmartClient, pkce_pair
from .store import EpicStore, h, owner_of

log = logging.getLogger("femora")
CONSENT_VERSION = "epic-sandbox-2026-12"
NO_STORE = {"Cache-Control": "no-store", "Pragma": "no-cache", "Referrer-Policy": "no-referrer"}
EPIC_ERRORS = {"access_denied", "invalid_request", "unauthorized_client", "invalid_scope", "server_error",
               "temporarily_unavailable"}
REVOKE_TEXT = ("FEMORA has deleted its copy of the Epic access token and everything else it held for you; it never "
               "stored your records. FEMORA does not ask Epic for a refresh token, so the access token it was given "
               "stops working within an hour at most even if it had been copied. To withdraw the authorisation at Epic "
               "as well, sign in to MyChart and remove FEMORA from the list of apps that can access your account "
               "(usually under account settings, 'Linked Apps and Devices' or 'Manage My Linked Apps'; the exact "
               "wording depends on your healthcare organisation's MyChart).")


class Consent(BaseModel):
    model_config = ConfigDict(extra="forbid")
    version: str = Field(max_length=40)
    sandbox_synthetic_only: bool
    read_only_resources: bool


class ConnectBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    consent: Consent


class CallbackBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    code: str = Field(min_length=1, max_length=2000)
    state: str = Field(min_length=20, max_length=200)
    pending_id: str = Field(min_length=20, max_length=100)


class ControlBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    enabled: bool


def audit(event: str, outcome: str = "ok") -> None:
    log.info("epic", extra={"event": f"epic_{event}", "outcome": outcome})


def _fail(status: int, code: str, message: str):
    raise HTTPException(status, {"code": code, "message": message}, headers=NO_STORE)


class EpicRuntime:
    def __init__(self, settings: EpicSettings, store: EpicStore, http: httpx.AsyncClient | None = None):
        self.s = settings
        self.http = http or httpx.AsyncClient(timeout=httpx.Timeout(20, connect=5), follow_redirects=False)
        self.smart = SmartClient(settings, self.http)
        self.store = store


def build(rt: EpicRuntime, user_dep, operator=None) -> APIRouter:
    r = APIRouter(prefix="/v1/epic", tags=["epic"])

    async def switch_on() -> bool:
        try:
            return (await rt.store.switch())["enabled"]
        except StoreError:
            audit("switch_read", "STORE_UNAVAILABLE")
            return False                                          # fail closed

    async def require_available():
        if not rt.s.enabled:
            _fail(503, "EPIC_DISABLED", "The Epic connector is not enabled on this server.")
        if not rt.s.ready:
            _fail(503, "EPIC_NOT_CONFIGURED", "The Epic sandbox app registration is not configured yet.")
        if not await switch_on():
            _fail(503, "EPIC_SUSPENDED", "The Epic connector is switched off.")

    async def quota(kind: str, key: str, limit: int, msg: str):
        if not await rt.store.within(kind, key, limit):
            audit(kind, "QUOTA")
            _fail(429, "QUOTA_EXCEEDED", msg)

    @r.get("/status")
    async def status():
        on = await switch_on() if rt.s.enabled else False
        return JSONResponse({
            "mode": rt.s.mode, "enabled": rt.s.enabled, "ready": rt.s.ready, "switched_on": on,
            "available": rt.s.enabled and rt.s.ready and on,
            "problems": rt.s.problems() if rt.s.enabled else [],
            "environment": "epic-sandbox", "synthetic_only": True, "production_mychart": "disabled",
            "fhir_base": rt.s.fhir_base, "resources": list(RESOURCES), "scope": SCOPE,
            "redirect_uri": rt.s.redirect_uri or None, "consent_version": CONSENT_VERSION,
            "refresh_tokens": rt.s.allow_refresh, "session_ttl_s": rt.s.session_ttl_s, "sign_in": "google",
        }, headers=NO_STORE)

    @r.post("/connect")
    async def connect(body: ConnectBody, user=Depends(user_dep)):
        await require_available()
        c = body.consent
        if c.version != CONSENT_VERSION or not (c.sandbox_synthetic_only and c.read_only_resources):
            _fail(400, "CONSENT_REQUIRED", "Please read and accept the sandbox consent first.")
        owner = owner_of(user.sub)
        await quota("connect", "all", rt.s.connects_per_day, "The demonstration's daily connection limit was reached.")
        await quota("connect", owner, rt.s.connects_per_user_day, "You've reached today's connection limit.")
        verifier, challenge = pkce_pair()
        nonce = secrets.token_urlsafe(24)
        try:
            disc = await rt.smart.discovery()
            state, pending_id = await rt.store.begin(owner, verifier, nonce, disc.pkce_s256)
            url = await rt.smart.authorize_url(state, challenge, nonce)
        except EpicError as e:
            audit("connect", e.code)
            _fail(502, e.code, "Epic's sandbox could not be reached. Try again shortly.")
        audit("connect_started")
        return JSONResponse({"authorize_url": url, "pending_id": pending_id, "pkce": disc.pkce_s256}, headers=NO_STORE)

    @r.post("/callback")
    async def callback(body: CallbackBody, user=Depends(user_dep)):
        await require_available()
        p = await rt.store.take_pending(body.state)              # consumed whatever happens next
        owner = owner_of(user.sub)
        if not p:
            audit("callback", "STATE_INVALID")
            _fail(400, "STATE_INVALID", "That sign-in has expired or was already used. Please connect again.")
        if not (secrets.compare_digest(p.owner, owner) and
                secrets.compare_digest(p.pid_hash, h(body.pending_id))):
            audit("callback", "BINDING_MISMATCH")                 # another person or another browser
            _fail(400, "STATE_INVALID", "That sign-in has expired or was already used. Please connect again.")
        try:
            ts = await rt.smart.exchange(body.code, p.verifier, p.nonce, p.pkce)
        except EpicError as e:
            audit("callback", e.code)
            _fail(502, "EXCHANGE_FAILED", "Epic's sandbox didn't complete the sign-in. Please try again.")
        handle, expires = await rt.store.connect(owner, replace(ts, id_token_claims=None))
        audit("connected")
        return JSONResponse({"session": handle, "expires_at": int(expires)}, headers=NO_STORE)

    @r.get("/profile")
    async def profile(user=Depends(user_dep), x_femora_epic_session: str = Header(default="")):
        await require_available()
        owner = owner_of(user.sub)
        c = await rt.store.get(x_femora_epic_session)
        if c and not secrets.compare_digest(c.owner, owner):
            audit("profile", "OWNER_MISMATCH")                    # a handle presented by someone else: same answer
            c = None
        if not c:
            _fail(401, "EPIC_NOT_CONNECTED", "No active Epic connection for this browser. Connect again.")
        if not await rt.store.claim_sync(c, rt.s.sync_interval_s):
            _fail(429, "SYNC_TOO_SOON", f"Records were fetched a moment ago. Try again in {rt.s.sync_interval_s} seconds.")
        await quota("sync", owner, rt.s.syncs_per_user_day, "You've reached today's limit for fetching records.")
        try:
            ts = await rt.store.tokens(c)
        except (KeyError, StoreError):
            _fail(401, "EPIC_NOT_CONNECTED", "No active Epic connection for this browser. Connect again.")
        if ts.expires_at - time.time() < 60:
            try:
                ts = await rt.smart.refresh(ts)
                await rt.store.update_tokens(c, ts)
            except EpicError:
                await rt.store.delete(c)
                audit("sync", "TOKEN_EXPIRED")
                _fail(401, "EPIC_SESSION_EXPIRED", "Your Epic sandbox session has expired. Connect again.")
        fc = FhirClient(rt.s.fhir_base, ts.access_token, rt.http, rt.s.max_pages, rt.s.max_entries)
        try:
            patient, data, outcomes = await fc.collect(ts.patient)
        except EpicError as e:
            if e.status == 401:
                await rt.store.delete(c)
                audit("sync", e.code)
                _fail(401, "EPIC_SESSION_EXPIRED", "Epic no longer accepts this session. Connect again.")
            audit("sync", e.code)
            _fail(502, e.code, "Epic's sandbox did not return the records. Try again shortly.")
        prof = build_profile(patient, data, coverage_dict(outcomes), source_kind="epic-sandbox",
                             source_label="Epic on FHIR developer sandbox (synthetic test patient)",
                             fhir_base=rt.s.fhir_base, organisation="Epic on FHIR sandbox")
        prof["granted_scope"] = ts.scope
        audit("sync", "ok")
        return JSONResponse(prof, headers=NO_STORE)

    @r.post("/disconnect")
    async def disconnect(user=Depends(user_dep)):
        n = await rt.store.erase_owner(owner_of(user.sub))
        audit("disconnected", f"erased_{n['connections']}_{n['pending']}")
        return JSONResponse({"erased": n, "stored_records": 0, "revoke": REVOKE_TEXT}, headers=NO_STORE)

    if operator is not None:
        @r.get("/control", dependencies=[Depends(operator)])
        async def control_get():
            sw = await rt.store.switch(fresh=True)
            return JSONResponse({**sw, **await rt.store.counts()}, headers=NO_STORE)

        @r.post("/control")
        async def control_set(body: ControlBody, who=Depends(operator)):
            erased = 0
            await rt.store.set_switch(body.enabled, who.email)
            if not body.enabled:
                erased = await rt.store.purge_all()
            audit("switch", ("on" if body.enabled else f"off_erased_{erased}"))
            return JSONResponse({"enabled": body.enabled, "connections_erased": erased}, headers=NO_STORE)

    return r
