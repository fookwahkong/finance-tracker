"""Lightweight in-memory sliding-window rate limiter for API routes."""

import threading
import time
from collections import deque

from fastapi import HTTPException, Request

_lock = threading.Lock()
_buckets: dict[str, deque[float]] = {}


def check_rate_limit(key: str, limit: int, window_seconds: int) -> None:
    """Raise HTTP 429 if `key` exceeds `limit` hits within `window_seconds`."""
    now = time.monotonic()
    cutoff = now - window_seconds
    with _lock:
        hits = _buckets.get(key)
        if hits is None:
            hits = deque()
            _buckets[key] = hits
        while hits and hits[0] <= cutoff:
            hits.popleft()
        if len(hits) >= limit:
            raise HTTPException(
                status_code=429,
                detail="Too many requests. Please wait a moment and try again.",
            )
        hits.append(now)


def client_ip(request: Request) -> str:
    forwarded = request.headers.get("x-forwarded-for", "")
    if forwarded:
        return forwarded.split(",")[0].strip()
    return request.client.host if request.client else "unknown"


def rate_limit_by_ip(bucket: str, limit: int, window_seconds: int = 60):
    """FastAPI dependency enforcing an IP-scoped sliding-window rate limit."""

    def _dependency(request: Request) -> None:
        check_rate_limit(f"{bucket}:{client_ip(request)}", limit, window_seconds)

    return _dependency


def reset_rate_limits() -> None:
    """Clear all buckets (used by unit tests)."""
    with _lock:
        _buckets.clear()
