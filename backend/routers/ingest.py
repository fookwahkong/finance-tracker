"""Auto-logging ingestion routes: Gmail bank alerts + iOS/Android quick-log webhook."""

import os
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, Header, HTTPException

import core.email_parser as email_parser
import core.gmail as gmail
from backend.deps import require_api_token
from backend.routers.categories import _infer_type as _infer_category_type
from core.db import ScopedDB, scoped_client, supabase
from core.merchants import (
    find_duplicate_transaction,
    is_missing_table_error,
    learn_merchant_rule,
    load_merchant_rules,
    match_merchant_rule,
)
from core.models import QuickIngestRequest
from core.parsing import parse_transaction
from core.validation import (
    DEFAULT_CATEGORY,
    ValidationError,
    validate_raw_text,
    validate_transaction,
)

router = APIRouter()
SGT = ZoneInfo("Asia/Singapore")


def _today_sgt():
    return datetime.now(SGT).date()


def _load_categories(db) -> tuple[list[str], list[str], list[str]]:
    """Return `(all_names, expense_names, income_names)`."""
    rows = db.table("categories").select("*").execute().data or []
    all_names = [c["name"] for c in rows if c.get("name")]
    expense_names = [
        c["name"] for c in rows if c.get("name") and _infer_category_type(c) == "expense"
    ]
    income_names = [
        c["name"] for c in rows if c.get("name") and _infer_category_type(c) == "income"
    ]
    return all_names, (expense_names or all_names), (income_names or all_names)


def _recent_transactions(db, *, days: int = 14) -> list[dict]:
    cutoff = (_today_sgt() - timedelta(days=days)).isoformat()
    return (
        db.table("transactions")
        .select("id,date,item,amount,category,source,tx_type")
        .gte("date", cutoff)
        .execute()
        .data
        or []
    )


def _resolve_account_id(db, name_hint: str | None) -> str | None:
    if not name_hint:
        return None
    needle = name_hint.strip().lower()
    if not needle:
        return None
    try:
        accounts = db.table("accounts").select("id,name").execute().data or []
    except Exception as exc:
        if is_missing_table_error(exc):
            return None
        return None
    for acc in accounts:
        if str(acc.get("name") or "").strip().lower() == needle:
            return acc["id"]
    for acc in accounts:
        acc_name = str(acc.get("name") or "").strip().lower()
        if acc_name and (needle in acc_name or acc_name in needle):
            return acc["id"]
    return None


def _default_investment_account_id(db) -> str | None:
    try:
        rows = (
            db.table("accounts")
            .select("id,type")
            .eq("type", "investment")
            .order("name")
            .limit(1)
            .execute()
            .data
            or []
        )
        return rows[0]["id"] if rows else None
    except Exception:
        return None


def _verify_cron_secret(authorization: str = Header(...)):
    if authorization != f"Bearer {os.environ.get('CRON_SECRET', '')}":
        raise HTTPException(status_code=401, detail="Unauthorized")


def _email_source(sender: str, fmt: str | None) -> str:
    if fmt == "giro":
        return "giro"
    if fmt == "card":
        return "card"
    if "paylah.alert" in (sender or "").lower():
        return "paylah"
    return "paynow"


def _insert(
    item: str,
    category: str,
    amount: float,
    tx_date: str,
    source: str,
    *,
    account_id: str | None = None,
    transfer_account_id: str | None = None,
    tx_type: str | None = None,
    currency: str = "SGD",
    foreign_amount: float | None = None,
) -> dict:
    payload = {
        "date": tx_date,
        "item": item,
        "category": category,
        "amount": amount,
        "source": source,
        "currency": currency,
        "foreign_amount": foreign_amount,
        "user_id": os.environ["PERSONAL_USER_ID"],
    }
    if account_id is not None:
        payload["account_id"] = account_id
    if transfer_account_id is not None:
        payload["transfer_account_id"] = transfer_account_id
    if tx_type is not None:
        payload["tx_type"] = tx_type
    return supabase.table("transactions").insert(payload).execute().data[0]


@router.get("/email", status_code=200)
def ingest_email(_=Depends(_verify_cron_secret)):
    query = os.environ.get("GMAIL_QUERY", "")
    try:
        emails = gmail.fetch_unread(query)
    except Exception as e:
        raise HTTPException(status_code=503, detail=f"Gmail unavailable: {e}")

    db = ScopedDB(supabase, os.environ["PERSONAL_USER_ID"])
    all_cats, expense_cats, income_cats = _load_categories(db)
    rules, _ = load_merchant_rules(db)
    recent_txs = _recent_transactions(db)

    count = 0
    duplicates_skipped = 0
    for msg in emails:
        try:
            parsed_email = email_parser.parse_with_llm_fallback(msg["body"], all_cats)
        except Exception as e:
            print(f"Skipping email {msg['id']}: {e}")
            continue

        raw_merchant = parsed_email["merchant"]
        is_inflow = parsed_email.get("direction") == "in"
        llm_cats = (
            [*income_cats, "Transfer"] if is_inflow else [*expense_cats, "Transfer", "Investment"]
        )
        rule = match_merchant_rule(raw_merchant, rules)
        account_id = rule.get("default_account_id") if rule else None

        if rule:
            item = rule.get("display_name") or raw_merchant
            category = rule.get("category") or DEFAULT_CATEGORY
        else:
            try:
                parsed = parse_transaction(f"{raw_merchant} ${parsed_email['amount']}", llm_cats)
            except Exception:
                parsed = {}
            item = parsed.get("item") or raw_merchant
            category = parsed.get("category") or parsed_email.get("category") or DEFAULT_CATEGORY

        # Authoritative email direction decides the sign.
        magnitude = abs(float(parsed_email["amount"]))
        amount = magnitude if is_inflow else -magnitude
        tx_date = parsed_email.get("date") or _today_sgt().isoformat()
        source = _email_source(msg.get("sender", ""), parsed_email.get("format"))

        candidate = {
            "date": tx_date,
            "item": item,
            "category": category,
            "amount": amount,
            "source": source,
            "currency": parsed_email.get("currency") or "SGD",
            "foreign_amount": parsed_email.get("foreign_amount"),
            "account_id": account_id,
        }
        try:
            validated = validate_transaction(candidate, all_cats)
        except (ValidationError, RuntimeError) as exc:
            print(f"Skipping invalid email {msg['id']}: {exc}")
            continue

        transfer_account_id = validated.transfer_account_id
        if validated.category == "Investment" and not transfer_account_id:
            inv_id = _default_investment_account_id(db)
            if inv_id and inv_id != validated.account_id:
                transfer_account_id = inv_id

        if find_duplicate_transaction(
            {
                "date": validated.date.isoformat(),
                "item": validated.item,
                "amount": validated.amount,
            },
            recent_txs,
            day_window=1,
        ):
            gmail.mark_read(msg["id"])
            duplicates_skipped += 1
            continue

        inserted = _insert(
            item=validated.item,
            category=validated.category or DEFAULT_CATEGORY,
            amount=validated.amount,
            tx_date=validated.date.isoformat(),
            source=validated.source or source,
            account_id=validated.account_id,
            transfer_account_id=transfer_account_id,
            tx_type=validated.tx_type,
            currency=validated.currency,
            foreign_amount=validated.foreign_amount,
        )
        recent_txs.append(inserted)
        # Persist Shop Memory on first auto-log so repeat logs stay consistent.
        if rule is None and validated.category:
            learned = learn_merchant_rule(
                db,
                item=raw_merchant,
                category=validated.category,
                account_id=validated.account_id,
                display_name=validated.item,
            )
            if learned:
                rules.insert(0, learned)
        gmail.mark_read(msg["id"])
        count += 1

    return {"processed": count, "duplicates_skipped": duplicates_skipped}


@router.post("/quick", status_code=201)
def quick_ingest(
    body: QuickIngestRequest,
    token_info: dict = Depends(require_api_token("transactions:write", rate_limit_per_min=60)),
):
    """Quick-log webhook for iOS Apple Pay Automations, Siri Shortcuts, and Android triggers.

    Accepts either structured fields (`merchant` + `amount`/`foreign_amount`) or
    free-form `text` (`"kopi 3.50"`). Applies merchant preference memory before
    falling back to LLM categorization and deduplicates recent cross-channel entries.
    """
    db = scoped_client(token_info["user_id"])
    all_cats, expense_cats, income_cats = _load_categories(db)
    rules, _ = load_merchant_rules(db)
    recent_txs = _recent_transactions(db)

    matched_rule = None
    raw_merchant_for_memory = ""
    tx_date = (body.date or _today_sgt()).isoformat()
    currency = (body.currency or "SGD").upper()
    account_id = body.account_id or _resolve_account_id(db, body.card_name or body.account_name)

    if body.merchant and (body.amount is not None or body.foreign_amount is not None):
        raw_merchant = body.merchant.strip()
        raw_merchant_for_memory = raw_merchant
        matched_rule = match_merchant_rule(raw_merchant, rules)
        item = (matched_rule.get("display_name") if matched_rule else None) or raw_merchant
        if account_id is None and matched_rule:
            account_id = matched_rule.get("default_account_id")

        raw_val = body.foreign_amount if currency != "SGD" else body.amount
        val = float(raw_val)
        # Apple Pay & phone shortcuts send positive charge totals; default to expense (-).
        if body.direction == "in":
            signed_val = abs(val)
        elif body.direction == "out":
            signed_val = -abs(val)
        else:
            signed_val = -abs(val) if val > 0 else val

        llm_cats = (
            [*income_cats, "Transfer"]
            if signed_val > 0
            else [*expense_cats, "Transfer", "Investment"]
        )
        category = body.category or (matched_rule.get("category") if matched_rule else None)
        if not category:
            try:
                parsed = parse_transaction(f"{raw_merchant} {abs(signed_val)}", llm_cats)
                category = parsed.get("category")
                if not matched_rule and parsed.get("item"):
                    item = parsed["item"]
            except Exception:
                category = DEFAULT_CATEGORY

        candidate = {
            "date": tx_date,
            "item": item,
            "category": category or DEFAULT_CATEGORY,
            "source": body.source or ("card" if body.card_name else "card"),
            "currency": currency,
            "amount": signed_val if currency == "SGD" else None,
            "foreign_amount": signed_val if currency != "SGD" else None,
            "account_id": account_id,
        }
    elif body.text:
        try:
            cleaned = validate_raw_text(body.text)
            parsed = parse_transaction(cleaned, [*all_cats, "Transfer", "Investment"])
        except ValidationError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=f"Could not parse text: {exc}") from exc

        raw_item = parsed.get("item") or cleaned
        raw_merchant_for_memory = raw_item
        matched_rule = match_merchant_rule(raw_item, rules)
        if matched_rule:
            parsed["item"] = matched_rule.get("display_name") or raw_item
            parsed["category"] = body.category or matched_rule.get("category")
            if account_id is None:
                account_id = matched_rule.get("default_account_id")
        elif body.category:
            parsed["category"] = body.category

        if body.date:
            parsed["date"] = body.date.isoformat()
        if body.source:
            parsed["source"] = body.source
        if account_id is not None:
            parsed["account_id"] = account_id
        candidate = parsed
    else:
        raise HTTPException(
            status_code=422,
            detail="Provide either `merchant` + `amount` or free-form `text`.",
        )

    try:
        validated = validate_transaction(candidate, all_cats)
    except ValidationError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=502, detail=f"FX conversion failed: {exc}") from exc

    dup = find_duplicate_transaction(
        {"date": validated.date.isoformat(), "item": validated.item, "amount": validated.amount},
        recent_txs,
        day_window=1,
    )
    if dup is not None:
        return {
            "status": "duplicate",
            "transaction": dup,
            "matched_rule": matched_rule is not None,
        }

    payload = validated.model_dump()
    payload["date"] = payload["date"].isoformat()
    if validated.category == "Investment" and not payload.get("transfer_account_id"):
        inv_id = _default_investment_account_id(db)
        if inv_id and inv_id != payload.get("account_id"):
            payload["transfer_account_id"] = inv_id
    for optional_key in ("account_id", "transfer_account_id", "tx_type"):
        if payload.get(optional_key) is None:
            payload.pop(optional_key, None)

    inserted = db.table("transactions").insert(payload).execute().data[0]
    if matched_rule is None and validated.category and raw_merchant_for_memory:
        learn_merchant_rule(
            db,
            item=raw_merchant_for_memory,
            category=validated.category,
            account_id=validated.account_id,
            display_name=validated.item,
        )
    return {
        "status": "created",
        "transaction": inserted,
        "matched_rule": matched_rule is not None,
    }
