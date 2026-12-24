from fastapi import APIRouter, Depends, HTTPException
from supabase import Client

from backend.deps import get_db
from core.models import CategoryCreate, CategoryUpdate

router = APIRouter()

_INCOME_HINTS = frozenset(
    {
        "income",
        "extra income",
        "salary",
        "bonus",
        "dividend",
        "dividends",
        "interest",
        "refund",
        "reimbursement",
        "freelance",
        "side income",
        "allowance",
    }
)


def _infer_type(row: dict) -> str:
    explicit = row.get("type")
    if explicit in {"expense", "income"}:
        return explicit
    name = str(row.get("name") or "").strip().lower()
    return "income" if name in _INCOME_HINTS else "expense"


def _is_missing_column_error(exc: Exception) -> bool:
    msg = str(exc).lower()
    return "column" in msg and ("does not exist" in msg or "pgrst204" in msg or "42703" in msg)


@router.get("")
def list_categories(db: Client = Depends(get_db)):
    rows = db.table("categories").select("*").order("name").execute().data or []
    return [{**row, "type": _infer_type(row)} for row in rows]


@router.post("", status_code=201)
def create_category(cat: CategoryCreate, db: Client = Depends(get_db)):
    name = cat.name.strip()
    if not name:
        raise HTTPException(status_code=422, detail="Category name is required.")
    if name.lower() in {"transfer", "investment"}:
        raise HTTPException(
            status_code=422,
            detail="Transfer and Investment are built-in transfer types and don't need to be added as categories.",
        )
    try:
        result = db.table("categories").insert({"name": name, "type": cat.type}).execute()
        row = result.data[0]
    except Exception as exc:
        if _is_missing_column_error(exc):
            result = db.table("categories").insert({"name": name}).execute()
            row = {**result.data[0], "type": cat.type}
        else:
            raise
    return {**row, "type": _infer_type(row)}


@router.patch("/{cat_id}")
def update_category(cat_id: str, body: CategoryUpdate, db: Client = Depends(get_db)):
    try:
        result = db.table("categories").update({"type": body.type}).eq("id", cat_id).execute()
    except Exception as exc:
        if _is_missing_column_error(exc):
            raise HTTPException(
                status_code=503,
                detail="Apply db/013_category_types.sql in Supabase first to switch category types.",
            )
        raise
    if not result.data:
        raise HTTPException(status_code=404, detail="Category not found")
    row = result.data[0]
    return {**row, "type": _infer_type(row)}


@router.delete("/{cat_id}", status_code=204)
def delete_category(cat_id: str, db: Client = Depends(get_db)):
    result = db.table("categories").delete().eq("id", cat_id).execute()
    if not result.data:
        raise HTTPException(status_code=404, detail="Category not found")
