from __future__ import annotations

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse

from ..schemas import InferenceStatus, MuseRequest

router = APIRouter(prefix="/v1/muse")


@router.get("/status", response_model=InferenceStatus)
def status() -> InferenceStatus:
    return InferenceStatus()


@router.post("/respond")
def respond(body: MuseRequest, request: Request) -> JSONResponse:
    """The frontend's backend provider calls this only if a backend URL is configured AND the person allowed hosted
    replies. Under the $0 policy there is no hosted model, so the request is validated, discarded (never stored
    or logged) and answered with a structured error; Muse then uses its on-device or local engine."""
    del body
    return JSONResponse(status_code=503, content={"error": {"code": "FREE_INFERENCE_UNAVAILABLE",
        "message": "Hosted inference is disabled under FEMORA's $0 policy. Muse uses the on-device model or its local knowledge engine.",
        "request_id": request.state.request_id, "fallback": "local"}})
