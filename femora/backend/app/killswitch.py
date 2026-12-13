"""The automatic kill switch (FEMORA_ROLE=killswitch, a separate private Cloud Run service from the same image).

The $10 budget publishes to Pub/Sub, which pushes each notification here with a Google-signed OIDC token. When the
reported cost reaches the budget, this removes the API runtime's roles/run.invoker binding from femora-llm-staging, so
the backend can no longer reach the model. It only ever removes; restoring access takes a reviewed `terraform apply`.
Its service account holds a custom role with exactly run.services.getIamPolicy and run.services.setIamPolicy on that
one service."""
from __future__ import annotations

import asyncio
import base64
import json
import logging
from typing import Callable

import httpx
from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import Response

from .config import Settings

RUN_API = "https://run.googleapis.com/v2/"


def access_token() -> str:
    import google.auth
    from google.auth.transport.requests import Request as GRequest
    creds, _ = google.auth.default(scopes=["https://www.googleapis.com/auth/cloud-platform"])
    creds.refresh(GRequest())
    return creds.token


def over_budget(msg: dict) -> bool:
    """Budget notification format: costAmount, budgetAmount, alertThresholdExceeded (a fraction)."""
    try:
        cost, budget = float(msg.get("costAmount", 0)), float(msg.get("budgetAmount", 0))
        threshold = float(msg.get("alertThresholdExceeded", 0))
    except (TypeError, ValueError):
        return False
    return (budget > 0 and cost >= budget) or threshold >= 1.0


async def revoke(http: httpx.AsyncClient, token: str, service: str, member: str) -> bool:
    """Removes `member` from roles/run.invoker on `service`. Returns True if a binding was removed."""
    h = {"Authorization": f"Bearer {token}"}
    for _ in range(3):   # retry on an etag conflict
        r = await http.get(f"{RUN_API}{service}:getIamPolicy", headers=h)
        r.raise_for_status()
        policy = r.json()
        changed = False
        for b in policy.get("bindings", []):
            if b.get("role") == "roles/run.invoker" and member in b.get("members", []):
                b["members"] = [m for m in b["members"] if m != member]
                changed = True
        if not changed:
            return False
        policy["bindings"] = [b for b in policy.get("bindings", []) if b.get("members")]
        r = await http.post(f"{RUN_API}{service}:setIamPolicy", headers=h, json={"policy": policy})
        if r.status_code == 409:
            continue
        r.raise_for_status()
        return True
    raise RuntimeError("setIamPolicy kept conflicting")


def build(settings: Settings, verifier: Callable[[str, str], dict], http: httpx.AsyncClient,
          token: Callable[[], str], log: logging.Logger) -> APIRouter:
    router = APIRouter(prefix="/v1/killswitch")

    def check_push(request: Request) -> None:
        header = request.headers.get("authorization", "")
        if not header.lower().startswith("bearer ") or not settings.auth_audiences or not settings.killswitch_push_principal:
            raise HTTPException(401, {"code": "UNAUTHENTICATED", "message": "A Google-signed token is required."})
        tok = header.split(" ", 1)[1].strip()
        for aud in settings.auth_audiences:
            try:
                claims = verifier(tok, aud)
            except Exception:  # noqa: BLE001
                continue
            if claims.get("email_verified") and str(claims.get("email", "")).lower() == settings.killswitch_push_principal:
                return
            break
        raise HTTPException(403, {"code": "FORBIDDEN", "message": "Not the budget push identity."})

    @router.post("/budget")
    async def budget(request: Request) -> Response:
        check_push(request)
        rid = request.state.request_id
        try:
            envelope = await request.json()
            msg = json.loads(base64.b64decode(envelope["message"]["data"]))
        except Exception:  # noqa: BLE001 — malformed: acknowledge so Pub/Sub doesn't retry forever
            log.info("killswitch", extra={"event": "killswitch_ignored", "request_id": rid, "code": "MALFORMED"})
            return Response(status_code=204)
        if not over_budget(msg):
            log.info("killswitch", extra={"event": "killswitch_checked", "request_id": rid, "code": "UNDER_BUDGET"})
            return Response(status_code=204)
        if not settings.killswitch_service or not settings.killswitch_member:
            log.error("killswitch", extra={"event": "killswitch_failed", "request_id": rid, "code": "NOT_CONFIGURED"})
            raise HTTPException(500, {"code": "NOT_CONFIGURED", "message": "Kill switch target isn't configured."})
        removed = await revoke(http, await asyncio.to_thread(token), settings.killswitch_service, settings.killswitch_member)
        log.warning("killswitch", extra={"event": "killswitch_fired", "request_id": rid, "code": "REVOKED" if removed else "ALREADY_REVOKED"})
        return Response(status_code=204)

    return router
