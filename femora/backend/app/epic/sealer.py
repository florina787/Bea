"""Encryption of Epic tokens before they are stored.

* KmsSealer (Cloud Run): Cloud KMS symmetric key, encrypt/decrypt over REST with the runtime identity. The key
  material never leaves KMS; Firestore holds ciphertext only. Additional authenticated data binds each ciphertext to
  the document it belongs to, so ciphertext copied into another user's document does not decrypt.
* LocalSealer (tests/local only): AES-GCM under a per-process random key. Data sealed by it is unreadable after a
  restart, which is why it is refused outside local/test."""
from __future__ import annotations

import asyncio
import base64
import os
from typing import Callable, Protocol

import httpx
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from .docs import StoreError


class Sealer(Protocol):
    async def seal(self, plaintext: bytes, aad: str) -> bytes: ...
    async def open(self, blob: bytes, aad: str) -> bytes: ...


class LocalSealer:
    def __init__(self, key: bytes | None = None):
        self._k = AESGCM(key or AESGCM.generate_key(bit_length=256))

    async def seal(self, plaintext, aad):
        n = os.urandom(12)
        return n + self._k.encrypt(n, plaintext, aad.encode())

    async def open(self, blob, aad):
        try:
            return self._k.decrypt(blob[:12], blob[12:], aad.encode())
        except Exception as e:  # noqa: BLE001
            raise StoreError("unseal") from e


class KmsSealer:
    def __init__(self, key_name: str, http: httpx.AsyncClient, token: Callable[[], str],
                 host: str = "https://cloudkms.googleapis.com"):
        self.key, self.http, self.token, self.host = key_name, http, token, host.rstrip("/")

    async def _call(self, op: str, body: dict) -> dict:
        try:
            tok = await asyncio.to_thread(self.token)
            r = await self.http.post(f"{self.host}/v1/{self.key}:{op}", json=body,
                                     headers={"Authorization": f"Bearer {tok}"}, timeout=10)
        except Exception as e:  # noqa: BLE001
            raise StoreError("kms_unreachable") from e
        if r.status_code != 200:
            raise StoreError(f"kms_{op}_{r.status_code}")
        return r.json()

    async def seal(self, plaintext, aad):
        j = await self._call("encrypt", {"plaintext": base64.b64encode(plaintext).decode(),
                                         "additionalAuthenticatedData": base64.b64encode(aad.encode()).decode()})
        return base64.b64decode(j["ciphertext"])

    async def open(self, blob, aad):
        j = await self._call("decrypt", {"ciphertext": base64.b64encode(blob).decode(),
                                         "additionalAuthenticatedData": base64.b64encode(aad.encode()).decode()})
        return base64.b64decode(j["plaintext"])
