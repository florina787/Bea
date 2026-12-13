"""Google ID-token verification with REAL RS256 signatures: locally generated RSA keys and X.509 certificates stand in
for Google's, served through the same certificate cache the production verifier uses. Covers missing, forged, expired,
wrong-audience, wrong-issuer and unverified-email tokens, Google signing-key rotation and the refresh rate limit."""
from __future__ import annotations

import datetime as dt
import time

import httpx
import pytest
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.x509.oid import NameOID
from fastapi.testclient import TestClient
from google.auth import crypt, jwt

from app.config import Settings
from app.leaders import CertCache, google_id_token_verifier
from app.llm import LlmClient
from app.main import create_app

from .conftest import AUD, OPERATOR, ORIGIN, fake_verifier
from .test_inference import BODY, CLIENT_ID, events, ollama


def _key(kid: str):
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, kid)])
    now = dt.datetime.now(dt.timezone.utc)
    cert = (x509.CertificateBuilder().subject_name(name).issuer_name(name).public_key(key.public_key())
            .serial_number(x509.random_serial_number()).not_valid_before(now - dt.timedelta(days=1))
            .not_valid_after(now + dt.timedelta(days=2)).sign(key, hashes.SHA256()))
    pem_key = key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption())
    return crypt.RSASigner.from_string(pem_key, key_id=kid), cert.public_bytes(serialization.Encoding.PEM).decode()


_ATTACKER_PEM = rsa.generate_private_key(public_exponent=65537, key_size=2048).private_bytes(
    serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption())


def attacker(kid: str):
    return crypt.RSASigner.from_string(_ATTACKER_PEM, key_id=kid)


OLD_SIGNER, OLD_CERT = _key("google-old")
NEW_SIGNER, NEW_CERT = _key("google-new")
ATTACKER_SIGNER, _ = _key("google-old")      # same key ID as Google's, different private key


def token(signer=OLD_SIGNER, **over) -> str:
    now = int(time.time())
    claims = {"iss": "https://accounts.google.com", "aud": CLIENT_ID, "sub": "1098765", "email": "anyone@gmail.com",
              "email_verified": True, "iat": now, "exp": now + 3600}
    claims.update(over)
    return jwt.encode(signer, {k: v for k, v in claims.items() if v is not None}).decode()


class FakeGoogle:
    """Google's certificate endpoint: what it publishes now, and how often it was asked."""
    def __init__(self, certs: dict):
        self.certs = certs

    def __call__(self) -> dict:
        return dict(self.certs)


class Clock:
    def __init__(self):
        self.t = 1000.0

    def __call__(self) -> float:
        return self.t


def client(cache: CertCache, calls: list | None = None) -> TestClient:
    s = Settings(environment="test", version="t1", auth_audiences=(AUD,), operator_principals=(OPERATOR,),
                 hosted_inference_enabled=True, llm_url="http://llm.test", google_client_ids=(CLIENT_ID,))
    llm = LlmClient("http://llm.test", "qwen3-vl:2b-instruct",
                    transport=httpx.MockTransport(ollama(["Hot flushes are common: about 75% of people get them."], calls=calls)),
                    backoff=(0, 0))
    return TestClient(create_app(s, verifier=fake_verifier, llm=llm,
                                 leader_verifier=lambda t, aud: google_id_token_verifier(t, aud, cache)))


def post(c: TestClient, tok: str | None):
    headers = {"Origin": ORIGIN}
    if tok is not None:
        headers["Authorization"] = f"Bearer {tok}"
    return c.post("/v1/muse/respond", json=BODY, headers=headers)


@pytest.fixture
def cache():
    return CertCache(fetch=FakeGoogle({"google-old": OLD_CERT}), clock=Clock())


def test_valid_token_from_any_google_account_gets_a_reply(cache):
    calls: list = []
    r = post(client(cache, calls), token(email="never-invited@example.org", sub="555000"))
    assert r.status_code == 200 and events(r.text)[-1][0] == "done" and len(calls) == 1


@pytest.mark.parametrize("make,status,code", [
    (lambda: None, 401, "SIGN_IN_REQUIRED"),
    (lambda: token(ATTACKER_SIGNER), 401, "SIGN_IN_INVALID"),                                  # forged signature
    (lambda: token()[:-8] + "AAAAAAAA", 401, "SIGN_IN_INVALID"),                               # tampered signature
    (lambda: token(iat=int(time.time()) - 7200, exp=int(time.time()) - 3600), 401, "SIGN_IN_INVALID"),   # expired
    (lambda: token(aud="someone-else.apps.googleusercontent.com"), 401, "SIGN_IN_INVALID"),     # wrong audience
    (lambda: token(iss="https://evil.example.com"), 401, "SIGN_IN_INVALID"),                    # wrong issuer
    (lambda: token(email_verified=False), 403, "EMAIL_NOT_VERIFIED"),
    (lambda: token(email_verified=None), 403, "EMAIL_NOT_VERIFIED"),                            # claim absent
    (lambda: token(email_verified="true"), 403, "EMAIL_NOT_VERIFIED"),                          # string, not boolean
    (lambda: token(sub=None), 403, "EMAIL_NOT_VERIFIED"),                                       # no subject
])
def test_bad_tokens_never_reach_the_model(cache, make, status, code):
    calls: list = []
    r = post(client(cache, calls), make())
    assert r.status_code == status and r.json()["error"]["code"] == code
    assert calls == []
    assert "anyone@gmail.com" not in r.text


def test_unsigned_alg_none_token_is_rejected(cache):
    import base64, json
    b = lambda d: base64.urlsafe_b64encode(json.dumps(d).encode()).rstrip(b"=").decode()
    now = int(time.time())
    forged = b({"alg": "none", "kid": "google-old"}) + "." + b({"iss": "accounts.google.com", "aud": CLIENT_ID, "sub": "1",
                                                                 "email": "x@example.com", "email_verified": True, "exp": now + 600}) + "."
    assert post(client(cache), forged + "x" * 10).json()["error"]["code"] == "SIGN_IN_INVALID"


def test_key_rotation_refreshes_certificates_once():
    google = FakeGoogle({"google-old": OLD_CERT})
    clock = Clock()
    cache = CertCache(fetch=google, clock=clock)
    c = client(cache)
    assert post(c, token(OLD_SIGNER)).status_code == 200 and cache.fetches == 1
    clock.t += 120                                         # Google rotates; our cache (TTL 1 h) still holds the old set
    google.certs = {"google-old": OLD_CERT, "google-new": NEW_CERT}
    assert post(c, token(NEW_SIGNER)).status_code == 200    # unknown kid → one refresh → accepted
    assert cache.fetches == 2
    assert post(c, token(NEW_SIGNER)).status_code == 200 and cache.fetches == 2   # now cached


def test_unknown_key_ids_cannot_force_repeated_refreshes():
    google = FakeGoogle({"google-old": OLD_CERT})
    clock = Clock()
    cache = CertCache(fetch=google, clock=clock)
    c = client(cache)
    post(c, token(OLD_SIGNER))
    clock.t += 61
    for i in range(20):                                   # an attacker sprays made-up key IDs
        assert post(c, token(attacker(f"made-up-{i}"))).json()["error"]["code"] == "SIGN_IN_INVALID"
    assert cache.fetches == 2                             # one refresh, then rate-limited for a minute
    clock.t += 61
    post(c, token(attacker("made-up-x")))
    assert cache.fetches == 3                             # at most one refresh per minute


def test_certificates_expire_after_an_hour():
    google = FakeGoogle({"google-old": OLD_CERT})
    clock = Clock()
    cache = CertCache(fetch=google, clock=clock)
    cache.get()
    clock.t += 3601
    google.certs = {"google-new": NEW_CERT}               # Google retired the old key
    assert "google-old" not in cache.get("google-old") and cache.fetches == 2


def test_google_unreachable_fails_closed():
    def down() -> dict:
        raise OSError("network")
    r = post(client(CertCache(fetch=down, clock=Clock())), token())
    assert r.status_code == 401 and r.json()["error"]["code"] == "SIGN_IN_INVALID"


def test_oversized_body_is_refused_before_sign_in(cache):
    calls: list = []
    big = {**BODY, "draft": "x" * 17_000}
    r = client(cache, calls).post("/v1/muse/respond", json=big, headers={"Origin": ORIGIN, "Authorization": f"Bearer {token()}"})
    assert r.status_code == 413 and calls == []
