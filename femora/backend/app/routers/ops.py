"""Operator endpoints (Google-signed ID token, allow-listed service accounts only)."""
from __future__ import annotations

import asyncio
import logging
import time

from fastapi import APIRouter, Depends, HTTPException, Request

from ..limits import DailyCounter
from ..quota import Quotas
from ..llm import LlmClient, LlmError
from ..schemas import BenchmarkRequest

# Synthetic prompts only: no person's text is ever used for a benchmark.
_KNOWLEDGE = ("Hot flushes are sudden feelings of heat, often with sweating and a fast heartbeat. They are common in "
              "perimenopause and usually last a few minutes. Layered clothing, a cool bedroom and avoiding personal "
              "triggers can help. A clinician can discuss treatment options.")
PROMPTS = {
    "short": [{"role": "system", "content": "Answer in one sentence."}, {"role": "user", "content": "What is a hot flush?"}],
    "typical": [{"role": "system", "content": "Rewrite this draft warmly in about 120 words, adding no facts:\n" + _KNOWLEDGE},
                {"role": "user", "content": "I keep waking up hot at night. What is going on?"}],
    "long": [{"role": "system", "content": "Rewrite this draft warmly in about 300 words, adding no facts:\n" + _KNOWLEDGE * 3},
             {"role": "user", "content": "Can you explain hot flushes in detail?"}],
}
PROMPTS["cancel"] = PROMPTS["long"]


async def _one(llm: LlmClient, prompt: str, max_tokens: int, deadline: float, quotas: Quotas | None) -> dict:
    start = time.perf_counter()
    try:
        async for kind, value in llm.stream_chat(PROMPTS[prompt], max_tokens, deadline_s=deadline):
            if kind == "delta" and prompt == "cancel":
                return {"ok": True, "cancelled_after_ms": round((time.perf_counter() - start) * 1000, 1)}
            if kind == "done":
                return {"ok": True, **value.public()}
        return {"ok": False, "code": "MODEL_STREAM_ENDED"}
    except LlmError as e:
        return {"ok": False, "code": e.code, "total_ms": round((time.perf_counter() - start) * 1000, 1)}
    finally:
        if quotas:
            await quotas.record(time.perf_counter() - start)   # benchmarks count against the monthly meter too


def build(require_operator, llm: LlmClient | None = None, benchmark_daily: int = 6, log: logging.Logger | None = None,
          quotas: Quotas | None = None) -> APIRouter:
    router = APIRouter(prefix="/v1/ops")
    runs = DailyCounter(benchmark_daily)

    @router.get("/whoami")
    def whoami(request: Request, principal=Depends(require_operator)) -> dict:
        s = request.app.state.settings
        return {"principal": principal.email, "environment": s.environment, "version": s.version,
                "rate_limit_per_minute": s.rate_limit_per_minute, "max_body_bytes": s.max_body_bytes,
                "hosted_inference_enabled": s.cloud_ready}

    @router.post("/benchmark")
    async def benchmark(body: BenchmarkRequest, request: Request, principal=Depends(require_operator)) -> dict:
        s = request.app.state.settings
        if llm is None or s.environment == "production":
            raise HTTPException(503, {"code": "MODEL_NOT_CONFIGURED", "message": "No private model is configured here."})
        if quotas is None or not await quotas.budget_left():
            raise HTTPException(429, {"code": "MONTHLY_BUDGET_REACHED", "message": "This month's inference budget is used up (or the meter is unavailable)."})
        if not runs.take():
            raise HTTPException(429, {"code": "BENCHMARK_DAILY_LIMIT", "message": "Today's benchmark runs are used up."})
        wall = time.perf_counter()
        results = await asyncio.gather(*(_one(llm, body.prompt, s.max_output_tokens, s.llm_timeout_s, quotas) for _ in range(body.concurrency)))
        out = {"prompt": body.prompt, "concurrency": body.concurrency, "wall_ms": round((time.perf_counter() - wall) * 1000, 1),
               "results": results, "model": s.llm_model}
        try:
            ps, ver = await llm.ps(), await llm.version()
            out["loaded"] = [{"name": m.get("name"), "size_bytes": m.get("size"), "size_vram_bytes": m.get("size_vram"),
                              "context": m.get("context_length")} for m in ps.get("models", [])]
            out["ollama_version"] = ver.get("version")
        except Exception:  # noqa: BLE001 — diagnostics are optional
            out["loaded"] = None
        if log:
            log.info("benchmark", extra={"event": "benchmark", "request_id": request.state.request_id, "concurrency": body.concurrency,
                                         "code": "ok" if all(r["ok"] for r in results) else "partial"})
        return out

    return router
