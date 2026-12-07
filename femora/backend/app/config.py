"""Settings come only from environment variables. Nothing secret is needed: there are no API keys."""
from __future__ import annotations

import os
from dataclasses import dataclass, field


def _list(name: str, default: str = "") -> tuple[str, ...]:
    return tuple(x.strip().rstrip("/") for x in os.environ.get(name, default).split(",") if x.strip())


def _int(name: str, default: int) -> int:
    try:
        return int(os.environ.get(name, default))
    except ValueError:
        return default


@dataclass(frozen=True)
class Settings:
    environment: str = "local"                     # local | staging | production
    version: str = "dev"                           # image tag / git SHA, set by CI
    allowed_origins: tuple[str, ...] = ("https://florina787.github.io",)
    # Google-signed ID tokens accepted for operator endpoints (e.g. the CI smoke test).
    auth_audiences: tuple[str, ...] = ()           # the service URL(s)
    operator_principals: tuple[str, ...] = ()      # service-account / user e-mails allowed to call /v1/ops/*
    max_body_bytes: int = 16_384
    rate_limit_per_minute: int = 60                # per client IP, per instance
    hosted_inference_enabled: bool = False         # $0 policy: always False in this release
    monthly_inference_budget_usd: int = 0
    trusted_proxy_hops: int = 1                    # Cloud Run's front end adds one X-Forwarded-For hop
    extra: dict = field(default_factory=dict)

    @classmethod
    def from_env(cls) -> "Settings":
        env = os.environ.get("FEMORA_ENV", "local")
        default_origins = "https://florina787.github.io"
        if env in ("local", "staging"):
            default_origins += ",http://localhost:5174,http://127.0.0.1:5174,http://127.0.0.1:4173"
        return cls(
            environment=env,
            version=os.environ.get("FEMORA_VERSION", "dev"),
            allowed_origins=_list("FEMORA_ALLOWED_ORIGINS", default_origins),
            auth_audiences=_list("FEMORA_AUTH_AUDIENCES"),
            operator_principals=_list("FEMORA_OPERATOR_PRINCIPALS"),
            max_body_bytes=_int("FEMORA_MAX_BODY_BYTES", 16_384),
            rate_limit_per_minute=_int("FEMORA_RATE_LIMIT_PER_MINUTE", 60),
            # Hard-wired off: the $0 policy forbids hosted inference. Changing this needs a code change and review.
            hosted_inference_enabled=False,
            monthly_inference_budget_usd=0,
        )
