"""The connector's storage layer, run against BOTH backends: memory, and Firestore through the official Firestore
emulator (FIRESTORE_EMULATOR_HOST, e.g. 127.0.0.1:8681; these cases are skipped when it is not set). Also KMS sealing
against a mock KMS that checks additional authenticated data like the real service."""
from __future__ import annotations

import asyncio
import base64
import json
import os
import uuid

import httpx
import pytest
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from app.epic.docs import FirestoreDocs, MemoryDocs, StoreError
from app.epic.sealer import KmsSealer, LocalSealer
from app.epic.smart import TokenSet
from app.epic.store import CONN, PENDING, EpicStore, owner_of

EMU = os.environ.get("FIRESTORE_EMULATOR_HOST", "")


def emulator_docs(project: str | None = None) -> FirestoreDocs:
    # No keep-alive: every request gets its own connection, so the client is safe across event loops in tests.
    http = httpx.AsyncClient(limits=httpx.Limits(max_keepalive_connections=0), timeout=10)
    return FirestoreDocs(project or f"femora-test-{uuid.uuid4().hex[:8]}", "(default)", http, lambda: "owner",
                         host=f"http://{EMU}")


BACKENDS = ["memory", pytest.param("firestore", marks=pytest.mark.skipif(not EMU, reason="Firestore emulator not running"))]


@pytest.fixture(params=BACKENDS)
def docs(request):
    return MemoryDocs() if request.param == "memory" else emulator_docs()


def run(coro):
    return asyncio.run(coro)


def test_basic_documents(docs):
    async def go():
        assert await docs.get("c", "a") is None
        assert await docs.create("c", "a", {"s": "x", "i": 3, "f": 1.5, "b": True, "y": b"\x00\x01", "expire_at": 4e9})
        assert not await docs.create("c", "a", {"s": "dup"})             # create never overwrites
        d = await docs.get("c", "a")
        assert d["s"] == "x" and d["i"] == 3 and d["f"] == 1.5 and d["b"] is True and d["y"] == b"\x00\x01"
        assert abs(d["expire_at"] - 4e9) < 1
        assert await docs.update("c", "a", {"i": 4})
        assert not await docs.update("c", "missing", {"i": 1})
        assert await docs.update("c", "a", {"i": 5}, if_value=("i", 4))
        assert not await docs.update("c", "a", {"i": 6}, if_value=("i", 4))  # compare-and-set lost
        assert (await docs.get("c", "a"))["i"] == 5
        await docs.put("c", "b", {"owner": "o1"})
        await docs.put("c", "d", {"owner": "o2"})
        assert sorted(await docs.find("c", "owner", "o1")) == ["b"]
        assert sorted(await docs.ids("c")) == ["a", "b", "d"]
        assert await docs.delete("c", "b") and not await docs.delete("c", "b")
    run(go())


def test_expired_documents_are_treated_as_absent(docs):
    async def go():
        await docs.put("c", "old", {"v": 1, "expire_at": 1000.0})
        assert await docs.get("c", "old") is None and await docs.take("c", "old") is None
    run(go())


def test_take_is_single_use_even_when_concurrent(docs):
    async def go():
        for i in range(5):
            await docs.create("p", f"s{i}", {"v": i, "expire_at": 4e9})
            got = await asyncio.gather(*[docs.take("p", f"s{i}") for _ in range(4)])
            assert sum(g is not None for g in got) == 1, got
            assert await docs.take("p", f"s{i}") is None
    run(go())


def test_atomic_increment(docs):
    async def go():
        got = await asyncio.gather(*[docs.incr("q", "k", "n", 4e9) for _ in range(10)])
        assert sorted(got) == list(range(1, 11))
    run(go())


def test_store_persists_only_hashes_ciphertext_and_timestamps(docs):
    sealer = LocalSealer()
    st = EpicStore(docs, sealer, 3600)
    ts = TokenSet("ACCESS-TOKEN-SECRET", 4e9, "patient/Observation.read", "PATIENT-123")

    async def go():
        state, pid = await st.begin(owner_of("google-sub-a"), "VERIFIER-SECRET", "NONCE-SECRET", True)
        p = await st.take_pending(state)
        assert p.verifier == "VERIFIER-SECRET" and p.owner == owner_of("google-sub-a")
        handle, _ = await st.connect(p.owner, ts)
        state2, _ = await st.begin(p.owner, "V2", "N2", True)
        raw = json.dumps({c: {i: await docs.get(c, i) for i in await docs.ids(c)} for c in (CONN, PENDING)}, default=repr)
        for secret in ("ACCESS-TOKEN-SECRET", "PATIENT-123", "VERIFIER-SECRET", "NONCE-SECRET", "V2", handle, state, state2,
                       pid, "google-sub-a"):
            assert secret not in raw, secret
        c = await st.get(handle)
        assert (await st.tokens(c)).access_token == "ACCESS-TOKEN-SECRET"
        # Sealed under this document's id: ciphertext moved to another document does not open.
        other, _ = await st.connect(owner_of("google-sub-b"), ts)
        oc = await st.get(other)
        await docs.update(CONN, oc.cid, {"sealed": (await docs.get(CONN, c.cid))["sealed"]})
        with pytest.raises(StoreError):
            await st.tokens(oc)
    run(go())


def test_one_connection_per_person_and_erase_owner(docs):
    st = EpicStore(docs, LocalSealer(), 3600)
    ts = TokenSet("t", 4e9, "s", "p")

    async def go():
        a, b = owner_of("a"), owner_of("b")
        h1, _ = await st.connect(a, ts)
        h2, _ = await st.connect(a, ts)
        assert await st.get(h1) is None and await st.get(h2)           # reconnecting replaces the old connection
        hb, _ = await st.connect(b, ts)
        await st.begin(a, "v", "n", True)
        assert await st.erase_owner(a) == {"connections": 1, "pending": 1}
        assert await st.get(h2) is None and await st.get(hb)            # only that person's data
    run(go())


def test_switch_absent_means_off_and_persists(docs):
    async def go():
        st = EpicStore(docs, LocalSealer(), 3600)
        assert (await st.switch())["enabled"] is False
        await st.set_switch(True, "operator@example.test")
        assert (await EpicStore(docs, LocalSealer(), 3600).switch())["enabled"] is True   # a "new instance"
        await st.set_switch(False, "operator@example.test")
        assert (await st.switch())["enabled"] is False
    run(go())


@pytest.mark.skipif(not EMU, reason="Firestore emulator not running")
def test_firestore_unreachable_raises_store_error():
    http = httpx.AsyncClient(timeout=1)
    d = FirestoreDocs("p", "(default)", http, lambda: "owner", host="http://127.0.0.1:9")
    with pytest.raises(StoreError):
        run(d.get("c", "x"))


class MockKms:
    """Same contract as Cloud KMS encrypt/decrypt: AAD must match on decrypt."""

    def __init__(self):
        self.k, self.calls = AESGCM(AESGCM.generate_key(bit_length=256)), []

    def __call__(self, req: httpx.Request) -> httpx.Response:
        self.calls.append(req)
        assert req.headers["authorization"] == "Bearer kms-token"
        b = json.loads(req.content)
        aad = base64.b64decode(b.get("additionalAuthenticatedData", ""))
        if str(req.url).endswith(":encrypt"):
            n = os.urandom(12)
            return httpx.Response(200, json={"ciphertext": base64.b64encode(n + self.k.encrypt(n, base64.b64decode(b["plaintext"]), aad)).decode()})
        raw = base64.b64decode(b["ciphertext"])
        try:
            return httpx.Response(200, json={"plaintext": base64.b64encode(self.k.decrypt(raw[:12], raw[12:], aad)).decode()})
        except Exception:  # noqa: BLE001
            return httpx.Response(400, json={"error": {"status": "INVALID_ARGUMENT"}})


def test_kms_sealer_round_trip_and_aad_binding():
    kms = MockKms()
    key = "projects/femora-516922/locations/northamerica-northeast1/keyRings/femora/cryptoKeys/epic-tokens"
    s = KmsSealer(key, httpx.AsyncClient(transport=httpx.MockTransport(kms)), lambda: "kms-token")

    async def go():
        blob = await s.seal(b"secret", "epic_connections/abc")
        assert b"secret" not in blob
        assert await s.open(blob, "epic_connections/abc") == b"secret"
        with pytest.raises(StoreError):
            await s.open(blob, "epic_connections/other")
    run(go())
    assert str(kms.calls[0].url) == f"https://cloudkms.googleapis.com/v1/{key}:encrypt"


def test_switch_off_reaches_other_instances_within_the_cache_window(docs, monkeypatch):
    import app.epic.store as store_mod
    t = [1000.0]
    monkeypatch.setattr(store_mod.time, "monotonic", lambda: t[0])

    async def go():
        a, b = EpicStore(docs, LocalSealer(), 3600), EpicStore(docs, LocalSealer(), 3600)
        await a.set_switch(True, "op")
        assert (await b.switch())["enabled"] is True
        await a.set_switch(False, "op")
        assert (await a.switch())["enabled"] is False                 # the instance that switched: immediately
        t[0] += EpicStore.SWITCH_CACHE_S + 0.01
        assert (await b.switch())["enabled"] is False                 # every other instance: within 5 s
    run(go())
