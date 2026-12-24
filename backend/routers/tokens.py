"""Personal scoped API token management (create, list, revoke)."""

import os
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException
from supabase import Client

from backend.deps import current_user_id, get_db
from core.models import ApiTokenCreate
from core.tokens import generate_api_token, normalize_scopes

router = APIRouter()

_PUBLIC_FIELDS = "id,name,token_prefix,scopes,expires_at,revoked_at,last_used_at,created_at"


def _is_missing_table_error(exc: Exception) -> bool:
    msg = str(exc).lower()
    return any(
        code in msg for code in ("42p01", "pgrst205", "does not exist", "could not find the table")
    )


def _public_row(row: dict) -> dict:
    return {
        "id": row["id"],
        "name": row["name"],
        "token_prefix": row["token_prefix"],
        "scopes": row.get("scopes") or [],
        "expires_at": row.get("expires_at"),
        "revoked_at": row.get("revoked_at"),
        "last_used_at": row.get("last_used_at"),
        "created_at": row.get("created_at"),
    }


@router.get("")
def list_tokens(db: Client = Depends(get_db)):
    try:
        rows = (
            db.table("api_tokens")
            .select(_PUBLIC_FIELDS)
            .order("created_at", desc=True)
            .execute()
            .data
            or []
        )
    except Exception as exc:
        if _is_missing_table_error(exc):
            return {"tokens": [], "migrated": False}
        raise
    return {"tokens": [_public_row(r) for r in rows], "migrated": True}


@router.post("", status_code=201)
def create_token(
    body: ApiTokenCreate,
    user_id: str = Depends(current_user_id),
    db: Client = Depends(get_db),
):
    demo_id = os.environ.get("DEMO_USER_ID", "").strip()
    if demo_id and user_id == demo_id:
        raise HTTPException(
            status_code=403,
            detail="API tokens are disabled for the demo account.",
        )

    name = body.name.strip()
    if not name or len(name) > 80:
        raise HTTPException(
            status_code=422,
            detail="Token name must be between 1 and 80 characters.",
        )

    try:
        scopes = normalize_scopes(body.scopes)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc

    expires_at = None
    if body.expires_in_days is not None:
        if body.expires_in_days < 1 or body.expires_in_days > 3650:
            raise HTTPException(
                status_code=422,
                detail="expires_in_days must be between 1 and 3650.",
            )
        expires_at = (datetime.now(timezone.utc) + timedelta(days=body.expires_in_days)).isoformat()

    raw_token, token_prefix, token_hash = generate_api_token()
    payload = {
        "name": name,
        "token_prefix": token_prefix,
        "token_hash": token_hash,
        "scopes": scopes,
        "expires_at": expires_at,
    }
    try:
        result = db.table("api_tokens").insert(payload).execute()
    except Exception as exc:
        if _is_missing_table_error(exc):
            raise HTTPException(
                status_code=503,
                detail="API tokens table not migrated yet. Apply db/011_api_tokens.sql in Supabase.",
            )
        raise

    row = result.data[0]
    return {**_public_row(row), "token": raw_token}


@router.delete("/{token_id}")
def revoke_token(token_id: str, db: Client = Depends(get_db)):
    now_iso = datetime.now(timezone.utc).isoformat()
    result = db.table("api_tokens").update({"revoked_at": now_iso}).eq("id", token_id).execute()
    if not result.data:
        raise HTTPException(status_code=404, detail="API token not found.")
    return _public_row(result.data[0])
