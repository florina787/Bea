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


class InferenceStatus(BaseModel):
    mode: Literal["on-device"] = "on-device"
    on_device_models: list[str] = ["Qwen3-4B", "Qwen3-1.7B", "Qwen3-0.6B"]
    hosted_inference_enabled: bool = False
    free_hosted_inference_available: bool = False
    monthly_inference_budget_usd: int = 0
    hosted_request_permitted: bool = False
    local_fallback_recommended: bool = True
    reason: str = "FEMORA's $0 policy: Qwen3 runs in the person's browser (WebGPU). This service never calls a model provider."
