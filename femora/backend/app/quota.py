"""Persistent usage limits and the monthly compute meter for cloud inference.

Survives restarts and new revisions, and is correct under concurrency:
  - daily counters (per person and global) live in Firestore and are changed only by atomic server-side increments.
    A request increments both counters in one commit and reads back the new values; if either is over its limit, it
    decrements both and is refused. Each increment returns a distinct value, so no more than `limit` requests can ever
    be admitted, however many arrive at once.
  - the monthly compute meter adds the measured cost of every model call (wall time x the Cloud Run rate of the model
    service plus the API relay) and refuses new replies once the cap is reached. This is the spending stop that does not
    depend on Google's billing data, which can lag by hours.
  - anything unexpected from the store (unreachable, slow, malformed) refuses the request: fail closed, Muse answers on
    the device.
Per-minute pacing and "one reply at a time" stay in memory: the API runs as one instance (max_instance_count = 1), and
a restart can only make them reset to empty, which never admits more than the persistent daily and monthly limits.
Documents carry expire_at and are deleted by a Firestore TTL policy. No message text and no e-mail is stored: the user
key is a SHA-256 of Google's account id with a fixed purpose prefix."""
from __future__ import annotations

import asyncio
import hashlib
import threading
import time
from collections import deque
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Awaitable, Callable, Protocol

import httpx

DAY_COLLECTION = "inference_quota"
SPEND_COLLECTION = "inference_spend"


@dataclass(frozen=True)
class Denied:
    code: str
    message: str
    retry_after: int


MESSAGES = {
    "REPLY_IN_PROGRESS": "Muse is still answering your last message.",
    "SLOW_DOWN": "Please wait a moment before sending another message.",
    "USER_DAILY_LIMIT": "You've reached today's limit for cloud AI replies. Muse will answer on this device.",
    "DAILY_LIMIT_REACHED": "FEMORA's cloud AI has reached today's limit. Muse will answer on this device.",
    "MONTHLY_BUDGET_REACHED": "FEMORA's cloud AI has reached this month's budget. Muse will answer on this device.",
    "QUOTA_UNAVAILABLE": "FEMORA's cloud AI can't check its limits right now. Muse will answer on this device.",
}


def user_key(sub: str) -> str:
    return hashlib.sha256(f"femora-inference-quota/v1:{sub}".encode()).hexdigest()[:32]


def utc_day(now: float) -> str:
    return datetime.fromtimestamp(now, tz=timezone.utc).strftime("%Y-%m-%d")


def utc_month(now: float) -> str:
    return datetime.fromtimestamp(now, tz=timezone.utc).strftime("%Y-%m")


def until_midnight(now: float) -> int:
    return 86_400 - int(now) % 86_400


class QuotaStore(Protocol):
    async def reserve(self, day: str, user: str, user_limit: int, global_limit: int) -> str | None: ...
    async def spent(self, month: str) -> int: ...                      # micro-USD
    async def add_spend(self, month: str, micro_usd: int) -> None: ...
    async def counts(self, day: str, user: str) -> tuple[int, int]: ...


class MemoryQuotaStore:
    """Same semantics as Firestore, for local development and tests. Share one instance between app instances to
    model a restart against persistent storage."""

    def __init__(self):
        self.n: dict[str, int] = {}
        self.micro: dict[str, int] = {}
        self._lock = asyncio.Lock()

    async def reserve(self, day, user, user_limit, global_limit):
        async with self._lock:
            u, g = f"{day}_{user}", day
            self.n[u] = self.n.get(u, 0) + 1
            self.n[g] = self.n.get(g, 0) + 1
            nu, ng = self.n[u], self.n[g]
        await asyncio.sleep(0)   # let concurrent callers interleave, as they would against a real store
        if ng > global_limit or nu > user_limit:
            async with self._lock:
                self.n[u] -= 1
                self.n[g] -= 1
            return "DAILY_LIMIT_REACHED" if ng > global_limit else "USER_DAILY_LIMIT"
        return None

    async def spent(self, month):
        return self.micro.get(month, 0)

    async def add_spend(self, month, micro_usd):
        async with self._lock:
            self.micro[month] = self.micro.get(month, 0) + micro_usd

    async def counts(self, day, user):
        return self.n.get(f"{day}_{user}", 0), self.n.get(day, 0)


def google_access_token() -> str:
    import google.auth
    from google.auth.transport.requests import Request
    creds, _ = google.auth.default(scopes=["https://www.googleapis.com/auth/datastore"])
    creds.refresh(Request())
    return creds.token


class FirestoreQuotaStore:
    """Firestore Native over REST: atomic increments with read-back (commit + updateTransforms)."""

    def __init__(self, project: str, database: str = "(default)", http: httpx.AsyncClient | None = None,
                 token: Callable[[], str] = google_access_token, emulator_host: str = "", clock: Callable[[], float] = time.time):
        base = f"http://{emulator_host}/v1/" if emulator_host else "https://firestore.googleapis.com/v1/"
        self.root = f"projects/{project}/databases/{database}/documents"
        self.base, self.http, self.clock = base, http or httpx.AsyncClient(timeout=5), clock
        self.token = (lambda: "owner") if emulator_host else token
        self._tok, self._exp = "", 0.0

    async def _headers(self) -> dict:
        if time.time() > self._exp:
            self._tok, self._exp = await asyncio.to_thread(self.token), time.time() + 1800
        return {"Authorization": f"Bearer {self._tok}"}

    def _expire(self, days: int) -> dict:
        t = datetime.fromtimestamp(self.clock(), tz=timezone.utc) + timedelta(days=days)
        return {"timestampValue": t.strftime("%Y-%m-%dT%H:%M:%SZ")}

    def _incr(self, coll: str, doc: str, field: str, by: int, keep_days: int) -> dict:
        return {"update": {"name": f"{self.root}/{coll}/{doc}", "fields": {"expire_at": self._expire(keep_days)}},
                "updateMask": {"fieldPaths": ["expire_at"]},
                "updateTransforms": [{"fieldPath": field, "increment": {"integerValue": str(by)}}]}

    async def _commit(self, writes: list[dict]) -> list[int]:
        r = await self.http.post(f"{self.base}{self.root}:commit", json={"writes": writes}, headers=await self._headers())
        r.raise_for_status()
        return [int(w["transformResults"][0]["integerValue"]) for w in r.json()["writeResults"]]

    async def _get(self, coll: str, doc: str, field: str) -> int:
        r = await self.http.get(f"{self.base}{self.root}/{coll}/{doc}", headers=await self._headers())
        if r.status_code == 404:
            return 0
        r.raise_for_status()
        v = r.json().get("fields", {}).get(field, {})
        return int(v.get("integerValue", 0))

    async def reserve(self, day, user, user_limit, global_limit):
        nu, ng = await self._commit([self._incr(DAY_COLLECTION, f"{day}_{user}", "n", 1, 3),
                                     self._incr(DAY_COLLECTION, day, "n", 1, 3)])
        if ng > global_limit or nu > user_limit:
            await self._commit([self._incr(DAY_COLLECTION, f"{day}_{user}", "n", -1, 3),
                                self._incr(DAY_COLLECTION, day, "n", -1, 3)])
            return "DAILY_LIMIT_REACHED" if ng > global_limit else "USER_DAILY_LIMIT"
        return None

    async def spent(self, month):
        return await self._get(SPEND_COLLECTION, month, "micro_usd")

    async def add_spend(self, month, micro_usd):
        await self._commit([self._incr(SPEND_COLLECTION, month, "micro_usd", micro_usd, 62)])

    async def counts(self, day, user):
        return await self._get(DAY_COLLECTION, f"{day}_{user}", "n"), await self._get(DAY_COLLECTION, day, "n")


class Quotas:
    def __init__(self, store: QuotaStore, per_minute: int, per_user_daily: int, global_daily: int, monthly_cap_usd: float,
                 usd_per_second: float, clock: Callable[[], float] = time.time, store_timeout_s: float = 5):
        self.store, self.per_minute, self.per_user_daily, self.global_daily = store, per_minute, per_user_daily, global_daily
        self.cap_micro, self.rate_micro = int(monthly_cap_usd * 1_000_000), usd_per_second * 1_000_000
        self.clock, self.timeout = clock, store_timeout_s
        self._lock = threading.Lock()
        self._minute: dict[str, deque[float]] = {}
        self._active: set[str] = set()
        self._unrecorded = 0     # micro-USD the store didn't accept yet; new replies wait until it is saved

    def _deny(self, code: str, retry_after: int) -> Denied:
        return Denied(code, MESSAGES[code], retry_after)

    async def _call(self, aw: Awaitable):
        return await asyncio.wait_for(aw, self.timeout)

    async def acquire(self, sub: str) -> Denied | None:
        key, now = user_key(sub), self.clock()
        with self._lock:
            if key in self._active:
                return self._deny("REPLY_IN_PROGRESS", 2)
            q = self._minute.setdefault(key, deque())
            while q and now - q[0] > 60:
                q.popleft()
            if len(q) >= self.per_minute:
                return self._deny("SLOW_DOWN", int(60 - (now - q[0])) + 1)
            self._active.add(key)
        try:
            if self._unrecorded:
                pending, self._unrecorded = self._unrecorded, 0
                try:
                    await self._call(self.store.add_spend(utc_month(now), pending))
                except Exception:
                    self._unrecorded += pending
                    raise
            if await self._call(self.store.spent(utc_month(now))) >= self.cap_micro:
                denied = self._deny("MONTHLY_BUDGET_REACHED", until_midnight(now))
            else:
                code = await self._call(self.store.reserve(utc_day(now), key, self.per_user_daily, self.global_daily))
                denied = self._deny(code, until_midnight(now)) if code else None
        except Exception:  # noqa: BLE001 — fail closed
            denied = self._deny("QUOTA_UNAVAILABLE", 60)
        with self._lock:
            if denied:
                self._active.discard(key)
            else:
                self._minute[key].append(now)
        return denied

    def release(self, sub: str) -> None:
        with self._lock:
            self._active.discard(user_key(sub))

    async def record(self, seconds: float) -> None:
        """Adds the measured cost of one model call. Never raises (the reply has already happened). If the store refuses,
        the amount is kept and every new reply is refused until it has been saved."""
        micro = max(1, round(max(seconds, 1.0) * self.rate_micro))
        try:
            await self._call(self.store.add_spend(utc_month(self.clock()), micro))
        except Exception:  # noqa: BLE001
            self._unrecorded += micro

    async def budget_left(self) -> bool:
        try:
            return await self._call(self.store.spent(utc_month(self.clock()))) < self.cap_micro
        except Exception:  # noqa: BLE001
            return False

    def active(self) -> int:
        with self._lock:
            return len(self._active)
