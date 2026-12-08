"""FEMORA API (Cloud Run). Stateless, scale-to-zero, no database and no model provider in this release.
The Epic sandbox connector (app/epic) keeps short-lived, per-session state in memory only."""
from __future__ import annotations

import json
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from . import logging_setup
from .config import Settings
from .middleware import BodyLimitMiddleware, RateLimiter, RequestContextMiddleware, error
from .epic.config import EpicSettings
from .epic.routes import EpicRuntime, build as build_epic
from .routers import health, muse, ops, population
from .security import google_verifier, operator_dependency


def create_app(settings: Settings | None = None, verifier=google_verifier, epic: EpicSettings | None = None,
               epic_http=None) -> FastAPI:
    settings = settings or Settings.from_env()
    epic = epic or EpicSettings.from_env(settings.environment)
    log = logging_setup.configure()
    app = FastAPI(title="FEMORA API", version=settings.version, docs_url=None, redoc_url=None, openapi_url=None)
    app.state.settings = settings
    app.state.population = json.loads((Path(__file__).parent / "data" / "menopause_population.json").read_text(encoding="utf-8"))

    app.include_router(health.router)
    app.include_router(muse.router)
    app.include_router(population.router)
    operator = operator_dependency(settings, verifier)
    app.include_router(ops.build(operator))
    app.state.epic = EpicRuntime(epic, epic_http)
    app.include_router(build_epic(app.state.epic, operator))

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
