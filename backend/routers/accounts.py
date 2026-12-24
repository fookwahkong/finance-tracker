from datetime import date, datetime, timezone

from fastapi import APIRouter, Depends, HTTPException
from supabase import Client

from backend.deps import get_db
from core.accounts import compute_account_balances, is_transfer_tx
from core.models import (
    AccountCreate,
    AccountReconcile,
    AccountUpdate,
    NetWorthSnapshotUpsert,
    TransferCreate,
)
from core.money import round_money

router = APIRouter()


def _is_missing_table_error(exc: Exception) -> bool:
    msg = str(exc).lower()
    return any(
        code in msg for code in ("42p01", "pgrst205", "does not exist", "could not find the table")
    )


@router.get("")
def list_accounts(db: Client = Depends(get_db)):
    try:
        accounts = db.table("accounts").select("*").order("type").order("name").execute().data or []
    except Exception as exc:
        if _is_missing_table_error(exc):
            return {"accounts": [], "snapshots": [], "transfers": [], "migrated": False}
        raise

    transactions = (
        db.table("transactions")
        .select("id,date,item,category,source,amount,account_id,transfer_account_id,tx_type")
        .order("date", desc=True)
        .execute()
        .data
        or []
    )
    enriched = compute_account_balances(accounts, transactions)
    transfers = [tx for tx in transactions if is_transfer_tx(tx)]

    try:
        snapshots = db.table("net_worth_snapshots").select("*").order("month").execute().data or []
    except Exception as exc:
        if _is_missing_table_error(exc):
            snapshots = []
        else:
            raise

    return {
        "accounts": enriched,
        "snapshots": snapshots,
        "transfers": transfers,
        "migrated": True,
    }


@router.post("", status_code=201)
def create_account(entry: AccountCreate, db: Client = Depends(get_db)):
    name = entry.name.strip()
    if not name:
        raise HTTPException(status_code=422, detail="Account name is required.")
    payload = {
        "name": name,
        "type": entry.type,
        "currency": (entry.currency or "SGD").upper(),
        "reconciled_balance": round_money(entry.reconciled_balance),
        "reconciled_date": (entry.reconciled_date or date.today()).isoformat(),
    }
    try:
        result = db.table("accounts").insert(payload).execute()
    except Exception as exc:
        if _is_missing_table_error(exc):
            raise HTTPException(
                status_code=503,
                detail="Accounts table not migrated yet. Apply db/010_accounts_and_net_worth.sql in Supabase.",
            )
        raise
    return result.data[0]


@router.put("/{account_id}")
def update_account(account_id: str, entry: AccountUpdate, db: Client = Depends(get_db)):
    payload = {}
    if entry.name is not None:
        cleaned = entry.name.strip()
        if not cleaned:
            raise HTTPException(status_code=422, detail="Account name cannot be empty.")
        payload["name"] = cleaned
    if entry.type is not None:
        payload["type"] = entry.type
    if entry.currency is not None:
        payload["currency"] = entry.currency.upper()
    if entry.reconciled_balance is not None:
        payload["reconciled_balance"] = round_money(entry.reconciled_balance)
    if entry.reconciled_date is not None:
        payload["reconciled_date"] = entry.reconciled_date.isoformat()
    if not payload:
        raise HTTPException(status_code=422, detail="No fields to update.")
    payload["updated_at"] = datetime.now(timezone.utc).isoformat()

    result = db.table("accounts").update(payload).eq("id", account_id).execute()
    if not result.data:
        raise HTTPException(status_code=404, detail="Account not found.")
    return result.data[0]


@router.post("/{account_id}/reconcile")
def reconcile_account(account_id: str, body: AccountReconcile, db: Client = Depends(get_db)):
    payload = {
        "reconciled_balance": round_money(body.reconciled_balance),
        "reconciled_date": (body.reconciled_date or date.today()).isoformat(),
        "updated_at": datetime.now(timezone.utc).isoformat(),
    }
    result = db.table("accounts").update(payload).eq("id", account_id).execute()
    if not result.data:
        raise HTTPException(status_code=404, detail="Account not found.")
    return result.data[0]


@router.delete("/{account_id}", status_code=204)
def delete_account(account_id: str, db: Client = Depends(get_db)):
    result = db.table("accounts").delete().eq("id", account_id).execute()
    if not result.data:
        raise HTTPException(status_code=404, detail="Account not found.")


@router.post("/transfers", status_code=201)
def create_transfer(transfer: TransferCreate, db: Client = Depends(get_db)):
    if transfer.from_account_id == transfer.to_account_id:
        raise HTTPException(status_code=422, detail="Source and destination accounts must differ.")
    amt = round_money(abs(transfer.amount))
    if amt <= 0:
        raise HTTPException(status_code=422, detail="Transfer amount must be positive.")
    payload = {
        "date": transfer.date.isoformat(),
        "item": (transfer.note or "Account transfer").strip(),
        "category": "Transfer",
        "amount": -amt,
        "source": "transfer",
        "currency": "SGD",
        "foreign_amount": None,
        "tx_type": "transfer",
        "account_id": transfer.from_account_id,
        "transfer_account_id": transfer.to_account_id,
    }
    result = db.table("transactions").insert(payload).execute()
    return result.data[0]


@router.put("/snapshots")
def upsert_snapshot(entry: NetWorthSnapshotUpsert, db: Client = Depends(get_db)):
    payload = {
        "month": entry.month,
        "assets_sgd": round_money(entry.assets_sgd),
        "liabilities_sgd": round_money(entry.liabilities_sgd),
        "investment_sgd": round_money(entry.investment_sgd),
        "net_worth_sgd": round_money(entry.net_worth_sgd),
    }
    try:
        result = (
            db.table("net_worth_snapshots").upsert(payload, on_conflict="user_id,month").execute()
        )
    except Exception as exc:
        if _is_missing_table_error(exc):
            raise HTTPException(
                status_code=503,
                detail="Net worth snapshots table not migrated yet. Apply db/010_accounts_and_net_worth.sql.",
            )
        raise
    return result.data[0]
