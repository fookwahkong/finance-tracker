import base64
import binascii
import hashlib
import hmac
import json
import os
import threading
import time

from fastapi import Depends, Header, HTTPException
from supabase import Client

from backend.rate_limit import check_rate_limit
from core.db import user_client

# Short-lived cache for tokens verified remotely via Supabase GoTrue so valid
# bearer tokens aren't re-validated over HTTP on every request.
_TOKEN_CACHE_TTL_SECONDS = 60
_token_cache_lock = threading.Lock()
_token_cache: dict[str, tuple[str, float]] = {}


def _b64url_decode(segment: str) -> bytes:
    padded = segment + "=" * (-len(segment) % 4)
    return base64.urlsafe_b64decode(padded)


def _verify_hs256_jwt(token: str, secret: str) -> str | None:
    """Verify an HS256 JWT signature and expiry locally; return `sub` or None if non-HS256."""
    parts = token.split(".")
    if len(parts) != 3:
        raise HTTPException(status_code=401, detail="Malformed token")
    header_b64, payload_b64, sig_b64 = parts
    try:
        header = json.loads(_b64url_decode(header_b64))
        payload = json.loads(_b64url_decode(payload_b64))
        signature = _b64url_decode(sig_b64)
    except (ValueError, binascii.Error):
        raise HTTPException(status_code=401, detail="Malformed token")

    if header.get("alg") != "HS256":
        return None

    signing_input = f"{header_b64}.{payload_b64}".encode("ascii")
    expected_sig = hmac.new(secret.encode("utf-8"), signing_input, hashlib.sha256).digest()
    if not hmac.compare_digest(signature, expected_sig):
        raise HTTPException(status_code=401, detail="Invalid token signature")

    exp = payload.get("exp")
    if exp is not None:
        try:
            if float(exp) <= time.time():
                raise HTTPException(status_code=401, detail="Token expired")
        except (TypeError, ValueError):
            raise HTTPException(status_code=401, detail="Malformed token")

    sub = payload.get("sub")
    if not isinstance(sub, str) or not sub:
        raise HTTPException(status_code=401, detail="Malformed token")
    return sub


def _verify_via_supabase(token: str) -> str:
    """Verify token signature & revocation with Supabase Auth (cached briefly)."""
    token_hash = hashlib.sha256(token.encode("utf-8")).hexdigest()
    now = time.monotonic()
    with _token_cache_lock:
        cached = _token_cache.get(token_hash)
        if cached and cached[1] > now:
            return cached[0]

    try:
        response = user_client(token).auth.get_user(token)
        user = getattr(response, "user", None)
        user_id = getattr(user, "id", None)
    except Exception:
        raise HTTPException(status_code=401, detail="Invalid or expired token")

    if not isinstance(user_id, str) or not user_id:
        raise HTTPException(status_code=401, detail="Invalid or expired token")

    with _token_cache_lock:
        _token_cache[token_hash] = (user_id, now + _TOKEN_CACHE_TTL_SECONDS)
    return user_id


def clear_token_cache() -> None:
    """Clear verified-token cache (used by unit tests)."""
    with _token_cache_lock:
        _token_cache.clear()


def bearer_token(authorization: str = Header(default="")) -> str:
    prefix = "Bearer "
    if not authorization.startswith(prefix):
        raise HTTPException(status_code=401, detail="Missing bearer token")
    token = authorization[len(prefix) :].strip()
    if not token:
        raise HTTPException(status_code=401, detail="Missing bearer token")
    return token


def get_db(token: str = Depends(bearer_token)) -> Client:
    return user_client(token)


def current_user_id(token: str = Depends(bearer_token)) -> str:
    """Return the cryptographically verified Supabase user ID for `token`."""
    jwt_secret = os.environ.get("SUPABASE_JWT_SECRET", "").strip()
    if jwt_secret:
        verified = _verify_hs256_jwt(token, jwt_secret)
        if verified is not None:
            return verified
    return _verify_via_supabase(token)


def enforce_ai_limit(
    user_id: str = Depends(current_user_id),
    db: Client = Depends(get_db),
) -> None:
    """Enforce per-minute burst protection and demo account 5/day AI cap."""
    check_rate_limit(f"ai:{user_id}", limit=30, window_seconds=60)
    if user_id != os.environ.get("DEMO_USER_ID", ""):
        return
    count = db.rpc("increment_ai_usage").execute().data
    if count > 5:
        raise HTTPException(
            status_code=429,
            detail="Demo AI limit reached (5/day). Try again tomorrow.",
        )


def require_api_token(required_scope: str, *, rate_limit_per_min: int = 60):
    """FastAPI dependency validating a revocable `ft_...` Bearer token and scope."""
    import core.db as core_db
    import core.tokens as core_tokens

    def _dependency(token: str = Depends(bearer_token)) -> dict:
        token_info = core_tokens.verify_api_token(core_db.service_client, token, required_scope)
        if token_info is None:
            raise HTTPException(
                status_code=401,
                detail="Invalid, revoked, expired, or insufficient-scope API token.",
            )
        check_rate_limit(
            f"api_token:{token_info['id']}",
            limit=rate_limit_per_min,
            window_seconds=60,
        )
        return token_info

    return _dependency
