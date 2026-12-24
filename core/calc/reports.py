from decimal import Decimal

from core.accounts import is_transfer_tx
from core.money import round_money, to_decimal


def monthly_summary(transactions: list[dict]) -> dict:
    total_income = Decimal("0")
    total_expenses = Decimal("0")
    breakdown_dec: dict[str, Decimal] = {}
    for t in transactions:
        if is_transfer_tx(t):
            continue
        amt = to_decimal(t["amount"])
        if amt > 0:
            total_income += amt
        elif amt < 0:
            total_expenses += amt
        cat = t.get("category") or "Uncategorized"
        breakdown_dec[cat] = breakdown_dec.get(cat, Decimal("0")) + amt
    return {
        "total_income": round_money(total_income),
        "total_expenses": round_money(total_expenses),
        "net": round_money(total_income + total_expenses),
        "breakdown": {cat: round_money(val) for cat, val in breakdown_dec.items()},
    }
