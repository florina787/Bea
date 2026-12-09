"""FEMORA API (Cloud Run). Stateless and scale-to-zero. Hosted inference (the private femora-llm service) is off unless
the kill switch and every setting allow it; FEMORA_ROLE=killswitch serves only the budget kill switch."""
from __future__ import annotations

import json
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

import httpx

from . import killswitch, logging_setup
from .config import Settings
from .leaders import google_id_token_verifier, google_user_dependency
import os

from .quota import FirestoreQuotaStore, MemoryQuotaStore, Quotas
from .llm import IdTokenSource, LlmClient
from .middleware import BodyLimitMiddleware, RateLimiter, RequestContextMiddleware, error
from .routers import health, muse, ops, population
from .security import google_verifier, operator_dependency


def _llm(settings: Settings) -> LlmClient | None:
    if not settings.llm_url or settings.environment == "production":
        return None
    token = None if settings.environment in ("local", "test") else IdTokenSource(settings.llm_url).get
    return LlmClient(settings.llm_url, settings.llm_model, token=token)


def _quota_store(settings: Settings):
    if settings.quota_store != "firestore":
        return MemoryQuotaStore()
    emulator = os.environ.get("FIRESTORE_EMULATOR_HOST", "") if settings.environment in ("local", "test") else ""
    return FirestoreQuotaStore(settings.firestore_project or "femora-local", settings.firestore_database, emulator_host=emulator)


def create_app(settings: Settings | None = None, verifier=google_verifier, leader_verifier=google_id_token_verifier,
               llm: LlmClient | None = None, killswitch_http: httpx.AsyncClient | None = None,
               killswitch_token=killswitch.access_token, quota_store=None) -> FastAPI:
    settings = settings or Settings.from_env()
    log = logging_setup.configure()
    app = FastAPI(title="FEMORA API", version=settings.version, docs_url=None, redoc_url=None, openapi_url=None)
    app.state.settings = settings
    app.state.population = json.loads((Path(__file__).parent / "data" / "menopause_population.json").read_text(encoding="utf-8"))

    app.include_router(health.router)
    if settings.role == "killswitch":
        app.include_router(killswitch.build(settings, verifier, killswitch_http or httpx.AsyncClient(timeout=20), killswitch_token, log))
    else:
        llm = llm or _llm(settings)
        quotas = Quotas(quota_store or _quota_store(settings), settings.per_user_per_minute, settings.per_user_daily,
                        settings.global_daily, settings.monthly_compute_cap_usd, settings.usd_per_second)
        app.state.quotas = quotas
        app.include_router(muse.build(settings, google_user_dependency(settings, leader_verifier), quotas, llm, log))
        app.include_router(population.router)
        app.include_router(ops.build(operator_dependency(settings, verifier), llm, settings.benchmark_daily, log, quotas))

    @app.exception_handler(RequestValidationError)
    async def invalid(request: Request, exc: RequestValidationError):
        # Field locations only; submitted values are never echoed back (they might contain health text).
        fields = sorted({".".join(str(p) for p in e.get("loc", [])[1:]) or "body" for e in exc.errors()})
        return error(422, "INVALID_REQUEST", f"Invalid or unexpected fields: {', '.join(fields)[:300]}", request.state.request_id)

    @app.exception_handler(HTTPException)
    async def http_error(request: Request, exc: HTTPException):
        d = exc.detail if isinstance(exc.detail, dict) else {"code": "HTTP_ERROR", "message": str(exc.detail)}
        return error(exc.status_code, d.get("code", "HTTP_ERROR"), d.get("message", ""), getattr(request.state, "request_id", ""), exc.headers)

    @app.exception_handler(404)
    async def not_found(request: Request, exc):
        return error(404, "NOT_FOUND", "No such endpoint.", getattr(request.state, "request_id", ""))

    # Order: outermost first. CORS answers preflights; context adds IDs/limits/headers; body limit guards parsing.
    app.add_middleware(BodyLimitMiddleware, max_bytes=settings.max_body_bytes)
    app.add_middleware(RequestContextMiddleware, settings=settings, limiter=RateLimiter(settings.rate_limit_per_minute), log=log)
    app.add_middleware(CORSMiddleware, allow_origins=list(settings.allowed_origins), allow_credentials=True,
                       allow_methods=["GET", "POST", "OPTIONS"], allow_headers=["Content-Type", "Authorization", "X-Request-ID"],
                       expose_headers=["X-Request-ID"], max_age=600)
    log.info("startup", extra={"event": "startup", "environment": settings.environment, "version": settings.version})
    return app


app = create_app()
