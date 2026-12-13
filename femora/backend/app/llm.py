"""Client for the private femora-llm service (Ollama's native API behind Cloud Run IAM).

The backend authenticates with a Google-signed ID token for the service URL (fetched from the Cloud Run metadata
server and cached), so no key exists anywhere. Replies stream as NDJSON; this module turns them into events.
Retries happen only before any text has arrived. Closing the stream (client went away, Stop, timeout) closes the
connection, and Ollama stops generating."""
from __future__ import annotations

import asyncio
import json
import threading
import time
from dataclasses import dataclass, field
from typing import AsyncIterator, Callable

import httpx

RETRYABLE = {429, 500, 502, 503, 504}


class LlmError(Exception):
    def __init__(self, code: str, status: int | None = None):
        super().__init__(code)
        self.code, self.status = code, status


@dataclass
class Stats:
    first_token_ms: float | None = None
    total_ms: float = 0
    load_ms: float | None = None
    prompt_tokens: int | None = None
    prompt_ms: float | None = None
    output_tokens: int | None = None
    output_ms: float | None = None
    done_reason: str | None = None
    attempts: int = 1

    @property
    def tokens_per_second(self) -> float | None:
        if self.output_tokens and self.output_ms:
            return round(self.output_tokens / (self.output_ms / 1000), 2)
        return None

    def public(self) -> dict:
        d = {k: v for k, v in self.__dict__.items() if v is not None}
        if self.tokens_per_second is not None:
            d["tokens_per_second"] = self.tokens_per_second
        return d


class IdTokenSource:
    """Google-signed ID token for the femora-llm URL, cached until five minutes before expiry."""

    def __init__(self, audience: str):
        self.audience, self._token, self._exp, self._lock = audience, "", 0.0, threading.Lock()

    def get(self) -> str:
        with self._lock:
            if time.time() < self._exp - 300:
                return self._token
            from google.auth.transport.requests import Request
            from google.oauth2 import id_token
            tok = id_token.fetch_id_token(Request(), self.audience)
            from google.auth import jwt
            self._token, self._exp = tok, float(jwt.decode(tok, verify=False).get("exp", time.time() + 3000))
            return tok


@dataclass
class LlmClient:
    base_url: str
    model: str
    token: Callable[[], str] | None = None          # None: no auth (local development and tests)
    transport: httpx.AsyncBaseTransport | None = None
    connect_timeout: float = 10
    first_byte_timeout: float = 180                  # a cold start loads the model before the first token
    retries_before_output: int = 2
    backoff: tuple[float, ...] = (1.0, 3.0)
    _client: httpx.AsyncClient | None = field(default=None, init=False, repr=False)

    def client(self) -> httpx.AsyncClient:
        if self._client is None:
            self._client = httpx.AsyncClient(base_url=self.base_url, transport=self.transport,
                                             timeout=httpx.Timeout(self.first_byte_timeout, connect=self.connect_timeout))
        return self._client

    async def _headers(self) -> dict:
        h = {"Content-Type": "application/json"}
        if self.token:
            h["Authorization"] = f"Bearer {await asyncio.to_thread(self.token)}"
        return h

    async def stream_chat(self, messages: list[dict], max_tokens: int, temperature: float = 0.4,
                          deadline_s: float = 240) -> AsyncIterator[tuple[str, object]]:
        """Yields ("delta", str) for each piece of text, then ("done", Stats). Raises LlmError."""
        body = {"model": self.model, "messages": messages, "stream": True, "keep_alive": -1,
                "options": {"num_predict": max_tokens, "temperature": temperature, "num_ctx": 4096}}
        start = time.perf_counter()
        stats = Stats()
        for attempt in range(self.retries_before_output + 1):
            stats.attempts = attempt + 1
            emitted = False
            try:
                async with asyncio.timeout(deadline_s):
                    async with self.client().stream("POST", "/api/chat", json=body, headers=await self._headers()) as r:
                        if r.status_code != 200:
                            await r.aread()
                            raise LlmError("MODEL_HTTP_ERROR", r.status_code)
                        async for line in r.aiter_lines():
                            if not line.strip():
                                continue
                            try:
                                chunk = json.loads(line)
                            except ValueError:
                                raise LlmError("MODEL_BAD_STREAM") from None
                            if chunk.get("error"):
                                raise LlmError("MODEL_ERROR")
                            text = (chunk.get("message") or {}).get("content") or ""
                            if text:
                                if stats.first_token_ms is None:
                                    stats.first_token_ms = round((time.perf_counter() - start) * 1000, 1)
                                emitted = True
                                yield "delta", text
                            if chunk.get("done"):
                                ns = lambda k: round(chunk[k] / 1e6, 1) if isinstance(chunk.get(k), (int, float)) else None  # noqa: E731
                                stats.load_ms, stats.prompt_ms, stats.output_ms = ns("load_duration"), ns("prompt_eval_duration"), ns("eval_duration")
                                stats.prompt_tokens, stats.output_tokens = chunk.get("prompt_eval_count"), chunk.get("eval_count")
                                stats.done_reason = chunk.get("done_reason")
                                stats.total_ms = round((time.perf_counter() - start) * 1000, 1)
                                yield "done", stats
                                return
                raise LlmError("MODEL_STREAM_ENDED")
            except TimeoutError:
                raise LlmError("MODEL_TIMEOUT") from None
            except LlmError as e:
                if emitted or not (e.code == "MODEL_HTTP_ERROR" and e.status in RETRYABLE) or attempt >= self.retries_before_output:
                    raise
            except (httpx.ConnectError, httpx.ConnectTimeout, httpx.RemoteProtocolError, httpx.ReadTimeout) as e:
                if emitted or attempt >= self.retries_before_output:
                    raise LlmError("MODEL_TIMEOUT" if isinstance(e, httpx.ReadTimeout) else "MODEL_UNREACHABLE") from None
            await asyncio.sleep(self.backoff[min(attempt, len(self.backoff) - 1)])

    async def ps(self) -> dict:
        r = await self.client().get("/api/ps", headers=await self._headers())
        r.raise_for_status()
        return r.json()

    async def version(self) -> dict:
        r = await self.client().get("/api/version", headers=await self._headers())
        r.raise_for_status()
        return r.json()
