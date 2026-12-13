"""Muse endpoints.

/v1/muse/status is public and carries no personal data. /v1/muse/respond streams a reply from the private model only
when every condition holds, in this order: the kill switch (FEMORA_HOSTED_INFERENCE=on, never in production), the
configuration, a verified Google sign-in (any Google account with a verified e-mail; there is no allow-list), and the
usage limits. Otherwise it answers with a
structured error and Muse uses its on-device or local engine. Conversation text is never stored or logged: logs carry
the request id, status, timings, token counts and a per-instance salted hash of the user id."""
from __future__ import annotations

import asyncio
import json
import logging
import time
from typing import AsyncIterator

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse, StreamingResponse

from ..config import Settings
from ..inference import SentenceGate, Ungrounded, Unsafe, allowed_numbers, messages_for
from ..quota import Quotas
from ..llm import LlmClient, LlmError, Stats
from ..schemas import InferenceStatus, MuseRequest

DISABLED = {"code": "FREE_INFERENCE_UNAVAILABLE",
            "message": "Hosted inference is switched off. Muse uses the on-device model or its local knowledge engine."}
SSE_HEADERS = {"Cache-Control": "no-store", "X-Accel-Buffering": "no"}


def _sse(event: str, data: dict) -> bytes:
    return f"event: {event}\ndata: {json.dumps(data, separators=(',', ':'))}\n\n".encode()


def _fallback(status: int, code: str, message: str, rid: str, retry_after: int | None = None) -> JSONResponse:
    headers = {"Retry-After": str(retry_after)} if retry_after else None
    return JSONResponse(status_code=status, headers=headers,
                        content={"error": {"code": code, "message": message, "request_id": rid, "fallback": "local"}})


def status_for(settings: Settings) -> InferenceStatus:
    if not settings.cloud_ready:
        return InferenceStatus()
    return InferenceStatus(mode="cloud", hosted_inference_enabled=True, hosted_request_permitted=True,
                           local_fallback_recommended=False, sign_in_required=True, cloud_model=settings.llm_model,
                           cloud_runtime=settings.llm_runtime,
                           reason="Anyone signed in with Google may use the private cloud model, within daily usage limits. "
                                  "Muse falls back to this device if it is unavailable.")


def build(settings: Settings, require_user, quotas: Quotas, llm: LlmClient | None, log: logging.Logger) -> APIRouter:
    router = APIRouter(prefix="/v1/muse")
    pending: set[asyncio.Task] = set()

    def charge(seconds: float) -> None:
        # Scheduled as its own task so it completes even when the reply was cancelled by a disconnect.
        t = asyncio.get_running_loop().create_task(quotas.record(seconds))
        pending.add(t)
        t.add_done_callback(pending.discard)

    @router.get("/status", response_model=InferenceStatus)
    def status() -> InferenceStatus:
        return status_for(settings)

    warm_state: dict[str, float | None] = {"at": None}   # None: never woken by this instance

    @router.post("/warm", status_code=202)
    async def warm(request: Request):
        """Starts the private model's instance while she types, so her first reply doesn't wait for a cold start.
        Sign-in is required (no anonymous wake-ups); nothing is generated and no quota is used. At most one wake-up
        call per API instance per minute reaches the model service."""
        rid = request.state.request_id
        if not settings.cloud_ready or llm is None:
            return _fallback(503, DISABLED["code"], DISABLED["message"], rid)
        require_user(request)
        now = time.monotonic()
        last = warm_state["at"]
        if last is not None and now - last < 60:
            return JSONResponse(status_code=202, content={"warming": False, "recent": True})
        warm_state["at"] = now

        async def ping() -> None:
            try:
                await llm.version()     # any request starts the instance; its entrypoint loads the model
            except Exception:           # noqa: BLE001 - a failed wake-up only means the first reply is slower
                warm_state["at"] = None
        t = asyncio.get_running_loop().create_task(ping())
        pending.add(t)
        t.add_done_callback(pending.discard)
        log.info("inference", extra={"event": "warm", "request_id": rid})
        return JSONResponse(status_code=202, content={"warming": True})

    @router.post("/respond")
    async def respond(body: MuseRequest, request: Request):
        rid = request.state.request_id
        if not settings.cloud_ready or llm is None:
            del body
            return _fallback(503, DISABLED["code"], DISABLED["message"], rid)
        user = require_user(request)          # raises 401/403/503 before any model work
        denied = await quotas.acquire(user.sub)
        if denied:
            log.info("inference", extra={"event": "inference_denied", "request_id": rid, "code": denied.code, "user_bucket": user.bucket})
            return _fallback(503 if denied.code == "QUOTA_UNAVAILABLE" else 429, denied.code, denied.message, rid, denied.retry_after)
        allowed = allowed_numbers(body)
        open_answer = body.mode == "open"
        messages = messages_for(body)
        del body

        async def stream() -> AsyncIterator[bytes]:
            gate, stats, outcome, chars = SentenceGate(allowed, open_answer), Stats(), "client_closed", 0
            started = time.monotonic()
            try:
                yield _sse("meta", {"request_id": rid, "model": settings.llm_model})
                async for kind, value in llm.stream_chat(messages, settings.max_output_tokens, deadline_s=settings.llm_timeout_s):
                    if kind == "delta":
                        for sentence in gate.feed(value):
                            chars += len(sentence)
                            yield _sse("delta", {"text": sentence})
                    else:
                        stats = value
                        for sentence in gate.finish():
                            chars += len(sentence)
                            yield _sse("delta", {"text": sentence})
                if not chars:
                    outcome = "MODEL_EMPTY"
                    yield _sse("error", {"code": "MODEL_EMPTY", "message": "The cloud model returned nothing.", "fallback": "local"})
                else:
                    outcome = "ok"
                    yield _sse("done", {"stats": stats.public()})
            except Ungrounded:
                outcome = "NUMBER_NOT_IN_EVIDENCE"
                yield _sse("error", {"code": outcome, "message": "The cloud reply included a number that isn't in FEMORA's reviewed knowledge, so it wasn't used.", "fallback": "local"})
            except Unsafe:
                outcome = "DOSE_OR_LINK_NOT_ALLOWED"
                yield _sse("error", {"code": outcome, "message": "The cloud answer included a medicine dose or a link, so it wasn't used.", "fallback": "local"})
            except LlmError as e:
                outcome = e.code
                yield _sse("error", {"code": e.code, "message": "The cloud model couldn't answer. Muse will answer on this device.", "fallback": "local"})
            finally:
                charge(time.monotonic() - started)
                quotas.release(user.sub)
                log.info("inference", extra={"event": "inference", "request_id": rid, "code": outcome, "mode": "open" if open_answer else "rewrite", "user_bucket": user.bucket,
                                             "sentences": gate.released, "chars_out": chars, **{k: v for k, v in stats.public().items() if k != "done_reason"}})

        return StreamingResponse(stream(), media_type="text/event-stream", headers=SSE_HEADERS)

    return router
