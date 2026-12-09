from __future__ import annotations

from fastapi import APIRouter, Request

router = APIRouter()


@router.get("/healthz", include_in_schema=False)
def liveness() -> dict:
    return {"status": "ok"}


@router.get("/readyz", include_in_schema=False)
def readiness(request: Request) -> dict:
    # Stateless prototype: ready once the app (and its bundled aggregate data) has loaded.
    assert request.app.state.population is not None
    return {"status": "ready"}


@router.get("/v1/health")
def health(request: Request) -> dict:
    s = request.app.state.settings
    return {"status": "ok", "service": "femora-api", "environment": s.environment, "version": s.version,
            "inference": "cloud" if s.cloud_ready else "on-device", "hosted_inference_enabled": s.cloud_ready,
            "budget_usd": s.monthly_inference_budget_usd if s.cloud_ready else 0, "stores_personal_data": False}
