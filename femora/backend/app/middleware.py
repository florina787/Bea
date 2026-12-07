"""Request IDs, payload limits, rate limiting, security headers and privacy-safe access logs."""
from __future__ import annotations

import hashlib
import logging
import threading
import time
import uuid
from collections import deque

from starlette.middleware.base import BaseHTTPMiddleware, RequestResponseEndpoint
from starlette.requests import Request
from starlette.responses import JSONResponse, Response
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from .config import Settings

SECURITY_HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "X-Frame-Options": "DENY",
    "Cache-Control": "no-store",
    "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
    "Strict-Transport-Security": "max-age=31536000",
}


def error(status: int, code: str, message: str, request_id: str, headers: dict | None = None) -> JSONResponse:
    return JSONResponse({"error": {"code": code, "message": message, "request_id": request_id}}, status_code=status, headers=headers)


def client_ip(request: Request, hops: int) -> str:
    xff = [p.strip() for p in request.headers.get("x-forwarded-for", "").split(",") if p.strip()]
    if xff and hops > 0:
        return xff[-hops] if len(xff) >= hops else xff[0]
    return request.client.host if request.client else "unknown"


class BodyLimitMiddleware:
    """Rejects bodies over the limit, whether or not Content-Length is sent. The body is read (up to the limit)
    before the application sees it, so chunked uploads can't bypass the cap."""

    def __init__(self, app: ASGIApp, max_bytes: int):
        self.app, self.max = app, max_bytes

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or scope["method"] in ("GET", "HEAD", "OPTIONS"):
            return await self.app(scope, receive, send)
        headers = dict(scope.get("headers") or [])
        cl = headers.get(b"content-length")
        too_large = error(413, "PAYLOAD_TOO_LARGE", f"Request bodies are limited to {self.max} bytes.", uuid.uuid4().hex)
        if cl is not None and (not cl.isdigit() or int(cl) > self.max):
            return await too_large(scope, receive, send)
        chunks, seen, more = [], 0, True
        while more:
            msg = await receive()
            if msg["type"] == "http.disconnect":
                return
            body = msg.get("body", b"")
            seen += len(body)
            if seen > self.max:
                return await too_large(scope, receive, send)
            chunks.append(body)
            more = msg.get("more_body", False)
        replayed = False

        async def replay() -> Message:
            nonlocal replayed
            if not replayed:
                replayed = True
                return {"type": "http.request", "body": b"".join(chunks), "more_body": False}
            return await receive()

        await self.app(scope, replay, send)


class RateLimiter:
    """Sliding one-minute window per client. In-memory, so it's per instance; max_instances=1 makes it global
    for this prototype. Cloud Run still bills for rejected requests, so the spend cap is the real backstop."""

    def __init__(self, per_minute: int):
        self.per_minute = per_minute
        self._hits: dict[str, deque[float]] = {}
        self._lock = threading.Lock()

    def allow(self, key: str, now: float | None = None) -> tuple[bool, int]:
        now = time.monotonic() if now is None else now
        with self._lock:
            q = self._hits.setdefault(key, deque())
            while q and now - q[0] > 60:
                q.popleft()
            if len(q) >= self.per_minute:
                return False, int(60 - (now - q[0])) + 1
            q.append(now)
            if len(self._hits) > 10_000:  # bound memory
                for k in [k for k, v in self._hits.items() if not v][:5_000]:
                    self._hits.pop(k, None)
            return True, 0


class RequestContextMiddleware(BaseHTTPMiddleware):
    def __init__(self, app: ASGIApp, settings: Settings, limiter: RateLimiter, log: logging.Logger):
        super().__init__(app)
        self.settings, self.limiter, self.log = settings, limiter, log

    async def dispatch(self, request: Request, call_next: RequestResponseEndpoint) -> Response:
        incoming = request.headers.get("x-request-id", "")
        rid = incoming if incoming.replace("-", "").isalnum() and 8 <= len(incoming) <= 64 else uuid.uuid4().hex
        request.state.request_id = rid
        start = time.perf_counter()
        ip = client_ip(request, self.settings.trusted_proxy_hops)
        # Liveness/readiness probes come from the platform and must never be rate limited.
        if request.url.path not in ("/healthz", "/readyz") and request.method != "OPTIONS":
            ok, retry = self.limiter.allow(ip)
            if not ok:
                resp: Response = error(429, "RATE_LIMITED", "Too many requests. Please slow down.", rid, {"Retry-After": str(retry)})
                return self._finish(request, resp, rid, start, ip)
        try:
            resp = await call_next(request)
        except Exception:  # noqa: BLE001
            self.log.exception("unhandled error", extra={"request_id": rid, "event": "unhandled"})
            resp = error(500, "INTERNAL", "Something went wrong. Nothing was stored.", rid)
        return self._finish(request, resp, rid, start, ip)

    def _finish(self, request: Request, resp: Response, rid: str, start: float, ip: str) -> Response:
        for k, v in SECURITY_HEADERS.items():
            resp.headers.setdefault(k, v)
        resp.headers["X-Request-ID"] = rid
        route = getattr(request.scope.get("route"), "path", "unmatched")
        # Only route templates, status and timing are logged. IPs are hashed into coarse buckets.
        self.log.info("request", extra={"request_id": rid, "method": request.method, "route": route, "status": resp.status_code,
                                        "latency_ms": round((time.perf_counter() - start) * 1000, 1),
                                        "client_bucket": hashlib.sha256(ip.encode()).hexdigest()[:8]})
        return resp
