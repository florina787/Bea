"""Epic connector tests against a mock Epic (discovery, authorize, token, JWKS, paginated FHIR). Synthetic data only.

Every app here gets the same kind of state the real service has: a document store and a sealer that can be shared by
several app instances (multi-instance / restart tests) and inspected (what would be persisted)."""
from __future__ import annotations

import base64
import hashlib
import asyncio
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
from app.epic.docs import MemoryDocs, StoreError
from app.epic.routes import CONSENT_VERSION
from app.epic.sealer import LocalSealer
from app.epic.store import CONN, PENDING, EpicStore, owner_of
from tests.test_epic_store import EMU, emulator_docs
from app.epic.synthetic import PATIENT_ID, resources
from app.main import create_app

BASE = SANDBOX_FHIR_BASE
OAUTH = "https://fhir.epic.com/interconnect-fhir-oauth/oauth2"
JWKS = "https://fhir.epic.com/interconnect-fhir-oauth/api/epic/2019/Security/Open/PublicKeys/1/OIDC"
CLIENT = "test-nonprod-client-id"
CALLBACK = "https://florina787.github.io/Bea/epic-callback.html"     # the WEB app's static page, not this API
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




# --- people (Google sign-in is faked; the real verifier is google-auth against Google's certificates) ------------------
GOOGLE_CLIENT = "test-web-client.apps.googleusercontent.com"
PEOPLE = {"tok-alice-google-id-token": ("sub-alice", "alice@example.test", True), "tok-bob-google-id-token": ("sub-bob", "bob@example.test", True),
          "tok-mallory-google-id-token": ("sub-mallory", "mallory@example.test", True), "tok-unverified-google-id-token": ("sub-u", "alice@example.test", False)}
ALLOW = ("alice@example.test", "bob@example.test")
ALICE, BOB, MALLORY = ({"Authorization": f"Bearer {t}"} for t in ("tok-alice-google-id-token", "tok-bob-google-id-token", "tok-mallory-google-id-token"))
H = "X-Femora-Epic-Session"


def user_verifier(token: str, audiences: tuple[str, ...]) -> dict:
    if token not in PEOPLE or GOOGLE_CLIENT not in audiences:
        raise ValueError("bad token")
    sub, email, verified = PEOPLE[token]
    return {"sub": sub, "email": email, "email_verified": verified, "aud": GOOGLE_CLIENT, "iss": "https://accounts.google.com"}


class Shared:
    """What a real deployment shares between instances and across restarts: Firestore and the KMS key.
    With FIRESTORE_EMULATOR_HOST set, every test in this file runs against the Firestore emulator instead of memory."""

    def __init__(self):
        self.docs = emulator_docs() if EMU else MemoryDocs()
        self.sealer = LocalSealer(b"k" * 32)

    def switch(self, on: bool):
        asyncio.run(EpicStore(self.docs, self.sealer, 3600).set_switch(on, "test-operator"))

    def dump(self) -> dict:
        async def go():
            out = {}
            for coll in (CONN, PENDING, "epic_control", "epic_quota"):
                got = {i: await self.docs.get(coll, i) for i in await self.docs.ids(coll)}
                got = {k: v for k, v in got.items() if v is not None}
                if got:
                    out[coll] = got
            return out
        return asyncio.run(go())


def epic_settings(**kw) -> EpicSettings:
    return EpicSettings(**{"mode": "sandbox", "environment": "test", "client_id": CLIENT, "redirect_uri": CALLBACK,
                           "google_client_ids": (GOOGLE_CLIENT,), "allowlist": ALLOW, **kw})


def make(mock: MockEpic | None = None, shared: Shared | None = None, switch: bool = True, settings: Settings | None = None,
         verifier=None, **epic_kw):
    mock = mock or MockEpic()
    shared = shared or Shared()
    if switch:
        shared.switch(True)
    app = create_app(settings or Settings(environment="staging", allowed_origins=("https://florina787.github.io",)),
                     **({"verifier": verifier} if verifier else {}), epic=epic_settings(**epic_kw),
                     epic_http=httpx.AsyncClient(transport=httpx.MockTransport(mock)), user_verifier=user_verifier,
                     epic_docs=shared.docs, epic_sealer=shared.sealer)
    client = TestClient(app, follow_redirects=False)
    client.shared = shared
    return client, mock


def start(client: TestClient, who=ALICE) -> dict:
    r = client.post("/v1/epic/connect", json=CONSENT, headers=who)
    assert r.status_code == 200, r.text
    return r.json()


def finish(client: TestClient, started: dict, code: str, state: str, who=ALICE, pending_id: str | None = None):
    return client.post("/v1/epic/callback", headers=who,
                       json={"code": code, "state": state, "pending_id": pending_id or started["pending_id"]})


def connect(client: TestClient, mock: MockEpic, patient: str = PATIENT_ID, who=ALICE, other=None) -> tuple[str, dict]:
    started = start(other or client, who)
    code, state = mock.approve(started["authorize_url"], patient)
    r = finish(client, started, code, state, who)
    assert r.status_code == 200, r.text
    return r.json()["session"], started


def profile(client, session, who=ALICE):
    return client.get("/v1/epic/profile", headers={**who, H: session})


# --- off by default --------------------------------------------------------------------------------------------------
def test_disabled_by_default_and_never_in_production(monkeypatch):
    monkeypatch.setenv("FEMORA_EPIC_MODE", "sandbox")
    assert EpicSettings.from_env("production").mode == "off"
    assert EpicSettings.from_env("staging").mode == "sandbox"
    monkeypatch.setenv("FEMORA_EPIC_MODE", "production")
    assert EpicSettings.from_env("staging").mode == "off"
    c = TestClient(create_app(Settings(), epic=EpicSettings()))
    assert c.get("/v1/epic/status").json()["enabled"] is False
    r = c.post("/v1/epic/connect", json=CONSENT, headers=ALICE)
    assert r.status_code in (401, 503)


def test_runtime_switch_is_off_until_an_operator_turns_it_on():
    """Even fully configured, a new deployment does nothing until the persistent switch is on."""
    client, mock = make(switch=False)
    st = client.get("/v1/epic/status").json()
    assert st["enabled"] and st["ready"] and st["switched_on"] is False and st["available"] is False
    r = client.post("/v1/epic/connect", json=CONSENT, headers=ALICE)
    assert r.status_code == 503 and r.json()["error"]["code"] == "EPIC_SUSPENDED"
    assert not mock.requests                                              # Epic was never contacted


def test_staging_requires_firestore_kms_and_sign_in():
    s = EpicSettings(mode="sandbox", environment="staging", client_id=CLIENT, redirect_uri=CALLBACK)
    probs = " ".join(s.problems())
    assert "Persistent storage" in probs and "Cloud KMS" in probs and "Google sign-in" in probs
    ok = EpicSettings(mode="sandbox", environment="staging", client_id=CLIENT, redirect_uri=CALLBACK, store="firestore",
                      firestore_project="femora-516922", google_client_ids=(GOOGLE_CLIENT,), allowlist=ALLOW,
                      kms_key="projects/femora-516922/locations/northamerica-northeast1/keyRings/femora/cryptoKeys/epic-tokens")
    assert ok.problems() == []
    # The API itself can no longer be the redirect URI.
    bad = EpicSettings(**{**ok.__dict__, "redirect_uri": "https://api.example.test/v1/epic/callback"})
    assert any("epic-callback.html" in p for p in bad.problems())
    assert any("epic-callback.html" in p for p in EpicSettings(**{**ok.__dict__, "redirect_uri": "http://localhost:5174/epic-callback.html"}).problems())


def test_not_configured_reports_registration_steps():
    c = TestClient(create_app(Settings(), epic=EpicSettings(mode="sandbox", environment="test")))
    st = c.get("/v1/epic/status").json()
    assert st["ready"] is False and any("client ID" in p for p in st["problems"])


# --- sign-in -----------------------------------------------------------------------------------------------------------
def test_every_personal_endpoint_requires_an_allow_listed_google_account():
    client, _ = make()
    for method, path, body in [("post", "/v1/epic/connect", CONSENT), ("post", "/v1/epic/callback", {}),
                               ("get", "/v1/epic/profile", None), ("post", "/v1/epic/disconnect", None)]:
        kw = {"json": body} if body is not None else {}
        assert getattr(client, method)(path, **kw).status_code == 401, path
        assert getattr(client, method)(path, headers={"Authorization": "Bearer forged-token-value"}, **kw).status_code == 401
        assert getattr(client, method)(path, headers=MALLORY, **kw).json()["error"]["code"] == "NOT_ON_ALLOWLIST"
        assert getattr(client, method)(path, headers={"Authorization": "Bearer tok-unverified-google-id-token"}, **kw).status_code == 403
    assert client.get("/v1/epic/status").status_code == 200              # status is public and personal-data free


def test_consent_required():
    client, _ = make()
    bad = {"consent": {**CONSENT["consent"], "sandbox_synthetic_only": False}}
    assert client.post("/v1/epic/connect", json=bad, headers=ALICE).json()["error"]["code"] == "CONSENT_REQUIRED"
    old = {"consent": {**CONSENT["consent"], "version": "old"}}
    assert client.post("/v1/epic/connect", json=old, headers=ALICE).status_code == 400
    assert client.post("/v1/epic/connect", json={}, headers=ALICE).status_code == 422


# --- the callback never touches this API through a URL ------------------------------------------------------------------
class UrlRecorder:
    """ASGI wrapper recording exactly what Cloud Run's request log would record: method, full URL (path + query),
    and the Referer header."""

    def __init__(self, app):
        self.app, self.seen = app, []

    async def __call__(self, scope, receive, send):
        if scope["type"] == "http":
            hdr = dict(scope.get("headers") or [])
            self.seen.append(f'{scope["method"]} {scope["path"]}?{scope.get("query_string", b"").decode()} '
                             f'referer={hdr.get(b"referer", b"").decode()}')
        await self.app(scope, receive, send)


def test_code_and_state_never_appear_in_any_request_url_this_api_receives():
    client, mock = make(MockEpic(page_size=3))
    rec = UrlRecorder(client.app)
    c2 = TestClient(rec, follow_redirects=False)
    session, started = connect(c2, mock)
    assert profile(c2, session).status_code == 200
    c2.post("/v1/epic/disconnect", headers=ALICE)
    code = next(iter(mock.codes))
    state = parse_qs(urlsplit(started["authorize_url"]).query)["state"][0]
    log = "\n".join(rec.seen)
    assert code not in log and state not in log and session not in log and started["pending_id"] not in log
    assert "POST /v1/epic/callback? " in log                              # the callback arrived with an empty query
    # Epic's redirect goes to the web app's static page, never to this API.
    assert parse_qs(urlsplit(started["authorize_url"]).query)["redirect_uri"] == [CALLBACK]


def test_get_callback_no_longer_exists():
    client, mock = make()
    started = start(client)
    code, state = mock.approve(started["authorize_url"])
    r = client.get("/v1/epic/callback", params={"code": code, "state": state})
    assert r.status_code in (404, 405)
    assert finish(client, started, code, state).status_code == 200      # the state was not consumed by the GET


# --- the flow ------------------------------------------------------------------------------------------------------------
def test_full_flow_pkce_profile_and_pagination():
    client, mock = make(MockEpic(page_size=3))
    session, started = connect(client, mock)
    q = parse_qs(urlsplit(started["authorize_url"]).query)
    assert q["code_challenge_method"] == ["S256"] and len(q["code_challenge"][0]) == 43 and "nonce" in q
    assert "patient/Observation.read" in q["scope"][0] and "launch/patient" in q["scope"][0]
    p = profile(client, session)
    assert p.status_code == 200 and p.headers["cache-control"] == "no-store"
    prof = p.json()
    assert prof["schema"] == "femora.health-profile/1" and prof["source"]["kind"] == "epic-sandbox" and prof["source"]["synthetic"]
    assert prof["patient"]["gender"] == "female" and prof["patient"]["src"]["id"] == PATIENT_ID
    labs = {(o["label"], o["date"][:10]): o for o in prof["labs"]}
    assert len([k for k in labs if k[0] == "TSH"]) == 4
    tsh = labs[("TSH", "2026-05-06")]
    assert tsh["value"] == {"value": 4.6, "unit": "mIU/L", "comparator": None}
    assert tsh["reference_range"]["low"] == 0.4 and tsh["flag"] == "high" and tsh["flag_basis"] == "reference-range"
    assert labs[("TSH", "2024-03-14")]["flag_basis"] == "interpretation"
    assert labs[("FSH", "2026-05-06")]["flag"] == "unknown"
    trend = next(t for t in prof["lab_trends"] if t["label"] == "TSH")
    assert [pt["date"][:10] for pt in trend["points"]] == ["2024-03-14", "2024-09-20", "2025-06-11", "2026-05-06"]
    assert {m["label"] for m in prof["medications"]} >= {"Levothyroxine 75 mcg tablet", "Vitamin D3 1000 unit capsule"}
    assert prof["allergies"][0]["reactions"] == ["Hives"]
    assert prof["coverage"]["Observation"]["pages"] > 3
    assert all(i["src"]["resource"] and i["src"]["id"] for i in prof["labs"] + prof["conditions"] + prof["medications"])
    for req in mock.requests:                                             # tokens only ever went to Epic's FHIR base
        if req.headers.get("authorization"):
            assert str(req.url).startswith(BASE + "/")


def test_forbidden_resource_is_reported_not_hidden():
    client, mock = make(MockEpic(forbid={"DocumentReference"}))
    session, _ = connect(client, mock)
    prof = profile(client, session).json()
    assert prof["coverage"]["DocumentReference"]["status"] == "forbidden"
    assert "DocumentReference: forbidden" in prof["missing"] and prof["documents"] == []


def test_state_is_single_use_and_unknown_state_rejected():
    client, mock = make()
    started = start(client)
    code, state = mock.approve(started["authorize_url"])
    assert finish(client, started, code, state).status_code == 200
    again = finish(client, started, code, state)
    assert again.status_code == 400 and again.json()["error"]["code"] == "STATE_INVALID"
    forged = finish(client, started, "x", "forged-state-value-000000")
    assert forged.json()["error"]["code"] == "STATE_INVALID"


def test_state_is_bound_to_the_person_and_the_browser_that_started():
    client, mock = make()
    # Bob presents Alice's code + state + pending ID (e.g. a login-CSRF or a stolen callback URL): refused, consumed.
    started = start(client, ALICE)
    code, state = mock.approve(started["authorize_url"])
    r = finish(client, started, code, state, who=BOB)
    assert r.status_code == 400 and r.json()["error"]["code"] == "STATE_INVALID"
    assert finish(client, started, code, state, who=ALICE).status_code == 400  # one try only
    # Alice, but a different browser (no pending ID from the start of the flow): refused.
    started = start(client, ALICE)
    code, state = mock.approve(started["authorize_url"])
    assert finish(client, started, code, state, pending_id="p" * 43).status_code == 400
    assert not any(i["used"] for i in mock.codes.values())               # no code was ever exchanged at Epic


def test_wrong_pkce_verifier_and_wrong_nonce_fail_exchange():
    client, mock = make()
    started = start(client)
    code, state = mock.approve(started["authorize_url"])
    mock.codes[code]["challenge"] = "tampered"
    assert finish(client, started, code, state).json()["error"]["code"] == "EXCHANGE_FAILED"
    started = start(client)
    code, state = mock.approve(started["authorize_url"])
    mock.codes[code]["nonce"] = "someone-elses-nonce"
    assert finish(client, started, code, state).json()["error"]["code"] == "EXCHANGE_FAILED"


# --- isolation ----------------------------------------------------------------------------------------------------------
def _two_patient_mock() -> tuple[MockEpic, dict]:
    mock = MockEpic()
    other = json.loads(json.dumps(mock.data["Patient"][0]))
    other.update(id="synthetic-bob", birthDate="1990-01-01", name=[{"text": "Bob Synthetic"}])
    orig = mock.__call__

    def handler(req):
        if str(req.url) == f"{BASE}/Patient/synthetic-bob":
            mock.requests.append(req)
            pat = mock.tokens.get(req.headers.get("authorization", "").removeprefix("Bearer "))
            return httpx.Response(200, json=other) if pat == "synthetic-bob" else httpx.Response(403, json={"resourceType": "OperationOutcome"})
        return orig(req)
    return mock, handler


def test_a_person_cannot_read_or_erase_another_persons_records():
    mock, handler = _two_patient_mock()
    shared = Shared()
    shared.switch(True)
    app = create_app(Settings(environment="staging"), epic=epic_settings(), user_verifier=user_verifier,
                     epic_http=httpx.AsyncClient(transport=httpx.MockTransport(handler)), epic_docs=shared.docs,
                     epic_sealer=shared.sealer)
    client = TestClient(app)
    sa, _ = connect(client, mock, PATIENT_ID, ALICE)
    sb, _ = connect(client, mock, "synthetic-bob", BOB)
    pa, pb = profile(client, sa, ALICE).json(), profile(client, sb, BOB).json()
    assert pa["patient"]["src"]["id"] == PATIENT_ID and pb["patient"]["src"]["id"] == "synthetic-bob" and pb["labs"] == []
    # Bob holding Alice's session handle (leaked, guessed or copied) gets exactly what a stranger gets.
    for who, handle in [(BOB, sa), (ALICE, sb)]:
        r = profile(client, handle, who)
        assert r.status_code == 401 and r.json()["error"]["code"] == "EPIC_NOT_CONNECTED"
    assert profile(client, "guess", ALICE).status_code == 401 and client.get("/v1/epic/profile", headers=ALICE).status_code == 401
    # Bob disconnecting erases Bob only.
    assert client.post("/v1/epic/disconnect", headers=BOB).json()["erased"] == {"connections": 1, "pending": 0}
    shared_docs = shared.dump()
    owners = {d["owner"] for d in shared_docs.get(CONN, {}).values()}
    assert owners == {owner_of("sub-alice")}
    # No request with Alice's token was ever made for Bob's patient, and vice versa.
    for req in mock.requests:
        tok = req.headers.get("authorization", "").removeprefix("Bearer ")
        if tok in mock.tokens:
            assert ("synthetic-bob" in str(req.url)) == (mock.tokens[tok] == "synthetic-bob")


def test_no_endpoint_accepts_a_patient_id():
    client, mock = make()
    session, _ = connect(client, mock)
    r = client.get("/v1/epic/profile", params={"patient": "someone-else"}, headers={**ALICE, H: session})
    assert r.json()["patient"]["src"]["id"] == PATIENT_ID
    assert all("patient" not in route.path for route in client.app.routes if hasattr(route, "path") and "epic" in route.path)


# --- persistence, restarts, several instances ---------------------------------------------------------------------
def test_works_across_instances_and_restarts():
    shared, mock = Shared(), MockEpic()
    a, _ = make(mock, shared)
    b, _ = make(mock, shared, switch=False)                    # a second instance (or the same one after a restart)
    started = start(a)
    code, state = mock.approve(started["authorize_url"])
    r = finish(b, started, code, state)                      # callback lands on the other instance
    assert r.status_code == 200
    session = r.json()["session"]
    assert profile(b, session).status_code == 200
    c, _ = make(mock, shared, switch=False)                    # "restart": brand-new app, same Firestore + KMS key
    c.app.state.epic.store.clock = lambda: time.time() + 31    # past the sync interval
    assert profile(c, session).status_code == 200


def test_sync_interval_is_enforced_across_instances():
    shared, mock = Shared(), MockEpic()
    a, _ = make(mock, shared)
    b, _ = make(mock, shared, switch=False)
    session, _ = connect(a, mock)
    assert profile(a, session).status_code == 200
    r = profile(b, session)
    assert r.status_code == 429 and r.json()["error"]["code"] == "SYNC_TOO_SOON"


def test_daily_quotas():
    client, mock = make(connects_per_user_day=2)
    start(client), start(client)
    r = client.post("/v1/epic/connect", json=CONSENT, headers=ALICE)
    assert r.status_code == 429 and r.json()["error"]["code"] == "QUOTA_EXCEEDED"
    assert client.post("/v1/epic/connect", json=CONSENT, headers=BOB).status_code == 200    # per person


# --- erasure -------------------------------------------------------------------------------------------------------------
def test_invalid_token_at_epic_erases_connection():
    client, mock = make()
    session, _ = connect(client, mock)
    mock.tokens.clear()                                                   # Epic revoked/expired the token
    r = profile(client, session)
    assert r.status_code == 401 and r.json()["error"]["code"] == "EPIC_SESSION_EXPIRED"
    assert not client.shared.dump().get(CONN)


def test_disconnect_deletes_everything_femora_holds_for_the_person():
    client, mock = make()
    session, _ = connect(client, mock)
    start(client)                                                         # an unfinished second sign-in too
    assert profile(client, session).status_code == 200
    d = client.post("/v1/epic/disconnect", headers=ALICE).json()
    assert d["erased"] == {"connections": 1, "pending": 1} and d["stored_records"] == 0
    assert "MyChart" in d["revoke"] and "Linked Apps" in d["revoke"]
    left = client.shared.dump()
    assert not left.get(CONN) and not left.get(PENDING)
    # What remains: the switch and daily counters (hash of the account, a number, an expiry). Nothing clinical.
    assert set(left) <= {"epic_control", "epic_quota", CONN, PENDING}
    for doc in left.get("epic_quota", {}).values():
        assert set(doc) == {"n", "expire_at"}
    assert profile(client, session).status_code == 401


def test_nothing_clinical_or_secret_is_ever_persisted():
    client, mock = make()
    session, started = connect(client, mock)
    profile(client, session)
    raw = json.dumps(client.shared.dump(), default=repr)
    state = parse_qs(urlsplit(started["authorize_url"]).query)["state"][0]
    for secret in [session, state, started["pending_id"], PATIENT_ID, "Hypothyroidism", "TSH", "Levothyroxine", "Ava",
                   "alice@example.test", "sub-alice", *mock.tokens, *mock.codes]:
        assert secret not in raw, secret


# --- the persistent kill switch -------------------------------------------------------------------------------------
def _operator_app(shared: Shared, mock: MockEpic):
    from tests.conftest import AUD, OPERATOR, fake_verifier as fv
    s = Settings(environment="staging", auth_audiences=(AUD,), operator_principals=(OPERATOR,))
    return make(mock, shared, switch=False, settings=s, verifier=fv)[0]


def test_kill_switch_is_operator_only_persistent_and_erases():
    shared, mock = Shared(), MockEpic()
    op = {"Authorization": "Bearer good-operator-token"}
    client = _operator_app(shared, mock)
    assert client.post("/v1/epic/control", json={"enabled": True}).status_code in (401, 403)
    assert client.post("/v1/epic/control", json={"enabled": True},
                       headers={"Authorization": "Bearer good-stranger-token"}).status_code == 403
    assert client.post("/v1/epic/control", json={"enabled": True}, headers=op).json()["enabled"] is True
    session, _ = connect(client, mock)
    r = client.post("/v1/epic/control", json={"enabled": False}, headers=op)
    assert r.status_code == 200 and r.json()["connections_erased"] == 1
    assert profile(client, session).json()["error"]["code"] == "EPIC_SUSPENDED"
    # A restart or a new deployment reads the same switch: still off.
    again = _operator_app(shared, mock)
    assert again.get("/v1/epic/status").json()["switched_on"] is False
    assert again.post("/v1/epic/connect", json=CONSENT, headers=ALICE).json()["error"]["code"] == "EPIC_SUSPENDED"
    assert again.get("/v1/epic/control", headers=op).json() == {"enabled": False, "changed_at": again.get(
        "/v1/epic/control", headers=op).json()["changed_at"], "connections": 0, "pending": 0}


def test_switch_fails_closed_when_storage_is_unreachable():
    client, mock = make()

    class Broken(MemoryDocs):
        async def get(self, coll, doc_id):
            raise StoreError("down")
    client.app.state.epic.store.docs = Broken()       # the same path FirestoreDocs takes on any network/5xx/403
    assert client.get("/v1/epic/status").json()["switched_on"] is False
    assert client.post("/v1/epic/connect", json=CONSENT, headers=ALICE).json()["error"]["code"] == "EPIC_SUSPENDED"


# --- hardening -----------------------------------------------------------------------------------------------------------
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
    prof = profile(client, session).json()
    assert "next-link-other-host-ignored" in prof["coverage"]["AllergyIntolerance"]["notes"]
    assert not any("evil.example" in str(r.url) for r in mock.requests)


def test_no_clinical_content_or_secrets_in_logs(caplog):
    client, mock = make()
    with caplog.at_level(logging.INFO, logger="femora"):
        log = logging.getLogger("femora")
        log.propagate = True
        try:
            session, started = connect(client, mock)
            profile(client, session)
            client.post("/v1/epic/disconnect", headers=ALICE)
        finally:
            log.propagate = False
    from app.logging_setup import JsonFormatter
    out = "\n".join(JsonFormatter().format(r) for r in caplog.records)
    assert "epic_connected" in out and "epic_sync" in out
    state = parse_qs(urlsplit(started["authorize_url"]).query)["state"][0]
    for secret in [session, state, started["pending_id"], PATIENT_ID, "Hypothyroidism", "TSH", "Levothyroxine", "Ava",
                   "alice@example.test", "sub-alice", *mock.tokens, *mock.codes]:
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
