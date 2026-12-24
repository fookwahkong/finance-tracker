"""Compact DB-only SGD widget summary (shared by /api/widget/summary and Telegram /summary).

Uses Asia/Singapore (UTC+8) calendar boundaries and claim-adjusted spending math
(matching the live Spending & Travel pages), skipping internal transfers.
Foreign-currency spend is infused inline on `today_spend` and `yesterday_spend`
only when foreign transactions occurred on that day.
"""

from datetime import datetime, timedelta
from decimal import Decimal
from zoneinfo import ZoneInfo

from core.accounts import is_transfer_tx
from core.claims import apply_claim_adjustments, summarize_open_claims
from core.investments import cache as fx_cache
from core.money import round_money, to_decimal

SGT = ZoneInfo("Asia/Singapore")


def _now_sgt() -> datetime:
    return datetime.now(SGT)


def _cached_fx_to_sgd(currency: str) -> Decimal | None:
    """Best-effort DB-only lookup of cached FX rate `{currency}:SGD` (never calls network)."""
    payload, _ = fx_cache._read(f"fx:{currency}:SGD")
    if isinstance(payload, dict) and payload.get("rate") is not None:
        try:
            rate = to_decimal(payload["rate"])
            if rate > 0:
                return rate
        except Exception:
            return None
    return None


def _day_spend_entry(
    txs: list[dict],
    target_date: str,
    *,
    fx_degraded_flag: list[bool],
) -> dict:
    """Compute claim-adjusted SGD spend for `target_date`, with inline `foreign` if present."""
    sgd_total = Decimal("0")
    foreign_totals: dict[str, Decimal] = {}

    for tx in txs:
        if is_transfer_tx(tx):
            continue
        if str(tx.get("date") or "")[:10] != target_date:
            continue

        currency = str(tx.get("currency") or "SGD").upper()
        amt = to_decimal(tx.get("amount", 0))
        foreign_raw = tx.get("foreign_amount")

        # Graceful fallback if a foreign debit ever lacks a stored SGD amount.
        if amt == 0 and currency != "SGD" and foreign_raw is not None:
            f_amt = to_decimal(foreign_raw)
            if f_amt < 0:
                rate = _cached_fx_to_sgd(currency)
                if rate is not None:
                    amt = f_amt * rate
                else:
                    fx_degraded_flag[0] = True
                    foreign_totals[currency] = foreign_totals.get(currency, Decimal("0")) + abs(
                        f_amt
                    )
                    continue

        if amt < 0:
            sgd_total += -amt
            if currency != "SGD" and foreign_raw is not None:
                f_mag = abs(to_decimal(foreign_raw))
                if f_mag > 0:
                    foreign_totals[currency] = foreign_totals.get(currency, Decimal("0")) + f_mag

    entry: dict = {"sgd": round_money(sgd_total)}
    if foreign_totals:
        entry["foreign"] = {cur: round_money(val) for cur, val in sorted(foreign_totals.items())}
    return entry


def compute_widget_summary(db, *, now: datetime | None = None) -> dict:
    """Build the compact SGD summary payload for phone widgets and Telegram /summary."""
    ref_now = now.astimezone(SGT) if now is not None else _now_sgt()
    today_date = ref_now.date()
    yesterday_date = today_date - timedelta(days=1)
    today_iso = today_date.isoformat()
    yesterday_iso = yesterday_date.isoformat()
    month_key = today_iso[:7]
    month_start = f"{month_key}-01"
    window_start = min(month_start, yesterday_iso)

    tx_rows = (
        db.table("transactions")
        .select("id,date,amount,currency,foreign_amount,tx_type,category")
        .gte("date", window_start)
        .lte("date", today_iso)
        .execute()
        .data
        or []
    )
    claims = db.table("claims").select("*").execute().data or []
    links = db.table("claim_credits").select("*").execute().data or [] if claims else []
    participants = db.table("claim_participants").select("*").execute().data or [] if claims else []

    adjusted_txs = apply_claim_adjustments(tx_rows, claims, links)

    fx_degraded_flag = [False]
    month_spend = Decimal("0")
    for tx in adjusted_txs:
        if is_transfer_tx(tx):
            continue
        if not str(tx.get("date") or "").startswith(month_key):
            continue
        amt = to_decimal(tx.get("amount", 0))
        if amt == 0 and str(tx.get("currency") or "SGD").upper() != "SGD":
            foreign_raw = tx.get("foreign_amount")
            if foreign_raw is not None and to_decimal(foreign_raw) < 0:
                rate = _cached_fx_to_sgd(str(tx["currency"]).upper())
                if rate is not None:
                    amt = to_decimal(foreign_raw) * rate
                else:
                    fx_degraded_flag[0] = True
        if amt < 0:
            month_spend += -amt

    today_entry = _day_spend_entry(adjusted_txs, today_iso, fx_degraded_flag=fx_degraded_flag)
    yesterday_entry = _day_spend_entry(
        adjusted_txs, yesterday_iso, fx_degraded_flag=fx_degraded_flag
    )
    open_claims_summary = summarize_open_claims(claims, links, participants)

    payload: dict = {
        "currency": "SGD",
        "date": today_iso,
        "yesterday_date": yesterday_iso,
        "month": month_key,
        "as_of": ref_now.isoformat(timespec="seconds"),
        "month_spend": round_money(month_spend),
        "yesterday_spend": yesterday_entry,
        "today_spend": today_entry,
        "open_claims": {
            "count": open_claims_summary["count"],
            "remaining_sgd": open_claims_summary["remaining_sgd"],
        },
    }
    if fx_degraded_flag[0]:
        payload["fx_degraded"] = True
    return payload


def _format_day_spend(entry: dict) -> str:
    base = f"S${entry['sgd']:,.2f}"
    foreign = entry.get("foreign") or {}
    if not foreign:
        return base
    parts = [f"{cur} {amt:,.2f}" for cur, amt in foreign.items()]
    return f"{base} ({', '.join(parts)})"


def format_widget_summary_text(summary: dict) -> str:
    """Format a compact widget summary for plain-text channels like Telegram /summary."""
    claims = summary["open_claims"]
    lines = [
        f"Summary ({summary['date']}, SGT)",
        f"Today: {_format_day_spend(summary['today_spend'])}",
        f"Yesterday: {_format_day_spend(summary['yesterday_spend'])}",
        f"{summary['month']} spend: S${summary['month_spend']:,.2f}",
        f"Open claims: {claims['count']} (S${claims['remaining_sgd']:,.2f} owed)",
    ]
    if summary.get("fx_degraded"):
        lines.append("Note: cached FX rate unavailable for one or more foreign entries.")
    return "\n".join(lines)
