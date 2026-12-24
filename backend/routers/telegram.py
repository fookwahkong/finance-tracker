"""Agent-first Telegram webhook router (stateless single-turn, allowlist-protected).

Routing:
- `/help` or `/start` -> command overview
- `/summary` -> fast DB-only SGD widget snapshot (no LLM call)
- `/log <text>` -> parse, apply merchant memory + dedup, and insert transaction
- Photo / receipt screenshot -> Claude Vision parse, merchant memory + dedup, insert
- Any other text -> read-only finance AI agent (`run_agent_turn`)
"""

import os
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

import httpx
from fastapi import APIRouter, Request

from core.agent.orchestrator import run_agent_turn
from core.db import scoped_client
from core.merchants import find_duplicate_transaction, load_merchant_rules, match_merchant_rule
from core.parsing import parse_transaction
from core.parsing.receipt import parse_receipt_image
from core.validation import ValidationError, validate_raw_text, validate_transaction
from core.widget import compute_widget_summary, format_widget_summary_text

router = APIRouter()

TELEGRAM_TOKEN = os.environ["TELEGRAM_BOT_TOKEN"]
TELEGRAM_WEBHOOK_SECRET = os.environ.get("TELEGRAM_WEBHOOK_SECRET", "")
_TELEGRAM_MAX_LEN = 4096
SGT = ZoneInfo("Asia/Singapore")

_HELP_TEXT = (
    "Finance Assistant (Singapore / SGD)\n\n"
    "Ask any question directly — e.g. spending, budgets, net worth, accounts, "
    "open claims, bills, trips, savings, or holdings.\n\n"
    "Commands:\n"
    "/summary — Quick SGD snapshot (today, yesterday, month, open claims)\n"
    "/log <text> — Record a transaction (e.g. /log Coffee 4.50 Food)\n"
    "Send a receipt photo or bank screenshot — Auto-logged via vision + merchant memory\n"
    "/help — Show this message"
)


def _allowed_chat_ids() -> set[str]:
    raw = os.environ.get("TELEGRAM_ALLOWED_CHAT_IDS", "")
    return {part.strip() for part in raw.split(",") if part.strip()}


def _is_chat_allowed(chat_id) -> bool:
    allowed = _allowed_chat_ids()
    # Fail closed: require explicit TELEGRAM_ALLOWED_CHAT_IDS allowlist.
    if not allowed:
        return False
    return str(chat_id) in allowed


def _parse_command(text: str) -> tuple[str | None, str]:
    """Return `(command, arg)` for leading `/cmd` or `/cmd@botname`, else `(None, text)`."""
    if not text.startswith("/"):
        return None, text
    parts = text.split(maxsplit=1)
    cmd = parts[0].split("@", 1)[0].lower()
    arg = parts[1].strip() if len(parts) > 1 else ""
    return cmd, arg


def _recent_transactions(db, *, days: int = 14) -> list[dict]:
    cutoff = (datetime.now(SGT).date() - timedelta(days=days)).isoformat()
    return (
        db.table("transactions")
        .select("id,date,item,amount,category,source,tx_type")
        .gte("date", cutoff)
        .execute()
        .data
        or []
    )


def _format_recorded_tx(tx: dict) -> str:
    sign = "+" if tx["amount"] > 0 else ""
    if tx.get("currency") and tx.get("currency") != "SGD" and tx.get("foreign_amount") is not None:
        fsign = "+" if tx["foreign_amount"] > 0 else ""
        amount_line = (
            f"Amount: {fsign}{tx['foreign_amount']} {tx['currency']} (≈ {sign}{tx['amount']} SGD)"
        )
    else:
        amount_line = f"Amount: {sign}{tx['amount']}"
    return (
        f"Recorded: {tx['item']}\n"
        f"{amount_line}\n"
        f"Category: {tx.get('category') or 'Uncategorized'}\n"
        f"Date: {tx['date']}"
    )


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


def _apply_memory_and_insert(
    db, candidate: dict, cats: list[str], rules: list[dict], recent_txs: list[dict]
) -> tuple[str, dict]:
    """Enrich candidate with merchant memory, validate, dedupe, insert, and remember."""
    from core.merchants import learn_merchant_rule

    raw_item = candidate.get("item") or ""
    rule = match_merchant_rule(raw_item, rules)
    if rule:
        candidate = {
            **candidate,
            "item": rule.get("display_name") or raw_item,
            "category": rule.get("category") or candidate.get("category"),
        }
        if not candidate.get("account_id") and rule.get("default_account_id"):
            candidate["account_id"] = rule["default_account_id"]

    validated = validate_transaction(candidate, cats)
    dup = find_duplicate_transaction(
        {"date": validated.date.isoformat(), "item": validated.item, "amount": validated.amount},
        recent_txs,
        day_window=1,
    )
    if dup is not None:
        return "duplicate", dup

    payload = validated.model_dump()
    payload["date"] = payload["date"].isoformat()
    if validated.category == "Investment" and not payload.get("transfer_account_id"):
        inv_id = _default_investment_account_id(db)
        if inv_id and inv_id != payload.get("account_id"):
            payload["transfer_account_id"] = inv_id
    for optional_key in ("account_id", "transfer_account_id", "tx_type"):
        if payload.get(optional_key) is None:
            payload.pop(optional_key, None)

    tx = db.table("transactions").insert(payload).execute().data[0]
    recent_txs.append(tx)
    if rule is None and validated.category and raw_item:
        learned = learn_merchant_rule(
            db,
            item=raw_item,
            category=validated.category,
            account_id=validated.account_id,
            display_name=validated.item,
        )
        if learned:
            rules.insert(0, learned)
    return "created", tx


def _record_transaction(db, raw_text: str) -> str:
    if not raw_text:
        return "Usage: /log Coffee 4.50 Food  (or /log Salary 3000 Income)"
    try:
        cleaned = validate_raw_text(raw_text)
        cats = [c["name"] for c in (db.table("categories").select("name").execute().data or [])]
        rules, _ = load_merchant_rules(db)
        recent_txs = _recent_transactions(db)
        parsed = parse_transaction(cleaned, cats)
        status, tx = _apply_memory_and_insert(db, parsed, cats, rules, recent_txs)
        if status == "duplicate":
            return (
                f"Already logged: {tx['item']} (S${abs(float(tx['amount'])):.2f} on {tx['date']})"
            )
        return _format_recorded_tx(tx)
    except ValidationError as exc:
        return f"Could not record that: {exc}"
    except ValueError:
        return "Could not parse that. Try: '/log Coffee 4.50 Food' or '/log Salary 3000 Income'"
    except Exception as exc:
        return f"Error: {exc}"


def _download_telegram_photo(file_id: str) -> tuple[bytes, str]:
    with httpx.Client(timeout=20) as client:
        meta = client.get(
            f"https://api.telegram.org/bot{TELEGRAM_TOKEN}/getFile",
            params={"file_id": file_id},
        )
        meta.raise_for_status()
        file_path = meta.json()["result"]["file_path"]
        img_resp = client.get(f"https://api.telegram.org/file/bot{TELEGRAM_TOKEN}/{file_path}")
        img_resp.raise_for_status()
        ext = file_path.rsplit(".", 1)[-1].lower() if "." in file_path else "jpg"
        media_type = (
            "image/png" if ext == "png" else ("image/webp" if ext == "webp" else "image/jpeg")
        )
        return img_resp.content, media_type


def _record_photo(db, photo_sizes: list[dict], caption: str = "") -> str:
    try:
        largest = photo_sizes[-1]
        img_bytes, media_type = _download_telegram_photo(largest["file_id"])
        cats = [c["name"] for c in (db.table("categories").select("name").execute().data or [])]
        rules, _ = load_merchant_rules(db)
        recent_txs = _recent_transactions(db)
        extracted = parse_receipt_image(
            img_bytes, media_type=media_type, categories=cats, caption=caption
        )
    except Exception as exc:
        return f"Could not read that photo: {exc}"

    if not extracted:
        return "I couldn't find any transaction or receipt total in that photo."

    recorded_lines: list[str] = []
    skipped = 0
    for row in extracted:
        try:
            status, tx = _apply_memory_and_insert(db, row, cats, rules, recent_txs)
            if status == "duplicate":
                skipped += 1
            else:
                recorded_lines.append(_format_recorded_tx(tx))
        except Exception:
            continue

    if not recorded_lines and skipped:
        return f"Already logged ({skipped} duplicate transaction{'s' if skipped != 1 else ''} skipped)."
    if not recorded_lines:
        return "Could not validate the extracted receipt transaction."
    reply = "\n\n".join(recorded_lines)
    if skipped:
        reply += f"\n\n({skipped} duplicate skipped)"
    return reply


def _send_telegram_text(chat_id, text: str) -> None:
    chunks = [
        text[i : i + _TELEGRAM_MAX_LEN] for i in range(0, max(len(text), 1), _TELEGRAM_MAX_LEN)
    ]
    with httpx.Client(timeout=15) as client:
        for chunk in chunks:
            client.post(
                f"https://api.telegram.org/bot{TELEGRAM_TOKEN}/sendMessage",
                json={"chat_id": chat_id, "text": chunk},
            )


@router.post("/webhook")
async def telegram_webhook(request: Request):
    secret = os.environ.get("TELEGRAM_WEBHOOK_SECRET", TELEGRAM_WEBHOOK_SECRET)
    if secret:
        token = request.headers.get("X-Telegram-Bot-Api-Secret-Token", "")
        if token != secret:
            return {"ok": False}

    try:
        update = await request.json()
    except Exception:
        return {"ok": True}

    message = update.get("message", {})
    chat_id = message.get("chat", {}).get("id")
    text = (message.get("text") or "").strip()
    photos = message.get("photo") or []
    caption = (message.get("caption") or "").strip()

    if not chat_id or (not text and not photos):
        return {"ok": True}

    if not _is_chat_allowed(chat_id):
        return {"ok": True}

    db = scoped_client(os.environ["PERSONAL_USER_ID"])

    if photos:
        reply = _record_photo(db, photos, caption=caption)
        _send_telegram_text(chat_id, reply)
        return {"ok": True}

    cmd, arg = _parse_command(text)

    if cmd in {"/help", "/start"}:
        reply = _HELP_TEXT
    elif cmd == "/summary":
        try:
            reply = format_widget_summary_text(compute_widget_summary(db))
        except Exception as exc:
            reply = f"Could not load summary: {exc}"
    elif cmd == "/log":
        reply = _record_transaction(db, arg)
    elif cmd is not None:
        reply = f"Unknown command {cmd}. Send /help for available commands."
    else:
        try:
            result = run_agent_turn(db, message=text, history=[])
            reply = result.get("reply") or "I didn't have a reply for that."
        except Exception as exc:
            reply = f"Error: {exc}"

    _send_telegram_text(chat_id, reply)
    return {"ok": True}
