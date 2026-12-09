"""Connector state, persistent and shared by every Cloud Run instance (Firestore in staging, memory in tests).

What is stored, and nothing else:
  epic_pending/{sha256(state)}       owner, sha256(pending_id), sealed{PKCE verifier, nonce}, expire_at (+10 min)
  epic_connections/{sha256(handle)}  owner, sealed{Epic token set}, created, synced_at, expire_at (≤ 1 h)
  epic_control/connector             enabled, changed_at, changed_by (hash)   — the kill switch; absent = OFF
  epic_quota/{kind:owner:day}        n, expire_at (+2 days)

* owner = SHA-256 of the Google account's stable `sub`, never the e-mail or name.
* The OAuth state, pending ID and session handle are stored only as SHA-256 hashes: a database reader cannot
  replay them.
* Tokens are sealed by Cloud KMS with the document ID as additional authenticated data.
* No health record content, patient name or patient ID is stored: profiles are built per request and returned.
* Every document carries expire_at; Firestore TTL deletes it, and reads treat expired documents as absent."""
from __future__ import annotations

import datetime as dt
import hashlib
import json
import secrets
import time
from dataclasses import dataclass
from typing import Callable

from .docs import Docs
from .sealer import Sealer
from .smart import TokenSet

PENDING, CONN, CONTROL, QUOTA = "epic_pending", "epic_connections", "epic_control", "epic_quota"
SWITCH = "connector"
PENDING_TTL = 600


def h(v: str) -> str:
    return hashlib.sha256(v.encode()).hexdigest()


def owner_of(sub: str) -> str:
    return h("femora-epic-owner/v1:" + sub)


@dataclass
class Pending:
    owner: str
    pid_hash: str
    verifier: str
    nonce: str
    pkce: bool


@dataclass
class Connection:
    cid: str
    owner: str
    created: float
    expires: float
    synced_at: float


class EpicStore:
    SWITCH_CACHE_S = 5.0     # bounds Firestore reads from the public /status endpoint; "off" reaches every instance ≤ 5 s

    def __init__(self, docs: Docs, sealer: Sealer, ttl_s: int, clock: Callable[[], float] = time.time):
        self.docs, self.sealer, self.ttl, self.clock = docs, sealer, ttl_s, clock
        self._switch: tuple[float, dict] | None = None

    # --- kill switch --------------------------------------------------------------------------------------------
    async def switch(self, fresh: bool = False) -> dict:
        now = time.monotonic()
        if not fresh and self._switch and now - self._switch[0] < self.SWITCH_CACHE_S:
            return self._switch[1]
        d = await self.docs.get(CONTROL, SWITCH)                 # raises StoreError → callers fail closed
        val = {"enabled": bool(d and d.get("enabled") is True), "changed_at": (d or {}).get("changed_at")}
        self._switch = (now, val)
        return val

    async def set_switch(self, enabled: bool, by: str) -> None:
        self._switch = None
        await self.docs.put(CONTROL, SWITCH, {"enabled": enabled, "changed_at": self.clock(), "changed_by": h(by)[:16]})
        self._switch = None

    # --- authorisation start / completion ---------------------------------------------------------------------
    async def begin(self, owner: str, verifier: str, nonce: str, pkce: bool) -> tuple[str, str]:
        state, pending_id = secrets.token_urlsafe(32), secrets.token_urlsafe(32)
        pid = h(state)
        sealed = await self.sealer.seal(json.dumps({"v": verifier, "n": nonce}).encode(), f"{PENDING}/{pid}")
        now = self.clock()
        await self.docs.create(PENDING, pid, {"owner": owner, "pid_hash": h(pending_id), "sealed": sealed,
                                              "pkce": pkce, "created": now, "expire_at": now + PENDING_TTL})
        return state, pending_id

    async def take_pending(self, state: str) -> Pending | None:
        """Single use: the first caller gets it, every later or concurrent caller gets None."""
        if not state or len(state) > 200:
            return None
        pid = h(state)
        d = await self.docs.take(PENDING, pid)
        if not d:
            return None
        secret = json.loads(await self.sealer.open(d["sealed"], f"{PENDING}/{pid}"))
        return Pending(d["owner"], d["pid_hash"], secret["v"], secret["n"], bool(d["pkce"]))

    async def connect(self, owner: str, ts: TokenSet) -> tuple[str, float]:
        """Stores the sealed tokens. One connection per person: earlier ones are erased first."""
        for cid in await self.docs.find(CONN, "owner", owner):
            await self.docs.delete(CONN, cid)
        handle = secrets.token_urlsafe(32)
        cid, now = h(handle), self.clock()
        expires = now + self.ttl if ts.refresh_token else min(now + self.ttl, ts.expires_at)
        sealed = await self.sealer.seal(json.dumps(ts.__dict__).encode(), f"{CONN}/{cid}")
        await self.docs.put(CONN, cid, {"owner": owner, "sealed": sealed, "created": now, "synced_at": 0.0,
                                        "expire_at": expires})
        return handle, expires

    # --- connected session --------------------------------------------------------------------------------------
    async def get(self, handle: str) -> Connection | None:
        if not handle or len(handle) > 100:
            return None
        cid = h(handle)
        d = await self.docs.get(CONN, cid)
        if not d:
            return None
        return Connection(cid, d["owner"], d["created"], d["expire_at"], float(d.get("synced_at") or 0))

    async def tokens(self, c: Connection) -> TokenSet:
        d = await self.docs.get(CONN, c.cid)
        if not d:
            raise KeyError("gone")
        return TokenSet(**json.loads(await self.sealer.open(d["sealed"], f"{CONN}/{c.cid}")))

    async def update_tokens(self, c: Connection, ts: TokenSet) -> None:
        await self.docs.update(CONN, c.cid, {"sealed": await self.sealer.seal(json.dumps(ts.__dict__).encode(), f"{CONN}/{c.cid}")})

    async def claim_sync(self, c: Connection, min_interval: float) -> bool:
        """Compare-and-set on synced_at, so two instances cannot both start a sync inside the interval."""
        now = self.clock()
        if now - c.synced_at < min_interval:
            return False
        return await self.docs.update(CONN, c.cid, {"synced_at": now}, if_value=("synced_at", c.synced_at))

    async def delete(self, c: Connection) -> bool:
        return await self.docs.delete(CONN, c.cid)

    async def erase_owner(self, owner: str) -> dict:
        """Everything FEMORA holds for one person: connections (sealed tokens) and unfinished sign-ins."""
        n = {"connections": 0, "pending": 0}
        for coll, key in ((CONN, "connections"), (PENDING, "pending")):
            for doc_id in await self.docs.find(coll, "owner", owner):
                n[key] += await self.docs.delete(coll, doc_id)
        return n

    async def purge_all(self) -> int:
        n = 0
        for coll in (CONN, PENDING):
            for _ in range(100):                              # 100 × 500 documents; bounded, never loops forever
                ids = await self.docs.ids(coll)
                if not ids:
                    break
                for doc_id in ids:
                    n += await self.docs.delete(coll, doc_id)
        return n

    async def counts(self) -> dict:
        return {"connections": len(await self.docs.ids(CONN)), "pending": len(await self.docs.ids(PENDING))}

    # --- quotas -----------------------------------------------------------------------------------------------
    async def within(self, kind: str, key: str, limit: int) -> bool:
        day = dt.datetime.fromtimestamp(self.clock(), dt.timezone.utc).strftime("%Y%m%d")
        n = await self.docs.incr(QUOTA, f"{kind}:{key}:{day}", "n", self.clock() + 2 * 86400)
        return n <= limit
