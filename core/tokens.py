"""Scoped, revocable personal API tokens (widget:read, future mcp:read).

Raw tokens (`ft_...`) are generated once and returned only on creation; the
database stores only their SHA-256 hash and short display prefix.
"""

import hashlib
import hmac
import secrets
from datetime import datetime, timezone

TOKEN_PREFIX_TAG = "ft_"
VALID_SCOPES = frozenset({"widget:read", "transactions:write", "mcp:read"})
DEFAULT_SCOPES = ("widget:read",)


def hash_token(raw_token: str) -> str:
    """Return the lowercase hex SHA-256 digest for `raw_token`."""
    return hashlib.sha256(raw_token.encode("utf-8")).hexdigest()


def generate_api_token() -> tuple[str, str, str]:
    """Generate `(raw_token, display_prefix, token_hash)`."""
    raw = f"{TOKEN_PREFIX_TAG}{secrets.token_urlsafe(32)}"
    prefix = raw[:12]
    return raw, prefix, hash_token(raw)


def normalize_scopes(scopes: list[str] | None) -> list[str]:
    """Validate and deduplicate requested token scopes."""
    if not scopes:
        return list(DEFAULT_SCOPES)
    cleaned: list[str] = []
    for scope in scopes:
        s = str(scope or "").strip()
        if s not in VALID_SCOPES:
            raise ValueError(f"Unsupported scope: {s!r}. Allowed: {sorted(VALID_SCOPES)}")
        if s not in cleaned:
            cleaned.append(s)
    return cleaned


def _parse_iso_utc(value: str | None) -> datetime | None:
    if not value:
        return None
    text = str(value).strip()
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    dt = datetime.fromisoformat(text)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt


def verify_api_token(
    service_db,
    raw_token: str,
    required_scope: str,
    *,
    now: datetime | None = None,
) -> dict | None:
    """Verify a revocable personal API token against `api_tokens`.

    Returns `{"id", "user_id", "name", "scopes"}` when valid, or `None` if
    missing, revoked, expired, or lacking `required_scope`.
    """
    if not raw_token or not raw_token.startswith(TOKEN_PREFIX_TAG):
        return None

    digest = hash_token(raw_token)
    rows = (
        service_db.table("api_tokens")
        .select("id,user_id,name,token_hash,scopes,expires_at,revoked_at")
        .eq("token_hash", digest)
        .limit(1)
        .execute()
        .data
        or []
    )
    if not rows:
        return None

    row = rows[0]
    stored_hash = str(row.get("token_hash") or "")
    if not hmac.compare_digest(stored_hash, digest):
        return None

    if row.get("revoked_at") is not None:
        return None

    ref_now = now or datetime.now(timezone.utc)
    expires_at = _parse_iso_utc(row.get("expires_at"))
    if expires_at is not None and expires_at <= ref_now:
        return None

    scopes = row.get("scopes") or []
    if required_scope not in scopes:
        return None

    # Best-effort last_used_at stamp; never fail a valid read on update error.
    try:
        (
            service_db.table("api_tokens")
            .update({"last_used_at": ref_now.isoformat()})
            .eq("id", row["id"])
            .execute()
        )
    except Exception:
        pass

    return {
        "id": row["id"],
        "user_id": row["user_id"],
        "name": row.get("name"),
        "scopes": list(scopes),
    }
