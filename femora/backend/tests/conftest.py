import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.main import create_app

ORIGIN = "https://florina787.github.io"
OPERATOR = "femora-deployer@femora-516922.iam.gserviceaccount.com"
AUD = "https://femora-api-staging-191446371903.northamerica-northeast1.run.app"


def fake_verifier(token: str, audience: str) -> dict:
    if token == "good-operator-token" and audience == AUD:
        return {"email": OPERATOR, "email_verified": True, "aud": audience}
    if token == "good-stranger-token" and audience == AUD:
        return {"email": "someone@example.com", "email_verified": True, "aud": audience}
    raise ValueError("bad token")


def make(**kw) -> TestClient:
    s = Settings(environment="test", version="t1", auth_audiences=(AUD,), operator_principals=(OPERATOR,), **kw)
    return TestClient(create_app(s, verifier=fake_verifier))


@pytest.fixture
def client() -> TestClient:
    return make()
