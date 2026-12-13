"""FEMORA API (Cloud Run). Scale-to-zero. Hosted inference (the private femora-llm service) is off unless the kill
switch and every setting allow it; FEMORA_ROLE=killswitch serves only the budget kill switch. The Epic sandbox connector
(app/epic) keeps short-lived connection state in Firestore (tokens sealed by Cloud KMS) so it survives restarts and is
shared by every instance; in local/test it uses memory instead."""
from __future__ import annotations

import json
import os
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

import httpx

from . import killswitch, logging_setup
from .config import Settings
from .leaders import google_id_token_verifier, google_user_dependency
from .quota import FirestoreQuotaStore, MemoryQuotaStore, Quotas
from .llm import IdTokenSource, LlmClient
from .middleware import BodyLimitMiddleware, RateLimiter, RequestContextMiddleware, error
from .epic.config import EpicSettings
from .epic.docs import FirestoreDocs, MemoryDocs, google_token_source
from .epic.routes import EpicRuntime, build as build_epic
from .epic.sealer import KmsSealer, LocalSealer
from .epic.store import EpicStore
from .signin import google_id_token_verifier as epic_id_token_verifier, user_dependency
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


def _epic_store(epic: EpicSettings, docs=None, sealer=None) -> EpicStore:
    """Firestore + KMS when configured; memory + a per-process key otherwise (refused outside local/test by
    EpicSettings.problems(), so the connector reports itself not ready instead of silently losing state)."""
    http = httpx.AsyncClient(timeout=httpx.Timeout(10, connect=5), follow_redirects=False)
    token = None
    if docs is None and epic.store == "firestore" and epic.firestore_project:
        emulator = os.environ.get("FIRESTORE_EMULATOR_HOST", "")
        if emulator and epic.environment in ("local", "test"):
            docs = FirestoreDocs(epic.firestore_project, epic.firestore_database, http, lambda: "owner", host=f"http://{emulator}")
        else:
            token = google_token_source()
            docs = FirestoreDocs(epic.firestore_project, epic.firestore_database, http, token)
    if sealer is None and epic.kms_key:
        sealer = KmsSealer(epic.kms_key, http, token or google_token_source())
    return EpicStore(docs or MemoryDocs(), sealer or LocalSealer(), epic.session_ttl_s)


def create_app(settings: Settings | None = None, verifier=google_verifier, leader_verifier=google_id_token_verifier,
               llm: LlmClient | None = None, killswitch_http: httpx.AsyncClient | None = None,
               killswitch_token=killswitch.access_token, quota_store=None, epic: EpicSettings | None = None,
               epic_http=None, user_verifier=epic_id_token_verifier, epic_docs=None, epic_sealer=None) -> FastAPI:
    settings = settings or Settings.from_env()
    epic = epic or EpicSettings.from_env(settings.environment)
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
        operator = operator_dependency(settings, verifier)
        app.include_router(ops.build(operator, llm, settings.benchmark_daily, log, quotas))
        app.state.epic = EpicRuntime(epic, _epic_store(epic, epic_docs, epic_sealer) if epic.enabled else
                                     EpicStore(epic_docs or MemoryDocs(), epic_sealer or LocalSealer(), epic.session_ttl_s), epic_http)
        users = user_dependency(epic.google_client_ids, epic.allowlist, user_verifier)
        app.include_router(build_epic(app.state.epic, users, operator))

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
                       allow_methods=["GET", "POST", "OPTIONS"], allow_headers=["Content-Type", "Authorization", "X-Request-ID", "X-Femora-Epic-Session"],
                       expose_headers=["X-Request-ID"], max_age=600)
    log.info("startup", extra={"event": "startup", "environment": settings.environment, "version": settings.version})
    return app


app = create_app()
