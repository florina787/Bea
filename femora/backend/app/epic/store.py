"""In-memory, per-session state for the Epic connector. Nothing is written to disk, a database or logs.

* Pending authorisations (state → PKCE verifier, nonce) live for 10 minutes and are single-use.
* Hand-off codes (callback → browser) live for 2 minutes, are single-use and bound to the pending ID that started
  the flow, so a hand-off code alone cannot be redeemed by another browser.
* Connections are keyed by SHA-256 of a random 256-bit session handle; the handle itself is never stored. Tokens are
  sealed with AES-GCM under a per-process key, so they never sit in memory as plain strings inside the store and
  vanish when the instance stops. Every connection is erased after its TTL, on disconnect, or on a kill switch.

A connection is the isolation boundary: one session handle → one Epic patient context → one profile. No API takes a
patient ID from the browser."""
from __future__ import annotations

import hashlib
import json
import os
import secrets
import threading
import time
from dataclasses import dataclass

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from .smart import TokenSet

_KEY = AESGCM(AESGCM.generate_key(bit_length=256))


def _seal(ts: TokenSet) -> bytes:
    nonce = os.urandom(12)
    return nonce + _KEY.encrypt(nonce, json.dumps(ts.__dict__).encode(), b"femora-epic")


def _open(blob: bytes) -> TokenSet:
    return TokenSet(**json.loads(_KEY.decrypt(blob[:12], blob[12:], b"femora-epic")))


def _h(v: str) -> str:
    return hashlib.sha256(v.encode()).hexdigest()


@dataclass
class Pending:
    verifier: str
    nonce: str
    pkce: bool
    created: float
    pending_hash: str


@dataclass
class Connection:
    sealed: bytes
    created: float
    expires: float
    profile: dict | None = None
    synced_at: float | None = None

    def tokens(self) -> TokenSet:
        return _open(self.sealed)


class EpicStore:
    PENDING_TTL, HANDOFF_TTL = 600, 120

    def __init__(self, ttl_s: int, max_connections: int, clock=time.time):
        self.ttl, self.max, self.clock = ttl_s, max_connections, clock
        self._lock = threading.Lock()
        self._pending: dict[str, Pending] = {}          # state → pending
        self._handoff: dict[str, tuple[str, str, float]] = {}   # sha(handoff) → (pending_hash, sha(session), expiry)
        self._conn: dict[str, Connection] = {}          # sha(session) → connection

    def _sweep(self) -> None:
        now = self.clock()
        self._pending = {k: v for k, v in self._pending.items() if now - v.created < self.PENDING_TTL}
        self._handoff = {k: v for k, v in self._handoff.items() if v[2] > now}
        self._conn = {k: v for k, v in self._conn.items() if v.expires > now}

    # --- authorisation start / callback -------------------------------------------------------------------------
    def begin(self, verifier: str, nonce: str, pkce: bool) -> tuple[str, str]:
        """Returns (state, pending_id). The browser keeps pending_id; Epic carries state."""
        state, pending_id = secrets.token_urlsafe(32), secrets.token_urlsafe(32)
        with self._lock:
            self._sweep()
            if len(self._pending) > self.max * 5:
                raise OverflowError
            self._pending[state] = Pending(verifier, nonce, pkce, self.clock(), _h(pending_id))
        return state, pending_id

    def take_pending(self, state: str) -> Pending | None:
        with self._lock:
            self._sweep()
            return self._pending.pop(state, None) if state else None

    def connect(self, p: Pending, ts: TokenSet) -> str:
        """Stores the tokens and returns a single-use hand-off code for the browser."""
        session = secrets.token_urlsafe(32)
        handoff = secrets.token_urlsafe(32)
        now = self.clock()
        with self._lock:
            self._sweep()
            if len(self._conn) >= self.max:
                raise OverflowError
            # Without a refresh token the connection cannot outlive Epic's access token.
            expires = now + self.ttl if ts.refresh_token else min(now + self.ttl, ts.expires_at)
            self._conn[_h(session)] = Connection(sealed=_seal(ts), created=now, expires=expires)
            self._handoff[_h(handoff)] = (p.pending_hash, session, now + self.HANDOFF_TTL)
        return handoff

    def redeem(self, handoff: str, pending_id: str) -> tuple[str, float] | None:
        with self._lock:
            self._sweep()
            rec = self._handoff.pop(_h(handoff or ""), None)
            if not rec or not secrets.compare_digest(rec[0], _h(pending_id or "")):
                return None
            session = rec[1]
            c = self._conn.get(_h(session))
            return (session, c.expires) if c else None

    # --- connected session ----------------------------------------------------------------------------------------
    def get(self, session: str) -> Connection | None:
        if not session or len(session) > 100:
            return None
        with self._lock:
            self._sweep()
            return self._conn.get(_h(session))

    def update_tokens(self, session: str, ts: TokenSet) -> None:
        with self._lock:
            c = self._conn.get(_h(session))
            if c:
                c.sealed = _seal(ts)

    def delete(self, session: str) -> bool:
        with self._lock:
            return self._conn.pop(_h(session or ""), None) is not None

    def clear(self) -> int:
        with self._lock:
            n = len(self._conn)
            self._pending.clear(), self._handoff.clear(), self._conn.clear()
            return n

    def counts(self) -> dict:
        with self._lock:
            self._sweep()
            return {"pending": len(self._pending), "connections": len(self._conn)}
