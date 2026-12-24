"""User preference memory CRUD, history seeding, and bulk backfill."""

from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException
from supabase import Client

from backend.deps import get_db
from core.merchants import (
    find_similar_transactions,
    is_missing_table_error,
    load_merchant_rules,
    normalize_merchant,
    seed_rules_from_history,
)
from core.models import MerchantRuleApplyRequest, MerchantRuleUpsert

router = APIRouter()


@router.get("")
def list_merchant_rules(db: Client = Depends(get_db)):
    rules, migrated = load_merchant_rules(db)
    return {"rules": rules, "migrated": migrated}


@router.put("")
def upsert_merchant_rule(body: MerchantRuleUpsert, db: Client = Depends(get_db)):
    key = normalize_merchant(body.merchant_key)
    if not key:
        raise HTTPException(status_code=422, detail="Merchant pattern is required.")
    category = body.category.strip()
    if not category:
        raise HTTPException(status_code=422, detail="Category is required.")
    display_name = (body.display_name or "").strip() or None

    payload = {
        "merchant_key": key,
        "match_type": body.match_type,
        "display_name": display_name,
        "category": category,
        "default_account_id": body.default_account_id or None,
        "updated_at": datetime.now(timezone.utc).isoformat(),
    }
    try:
        res = (
            db.table("merchant_rules").upsert(payload, on_conflict="user_id,merchant_key").execute()
        )
    except Exception as exc:
        if is_missing_table_error(exc):
            raise HTTPException(
                status_code=503,
                detail="Merchant rules table not migrated yet. Apply db/012_merchant_rules.sql in Supabase.",
            )
        raise
    return res.data[0]


@router.delete("")
def clear_merchant_rules(db: Client = Depends(get_db)):
    try:
        rows = db.table("merchant_rules").select("id").execute().data or []
        if rows:
            db.table("merchant_rules").delete().in_("id", [r["id"] for r in rows]).execute()
    except Exception as exc:
        if is_missing_table_error(exc):
            return {"deleted": 0}
        raise
    return {"deleted": len(rows)}


@router.delete("/{rule_id}", status_code=204)
def delete_merchant_rule(rule_id: str, db: Client = Depends(get_db)):
    result = db.table("merchant_rules").delete().eq("id", rule_id).execute()
    if not result.data:
        raise HTTPException(status_code=404, detail="Merchant rule not found.")


@router.post("/seed")
def seed_merchant_rules(db: Client = Depends(get_db)):
    existing_rules, migrated = load_merchant_rules(db)
    if not migrated:
        raise HTTPException(
            status_code=503,
            detail="Merchant rules table not migrated yet. Apply db/012_merchant_rules.sql in Supabase.",
        )
    transactions = (
        db.table("transactions")
        .select("id,date,item,category,account_id,source,tx_type")
        .execute()
        .data
        or []
    )
    candidates = seed_rules_from_history(transactions, existing_rules, min_occurrences=2)
    if not candidates:
        return {"created": 0, "rules": []}

    now_iso = datetime.now(timezone.utc).isoformat()
    payloads = [{**row, "updated_at": now_iso} for row in candidates]
    inserted = db.table("merchant_rules").insert(payloads).execute().data or []
    return {"created": len(inserted), "rules": inserted}


@router.post("/{rule_id}/apply")
def apply_merchant_rule(
    rule_id: str,
    body: MerchantRuleApplyRequest | None = None,
    db: Client = Depends(get_db),
):
    rows = db.table("merchant_rules").select("*").eq("id", rule_id).execute().data or []
    if not rows:
        raise HTTPException(status_code=404, detail="Merchant rule not found.")
    rule = rows[0]
    rename_items = bool(body.rename_items) if body else False

    target_cat = rule.get("category")
    target_acct = rule.get("default_account_id")
    display_name = (rule.get("display_name") or "").strip() or None

    if rename_items and display_name:
        all_txs = (
            db.table("transactions").select("id,item,category,account_id,tx_type").execute().data
            or []
        )
        mkey = rule["merchant_key"]
        mtype = rule.get("match_type") or "exact"
        padded = f" {mkey} "
        targets = []
        for tx in all_txs:
            if tx.get("tx_type") == "transfer":
                continue
            tx_key = normalize_merchant(tx.get("item"))
            if not tx_key:
                continue
            matched = (
                mkey in tx_key
                if mtype == "contains"
                else (tx_key == mkey or padded in f" {tx_key} ")
            )
            if not matched:
                continue
            if (
                tx.get("category") != target_cat
                or (target_acct and not tx.get("account_id"))
                or tx.get("item") != display_name
            ):
                targets.append(tx)
    else:
        targets = find_similar_transactions(
            db,
            merchant_key=rule["merchant_key"],
            target_category=target_cat,
            target_account_id=target_acct,
            match_type=rule.get("match_type") or "exact",
        )

    updated = 0
    for tx in targets:
        patch: dict = {}
        if target_cat and tx.get("category") != target_cat:
            patch["category"] = target_cat
        if target_acct and not tx.get("account_id"):
            patch["account_id"] = target_acct
        if rename_items and display_name and tx.get("item") != display_name:
            patch["item"] = display_name
        if not patch:
            continue
        db.table("transactions").update(patch).eq("id", tx["id"]).execute()
        updated += 1

    return {"updated": updated}
