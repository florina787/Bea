"""Budget kill-switch chain, end to end on this machine (no Google Cloud):

  budget notification (Google's documented JSON) → Pub/Sub emulator topic → push subscription
  → femora-killswitch (real code, FEMORA_ROLE=killswitch) → Cloud Run IAM API (local stand-in holding the policy)
  → femora-llm stand-in that enforces that policy → the real API's /v1/muse/respond falls back.

Replaced, because they need Google Cloud: the Pub/Sub OIDC token (the emulator can't sign one, so a relay adds a test
token that the kill switch's verifier accepts), the real Run IAM API and the billing system that emits the message.
Run: gcloud beta emulators pubsub start --host-port=127.0.0.1:8685 ; then python tests/e2e/killswitch_chain.py"""
from __future__ import annotations

import base64
import json
import sys
import threading
import time
from pathlib import Path

import httpx
import uvicorn
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse, Response

sys.path.insert(0, str(Path(__file__).parents[2]))
from app import killswitch  # noqa: E402
from app.config import Settings  # noqa: E402
from app.main import create_app  # noqa: E402

PS = "http://127.0.0.1:8685/v1/projects/femora-local"
SERVICE = "projects/femora-516922/locations/northamerica-northeast1/services/femora-llm-staging"
MEMBER = "serviceAccount:femora-api-runtime@femora-516922.iam.gserviceaccount.com"
PUSH = "femora-killswitch-push@femora-516922.iam.gserviceaccount.com"
KS_URL = "http://127.0.0.1:8703"
policy = {"etag": "BwY1", "bindings": [{"role": "roles/run.invoker", "members": [MEMBER]},
                                       {"role": "projects/femora-516922/roles/femoraKillSwitch", "members": ["serviceAccount:femora-killswitch@x"]}]}
events: list[str] = []

# Cloud Run Admin API stand-in (v2 getIamPolicy / setIamPolicy) and the femora-llm stand-in that enforces the policy.
iam = FastAPI()


@iam.get("/v2/{name:path}")
def get_policy(name: str):
    assert name == f"{SERVICE}:getIamPolicy"
    return policy


@iam.post("/v2/{name:path}")
async def set_policy(name: str, request: Request):
    assert name == f"{SERVICE}:setIamPolicy"
    new = (await request.json())["policy"]
    if new.get("etag") != policy["etag"]:
        return JSONResponse({"error": "etag"}, status_code=409)
    policy.clear(); policy.update(new); policy["etag"] = "BwY2"
    events.append(f"{time.monotonic():.3f} setIamPolicy")
    return policy


llm = FastAPI()


@llm.post("/api/chat")
def chat():
    if not any(b["role"] == "roles/run.invoker" and MEMBER in b["members"] for b in policy["bindings"]):
        return JSONResponse({"error": "forbidden"}, status_code=403)   # what Cloud Run IAM returns
    lines = [json.dumps({"message": {"content": "Night sweats are hot flushes during sleep."}, "done": False}),
             json.dumps({"message": {"content": ""}, "done": True, "eval_count": 9, "eval_duration": 9e8})]
    return Response("\n".join(lines) + "\n", media_type="application/x-ndjson")


relay = FastAPI()


@relay.post("/push")
async def push(request: Request):
    # The emulator can't attach Google's OIDC token; in Google Cloud the subscription's oidc_token does.
    r = httpx.post(f"{KS_URL}/v1/killswitch/budget", content=await request.body(),
                   headers={"Authorization": "Bearer emulator-push-test-token", "Content-Type": "application/json"}, timeout=20)
    events.append(f"{time.monotonic():.3f} push → kill switch {r.status_code}")
    return Response(status_code=r.status_code)


def verifier(token, audience):
    if token == "emulator-push-test-token" and audience == KS_URL:
        return {"email": PUSH, "email_verified": True}
    raise ValueError("bad")


killswitch.RUN_API = "http://127.0.0.1:8701/v2/"
ks_app = create_app(Settings(environment="staging", role="killswitch", auth_audiences=(KS_URL,), killswitch_service=SERVICE,
                             killswitch_member=MEMBER, killswitch_push_principal=PUSH),
                    verifier=verifier, killswitch_token=lambda: "access-token")
api_app = create_app(Settings(environment="test", hosted_inference_enabled=True, llm_url="http://127.0.0.1:8702",
                              google_client_ids=("c.apps.googleusercontent.com",), leader_allowlist=frozenset({"leader@example.com"})),
                     leader_verifier=lambda t, a: {"sub": "1", "email": "leader@example.com", "email_verified": True})


def serve(app, port):
    threading.Thread(target=uvicorn.run, args=(app,), kwargs={"host": "127.0.0.1", "port": port, "log_level": "warning"}, daemon=True).start()


for app, port in [(iam, 8701), (llm, 8702), (ks_app, 8703), (relay, 8704), (api_app, 8705)]:
    serve(app, port)
time.sleep(2)

BODY = {"system": "s", "draft": "Night sweats are hot flushes during sleep.", "recent": [{"role": "user", "text": "Why am I hot at night?"}],
        "grounding": []}


def reply() -> str:
    r = httpx.post("http://127.0.0.1:8705/v1/muse/respond", json=BODY, headers={"Authorization": "Bearer synthetic-token-123456"}, timeout=20)
    last = [b for b in r.text.strip().split("\n\n") if b][-1]
    return last.splitlines()[0].split(": ", 1)[1] + " " + last.splitlines()[1].split(": ", 1)[1]


def publish(cost: float, threshold: float):
    msg = {"budgetDisplayName": "FEMORA inference ($10/month)", "alertThresholdExceeded": threshold, "costAmount": cost,
           "costIntervalStart": "2027-01-01T08:00:00Z", "budgetAmount": 10.0, "budgetAmountType": "SPECIFIED_AMOUNT", "currencyCode": "USD"}
    events.append(f"{time.monotonic():.3f} publish cost={cost}")
    httpx.post(f"{PS}/topics/femora-budget:publish", json={"messages": [{"data": base64.b64encode(json.dumps(msg).encode()).decode(),
               "attributes": {"schemaVersion": "1.0", "billingAccountId": "000000-000000-000000", "budgetId": "test"}}]}).raise_for_status()


httpx.put(f"{PS}/topics/femora-budget").raise_for_status()
httpx.put(f"{PS}/subscriptions/femora-killswitch", json={"topic": "projects/femora-local/topics/femora-budget", "ackDeadlineSeconds": 60,
          "pushConfig": {"pushEndpoint": "http://127.0.0.1:8704/push"}}).raise_for_status()

out = {"1_before": reply()}
publish(5.0, 0.5)
time.sleep(3)
out["2_after_50pct_notification"] = reply()
out["2_invoker_still_bound"] = any(MEMBER in b["members"] for b in policy["bindings"] if b["role"] == "roles/run.invoker")
t0 = time.monotonic()
publish(10.42, 1.0)
for _ in range(100):
    if not any(MEMBER in b["members"] for b in policy["bindings"] if b["role"] == "roles/run.invoker"):
        break
    time.sleep(0.05)
out["3_revoked_after_s"] = round(time.monotonic() - t0, 2)
out["3_after_100pct_notification"] = reply()
out["3_policy_now"] = policy["bindings"]
publish(11.0, 1.0)
time.sleep(2)
out["4_repeat_notification_events"] = [e.split(" ", 1)[1] for e in events]
print(json.dumps(out, indent=2))
ok = (out["1_before"].startswith("done") and out["2_after_50pct_notification"].startswith("done") and out["2_invoker_still_bound"]
      and '"MODEL_HTTP_ERROR"' in out["3_after_100pct_notification"] and '"fallback":"local"' in out["3_after_100pct_notification"])
print("CHAIN OK" if ok else "CHAIN FAILED")
sys.exit(0 if ok else 1)
