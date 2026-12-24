"""Pure Decimal math for Accounts, Transfers, Net Worth, and Subscription Reconciliation."""

import re
from datetime import date
from decimal import Decimal

from core.money import round_money, sub_money, to_decimal

ASSET_TYPES = frozenset({"cash", "investment", "asset"})
LIABILITY_TYPES = frozenset({"credit_card", "loan"})
TRANSFER_CATEGORIES = frozenset({"transfer", "investment"})


def is_transfer_category(category: str | None) -> bool:
    """True when `category` is a non-spending account/investment transfer."""
    return str(category or "").strip().lower() in TRANSFER_CATEGORIES


def is_transfer_tx(tx: dict) -> bool:
    """True when a transaction is an account or investment transfer (excluded from spending)."""
    if tx.get("tx_type") == "transfer":
        return True
    return is_transfer_category(tx.get("category"))


def compute_account_balances(
    accounts: list[dict],
    transactions: list[dict],
) -> list[dict]:
    """Compute live balance per account from its reconciled checkpoint + newer linked transactions."""
    balances: dict[str, Decimal] = {}
    reconciled_dates: dict[str, str] = {}
    is_liability_map: dict[str, bool] = {}

    for acc in accounts:
        aid = str(acc["id"])
        balances[aid] = to_decimal(acc.get("reconciled_balance", 0))
        reconciled_dates[aid] = str(acc.get("reconciled_date") or "")[:10]
        is_liability_map[aid] = acc.get("type") in LIABILITY_TYPES

    for tx in transactions:
        tx_date = str(tx.get("date") or "")[:10]
        amt = to_decimal(tx.get("amount", 0))
        src_id = tx.get("account_id")
        dst_id = tx.get("transfer_account_id")
        is_transfer = tx.get("tx_type") == "transfer"

        if src_id and str(src_id) in balances:
            sid = str(src_id)
            if not reconciled_dates[sid] or tx_date > reconciled_dates[sid]:
                if is_liability_map[sid]:
                    # On a credit card or loan, negative spend (-50) increases amount owed (+50).
                    balances[sid] -= amt
                else:
                    balances[sid] += amt

        if is_transfer and dst_id and str(dst_id) in balances:
            did = str(dst_id)
            if not reconciled_dates[did] or tx_date > reconciled_dates[did]:
                magnitude = abs(amt)
                if is_liability_map[did]:
                    # Transferring money into a credit card / loan pays down what is owed.
                    balances[did] -= magnitude
                else:
                    balances[did] += magnitude

    result = []
    for acc in accounts:
        aid = str(acc["id"])
        result.append(
            {
                **acc,
                "current_balance": round_money(balances[aid]),
                "is_liability": is_liability_map[aid],
            }
        )
    return result


def compute_net_worth_summary(
    account_balances: list[dict],
    live_investment_sgd: float = 0.0,
) -> dict:
    """Compute canonical Net Worth = Total Assets - Total Liabilities in SGD."""
    total_assets = to_decimal(live_investment_sgd)
    total_liabilities = Decimal("0")
    by_type: dict[str, Decimal] = {
        "cash": Decimal("0"),
        "investment": to_decimal(live_investment_sgd),
        "asset": Decimal("0"),
        "credit_card": Decimal("0"),
        "loan": Decimal("0"),
    }

    for acc in account_balances:
        bal = to_decimal(acc.get("current_balance", acc.get("reconciled_balance", 0)))
        acc_type = acc.get("type", "cash")
        if acc_type in by_type:
            by_type[acc_type] += bal
        if acc_type in LIABILITY_TYPES:
            total_liabilities += bal
        else:
            total_assets += bal

    return {
        "total_assets": round_money(total_assets),
        "total_liabilities": round_money(total_liabilities),
        "net_worth": round_money(total_assets - total_liabilities),
        "by_type": {k: round_money(v) for k, v in by_type.items()},
    }


def _next_month(month: str) -> str:
    year, mon = int(month[:4]), int(month[5:7])
    if mon == 12:
        return f"{year + 1:04d}-01"
    return f"{year:04d}-{mon + 1:02d}"


def net_flow_map(transactions: list[dict]) -> dict[str, Decimal]:
    """Compute signed monthly net cash flow (`income - spending`) skipping transfers."""
    flows: dict[str, Decimal] = {}
    for tx in transactions:
        if is_transfer_tx(tx):
            continue
        month = str(tx.get("date") or "")[:7]
        if len(month) != 7:
            continue
        flows[month] = flows.get(month, Decimal("0")) + to_decimal(tx.get("amount", 0))
    return flows


def cash_for_month(
    anchors: list[dict],
    flow_map: dict[str, Decimal],
    target_month: str,
) -> float | None:
    """Mirror frontend/src/lib/aggregate.js:cashForMonth using Decimal math."""
    eligible = [a for a in anchors if str(a.get("month") or "") <= target_month]
    if not eligible:
        return None
    latest = max(eligible, key=lambda a: a["month"])
    cash = to_decimal(latest.get("cash", 0))
    cursor = latest["month"]
    while cursor < target_month:
        cursor = _next_month(cursor)
        cash += flow_map.get(cursor, Decimal("0"))
    return round_money(cash)


def _tokens(text: str) -> set[str]:
    return {w for w in re.findall(r"[a-z0-9]+", (text or "").lower()) if len(w) >= 3}


def reconcile_subscriptions(
    subscriptions: list[dict],
    transactions: list[dict],
    month: str,
    today: date | None = None,
) -> list[dict]:
    """Match recurring subscriptions against actual transactions in `month`."""
    ref_day = today or date.today()
    ref_month = ref_day.strftime("%Y-%m")
    month_tx = [
        t
        for t in transactions
        if str(t.get("date") or "").startswith(month) and not is_transfer_tx(t)
    ]

    results = []
    for sub in subscriptions:
        is_income = sub.get("type") == "income"
        expected_amt = abs(float(sub.get("amount", 0)))
        sub_name = (sub.get("item") or "").strip().lower()
        sub_toks = _tokens(sub_name)
        due_day = int(sub.get("day_of_month") or 1)

        best_tx = None
        best_score = 0
        for tx in month_tx:
            tx_amt = float(tx.get("amount", 0))
            if is_income and tx_amt <= 0:
                continue
            if not is_income and tx_amt >= 0:
                continue
            tx_name = (tx.get("item") or "").strip().lower()
            tx_toks = _tokens(tx_name)
            name_match = bool(sub_name and (sub_name in tx_name or tx_name in sub_name)) or bool(
                sub_toks & tx_toks
            )
            amt_diff = abs(abs(tx_amt) - expected_amt)
            exact_amt = amt_diff < 0.01
            close_amt = expected_amt > 0 and (amt_diff / expected_amt) <= 0.25

            score = 0
            if name_match and exact_amt:
                score = 4
            elif name_match and close_amt:
                score = 3
            elif name_match:
                score = 2
            elif exact_amt:
                try:
                    tx_day = int(str(tx.get("date") or "")[8:10])
                    if abs(tx_day - due_day) <= 3:
                        score = 1
                except ValueError:
                    pass

            if score > best_score:
                best_score = score
                best_tx = tx

        if best_tx is not None:
            actual_mag = abs(float(best_tx.get("amount", 0)))
            delta = sub_money(actual_mag, expected_amt)
            status = (
                "price_changed" if abs(delta) >= 0.01 else ("received" if is_income else "paid")
            )
            results.append(
                {
                    "subscription_id": sub.get("id"),
                    "status": status,
                    "matched_tx_id": best_tx.get("id"),
                    "matched_date": str(best_tx.get("date") or "")[:10],
                    "matched_amount": round_money(actual_mag),
                    "amount_delta": delta,
                }
            )
        else:
            is_overdue = month < ref_month or (month == ref_month and ref_day.day > due_day)
            results.append(
                {
                    "subscription_id": sub.get("id"),
                    "status": "overdue" if is_overdue else "upcoming",
                    "matched_tx_id": None,
                    "matched_date": None,
                    "matched_amount": None,
                    "amount_delta": 0.0,
                }
            )
    return results
