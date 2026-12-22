import os
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, Header, HTTPException
from supabase import create_client

from backend.demo_seed import (
    build_claim_participants,
    build_claims,
    build_travel_overrides,
    seed_rows,
)
from backend.rate_limit import rate_limit_by_ip
from core.db import supabase

router = APIRouter()

# Delete children before parents to respect FK constraints.
_WIPE_ORDER = [
    "travel_group_transactions",
    "travel_groups",
    "claim_credits",
    "claim_participants",
    "claims",
    "transactions",
    "budgets",
    "subscriptions",
    "net_worth",
    "invest_transactions",
    "watchlist",
    "categories",
    "ai_usage",
]


def _verify_cron_secret(authorization: str = Header(...)):
    if authorization != f"Bearer {os.environ.get('CRON_SECRET', '')}":
        raise HTTPException(status_code=401, detail="Unauthorized")


@router.post("/session")
def create_demo_session(_=Depends(rate_limit_by_ip("demo_session", limit=10, window_seconds=60))):
    """Authenticate into the shared demo account server-side so credentials stay off the client."""
    email = os.environ.get("DEMO_EMAIL", "").strip()
    password = os.environ.get("DEMO_PASSWORD", "").strip()
    if not email or not password:
        raise HTTPException(status_code=503, detail="Demo sign-in is not configured.")

    url = os.environ.get("SUPABASE_URL", "").strip()
    anon_key = os.environ.get("SUPABASE_ANON_KEY", "").strip()
    if not url or not anon_key:
        raise HTTPException(status_code=503, detail="Auth provider is not configured.")

    try:
        client = create_client(url, anon_key)
        auth_response = client.auth.sign_in_with_password({"email": email, "password": password})
        session = getattr(auth_response, "session", None)
    except Exception:
        raise HTTPException(status_code=502, detail="Unable to start demo session.")

    if not session or not session.access_token or not session.refresh_token:
        raise HTTPException(status_code=502, detail="Unable to start demo session.")

    return {
        "access_token": session.access_token,
        "refresh_token": session.refresh_token,
    }


@router.get("/reset")
def reset_demo(_=Depends(_verify_cron_secret)):
    demo_id = os.environ["DEMO_USER_ID"]

    for table in _WIPE_ORDER:
        supabase.table(table).delete().eq("user_id", demo_id).execute()

    today = datetime.now(timezone.utc).date()
    rows = seed_rows(demo_id, today)
    counts = {}
    inserted_transactions = []
    inserted_groups = []
    for table, items in rows.items():
        if items:
            result = supabase.table(table).insert(items).execute()
            if table == "transactions":
                inserted_transactions = result.data
            elif table == "travel_groups":
                inserted_groups = result.data
        counts[table] = len(items)

    overrides = build_travel_overrides(inserted_groups, inserted_transactions, today)
    if overrides:
        supabase.table("travel_group_transactions").insert(overrides).execute()
    counts["travel_group_transactions"] = len(overrides)

    claims = build_claims(inserted_transactions)
    if claims:
        inserted_claims = supabase.table("claims").insert(claims).execute().data or []
        participants = build_claim_participants(inserted_claims)
        if participants:
            supabase.table("claim_participants").insert(participants).execute()
    counts["claims"] = len(claims)

    return {"reset": True, "counts": counts}
