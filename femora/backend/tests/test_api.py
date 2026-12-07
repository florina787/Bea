import json
import logging

from app.config import Settings
from app.middleware import RateLimiter, client_ip

from .conftest import AUD, ORIGIN, make

VALID = {"system": "You are Muse.", "summary": "", "recent": [{"role": "user", "text": "I have hot flushes at night"}],
         "grounding": [{"title": "Hot flushes", "text": "Common in perimenopause.", "sources": ["nhs"]}], "draft": "Hot flushes are common."}


# --- health, readiness, status -------------------------------------------------------------------------------
def test_liveness_and_readiness(client):
    assert client.get("/healthz").json() == {"status": "ok"}
    assert client.get("/readyz").json() == {"status": "ready"}


def test_health_reports_zero_budget_and_no_personal_data(client):
    r = client.get("/v1/health")
    j = r.json()
    assert r.status_code == 200 and j["budget_usd"] == 0 and j["hosted_inference_enabled"] is False
    assert j["stores_personal_data"] is False and j["inference"] == "on-device"
    assert r.headers["x-request-id"]


def test_muse_status_never_permits_hosted_requests(client):
    j = client.get("/v1/muse/status").json()
    assert j["mode"] == "on-device" and j["hosted_request_permitted"] is False and j["free_hosted_inference_available"] is False
    assert j["local_fallback_recommended"] is True and "Qwen3-4B" in j["on_device_models"]


def test_hosted_inference_cannot_be_enabled_by_environment(monkeypatch):
    monkeypatch.setenv("FEMORA_HOSTED_INFERENCE_ENABLED", "true")
    monkeypatch.setenv("MONTHLY_INFERENCE_BUDGET_USD", "500")
    s = Settings.from_env()
    assert s.hosted_inference_enabled is False and s.monthly_inference_budget_usd == 0


# --- Muse respond: validated, never forwarded ------------------------------------------------------------------
def test_respond_returns_structured_fallback(client):
    r = client.post("/v1/muse/respond", json=VALID, headers={"Origin": ORIGIN})
    assert r.status_code == 503
    e = r.json()["error"]
    assert e["code"] == "FREE_INFERENCE_UNAVAILABLE" and e["fallback"] == "local" and e["request_id"]


def test_respond_rejects_unknown_fields_like_model_or_db_instructions(client):
    for extra in ({"model": "gpt-big"}, {"temperature": 2}, {"sql": "select * from users"}):
        r = client.post("/v1/muse/respond", json={**VALID, **extra})
        assert r.status_code == 422 and r.json()["error"]["code"] == "INVALID_REQUEST"


def test_validation_errors_never_echo_submitted_text(client):
    r = client.post("/v1/muse/respond", json={**VALID, "recent": [{"role": "doctor", "text": "my HIV test was positive"}]})
    assert r.status_code == 422 and "HIV" not in r.text


def test_invalid_types_and_missing_fields(client):
    assert client.post("/v1/muse/respond", json={"system": 1}).status_code == 422
    assert client.post("/v1/muse/respond", content=b"not json", headers={"Content-Type": "application/json"}).status_code == 422


# --- payload limits ------------------------------------------------------------------------------------------
def test_oversized_body_rejected_by_content_length(client):
    r = client.post("/v1/muse/respond", content=b"x" * 20_000, headers={"Content-Type": "application/json"})
    assert r.status_code == 413 and r.json()["error"]["code"] == "PAYLOAD_TOO_LARGE"


def test_oversized_chunked_body_rejected():
    c = make(max_body_bytes=1000)
    r = c.post("/v1/muse/respond", content=iter([b"{" + b" " * 600, b" " * 600 + b"}"]), headers={"Content-Type": "application/json"})
    assert r.status_code == 413


def test_field_length_limits(client):
    assert client.post("/v1/muse/respond", json={**VALID, "draft": "a" * 4001}).status_code == 422


# --- rate limiting -------------------------------------------------------------------------------------------
def test_rate_limit_returns_429_with_retry_after():
    c = make(rate_limit_per_minute=3)
    codes = [c.get("/v1/health").status_code for _ in range(4)]
    assert codes == [200, 200, 200, 429]
    r = c.get("/v1/health")
    assert r.json()["error"]["code"] == "RATE_LIMITED" and int(r.headers["retry-after"]) >= 1


def test_probes_are_never_rate_limited():
    c = make(rate_limit_per_minute=1)
    assert all(c.get("/healthz").status_code == 200 for _ in range(5))


def test_rate_limiter_window_and_keys():
    rl = RateLimiter(2)
    assert rl.allow("a", 0)[0] and rl.allow("a", 1)[0] and not rl.allow("a", 2)[0]
    assert rl.allow("b", 2)[0]
    assert rl.allow("a", 62)[0]


def test_client_ip_uses_the_proxy_appended_hop():
    class R:
        headers = {"x-forwarded-for": "1.2.3.4, 9.9.9.9"}
        client = None
    assert client_ip(R(), 1) == "9.9.9.9"  # a spoofed first entry can't dodge the limiter


# --- CORS ----------------------------------------------------------------------------------------------------
def test_cors_allows_github_pages_origin(client):
    r = client.options("/v1/muse/respond", headers={"Origin": ORIGIN, "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "content-type"})
    assert r.status_code == 200 and r.headers["access-control-allow-origin"] == ORIGIN
    assert r.headers["access-control-allow-credentials"] == "true"


def test_cors_blocks_other_origins(client):
    r = client.options("/v1/health", headers={"Origin": "https://evil.example", "Access-Control-Request-Method": "GET"})
    assert "access-control-allow-origin" not in r.headers
    r = client.get("/v1/health", headers={"Origin": "https://evil.example"})
    assert "access-control-allow-origin" not in r.headers


def test_production_does_not_allow_localhost(monkeypatch):
    monkeypatch.setenv("FEMORA_ENV", "production")
    monkeypatch.delenv("FEMORA_ALLOWED_ORIGINS", raising=False)
    assert Settings.from_env().allowed_origins == ("https://florina787.github.io",)


# --- authentication and authorisation -------------------------------------------------------------------------
def test_ops_requires_token(client):
    r = client.get("/v1/ops/whoami")
    assert r.status_code == 401 and r.json()["error"]["code"] == "UNAUTHENTICATED"


def test_ops_rejects_invalid_token(client):
    r = client.get("/v1/ops/whoami", headers={"Authorization": "Bearer not-a-real-token-xyz"})
    assert r.status_code == 401 and r.json()["error"]["code"] == "INVALID_TOKEN"


def test_ops_rejects_valid_token_for_unlisted_identity(client):
    r = client.get("/v1/ops/whoami", headers={"Authorization": "Bearer good-stranger-token"})
    assert r.status_code == 403


def test_ops_accepts_listed_operator(client):
    r = client.get("/v1/ops/whoami", headers={"Authorization": "Bearer good-operator-token"})
    assert r.status_code == 200 and r.json()["environment"] == "test"


def test_ops_fails_closed_when_not_configured():
    from fastapi.testclient import TestClient
    from app.main import create_app
    c = TestClient(create_app(Settings(environment="test")))
    assert c.get("/v1/ops/whoami", headers={"Authorization": "Bearer good-operator-token"}).status_code == 503


# --- population aggregates -----------------------------------------------------------------------------------
def test_population_is_aggregate_and_matches_ml_report(client):
    j = client.get("/v1/population/menopause-timing").json()
    assert j["not_individual"] is True and j["km_median_age_natural_menopause"] == 51.0
    import pathlib
    report = json.loads((pathlib.Path(__file__).parents[2] / "ml" / "reports" / "metrics.json").read_text())
    assert j["cohort_flow"] == report["cohort_flow"] and j["km_median_age_natural_menopause"] == report["km_median_age"]


# --- errors, headers, privacy ---------------------------------------------------------------------------------
def test_unknown_route_structured_404(client):
    r = client.get("/v1/nope")
    assert r.status_code == 404 and r.json()["error"]["code"] == "NOT_FOUND"


def test_security_headers(client):
    h = client.get("/v1/health").headers
    assert h["x-content-type-options"] == "nosniff" and h["cache-control"] == "no-store" and "frame-ancestors 'none'" in h["content-security-policy"]


def test_no_docs_or_openapi_exposed(client):
    assert client.get("/docs").status_code == 404 and client.get("/openapi.json").status_code == 404


def test_request_id_is_propagated_when_safe(client):
    assert client.get("/v1/health", headers={"X-Request-ID": "abc12345def"}).headers["x-request-id"] == "abc12345def"
    assert client.get("/v1/health", headers={"X-Request-ID": "<script>"}).headers["x-request-id"] != "<script>"


def test_logs_contain_no_body_query_or_token(client):
    import io
    from app.logging_setup import JsonFormatter
    buf = io.StringIO(); h = logging.StreamHandler(buf); h.setFormatter(JsonFormatter()); logging.getLogger("femora").addHandler(h)
    client.post("/v1/muse/respond?symptom=bleeding", json={**VALID, "draft": "SECRET-HEALTH-TEXT"}, headers={"Authorization": "Bearer good-operator-token"})
    client.get("/v1/ops/whoami?x=SECRET-QUERY", headers={"Authorization": "Bearer good-operator-token"})
    logging.getLogger("femora").removeHandler(h)
    out = buf.getvalue()
    assert "SECRET-HEALTH-TEXT" not in out and "SECRET-QUERY" not in out and "bleeding" not in out and "good-operator-token" not in out
    lines = [json.loads(l) for l in out.splitlines() if l.startswith("{")]
    assert lines and all(set(l) <= {"severity", "message", "logger", "request_id", "method", "route", "status", "latency_ms", "event", "environment", "version", "client_bucket"} for l in lines)


def test_no_secrets_in_any_response(client):
    bodies = [client.get(p).text for p in ("/v1/health", "/v1/muse/status", "/v1/population/menopause-timing")]
    for b in bodies:
        for marker in ("HF_TOKEN", "hf_", "sk-", "AIza", "BEGIN PRIVATE KEY", "Bearer"):
            assert marker not in b
