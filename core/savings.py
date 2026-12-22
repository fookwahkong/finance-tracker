from datetime import date
from decimal import Decimal

from core.money import round_money, to_decimal


def due_automatic_months(goal_created_at: date, today: date, payday: int) -> list[str]:
    """Return contribution months whose selected payday has arrived."""
    months = []
    year, month = goal_created_at.year, goal_created_at.month
    while (year, month) <= (today.year, today.month):
        if (year, month) < (today.year, today.month) or today.day >= payday:
            months.append(f"{year:04d}-{month:02d}")
        month += 1
        if month == 13:
            year, month = year + 1, 1
    return months


def allocation_total_is_valid(existing_percentages: list[float], new_percentage: float) -> bool:
    total = sum((to_decimal(p) for p in existing_percentages), Decimal("0")) + to_decimal(
        new_percentage
    )
    return total <= Decimal("100")


def goal_progress(goals: list[dict], contributions: list[dict]) -> list[dict]:
    contributed_by_goal: dict[str, Decimal] = {}
    for c in contributions:
        gid = c["goal_id"]
        contributed_by_goal[gid] = contributed_by_goal.get(gid, Decimal("0")) + to_decimal(
            c["amount"]
        )

    result = []
    for goal in goals:
        target = to_decimal(goal["target_amount"])
        contributed = contributed_by_goal.get(goal["id"], Decimal("0"))
        progress_pct = float(contributed / target * Decimal("100")) if target else 0.0
        result.append(
            {
                "goal_id": goal["id"],
                "name": goal["name"],
                "target_amount": goal["target_amount"],
                "contributed": round_money(contributed),
                "progress_pct": progress_pct,
            }
        )
    return result
