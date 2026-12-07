from __future__ import annotations

from fastapi import APIRouter, Request

router = APIRouter(prefix="/v1/population")


@router.get("/menopause-timing")
def menopause_timing(request: Request) -> dict:
    """Architecture input 1 (population knowledge): public-domain aggregates only, marked not_individual."""
    return request.app.state.population
