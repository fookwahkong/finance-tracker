from decimal import Decimal

from core.money import to_decimal

_WATCH_THRESHOLD = Decimal("0.8")


def budget_status(spend: float, budget: float) -> str:
    b = to_decimal(budget)
    if b <= 0:
        return "on"
    s = to_decimal(spend)
    if s > b:
        return "over"
    if s >= _WATCH_THRESHOLD * b:
        return "watch"
    return "on"
