import base64
import hashlib
import hmac
import json
import time
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest
from fastapi import HTTPException

from backend import deps


def _b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).decode().rstrip("=")


def _signed_hs256_jwt(payload: dict, secret: str) -> str:
    header_b64 = _b64url(json.dumps({"alg": "HS256", "typ": "JWT"}).encode())
    payload_b64 = _b64url(json.dumps(payload).encode())
    sig = hmac.new(
        secret.encode("utf-8"),
        f"{header_b64}.{payload_b64}".encode("ascii"),
        hashlib.sha256,
    ).digest()
    return f"{header_b64}.{payload_b64}.{_b64url(sig)}"


def test_bearer_token_strips_prefix():
    assert deps.bearer_token("Bearer abc.def.ghi") == "abc.def.ghi"


def test_bearer_token_rejects_missing():
    with pytest.raises(HTTPException) as exc:
        deps.bearer_token("")
    assert exc.value.status_code == 401


def test_current_user_id_verifies_hs256_signature(monkeypatch):
    monkeypatch.setenv("SUPABASE_JWT_SECRET", "top-secret-key")
    token = _signed_hs256_jwt({"sub": "user-123", "exp": time.time() + 3600}, "top-secret-key")
    assert deps.current_user_id(token) == "user-123"


def test_current_user_id_rejects_forged_signature(monkeypatch):
    monkeypatch.setenv("SUPABASE_JWT_SECRET", "top-secret-key")
    forged = _signed_hs256_jwt({"sub": "admin-999", "exp": time.time() + 3600}, "wrong-key")
    with pytest.raises(HTTPException) as exc:
        deps.current_user_id(forged)
    assert exc.value.status_code == 401


def test_current_user_id_rejects_expired_token(monkeypatch):
    monkeypatch.setenv("SUPABASE_JWT_SECRET", "top-secret-key")
    expired = _signed_hs256_jwt({"sub": "user-123", "exp": time.time() - 10}, "top-secret-key")
    with pytest.raises(HTTPException) as exc:
        deps.current_user_id(expired)
    assert exc.value.status_code == 401


def test_current_user_id_falls_back_to_supabase_auth_when_no_secret(monkeypatch):
    monkeypatch.delenv("SUPABASE_JWT_SECRET", raising=False)
    deps.clear_token_cache()
    fake_client = MagicMock()
    fake_client.auth.get_user.return_value = SimpleNamespace(user=SimpleNamespace(id="sb-user-1"))
    monkeypatch.setattr(deps, "user_client", lambda _t: fake_client)

    assert deps.current_user_id("opaque-token") == "sb-user-1"
    # Second call within TTL hits the verified cache instead of calling GoTrue again.
    assert deps.current_user_id("opaque-token") == "sb-user-1"
    fake_client.auth.get_user.assert_called_once_with("opaque-token")
