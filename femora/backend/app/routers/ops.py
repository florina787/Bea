from __future__ import annotations

from fastapi import APIRouter, Depends, Request


def build(require_operator) -> APIRouter:
    router = APIRouter(prefix="/v1/ops")

    @router.get("/whoami")
    def whoami(request: Request, principal=Depends(require_operator)) -> dict:
        s = request.app.state.settings
        return {"principal": principal.email, "environment": s.environment, "version": s.version,
                "rate_limit_per_minute": s.rate_limit_per_minute, "max_body_bytes": s.max_body_bytes}

    return router
