"""End-to-end harness for the Epic connector (local only; never deployed).

Runs, in one process:
  * two FEMORA API instances (separate app objects = separate Cloud Run instances) on :8091 and :8092, sharing only
    what real instances share: Firestore (the emulator at FIRESTORE_EMULATOR_HOST) and the sealing key (stands in for
    Cloud KMS);
  * a round-robin front end on :8090 that alternates requests between the two instances and writes a request log
    with exactly the fields Cloud Run's request log records: method, full URL (path AND query) and Referer;
  * a mock Epic (the one from tests/test_epic.py) plus :8099, a control port for the browser test: "approve" an
    authorize URL (what a patient signing in at Epic does), "restart" both instances, dump what Firestore holds.

Google sign-in is replaced by unsigned test tokens from the browser test's Google Identity Services stub; the real
verifier is google-auth (tests/test_epic.py checks the dependency, not Google's signature)."""
from __future__ import annotations

import asyncio
import base64
import json
import os
import sys
from urllib.parse import parse_qs, urlsplit, urlencode

import httpx
import uvicorn
from starlette.applications import Starlette
from starlette.requests import Request
from starlette.responses import JSONResponse, Response
from starlette.routing import Route

import tests.test_epic as te
from app.config import Settings
from app.epic.config import EpicSettings
from app.epic.docs import FirestoreDocs
from app.epic.sealer import LocalSealer
from app.epic.store import CONN, PENDING, EpicStore
from app.main import create_app
from tests.conftest import AUD, OPERATOR, fake_verifier

WEB = os.environ.get("E2E_WEB", "http://127.0.0.1:4173")
REDIRECT = f"{WEB}/epic-callback.html"
GOOGLE_CLIENT = "e2e-web-client.apps.googleusercontent.com"
LOG = os.environ.get("E2E_REQUEST_LOG", "e2e-request-log.txt")
te.CALLBACK = REDIRECT                                     # MockEpic checks the registered redirect URI
MOCK = te.MockEpic(page_size=3)
SEAL_KEY = os.urandom(32)
PROJECT = "femora-e2e"


def e2e_user_verifier(token: str, audiences: tuple[str, ...]) -> dict:
    claims = json.loads(base64.urlsafe_b64decode(token.split(".")[1] + "=="))
    if claims.get("iss") != "e2e-test-issuer" or claims.get("aud") not in audiences:
        raise ValueError("bad token")
    return claims


def docs() -> FirestoreDocs:
    return FirestoreDocs(PROJECT, "(default)", httpx.AsyncClient(timeout=10), lambda: "owner",
                         host=f"http://{os.environ['FIRESTORE_EMULATOR_HOST']}")


def instance():
    s = Settings(environment="local", allowed_origins=(WEB,), auth_audiences=(AUD,), operator_principals=(OPERATOR,))
    es = EpicSettings(mode="sandbox", environment="local", client_id=te.CLIENT, redirect_uri=REDIRECT, store="firestore",
                      firestore_project=PROJECT, google_client_ids=(GOOGLE_CLIENT,),
                      allowlist=("alice@example.test", "bob@example.test"), sync_interval_s=2)
    return create_app(s, verifier=fake_verifier, epic=es, user_verifier=e2e_user_verifier,
                      epic_http=httpx.AsyncClient(transport=httpx.MockTransport(MOCK)), epic_docs=docs(),
                      epic_sealer=LocalSealer(SEAL_KEY))


ACCESS_LOG = LOG.replace(".txt", "-instance-access.txt")


class Swappable:
    """An ASGI slot whose app can be replaced: a "restart" throws away every in-memory object of the instance.
    Writes the instance's access log (client, method, full path with query, Referer, status) itself: FEMORA's JSON
    logging replaces uvicorn's access-log handler, so uvicorn's own file would stay empty."""

    def __init__(self, port: int):
        self.app, self.generation, self.port = instance(), 1, port

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        status = {}

        async def send_(m):
            if m["type"] == "http.response.start":
                status["s"] = m["status"]
            await send(m)
        await self.app(scope, receive, send_)
        qs = scope.get("query_string", b"").decode()
        ref = dict(scope.get("headers") or []).get(b"referer", b"").decode()
        with open(ACCESS_LOG, "a") as f:
            f.write(f'{self.port} "{scope["method"]} {scope["path"]}{"?" + qs if qs else ""}" {status.get("s")} referer={ref}\n')


A, B = Swappable(8091), Swappable(8092)
_turn = 0
_last_connect = 0


async def front(request: Request) -> Response:
    global _turn, _last_connect
    port = (8091, 8092)[_turn % 2]
    _turn += 1
    # Force the worst case for state handling: the callback lands on the instance that did NOT start the sign-in.
    if request.url.path == "/v1/epic/connect":
        _last_connect = port
    elif request.url.path == "/v1/epic/callback" and _last_connect:
        port = 8092 if _last_connect == 8091 else 8091
    url = request.url
    with open(LOG, "a") as f:
        f.write(f"{request.method} {url.path}{'?' + url.query if url.query else ''} "
                f"referer={request.headers.get('referer', '')} -> instance:{port}\n")
    hdrs = {k: v for k, v in request.headers.items() if k.lower() not in ("host", "content-length")}
    async with httpx.AsyncClient() as c:
        r = await c.request(request.method, f"http://127.0.0.1:{port}{url.path}", params=url.query,
                            headers=hdrs, content=await request.body())
    out = {k: v for k, v in r.headers.items() if k.lower() not in ("content-length", "content-encoding", "transfer-encoding")}
    return Response(r.content, r.status_code, headers=out)


async def approve(request: Request) -> Response:
    """The patient signs in at 'Epic' and approves: Epic redirects the browser to the registered redirect URI."""
    code, state = MOCK.approve(request.query_params["url"], request.query_params.get("patient", te.PATIENT_ID))
    return JSONResponse({"location": f"{REDIRECT}?{urlencode({'code': code, 'state': state})}", "code": code, "state": state})


async def reset_logs(request: Request) -> Response:
    for f in (LOG, ACCESS_LOG):
        open(f, "w").close()
    return JSONResponse({"reset": True})


async def restart(request: Request) -> Response:
    for s in (A, B):
        s.app, s.generation = instance(), s.generation + 1
    return JSONResponse({"restarted": [A.generation, B.generation]})


async def dump(request: Request) -> Response:
    d, out = docs(), {}
    for coll in (CONN, PENDING, "epic_control", "epic_quota"):
        out[coll] = {i: await d.get(coll, i) for i in await d.ids(coll)}
    return JSONResponse(json.loads(json.dumps(out, default=lambda b: f"<{len(b)} bytes ciphertext>")))


async def secrets_seen(request: Request) -> Response:
    """Everything the mock Epic issued, so the browser test can search the logs for them."""
    return JSONResponse({"codes": list(MOCK.codes), "access_tokens": list(MOCK.tokens)})


control = Starlette(routes=[Route("/approve", approve), Route("/restart", restart, methods=["POST"]), Route("/reset-logs", reset_logs, methods=["POST"]),
                            Route("/dump", dump), Route("/issued", secrets_seen)])
proxy = Starlette(routes=[Route("/{p:path}", front, methods=["GET", "POST", "OPTIONS", "DELETE", "PATCH"])])


async def main():
    for f in (LOG, ACCESS_LOG):
        open(f, "w").close()
    # The front end writes the Cloud Run-style request log; each API instance writes its access log (Swappable).
    # The control port stands in for Epic and the test driver, so it is not part of what FEMORA logs.
    servers = [uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=port, log_config=None, access_log=False))
               for app, port in ((A, 8091), (B, 8092), (proxy, 8090), (control, 8099))]
    print("harness ready", flush=True)
    await asyncio.gather(*(s.serve() for s in servers))


if __name__ == "__main__":
    if not os.environ.get("FIRESTORE_EMULATOR_HOST"):
        sys.exit("start the Firestore emulator and set FIRESTORE_EMULATOR_HOST")
    asyncio.run(main())
