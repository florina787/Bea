"""Request/response models. Unknown fields are rejected; every string and list has a bound."""
from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class Turn(Strict):
    role: Literal["user", "assistant"]
    text: str = Field(max_length=4000)


class Grounding(Strict):
    title: str = Field(max_length=200)
    text: str = Field(max_length=4000)
    sources: list[str] = Field(default_factory=list, max_length=10)


class MuseRequest(Strict):
    """Mirrors the frontend ProviderRequest contract (femora/web/src/muse/providers/types.ts).
    No model id, temperature or database instruction is accepted from the browser."""
    system: str = Field(max_length=4000)
    summary: str = Field(default="", max_length=2000)
    recent: list[Turn] = Field(default_factory=list, max_length=12)
    grounding: list[Grounding] = Field(default_factory=list, max_length=4)
    draft: str = Field(max_length=4000)
    followUp: str | None = Field(default=None, max_length=400)
    # "rewrite": improve a reviewed draft (numbers must come from the request). "open": the reviewed library has no
    # answer, so the model answers in its own words; doses and links are refused, and the UI labels it "not reviewed".
    mode: Literal["rewrite", "open"] = "rewrite"


class InferenceStatus(BaseModel):
    mode: Literal["on-device", "cloud"] = "on-device"
    on_device_models: list[str] = ["Qwen3-4B", "Qwen3-1.7B", "Qwen3-0.6B"]
    hosted_inference_enabled: bool = False
    free_hosted_inference_available: bool = False
    monthly_inference_budget_usd: int = 0
    hosted_request_permitted: bool = False
    local_fallback_recommended: bool = True
    sign_in_required: bool = False
    cloud_model: str | None = None
    cloud_runtime: str | None = None
    reason: str = "Hosted inference is switched off: Muse runs on this device. This service calls no model."


class BenchmarkRequest(Strict):
    concurrency: Literal[1, 2, 4] = 1
    prompt: Literal["short", "typical", "long", "cancel"] = "typical"
