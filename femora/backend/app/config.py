"""Settings come only from environment variables. There are no API keys: the backend reaches the private model service
with a Google-signed service-to-service token, and people sign in with Google. The leadership allow-list arrives as an
environment variable that Cloud Run fills from Secret Manager; it is never in Git or in Terraform."""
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
    # Cloud inference (Phase C). Off unless FEMORA_HOSTED_INFERENCE=on AND every setting below is present, and
    # never on in production in this phase (a code change and review are needed for that).
    hosted_inference_enabled: bool = False
    monthly_inference_budget_usd: int = 0
    llm_url: str = ""                              # private femora-llm Cloud Run URL
    llm_model: str = "qwen3-vl:2b-instruct"
    llm_runtime: str = "Ollama on Cloud Run (CPU, Montréal)"
    google_client_ids: tuple[str, ...] = ()        # OAuth client ID(s) for "Sign in with Google" (public values)
    leader_allowlist: frozenset[str] = frozenset()  # verified e-mails allowed to use cloud inference
    per_user_daily: int = 60
    global_daily: int = 500
    per_user_per_minute: int = 6
    max_output_tokens: int = 384
    llm_timeout_s: int = 240                       # whole reply; Cloud Run's request timeout is 300 s
    benchmark_daily: int = 6                       # operator benchmark runs per day
    # Persistent limits and the monthly compute meter (app/quota.py). Staging requires Firestore; memory is local only.
    quota_store: str = "memory"                    # memory | firestore
    firestore_project: str = ""
    firestore_database: str = "(default)"
    monthly_compute_cap_usd: float = 10.0          # gross Cloud Run compute for inference, before the free tier; at most 10
    # Montréal (Tier 2) request-based rates, verified 2026-12-08: $0.0000336/vCPU-s, $0.0000035/GiB-s.
    # femora-llm 8 vCPU + 16 GiB = $0.0003248/s; the API relay 1 vCPU + 0.5 GiB = $0.00003535/s.
    usd_per_second: float = 0.0003248 + 0.00003535
    role: str = "api"                              # "api" or "killswitch" (same image, different routes)
    killswitch_service: str = ""                   # projects/…/locations/…/services/femora-llm-staging
    killswitch_member: str = ""                    # serviceAccount:femora-api-runtime@…
    killswitch_push_principal: str = ""            # the Pub/Sub push identity allowed to call the kill switch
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
            hosted_inference_enabled=_hosted_enabled(env),
            monthly_inference_budget_usd=_int("FEMORA_MONTHLY_INFERENCE_BUDGET_USD", 0),
            llm_url=os.environ.get("FEMORA_LLM_URL", "").strip().rstrip("/"),
            llm_model=os.environ.get("FEMORA_LLM_MODEL", "qwen3-vl:2b-instruct"),
            google_client_ids=_list("FEMORA_GOOGLE_CLIENT_IDS"),
            leader_allowlist=frozenset(e.lower() for e in _emails(os.environ.get("FEMORA_LEADER_ALLOWLIST", ""))),
            per_user_daily=_int("FEMORA_PER_USER_DAILY", 60),
            global_daily=_int("FEMORA_GLOBAL_DAILY", 500),
            per_user_per_minute=_int("FEMORA_PER_USER_PER_MINUTE", 6),
            max_output_tokens=min(_int("FEMORA_MAX_OUTPUT_TOKENS", 384), 512),
            llm_timeout_s=min(_int("FEMORA_LLM_TIMEOUT_S", 240), 280),
            benchmark_daily=_int("FEMORA_BENCHMARK_DAILY", 6),
            quota_store=os.environ.get("FEMORA_QUOTA_STORE", "memory"),
            firestore_project=os.environ.get("FEMORA_FIRESTORE_PROJECT", ""),
            firestore_database=os.environ.get("FEMORA_FIRESTORE_DATABASE", "(default)"),
            monthly_compute_cap_usd=min(_float("FEMORA_MONTHLY_COMPUTE_CAP_USD", 10.0), 10.0),
            role=os.environ.get("FEMORA_ROLE", "api"),
            killswitch_service=os.environ.get("FEMORA_KILLSWITCH_SERVICE", ""),
            killswitch_member=os.environ.get("FEMORA_KILLSWITCH_MEMBER", ""),
            killswitch_push_principal=os.environ.get("FEMORA_KILLSWITCH_PUSH_PRINCIPAL", "").lower(),
        )

    @property
    def cloud_ready(self) -> bool:
        """Every condition for cloud inference, checked on each request (the kill switch is the first)."""
        persistent = self.quota_store == "firestore" and bool(self.firestore_project)
        return (self.hosted_inference_enabled and self.environment != "production" and bool(self.llm_url)
                and bool(self.google_client_ids) and bool(self.leader_allowlist) and self.monthly_compute_cap_usd > 0
                and (persistent or self.environment in ("local", "test")))


def _float(name: str, default: float) -> float:
    try:
        return float(os.environ.get(name, default))
    except ValueError:
        return default


def _emails(raw: str) -> list[str]:
    return [x.strip() for x in raw.replace(",", "\n").splitlines() if "@" in x.strip()]


def _hosted_enabled(env: str) -> bool:
    """The inference kill switch. Production can't be switched on in this phase, whatever the environment says."""
    return env != "production" and os.environ.get("FEMORA_HOSTED_INFERENCE", "off").strip().lower() == "on"
