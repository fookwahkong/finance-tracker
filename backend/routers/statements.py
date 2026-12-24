from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from supabase import Client

from backend.deps import enforce_ai_limit, get_db
from core.merchants import (
    learn_merchant_rule,
    load_merchant_rules,
    match_merchant_rule,
    reconcile_statement_rows,
)
from core.models import ImportRequest
from core.statement import categorize_rows, extract_rows
from core.validation import ValidationError, validate_transaction

router = APIRouter()


def _known_categories(db: Client) -> list[str]:
    return [c["name"] for c in (db.table("categories").select("name").execute().data or [])]


def _load_existing_transactions(db: Client) -> list[dict]:
    try:
        rows = (
            db.table("transactions")
            .select("id,date,item,amount,category,source,tx_type")
            .execute()
            .data
            or []
        )
        return [r for r in rows if isinstance(r, dict) and r.get("date") and "amount" in r]
    except Exception:
        return []


@router.post("/parse")
async def parse_statement(
    file: UploadFile = File(...),
    _: None = Depends(enforce_ai_limit),
    db: Client = Depends(get_db),
):
    data = await file.read()
    try:
        rows = extract_rows(data)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc))

    if not rows:
        raise HTTPException(
            status_code=422,
            detail="Couldn't find a transaction table in this statement.",
        )

    categories = _known_categories(db)
    rules, _ = load_merchant_rules(db)

    matched_rules: list[dict | None] = [match_merchant_rule(r["item"], rules) for r in rows]
    uncached_indices = [i for i, rule in enumerate(matched_rules) if rule is None]
    llm_by_index: dict[int, dict] = {}
    if uncached_indices:
        llm_cats = categorize_rows([rows[i]["item"] for i in uncached_indices], categories)
        for idx, cat in zip(uncached_indices, llm_cats):
            llm_by_index[idx] = cat

    out = []
    for idx, row in enumerate(rows):
        magnitude = abs(row["amount"])
        amount = magnitude if row["direction"] == "in" else -magnitude
        rule = matched_rules[idx]
        if rule is not None:
            item_name = rule.get("display_name") or row["item"]
            suggested_category = rule["category"]
            is_new = False
            default_account_id = rule.get("default_account_id")
            from_memory = True
        else:
            item_name = row["item"]
            default_account_id = None
            from_memory = False
            if row["source"] == "paylah":
                suggested_category, is_new = "Food & Drink", False
            else:
                cat = llm_by_index.get(idx) or {"category": None, "is_new": False}
                suggested_category, is_new = cat["category"], cat["is_new"]

        out.append(
            {
                "date": row["date"],
                "item": item_name,
                "amount": amount,
                "source": row["source"],
                "suggested_category": suggested_category,
                "is_new": is_new,
                "default_account_id": default_account_id,
                "from_memory": from_memory,
            }
        )

    existing_txs = _load_existing_transactions(db)
    reconciled = reconcile_statement_rows(out, existing_txs, day_window=3)
    return {"rows": reconciled}


@router.post("/import")
def import_statement(req: ImportRequest, db: Client = Depends(get_db)):
    known = _known_categories(db)
    inserted = 0
    for row in req.rows:
        if row.category and row.category not in known:
            db.table("categories").insert({"name": row.category}).execute()
            known.append(row.category)
        try:
            validated = validate_transaction(row.model_dump(), known)
        except ValidationError as exc:
            raise HTTPException(status_code=422, detail=str(exc))
        payload = validated.model_dump()
        payload["date"] = payload["date"].isoformat()
        for optional_key in ("account_id", "transfer_account_id", "tx_type"):
            if payload.get(optional_key) is None:
                payload.pop(optional_key, None)
        db.table("transactions").insert(payload).execute()
        learn_merchant_rule(
            db,
            item=validated.item,
            category=validated.category,
            account_id=validated.account_id,
        )
        inserted += 1
    return {"inserted": inserted}
