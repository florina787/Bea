"""Structured JSON logs for Cloud Logging. Logs never contain request bodies, query strings or headers
other than a request ID, because those could carry health information."""
from __future__ import annotations

import json
import logging
import sys

_SAFE_FIELDS = ("request_id", "method", "route", "status", "latency_ms", "event", "environment", "version", "client_bucket",
               "code", "user_bucket", "sentences", "chars_out", "first_token_ms", "total_ms", "load_ms", "prompt_tokens",
               "prompt_ms", "output_tokens", "output_ms", "attempts", "tokens_per_second", "concurrency", "outcome")


class JsonFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        out = {"severity": record.levelname, "message": record.getMessage(), "logger": record.name}
        for k in _SAFE_FIELDS:
            if hasattr(record, k):
                out[k] = getattr(record, k)
        return json.dumps(out, separators=(",", ":"))


def configure() -> logging.Logger:
    log = logging.getLogger("femora")
    if not log.handlers:
        h = logging.StreamHandler(sys.stdout)
        h.setFormatter(JsonFormatter())
        log.addHandler(h)
        log.setLevel(logging.INFO)
        log.propagate = False
    return log
