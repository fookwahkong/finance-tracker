from typing import Optional

from fastapi import APIRouter, Depends, HTTPException
from supabase import Client

from backend.deps import get_db
from core.accounts import is_transfer_category
from core.merchants import count_merchant_occurrences, is_missing_table_error, learn_merchant_rule
from core.models import TransactionCreate, TransactionUpdate
from core.validation import DEFAULT_CATEGORY, validate_transaction

router = APIRouter()


def _known_categories(db: Client) -> list[str]:
    return [c["name"] for c in (db.table("categories").select("name").execute().data or [])]


def _default_investment_account_id(db: Client) -> str | None:
    """Return the user's first `investment` account ID (if accounts table is migrated)."""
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
    except Exception as exc:
        if is_missing_table_error(exc):
            return None
        return None


@router.get("")
def list_transactions(month: Optional[str] = None, db: Client = Depends(get_db)):
    query = db.table("transactions").select("*").order("date", desc=True)
    if month:
        start = f"{month}-01"
        year, mon = int(month.split("-")[0]), int(month.split("-")[1])
        next_mon = 1 if mon == 12 else mon + 1
        next_year = year + 1 if mon == 12 else year
        end = f"{next_year}-{next_mon:02d}-01"
        query = query.gte("date", start).lt("date", end)
    result = query.execute()
    return result.data


_CURRENCY_FIELDS = {"amount", "foreign_amount", "currency"}


def _fx_unavailable(currency: str, exc: Exception) -> HTTPException:
    """Validation only raises RuntimeError from the FX lookup a non-SGD amount
    needs, so it means the rate provider is down — an upstream failure, not a
    bad request. Say which half broke; a bare 502 is indistinguishable from a
    database problem to whoever is looking at the app."""
    return HTTPException(
        status_code=502,
        detail=(
            f"Could not convert {currency} to SGD: the exchange-rate provider is "
            f"unavailable. Try again shortly, or enter the amount in SGD. ({exc})"
        ),
    )


@router.post("", status_code=201)
def create_transaction(tx: TransactionCreate, db: Client = Depends(get_db)):
    try:
        validated = validate_transaction(tx.model_dump(), _known_categories(db))
    except RuntimeError as exc:
        raise _fx_unavailable(tx.currency, exc) from exc

    payload = validated.model_dump()
    payload["date"] = payload["date"].isoformat()

    if validated.category == "Investment" and not payload.get("transfer_account_id"):
        inv_id = _default_investment_account_id(db)
        if inv_id and inv_id != payload.get("account_id"):
            payload["transfer_account_id"] = inv_id

    for optional_key in ("account_id", "transfer_account_id", "tx_type"):
        if payload.get(optional_key) is None:
            payload.pop(optional_key, None)

    result = db.table("transactions").insert(payload).execute()
    row = dict(result.data[0])

    # Manual web entries only enter Shop Memory once repeated (2+ times), keeping
    # one-off notes like "Throw ball shop for prize" out of Settings.
    if (
        row.get("source") != "transfer"
        and count_merchant_occurrences(db, row.get("item") or "") >= 2
    ):
        learn_merchant_rule(
            db,
            item=row.get("item") or "",
            category=row.get("category"),
            account_id=row.get("account_id"),
        )
    return row


@router.put("/{tx_id}")
def update_transaction(tx_id: str, tx: TransactionUpdate, db: Client = Depends(get_db)):
    existing = db.table("transactions").select("*").eq("id", tx_id).execute().data
    if not existing:
        raise HTTPException(status_code=404, detail="Transaction not found")

    # Honor explicitly provided fields (including explicit None to clear account_id/source).
    dumped = tx.model_dump()
    provided = {k: dumped[k] for k in tx.model_fields_set}
    merged = {**existing[0], **provided}

    # Moving a transfer back to Spending (`tx_type="standard"` without a new category)
    # resets Transfer/Investment category to Others so it doesn't stay classified as transfer.
    if provided.get("tx_type") == "standard" and "category" not in provided:
        if is_transfer_category(merged.get("category")):
            merged["category"] = DEFAULT_CATEGORY
            provided["category"] = DEFAULT_CATEGORY
        if "transfer_account_id" not in provided:
            merged["transfer_account_id"] = None
            provided["transfer_account_id"] = None

    try:
        validated = validate_transaction(merged, _known_categories(db))
    except RuntimeError as exc:
        raise _fx_unavailable(merged.get("currency") or "SGD", exc) from exc

    payload_keys = set(provided)
    # amount is derived from foreign_amount + currency, so changing any one of
    # the three must write back all three or the recomputed amount is lost.
    if payload_keys & _CURRENCY_FIELDS:
        payload_keys |= _CURRENCY_FIELDS

    # Switching category to Transfer/Investment automatically flips tx_type to 'transfer'.
    if is_transfer_category(validated.category):
        payload_keys.add("tx_type")
        if validated.category == "Investment" and not validated.transfer_account_id:
            inv_id = _default_investment_account_id(db)
            if inv_id and inv_id != validated.account_id:
                validated.transfer_account_id = inv_id
                payload_keys.add("transfer_account_id")
    elif (
        "category" in provided
        and existing[0].get("tx_type") == "transfer"
        and "tx_type" not in provided
    ):
        # User explicitly recategorized a transfer to a real spending/income category.
        validated.tx_type = "standard"
        validated.transfer_account_id = None
        payload_keys.update({"tx_type", "transfer_account_id"})

    payload = {k: getattr(validated, k) for k in payload_keys}
    if "date" in payload:
        payload["date"] = payload["date"].isoformat()

    result = db.table("transactions").update(payload).eq("id", tx_id).execute()
    if not result.data:
        raise HTTPException(status_code=404, detail="Transaction not found")
    row = dict(result.data[0])

    # Explicit user edits to category (or account) immediately update Shop Memory so
    # future auto-logs stay consistent with the user's chosen category.
    if payload_keys & {"category", "account_id"} and row.get("source") != "transfer":
        learn_merchant_rule(
            db,
            item=row.get("item") or "",
            category=row.get("category"),
            account_id=row.get("account_id"),
        )
    return row


@router.delete("/{tx_id}", status_code=204)
def delete_transaction(tx_id: str, db: Client = Depends(get_db)):
    result = db.table("transactions").delete().eq("id", tx_id).execute()
    if not result.data:
        raise HTTPException(status_code=404, detail="Transaction not found")
