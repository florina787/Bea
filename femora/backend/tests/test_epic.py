"""Epic connector tests against a mock Epic (discovery, authorize, token, JWKS, paginated FHIR). Synthetic data only."""
from __future__ import annotations

import base64
import hashlib
import json
import logging
import time
from urllib.parse import parse_qs, urlsplit

import httpx
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi.testclient import TestClient
from google.auth import crypt, jwt

from app.config import Settings
from app.epic.config import SANDBOX_FHIR_BASE, EpicSettings
from app.epic.routes import CONSENT_VERSION
from app.epic.synthetic import PATIENT_ID, resources
from app.main import create_app

BASE = SANDBOX_FHIR_BASE
OAUTH = "https://fhir.epic.com/interconnect-fhir-oauth/oauth2"
JWKS = "https://fhir.epic.com/interconnect-fhir-oauth/api/epic/2019/Security/Open/PublicKeys/1/OIDC"
CLIENT = "test-nonprod-client-id"
RETURN = "https://florina787.github.io/Bea/app/records"
CALLBACK = "https://api.example.test/v1/epic/callback"
CONSENT = {"consent": {"version": CONSENT_VERSION, "sandbox_synthetic_only": True, "read_only_resources": True}}

_KEY = rsa.generate_private_key(public_exponent=65537, key_size=2048)


def _b64(n: int) -> str:
    return base64.urlsafe_b64encode(n.to_bytes((n.bit_length() + 7) // 8, "big")).rstrip(b"=").decode()


class MockEpic:
    """Just enough of Epic's sandbox. Records every request so tests can assert where tokens went."""

    def __init__(self, page_size: int = 4, forbid: set[str] = frozenset(), token_ttl: int = 3600, pkce: bool = True):
        self.page_size, self.forbid, self.token_ttl, self.pkce = page_size, set(forbid), token_ttl, pkce
        self.codes: dict[str, dict] = {}
        self.tokens: dict[str, str] = {}          # access token → patient
        self.requests: list[httpx.Request] = []
        self.data = resources()
        self.signer = crypt.RSASigner.from_string(_pem(_KEY), key_id="k1")

    # The user signs in at Epic and is sent back with a code bound to the PKCE challenge and nonce.
    def approve(self, authorize_url: str, patient: str = PATIENT_ID) -> tuple[str, str]:
        q = {k: v[0] for k, v in parse_qs(urlsplit(authorize_url).query).items()}
        assert q["client_id"] == CLIENT and q["redirect_uri"] == CALLBACK and q["aud"] == BASE and q["response_type"] == "code"
        code = f"code-{len(self.codes)}-{time.time_ns()}"
        self.codes[code] = {"challenge": q.get("code_challenge"), "nonce": q.get("nonce"), "patient": patient, "used": False}
        return code, q["state"]

    def __call__(self, req: httpx.Request) -> httpx.Response:
        self.requests.append(req)
        url = str(req.url)
        if url == f"{BASE}/.well-known/smart-configuration":
            return httpx.Response(200, json={"authorization_endpoint": f"{OAUTH}/authorize", "token_endpoint": f"{OAUTH}/token",
                                             "issuer": OAUTH, "jwks_uri": JWKS,
                                             "code_challenge_methods_supported": ["S256"] if self.pkce else []})
        if url == JWKS:
            pub = _KEY.public_key().public_numbers()
            return httpx.Response(200, json={"keys": [{"kty": "RSA", "kid": "k1", "n": _b64(pub.n), "e": _b64(pub.e)}]})
        if url == f"{OAUTH}/token":
            f = {k: v[0] for k, v in parse_qs(req.content.decode()).items()}
            c = self.codes.get(f.get("code", ""))
            if f.get("grant_type") != "authorization_code" or not c or c["used"] or f.get("client_id") != CLIENT \
                    or f.get("redirect_uri") != CALLBACK:
                return httpx.Response(400, json={"error": "invalid_grant"})
            if self.pkce:
                v = f.get("code_verifier", "")
                if base64.urlsafe_b64encode(hashlib.sha256(v.encode()).digest()).rstrip(b"=").decode() != c["challenge"]:
                    return httpx.Response(400, json={"error": "invalid_grant"})
            c["used"] = True
            at = f"at-{time.time_ns()}"
            self.tokens[at] = c["patient"]
            now = int(time.time())
            idt = jwt.encode(self.signer, {"iss": OAUTH, "aud": CLIENT, "sub": "synthetic-user", "iat": now, "exp": now + 300,
                                           "nonce": c["nonce"], "fhirUser": f"{BASE}/Patient/{c['patient']}"}).decode()
            return httpx.Response(200, json={"access_token": at, "token_type": "Bearer", "expires_in": self.token_ttl,
                                             "scope": "openid fhirUser patient/Observation.read", "patient": c["patient"], "id_token": idt})
        if url.startswith(BASE + "/"):
            auth = req.headers.get("authorization", "")
            pat = self.tokens.get(auth.removeprefix("Bearer "))
            if not pat:
                return httpx.Response(401, json={"resourceType": "OperationOutcome"})
            path = urlsplit(url).path.removeprefix(urlsplit(BASE).path + "/")
            q = {k: v[0] for k, v in parse_qs(urlsplit(url).query).items()}
            if "/" in path:
                res, rid = path.split("/", 1)
                if res == "Patient" and rid == pat:
                    return httpx.Response(200, json=self.data["Patient"][0])
                return httpx.Response(404, json={"resourceType": "OperationOutcome"})
            if path in self.forbid:
                return httpx.Response(403, json={"resourceType": "OperationOutcome"})
            if q.get("patient") != pat:
                return httpx.Response(403, json={"resourceType": "OperationOutcome"})
            items = [r for r in (self.data.get(path, []) if pat == PATIENT_ID else []) if not q.get("category") or any(
                q["category"] in json.dumps(c).lower() or q["category"].replace("-", " ") in json.dumps(c).lower()
                for c in (r.get("category") or []))]
            page = int(q.get("page", "0"))
            chunk = items[page * self.page_size:(page + 1) * self.page_size]
            links = [{"relation": "self", "url": url}]
            if (page + 1) * self.page_size < len(items):
                nq = "&".join(f"{k}={v}" for k, v in {**q, "page": page + 1}.items())
                links.append({"relation": "next", "url": f"{BASE}/{path}?{nq}"})
            entry = [{"resource": r} for r in chunk]
            if not items:
                entry = [{"resource": {"resourceType": "OperationOutcome", "issue": [
                    {"severity": "warning", "code": "processing", "details": {"coding": [{"code": "4101"}], "text": "No results"}}]}}]
            return httpx.Response(200, json={"resourceType": "Bundle", "type": "searchset", "link": links, "entry": entry})
        return httpx.Response(404)


def _pem(key) -> str:
    from cryptography.hazmat.primitives import serialization
    return key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()).decode()


def make(mock: MockEpic | None = None, **epic_kw):
    mock = mock or MockEpic()
    es = EpicSettings(**{"mode": "sandbox", "client_id": CLIENT, "redirect_uri": CALLBACK, "app_return_url": RETURN, **epic_kw})
    app = create_app(Settings(environment="staging", allowed_origins=("https://florina787.github.io",)), epic=es,
                     epic_http=httpx.AsyncClient(transport=httpx.MockTransport(mock)))
    return TestClient(app, follow_redirects=False), mock


def connect(client: TestClient, mock: MockEpic, patient: str = PATIENT_ID) -> tuple[str, dict]:
    r = client.post("/v1/epic/connect", json=CONSENT)
    assert r.status_code == 200, r.text
    started = r.json()
    code, state = mock.approve(started["authorize_url"], patient)
    cb = client.get("/v1/epic/callback", params={"code": code, "state": state})
    assert cb.status_code == 303
    frag = {k: v[0] for k, v in parse_qs(urlsplit(cb.headers["location"]).fragment).items()}
    assert frag.get("epic") == "connected", frag
    s = client.post("/v1/epic/session", json={"handoff": frag["handoff"], "pending_id": started["pending_id"]})
    assert s.status_code == 200, s.text
    return s.json()["session"], started


H = "X-Femora-Epic-Session"


def test_disabled_by_default_and_never_in_production(monkeypatch):
    monkeypatch.setenv("FEMORA_EPIC_MODE", "sandbox")
    assert EpicSettings.from_env("production").mode == "off"
    assert EpicSettings.from_env("staging").mode == "sandbox"
    monkeypatch.setenv("FEMORA_EPIC_MODE", "production")
    assert EpicSettings.from_env("staging").mode == "off"
    c = TestClient(create_app(Settings(), epic=EpicSettings()))
    assert c.get("/v1/epic/status").json()["enabled"] is False
    r = c.post("/v1/epic/connect", json=CONSENT)
    assert r.status_code == 503 and r.json()["error"]["code"] == "EPIC_DISABLED"


def test_not_configured_reports_registration_steps():
    c = TestClient(create_app(Settings(), epic=EpicSettings(mode="sandbox")))
    st = c.get("/v1/epic/status").json()
    assert st["ready"] is False and any("client ID" in p for p in st["problems"])
    assert c.post("/v1/epic/connect", json=CONSENT).json()["error"]["code"] == "EPIC_NOT_CONFIGURED"


def test_consent_required():
    client, _ = make()
    bad = {"consent": {**CONSENT["consent"], "sandbox_synthetic_only": False}}
    assert client.post("/v1/epic/connect", json=bad).json()["error"]["code"] == "CONSENT_REQUIRED"
    old = {"consent": {**CONSENT["consent"], "version": "old"}}
    assert client.post("/v1/epic/connect", json=old).status_code == 400
    assert client.post("/v1/epic/connect", json={}).status_code == 422


def test_full_flow_pkce_profile_and_pagination():
    client, mock = make(MockEpic(page_size=3))
    session, started = connect(client, mock)
    q = parse_qs(urlsplit(started["authorize_url"]).query)
    assert q["code_challenge_method"] == ["S256"] and len(q["code_challenge"][0]) == 43 and "nonce" in q
    assert "patient/Observation.read" in q["scope"][0] and "launch/patient" in q["scope"][0]
    p = client.get("/v1/epic/profile", headers={H: session})
    assert p.status_code == 200 and p.headers["cache-control"] == "no-store"
    prof = p.json()
    assert prof["schema"] == "femora.health-profile/1" and prof["source"]["kind"] == "epic-sandbox" and prof["source"]["synthetic"]
    assert prof["patient"]["gender"] == "female" and prof["patient"]["src"]["id"] == PATIENT_ID
    labs = {(o["label"], o["date"][:10]): o for o in prof["labs"]}
    assert len([k for k in labs if k[0] == "TSH"]) == 4          # 13 labs at page size 3 → pagination exercised
    tsh = labs[("TSH", "2026-05-06")]
    assert tsh["value"] == {"value": 4.6, "unit": "mIU/L", "comparator": None}
    assert tsh["reference_range"]["low"] == 0.4 and tsh["flag"] == "high" and tsh["flag_basis"] == "reference-range"
    assert labs[("TSH", "2024-03-14")]["flag_basis"] == "interpretation"
    assert labs[("FSH", "2026-05-06")]["flag"] == "unknown"       # text-only range: never guessed
    trend = next(t for t in prof["lab_trends"] if t["label"] == "TSH")
    assert [pt["date"][:10] for pt in trend["points"]] == ["2024-03-14", "2024-09-20", "2025-06-11", "2026-05-06"]
    assert {m["label"] for m in prof["medications"]} >= {"Levothyroxine 75 mcg tablet", "Vitamin D3 1000 unit capsule"}
    assert prof["allergies"][0]["reactions"] == ["Hives"]
    assert prof["coverage"]["Observation"]["pages"] > 3
    assert all(i["src"]["resource"] and i["src"]["id"] for i in prof["labs"] + prof["conditions"] + prof["medications"])
    assert prof["timeline"][0]["date"] >= prof["timeline"][-1]["date"]
    # Tokens only ever went to Epic's FHIR base.
    for req in mock.requests:
        if req.headers.get("authorization"):
            assert str(req.url).startswith(BASE + "/")


def test_forbidden_resource_is_reported_not_hidden():
    client, mock = make(MockEpic(forbid={"DocumentReference"}))
    session, _ = connect(client, mock)
    prof = client.get("/v1/epic/profile", headers={H: session}).json()
    assert prof["coverage"]["DocumentReference"]["status"] == "forbidden"
    assert "DocumentReference: forbidden" in prof["missing"] and prof["documents"] == []


def test_state_is_single_use_and_unknown_state_rejected():
    client, mock = make()
    started = client.post("/v1/epic/connect", json=CONSENT).json()
    code, state = mock.approve(started["authorize_url"])
    ok = client.get("/v1/epic/callback", params={"code": code, "state": state})
    assert "epic=connected" in ok.headers["location"]
    again = client.get("/v1/epic/callback", params={"code": code, "state": state})
    assert "epic_error=STATE_INVALID" in again.headers["location"]
    forged = client.get("/v1/epic/callback", params={"code": "x", "state": "forged-state-value"})
    assert "epic_error=STATE_INVALID" in forged.headers["location"]


def test_callback_error_from_epic_and_unknown_error_codes():
    client, mock = make()
    started = client.post("/v1/epic/connect", json=CONSENT).json()
    _, state = mock.approve(started["authorize_url"])
    r = client.get("/v1/epic/callback", params={"error": "access_denied", "state": state})
    assert r.headers["location"] == f"{RETURN}#epic_error=access_denied"
    r = client.get("/v1/epic/callback", params={"error": "<script>", "state": "x"})
    assert r.headers["location"].endswith("epic_error=server_error")


def test_wrong_pkce_verifier_fails_exchange():
    mock = MockEpic()
    client, _ = make(mock)
    started = client.post("/v1/epic/connect", json=CONSENT).json()
    code, state = mock.approve(started["authorize_url"])
    mock.codes[code]["challenge"] = "tampered"
    r = client.get("/v1/epic/callback", params={"code": code, "state": state})
    assert r.headers["location"].endswith("epic_error=EXCHANGE_FAILED")


def test_handoff_bound_to_starting_browser_and_single_use():
    client, mock = make()
    started = client.post("/v1/epic/connect", json=CONSENT).json()
    code, state = mock.approve(started["authorize_url"])
    loc = client.get("/v1/epic/callback", params={"code": code, "state": state}).headers["location"]
    handoff = parse_qs(urlsplit(loc).fragment)["handoff"][0]
    other = client.post("/v1/epic/session", json={"handoff": handoff, "pending_id": "x" * 43})
    assert other.status_code == 400 and other.json()["error"]["code"] == "HANDOFF_INVALID"
    # The failed attempt consumed it: the hand-off code cannot be retried.
    assert client.post("/v1/epic/session", json={"handoff": handoff, "pending_id": started["pending_id"]}).status_code == 400


def test_user_isolation_two_sessions_two_patients():
    mock = MockEpic()
    other = json.loads(json.dumps(mock.data["Patient"][0]))
    other.update(id="synthetic-other", birthDate="1990-01-01", name=[{"text": "Other Synthetic"}])
    mock.data["Patient"] = [mock.data["Patient"][0]]
    client, _ = make(mock)
    s1, _ = connect(client, mock)
    p1 = client.get("/v1/epic/profile", headers={H: s1}).json()
    # Second browser connects as a different synthetic patient: Patient read returns 404 for the other id in mock,
    # so give it its own record.
    orig = mock.__call__

    def handler(req):
        if str(req.url) == f"{BASE}/Patient/synthetic-other":
            return httpx.Response(200, json=other)
        return orig(req)
    client.app.state.epic.http = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    client.app.state.epic.smart.http = client.app.state.epic.http
    s2, _ = connect(client, mock, patient="synthetic-other")
    p2 = client.get("/v1/epic/profile", headers={H: s2}).json()
    assert s1 != s2 and p1["patient"]["src"]["id"] == PATIENT_ID and p2["patient"]["src"]["id"] == "synthetic-other"
    assert p2["labs"] == []                                     # the mock only has records for the first patient
    assert client.get("/v1/epic/profile", headers={H: s1}).json()["patient"]["src"]["id"] == PATIENT_ID
    assert client.get("/v1/epic/profile", headers={H: "guess"}).status_code == 401
    assert client.get("/v1/epic/profile").status_code == 401


def test_invalid_token_at_epic_erases_connection():
    client, mock = make()
    session, _ = connect(client, mock)
    mock.tokens.clear()                                          # Epic revoked/expired the token
    r = client.get("/v1/epic/profile", headers={H: session})
    assert r.status_code == 401 and r.json()["error"]["code"] == "EPIC_SESSION_EXPIRED"
    assert client.get("/v1/epic/profile", headers={H: session}).json()["error"]["code"] == "EPIC_NOT_CONNECTED"


def test_disconnect_erases_everything():
    client, mock = make()
    session, _ = connect(client, mock)
    assert client.get("/v1/epic/profile", headers={H: session}).status_code == 200
    d = client.post("/v1/epic/disconnect", headers={H: session}).json()
    assert d["erased"] is True and "MyChart" in d["revoke"]
    assert client.get("/v1/epic/profile", headers={H: session}).status_code == 401
    assert client.app.state.epic.store.counts()["connections"] == 0


def test_kill_switch_requires_operator_and_erases():
    from tests.conftest import AUD, OPERATOR, fake_verifier as fv
    mock = MockEpic()
    es = EpicSettings(mode="sandbox", client_id=CLIENT, redirect_uri=CALLBACK, app_return_url=RETURN)
    settings = Settings(environment="staging", auth_audiences=(AUD,), operator_principals=(OPERATOR,))
    client = TestClient(create_app(settings, verifier=fv, epic=es, epic_http=httpx.AsyncClient(transport=httpx.MockTransport(mock))),
                        follow_redirects=False)
    session, _ = connect(client, mock)
    assert client.post("/v1/epic/kill").status_code in (401, 403)
    assert client.post("/v1/epic/kill", headers={"Authorization": "Bearer good-stranger-token"}).status_code == 403
    r = client.post("/v1/epic/kill", headers={"Authorization": "Bearer good-operator-token"})
    assert r.status_code == 200 and r.json()["connections_erased"] == 1
    assert client.get("/v1/epic/status").json()["suspended"] is True
    assert client.post("/v1/epic/connect", json=CONSENT).json()["error"]["code"] == "EPIC_SUSPENDED"


def test_next_link_to_other_host_is_not_followed():
    mock = MockEpic(page_size=2)
    orig = mock.__call__

    def handler(req):
        r = orig(req)
        if str(req.url).startswith(f"{BASE}/AllergyIntolerance"):
            b = r.json()
            b["link"] = [{"relation": "next", "url": "https://evil.example/steal"}]
            return httpx.Response(200, json=b)
        return r
    client, _ = make(mock)
    client.app.state.epic.http = client.app.state.epic.smart.http = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    session, _ = connect(client, mock)
    prof = client.get("/v1/epic/profile", headers={H: session}).json()
    assert "next-link-other-host-ignored" in prof["coverage"]["AllergyIntolerance"]["notes"]
    assert not any("evil.example" in str(r.url) for r in mock.requests)


def test_id_token_with_wrong_nonce_rejected():
    mock = MockEpic()
    client, _ = make(mock)
    started = client.post("/v1/epic/connect", json=CONSENT).json()
    code, state = mock.approve(started["authorize_url"])
    mock.codes[code]["nonce"] = "someone-elses-nonce"
    assert client.get("/v1/epic/callback", params={"code": code, "state": state}).headers["location"].endswith("EXCHANGE_FAILED")


def test_no_clinical_content_or_secrets_in_logs(caplog):
    client, mock = make()
    with caplog.at_level(logging.INFO, logger="femora"):
        log = logging.getLogger("femora")
        log.propagate = True
        try:
            session, _ = connect(client, mock)
            client.get("/v1/epic/profile", headers={H: session})
            client.post("/v1/epic/disconnect", headers={H: session})
        finally:
            log.propagate = False
    from app.logging_setup import JsonFormatter
    out = "\n".join(JsonFormatter().format(r) for r in caplog.records)
    assert "epic_connected" in out and "epic_sync" in out
    for secret in [session, PATIENT_ID, "Hypothyroidism", "TSH", "Levothyroxine", "Ava", *mock.tokens, *mock.codes]:
        assert secret not in out, secret


def test_status_never_exposes_secrets():
    client, _ = make(client_secret="super-secret-value")
    body = client.get("/v1/epic/status").text
    assert "super-secret-value" not in body and "production_mychart" in body


def test_web_sample_profile_is_in_sync_with_the_normaliser():
    """The web app's offline sample must be exactly what the connector's normaliser produces."""
    import pathlib
    import subprocess
    import sys
    path = pathlib.Path(__file__).resolve().parents[2] / "web" / "src" / "modules" / "records" / "sampleProfile.json"
    before = path.read_text()
    subprocess.run([sys.executable, "scripts/build_records_sample.py"], check=True, capture_output=True,
                   cwd=pathlib.Path(__file__).resolve().parents[1])
    assert path.read_text() == before, "run: python scripts/build_records_sample.py"
