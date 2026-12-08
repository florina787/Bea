"""Persistent limits: restarts, concurrency, the monthly meter and fail-closed behaviour.

Every test runs against the in-memory store and, when QUOTA_EMU=host:port is set, against the Firestore emulator
(`gcloud emulators firestore start --host-port=127.0.0.1:8681`). A "restart" is a brand-new Quotas object (and, for
Firestore, a brand-new client) over the same database: nothing is carried over in memory."""
from __future__ import annotations

import asyncio
import os
import uuid

import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.quota import FirestoreQuotaStore, MemoryQuotaStore, Quotas

EMU = os.environ.get("QUOTA_EMU", "")
BACKENDS = ["memory"] + (["firestore"] if EMU else [])


class Backend:
    """Makes fresh store objects over one shared database (a new process each time, as after a restart)."""

    def __init__(self, kind: str):
        self.kind, self.project, self.mem = kind, f"quota-test-{uuid.uuid4().hex[:8]}", MemoryQuotaStore()

    def store(self):
        return self.mem if self.kind == "memory" else FirestoreQuotaStore(self.project, emulator_host=EMU)


@pytest.fixture(params=BACKENDS)
def backend(request):
    return Backend(request.param)


T0 = 1_800_000_000.0


def quotas(store, t=T0, **kw):
    args = dict(per_minute=1000, per_user_daily=3, global_daily=5, monthly_cap_usd=10.0, usd_per_second=0.00036)
    args.update(kw)
    return Quotas(store, clock=lambda: t, **args)


async def admit(q: Quotas, sub: str):
    d = await q.acquire(sub)
    if d is None:
        q.release(sub)
    return d


def test_restart_does_not_reset_a_users_daily_quota(backend):
    async def go():
        q1 = quotas(backend.store())
        for _ in range(3):
            assert await admit(q1, "alice") is None
        assert (await admit(q1, "alice")).code == "USER_DAILY_LIMIT"
        q2 = quotas(backend.store())                      # restart / new revision
        assert (await admit(q2, "alice")).code == "USER_DAILY_LIMIT"
        assert await admit(q2, "bob") is None             # other people are unaffected
    asyncio.run(go())


def test_restart_does_not_reset_the_global_daily_limit(backend):
    async def go():
        q1 = quotas(backend.store())
        for who in ["a", "b", "c", "d", "e"]:
            assert await admit(q1, who) is None
        q2 = quotas(backend.store())
        assert (await admit(q2, "f")).code == "DAILY_LIMIT_REACHED"
        q3 = quotas(backend.store(), t=T0 + 86_400)       # next UTC day: a fresh allowance
        assert await admit(q3, "f") is None
    asyncio.run(go())


def test_concurrent_requests_never_exceed_the_global_limit(backend):
    async def go():
        q = quotas(backend.store(), per_user_daily=100, global_daily=7)
        results = await asyncio.gather(*(admit(q, f"user-{i}") for i in range(40)))
        assert sum(r is None for r in results) == 7
        assert all(r.code == "DAILY_LIMIT_REACHED" for r in results if r)
        nu, ng = await backend.store().counts("2027-01-15", "x")   # the refunds left the counter exact
        assert ng == 7
    asyncio.run(go())


def test_concurrent_requests_for_one_person_never_exceed_their_limit(backend):
    async def go():
        store = backend.store()
        # Bypass the in-memory one-at-a-time rule to hit the store directly, as several instances would.
        results = await asyncio.gather(*(store.reserve("2027-01-15", "same-user", 3, 1000) for _ in range(25)))
        assert sum(r is None for r in results) == 3
        nu, ng = await backend.store().counts("2027-01-15", "same-user")
        assert (nu, ng) == (3, 3)
    asyncio.run(go())


def test_monthly_meter_stops_replies_and_survives_restart(backend):
    async def go():
        q1 = quotas(backend.store(), per_user_daily=1000, global_daily=1000, monthly_cap_usd=0.01, usd_per_second=0.001)
        assert await admit(q1, "a") is None
        await q1.record(6.0)                              # $0.006
        assert await admit(q1, "a") is None
        await q1.record(5.0)                              # $0.011 > $0.01
        assert (await admit(q1, "a")).code == "MONTHLY_BUDGET_REACHED"
        q2 = quotas(backend.store(), per_user_daily=1000, global_daily=1000, monthly_cap_usd=0.01)
        assert (await admit(q2, "b")).code == "MONTHLY_BUDGET_REACHED"
        q3 = quotas(backend.store(), t=T0 + 40 * 86_400, monthly_cap_usd=0.01)   # next month
        assert await admit(q3, "b") is None
    asyncio.run(go())


class Broken(MemoryQuotaStore):
    def __init__(self, fail_reserve=True, fail_spend=False):
        super().__init__()
        self.fail_reserve, self.fail_spend = fail_reserve, fail_spend

    async def reserve(self, *a):
        if self.fail_reserve:
            raise ConnectionError("down")
        return await super().reserve(*a)

    async def add_spend(self, *a):
        if self.fail_spend:
            raise ConnectionError("down")
        return await super().add_spend(*a)


def test_store_failure_fails_closed():
    async def go():
        q = quotas(Broken())
        assert (await q.acquire("a")).code == "QUOTA_UNAVAILABLE"
        assert q.active() == 0
    asyncio.run(go())


def test_slow_store_fails_closed():
    class Slow(MemoryQuotaStore):
        async def spent(self, month):
            await asyncio.sleep(1)
            return 0
    async def go():
        q = Quotas(Slow(), 10, 10, 10, 10.0, 0.00036, clock=lambda: T0, store_timeout_s=0.05)
        assert (await q.acquire("a")).code == "QUOTA_UNAVAILABLE"
    asyncio.run(go())


def test_unrecorded_spend_blocks_new_replies_until_saved():
    async def go():
        store = Broken(fail_reserve=False, fail_spend=True)
        q = quotas(store)
        assert await admit(q, "a") is None
        await q.record(10)                                # the store refuses the meter write
        assert (await admit(q, "a")).code == "QUOTA_UNAVAILABLE"
        store.fail_spend = False                          # store back: the pending amount is saved first
        assert await admit(q, "a") is None
        assert await store.spent("2027-01") > 0
    asyncio.run(go())


def test_api_restart_keeps_quota(backend):
    """Two API processes in sequence over the same database: the second refuses what the first used up."""
    from .test_inference import AUTH, BODY, CLIENT_ID, LEADER, OTHER_LEADER, leader_verifier, ollama
    from app.llm import LlmClient
    from app.main import create_app
    import httpx

    def app():
        s = Settings(environment="test", hosted_inference_enabled=True, llm_url="http://llm.test", google_client_ids=(CLIENT_ID,),
                     leader_allowlist=frozenset({LEADER, OTHER_LEADER}), per_user_daily=1)
        llm = LlmClient("http://llm.test", "m", transport=httpx.MockTransport(ollama(["Fine."])))
        return TestClient(create_app(s, leader_verifier=leader_verifier, llm=llm, quota_store=backend.store()))

    assert app().post("/v1/muse/respond", json=BODY, headers=AUTH).status_code == 200
    r = app().post("/v1/muse/respond", json=BODY, headers=AUTH)
    assert r.status_code == 429 and r.json()["error"]["code"] == "USER_DAILY_LIMIT"
