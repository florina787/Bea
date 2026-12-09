"""Usage limits for cloud inference: per person per minute and per day, a global daily cap, and one active reply
per person. In memory: the backend runs as a single instance (max_instance_count = 1), so these are global while it
runs; a restart resets the counters, which is why Cloud Run's instance cap and the budget kill switch also exist."""
from __future__ import annotations

import threading
import time
from collections import deque
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Callable


@dataclass(frozen=True)
class Denied:
    code: str
    message: str
    retry_after: int


def _utc_day(now: float) -> str:
    return datetime.fromtimestamp(now, tz=timezone.utc).strftime("%Y-%m-%d")


def _until_midnight(now: float) -> int:
    return 86_400 - int(now) % 86_400


class UsageLimiter:
    def __init__(self, per_minute: int, per_user_daily: int, global_daily: int, clock: Callable[[], float] = time.time):
        self.per_minute, self.per_user_daily, self.global_daily, self.clock = per_minute, per_user_daily, global_daily, clock
        self._lock = threading.Lock()
        self._day = ""
        self._daily: dict[str, int] = {}
        self._total = 0
        self._minute: dict[str, deque[float]] = {}
        self._active: set[str] = set()

    def _roll(self, now: float) -> None:
        day = _utc_day(now)
        if day != self._day:
            self._day, self._daily, self._total = day, {}, 0

    def acquire(self, key: str) -> Denied | None:
        """Reserves one reply for `key`. Returns None if allowed (then call release), else the reason."""
        now = self.clock()
        with self._lock:
            self._roll(now)
            if key in self._active:
                return Denied("REPLY_IN_PROGRESS", "Muse is still answering your last message.", 2)
            if self._total >= self.global_daily:
                return Denied("DAILY_LIMIT_REACHED", "FEMORA's cloud AI has reached today's limit. Muse will answer on this device.", _until_midnight(now))
            if self._daily.get(key, 0) >= self.per_user_daily:
                return Denied("USER_DAILY_LIMIT", "You've reached today's limit for cloud AI replies. Muse will answer on this device.", _until_midnight(now))
            q = self._minute.setdefault(key, deque())
            while q and now - q[0] > 60:
                q.popleft()
            if len(q) >= self.per_minute:
                return Denied("SLOW_DOWN", "Please wait a moment before sending another message.", int(60 - (now - q[0])) + 1)
            q.append(now)
            self._daily[key] = self._daily.get(key, 0) + 1
            self._total += 1
            self._active.add(key)
            return None

    def release(self, key: str) -> None:
        with self._lock:
            self._active.discard(key)

    def snapshot(self) -> dict:
        with self._lock:
            self._roll(self.clock())
            return {"day": self._day, "total_today": self._total, "global_daily": self.global_daily,
                    "per_user_daily": self.per_user_daily, "active": len(self._active)}


class DailyCounter:
    """A simple per-day cap (used for operator benchmark runs)."""

    def __init__(self, limit: int, clock: Callable[[], float] = time.time):
        self.limit, self.clock, self._day, self._n, self._lock = limit, clock, "", 0, threading.Lock()

    def take(self) -> bool:
        with self._lock:
            day = _utc_day(self.clock())
            if day != self._day:
                self._day, self._n = day, 0
            if self._n >= self.limit:
                return False
            self._n += 1
            return True
