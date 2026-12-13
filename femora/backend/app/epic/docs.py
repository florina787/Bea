"""Small document store used by the Epic connector: an in-memory backend (tests and local development only) and a
Firestore backend (Cloud Run), behind one async interface.

Why Firestore: the connector's state must survive Cloud Run restarts, be shared by every instance, and expire on its
own. Firestore Native mode gives all three without a server to run: atomic preconditions (single-use OAuth state),
atomic increments (per-user quotas) and TTL deletion. It is reached over its REST API with the service's own
identity (no keys); in local tests the official Firestore emulator speaks the same API.

Values are flat: str, int, float, bool, bytes and timezone-aware expiry timestamps (`expire_at`, used by Firestore
TTL). Nothing in here knows what is stored; callers decide, and store only hashes, ciphertext and timestamps."""
from __future__ import annotations

import asyncio
import base64
import copy
import datetime as dt
import threading
import time
from typing import Any, Callable, Protocol
from urllib.parse import quote

import httpx


class StoreError(Exception):
    """Storage unavailable or misbehaving. Callers fail closed."""


class Docs(Protocol):
    async def get(self, coll: str, doc_id: str) -> dict | None: ...
    async def create(self, coll: str, doc_id: str, data: dict) -> bool: ...          # False if it already exists
    async def put(self, coll: str, doc_id: str, data: dict) -> None: ...              # create or replace
    async def take(self, coll: str, doc_id: str) -> dict | None: ...                 # atomic read-and-delete
    async def update(self, coll: str, doc_id: str, fields: dict, if_value: tuple[str, Any] | None = None) -> bool: ...
    async def delete(self, coll: str, doc_id: str) -> bool: ...                      # True if it existed
    async def find(self, coll: str, field: str, value: Any) -> list[str]: ...         # ids where field == value
    async def ids(self, coll: str, limit: int = 500) -> list[str]: ...
    async def incr(self, coll: str, doc_id: str, field: str, expire_at: float) -> int: ...


def expiry(seconds: float, clock: Callable[[], float] = time.time) -> float:
    return clock() + seconds


# ----------------------------------------------------------------------------------------------------------------------
class MemoryDocs:
    """Process-local. Lost on restart and not shared between instances: refused outside local/test (see config)."""

    def __init__(self, clock: Callable[[], float] = time.time):
        self.clock = clock
        self._d: dict[str, dict[str, dict]] = {}
        self._lock = threading.Lock()

    def _coll(self, c: str) -> dict[str, dict]:
        now = self.clock()
        col = self._d.setdefault(c, {})
        for k in [k for k, v in col.items() if v.get("expire_at") is not None and v["expire_at"] <= now]:
            del col[k]                                       # emulates TTL deletion (Firestore: within ~24 h)
        return col

    async def get(self, coll, doc_id):
        with self._lock:
            v = self._coll(coll).get(doc_id)
            return copy.deepcopy(v) if v is not None else None

    async def create(self, coll, doc_id, data):
        with self._lock:
            col = self._coll(coll)
            if doc_id in col:
                return False
            col[doc_id] = copy.deepcopy(data)
            return True

    async def put(self, coll, doc_id, data):
        with self._lock:
            self._coll(coll)[doc_id] = copy.deepcopy(data)

    async def take(self, coll, doc_id):
        with self._lock:
            return self._coll(coll).pop(doc_id, None)

    async def update(self, coll, doc_id, fields, if_value=None):
        with self._lock:
            d = self._coll(coll).get(doc_id)
            if d is None or (if_value is not None and d.get(if_value[0]) != if_value[1]):
                return False
            d.update(copy.deepcopy(fields))
            return True

    async def delete(self, coll, doc_id):
        with self._lock:
            return self._coll(coll).pop(doc_id, None) is not None

    async def find(self, coll, field, value):
        with self._lock:
            return [k for k, v in self._coll(coll).items() if v.get(field) == value]

    async def ids(self, coll, limit=500):
        with self._lock:
            return list(self._coll(coll))[:limit]

    async def incr(self, coll, doc_id, field, expire_at):
        with self._lock:
            d = self._coll(coll).setdefault(doc_id, {})
            d[field] = int(d.get(field, 0)) + 1
            d["expire_at"] = expire_at
            return d[field]

    def dump(self) -> dict:                                  # tests: inspect exactly what would be persisted
        with self._lock:
            return copy.deepcopy({c: dict(self._coll(c)) for c in list(self._d)})


# ----------------------------------------------------------------------------------------------------------------------
def _enc(v: Any) -> dict:
    if isinstance(v, bool):
        return {"booleanValue": v}
    if isinstance(v, int):
        return {"integerValue": str(v)}
    if isinstance(v, float):
        return {"doubleValue": v}
    if isinstance(v, bytes):
        return {"bytesValue": base64.b64encode(v).decode()}
    if v is None:
        return {"nullValue": None}
    if isinstance(v, str):
        return {"stringValue": v}
    raise TypeError(f"unsupported value type {type(v).__name__}")


def _ts(seconds: float) -> dict:
    return {"timestampValue": dt.datetime.fromtimestamp(seconds, dt.timezone.utc).isoformat().replace("+00:00", "Z")}


def _fields(data: dict) -> dict:
    # expire_at is written as a Firestore timestamp so a TTL policy can delete the document on its own.
    return {k: (_ts(v) if k == "expire_at" else _enc(v)) for k, v in data.items()}


def _dec(v: dict) -> Any:
    (kind, raw), = v.items()
    if kind == "integerValue":
        return int(raw)
    if kind == "bytesValue":
        return base64.b64decode(raw)
    if kind == "timestampValue":
        return dt.datetime.fromisoformat(raw.replace("Z", "+00:00")).timestamp()
    if kind == "nullValue":
        return None
    return raw


class FirestoreDocs:
    """Firestore Native mode over REST. `token` returns an OAuth access token for the runtime service account
    (metadata server on Cloud Run) or "owner" for the local emulator."""

    def __init__(self, project: str, database: str, http: httpx.AsyncClient, token: Callable[[], str],
                 host: str = "https://firestore.googleapis.com", clock: Callable[[], float] = time.time):
        self.http, self.token, self.clock = http, token, clock
        self.root = f"projects/{project}/databases/{database}/documents"
        self.base = f"{host.rstrip('/')}/v1/{self.root}"

    def _name(self, coll: str, doc_id: str) -> str:
        return f"{self.root}/{coll}/{quote(doc_id, safe='')}"

    def _url(self, coll: str, doc_id: str) -> str:
        return f"{self.base}/{coll}/{quote(doc_id, safe='')}"

    async def _req(self, method: str, url: str, **kw) -> httpx.Response:
        try:
            tok = await asyncio.to_thread(self.token)
            r = await self.http.request(method, url, headers={"Authorization": f"Bearer {tok}"}, timeout=10, **kw)
        except Exception as e:  # noqa: BLE001
            raise StoreError("unreachable") from e
        if r.status_code >= 500 or r.status_code in (401, 403, 429):
            raise StoreError(f"http_{r.status_code}")
        return r

    def _live(self, doc: dict) -> dict | None:
        data = {k: _dec(v) for k, v in (doc.get("fields") or {}).items()}
        if data.get("expire_at") is not None and data["expire_at"] <= self.clock():
            return None                                       # expired but not yet removed by TTL: treat as absent
        return data

    async def get(self, coll, doc_id):
        r = await self._req("GET", self._url(coll, doc_id))
        if r.status_code == 404:
            return None
        if r.status_code != 200:
            raise StoreError(f"get_{r.status_code}")
        return self._live(r.json())

    async def create(self, coll, doc_id, data):
        r = await self._req("POST", f"{self.base}/{coll}", params={"documentId": doc_id}, json={"fields": _fields(data)})
        if r.status_code == 409:
            return False
        if r.status_code != 200:
            raise StoreError(f"create_{r.status_code}")
        return True

    async def put(self, coll, doc_id, data):
        r = await self._req("PATCH", self._url(coll, doc_id), json={"fields": _fields(data)})
        if r.status_code != 200:
            raise StoreError(f"put_{r.status_code}")

    async def _commit(self, write: dict) -> httpx.Response:
        return await self._req("POST", f"{self.base}:commit", json={"writes": [write]})

    async def take(self, coll, doc_id):
        """Read, then delete on condition that the document is unchanged since the read (updateTime precondition in
        one commit): of two concurrent takers exactly one succeeds."""
        r = await self._req("GET", self._url(coll, doc_id))
        if r.status_code == 404:
            return None
        if r.status_code != 200:
            raise StoreError(f"take_{r.status_code}")
        doc = r.json()
        d = await self._commit({"delete": self._name(coll, doc_id), "currentDocument": {"updateTime": doc["updateTime"]}})
        if d.status_code != 200:
            return None                                       # someone else took it first (FAILED_PRECONDITION)
        return self._live(doc)

    async def update(self, coll, doc_id, fields, if_value=None):
        write = {"update": {"name": self._name(coll, doc_id), "fields": _fields(fields)},
                 "updateMask": {"fieldPaths": list(fields)}}
        if if_value is None:
            write["currentDocument"] = {"exists": True}
        else:
            # Compare-and-set: read, check, then write only if the document has not changed since the read.
            r = await self._req("GET", self._url(coll, doc_id))
            if r.status_code != 200:
                return False
            doc = r.json()
            cur = self._live(doc)
            if cur is None or cur.get(if_value[0]) != if_value[1]:
                return False
            write["currentDocument"] = {"updateTime": doc["updateTime"]}
        w = await self._commit(write)
        if w.status_code in (400, 404, 409):
            return False
        if w.status_code != 200:
            raise StoreError(f"update_{w.status_code}")
        return True

    async def delete(self, coll, doc_id):
        r = await self._commit({"delete": self._name(coll, doc_id), "currentDocument": {"exists": True}})
        if r.status_code == 200:
            return True
        if r.status_code in (400, 404, 409):
            return False
        raise StoreError(f"delete_{r.status_code}")

    async def _query(self, q: dict) -> list[str]:
        r = await self._req("POST", f"{self.base}:runQuery", json={"structuredQuery": q})
        if r.status_code != 200:
            raise StoreError(f"query_{r.status_code}")
        return [row["document"]["name"].rsplit("/", 1)[1] for row in r.json() if row.get("document")]

    async def find(self, coll, field, value):
        return await self._query({"from": [{"collectionId": coll}], "select": {"fields": [{"fieldPath": "__name__"}]},
                                  "where": {"fieldFilter": {"field": {"fieldPath": field}, "op": "EQUAL", "value": _enc(value)}},
                                  "limit": 100})

    async def ids(self, coll, limit=500):
        return await self._query({"from": [{"collectionId": coll}], "select": {"fields": [{"fieldPath": "__name__"}]},
                                  "limit": limit})

    async def incr(self, coll, doc_id, field, expire_at):
        """Atomic server-side increment (commit + field transform); returns the new value."""
        write = {"update": {"name": self._name(coll, doc_id), "fields": _fields({"expire_at": expire_at})},
                 "updateMask": {"fieldPaths": ["expire_at"]},
                 "updateTransforms": [{"fieldPath": field, "increment": {"integerValue": "1"}}]}
        r = await self._commit(write)
        if r.status_code != 200:
            raise StoreError(f"incr_{r.status_code}")
        return int(r.json()["writeResults"][0]["transformResults"][0]["integerValue"])


def google_token_source(scopes: tuple[str, ...] = ("https://www.googleapis.com/auth/cloud-platform",)) -> Callable[[], str]:
    """Access tokens for the runtime service account (Cloud Run metadata server). Cached until near expiry."""
    import google.auth
    from google.auth.transport.requests import Request

    creds, _ = google.auth.default(scopes=list(scopes))
    lock = threading.Lock()

    def get() -> str:
        with lock:
            if not creds.valid or (creds.expiry and (creds.expiry - dt.datetime.utcnow()).total_seconds() < 120):
                creds.refresh(Request())
            return creds.token

    return get
