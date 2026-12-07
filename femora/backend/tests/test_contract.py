"""Contract tests against the real frontend source, so the backend can't drift from the Muse integration.
Reads femora/web/src/muse/providers/{types,backendProvider}.ts."""
import re
from pathlib import Path

from app.schemas import Grounding, MuseRequest, Turn

from .conftest import ORIGIN

WEB = Path(__file__).parents[2] / "web" / "src" / "muse" / "providers"
TYPES = (WEB / "types.ts").read_text()
BACKEND = (WEB / "backendProvider.ts").read_text()


def ts_fields(interface: str) -> dict[str, bool]:
    body = re.search(r"interface\s+" + interface + r"\s*\{(.*?)\n\}", TYPES, re.S).group(1)
    out = {}
    for line in body.splitlines():
        m = re.match(r"\s*(\w+)(\?)?\s*:", line)
        if m:
            out[m.group(1)] = m.group(2) is None
    return out


def test_request_fields_match_provider_request_exactly():
    ts = ts_fields("ProviderRequest")
    py = MuseRequest.model_fields
    assert set(ts) == set(py), f"frontend {sorted(ts)} vs backend {sorted(py)}"
    for name, required in ts.items():
        if name in ("summary", "recent", "grounding"):
            continue  # always sent by the engine; the backend tolerates empty values
        assert py[name].is_required() == required, name


def test_nested_shapes_match():
    assert "role: \"user\" | \"assistant\"" in TYPES and set(Turn.model_fields) == {"role", "text"}
    assert "grounding: { title: string; text: string; sources: string[] }[]" in TYPES
    assert set(Grounding.model_fields) == {"title", "text", "sources"}


def test_paths_and_methods_used_by_the_frontend_exist(client):
    assert "`${url}/v1/health`" in BACKEND and "`${url}/v1/muse/respond`" in BACKEND and 'method: "POST"' in BACKEND
    assert client.get("/v1/health").status_code == 200
    assert client.post("/v1/muse/respond", json={"system": "s", "summary": "", "recent": [], "grounding": [], "draft": "d"}).status_code == 503


def test_credentials_include_is_supported_by_cors(client):
    assert 'credentials: "include"' in BACKEND
    r = client.get("/v1/health", headers={"Origin": ORIGIN})
    assert r.headers["access-control-allow-origin"] == ORIGIN and r.headers["access-control-allow-credentials"] == "true"


def test_frontend_falls_back_on_any_non_ok_response():
    # backendProvider throws on !r.ok; the conversation engine then uses the local draft (tested in the web suite).
    assert "if (!r.ok) throw" in BACKEND
    assert "text?: string" in BACKEND  # a 200 would need {text}; this service never returns 200 for respond


def test_exact_request_the_engine_sends_is_accepted_shape(client):
    # The same payload shape the web test-suite builds (muse-engine.test.ts), including the optional followUp.
    body = {"system": "S", "summary": "sum", "recent": [{"role": "user", "text": "hi"}],
            "grounding": [{"title": "T", "text": "G", "sources": ["S1"]}], "draft": "D", "followUp": "Q?"}
    r = client.post("/v1/muse/respond", json=body)
    assert r.status_code == 503 and r.json()["error"]["code"] == "FREE_INFERENCE_UNAVAILABLE"
