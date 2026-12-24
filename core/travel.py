"""Pure, DB-free rules for travel groups.

A travel group is a named date range. Which transactions belong to it is
*derived* at read time from that range (plus per-transaction overrides), never
stored on the transaction — so re-dating a transaction in the Spending tab
re-buckets it with no sync step. See docs/design/travel-tab.md.

Membership derivation itself lives in `frontend/src/lib/travel.js`, not here:
the browser is its only consumer today, and one rule implemented in two
languages is two rules waiting to disagree. This module holds the validation
and the overlap rule, which the API must enforce server-side.
"""

from datetime import date as Date

MAX_NAME_LEN = 80
MAX_DESTINATION_LEN = 120
VALID_MODES = {"include", "exclude"}


class TravelError(Exception):
    """Invalid travel-group input. Routers translate this into a 422."""


def _parse_date(value, field: str) -> Date:
    if isinstance(value, Date):
        return value
    try:
        return Date.fromisoformat(str(value))
    except (TypeError, ValueError) as exc:
        raise TravelError(f"{field} must be a valid date (YYYY-MM-DD).") from exc


def validate_group(payload: dict) -> dict:
    """Return a clean, insertable group dict, or raise TravelError."""
    name = str(payload.get("name") or "").strip()
    if not name:
        raise TravelError("Give this trip a name.")
    if len(name) > MAX_NAME_LEN:
        raise TravelError(f"Trip name is too long (max {MAX_NAME_LEN} characters).")

    destination = str(payload.get("destination") or "").strip()
    if len(destination) > MAX_DESTINATION_LEN:
        raise TravelError(f"Destination is too long (max {MAX_DESTINATION_LEN} characters).")

    start = _parse_date(payload.get("start_date"), "Start date")
    end = _parse_date(payload.get("end_date"), "End date")
    if end < start:
        raise TravelError("The end date cannot be before the start date.")

    return {
        "name": name,
        "destination": destination or None,
        "start_date": start.isoformat(),
        "end_date": end.isoformat(),
    }


def overlaps(candidate: dict, existing: dict) -> bool:
    """True when two trips share at least one day.

    Both ends are inclusive, so a trip ending 26 Aug and one starting 26 Aug
    *do* overlap — one day belongs to one trip. This mirrors the database's
    `daterange(start_date, end_date, '[]')` exclusion constraint exactly; it
    exists so the API can return a readable message naming the clashing trip
    instead of surfacing a raw constraint violation.
    """
    a_start = _parse_date(candidate["start_date"], "Start date")
    a_end = _parse_date(candidate["end_date"], "End date")
    b_start = _parse_date(existing["start_date"], "Start date")
    b_end = _parse_date(existing["end_date"], "End date")
    return a_start <= b_end and b_start <= a_end


def find_overlap(
    candidate: dict, existing_groups: list[dict], ignore_id: str | None = None
) -> dict | None:
    """The first already-saved trip clashing with `candidate`, if any."""
    for group in existing_groups:
        if ignore_id is not None and group.get("id") == ignore_id:
            continue
        if overlaps(candidate, group):
            return group
    return None


def validate_mode(mode) -> str:
    """Validate an override mode ('include' pulls a pre-trip booking in,
    'exclude' pushes a mid-trip GIRO debit out)."""
    cleaned = str(mode or "").strip().lower()
    if cleaned not in VALID_MODES:
        raise TravelError("Override mode must be 'include' or 'exclude'.")
    return cleaned


def override_map(overrides: list[dict] | None) -> dict[str, str]:
    """Map transaction_id -> 'include' | 'exclude' for a travel group."""
    result: dict[str, str] = {}
    for row in overrides or []:
        tx_id = row.get("transaction_id")
        mode = row.get("mode")
        if tx_id and mode in VALID_MODES:
            result[tx_id] = mode
    return result


def belongs_to_group(tx: dict, group: dict, modes: dict[str, str]) -> bool:
    """Mirror frontend/src/lib/travel.js:belongsToGroup."""
    tx_id = tx.get("id")
    mode = modes.get(tx_id) if tx_id else None
    if mode == "exclude":
        return False
    if mode == "include":
        return True
    iso_date = str(tx.get("date") or "")[:10]
    return bool(iso_date) and group["start_date"] <= iso_date <= group["end_date"]


def transactions_for_group(
    transactions: list[dict],
    group: dict,
    overrides: list[dict] | None = None,
    *,
    exclude_transfers: bool = True,
) -> list[dict]:
    """Return all transactions belonging to `group`, honoring include/exclude overrides."""
    from core.accounts import is_transfer_tx

    modes = override_map(overrides)
    result = []
    for tx in transactions:
        if exclude_transfers and is_transfer_tx(tx):
            continue
        if belongs_to_group(tx, group, modes):
            result.append(tx)
    return result


def trip_summary(
    transactions: list[dict],
    group: dict,
    overrides: list[dict] | None = None,
) -> dict:
    """Compute canonical SGD trip totals, category breakdown, and daily spend for `group`."""
    from datetime import timedelta
    from decimal import Decimal

    from core.money import round_money, to_decimal

    modes = override_map(overrides)
    txs = transactions_for_group(transactions, group, overrides, exclude_transfers=True)

    start = _parse_date(group["start_date"], "Start date")
    end = _parse_date(group["end_date"], "End date")
    days: list[str] = []
    cursor = start
    while cursor <= end:
        days.append(cursor.isoformat())
        cursor += timedelta(days=1)
    day_set = set(days)

    spend = Decimal("0")
    income = Decimal("0")
    out_of_range_spend = Decimal("0")
    by_category: dict[str, Decimal] = {}
    daily: dict[str, Decimal] = {d: Decimal("0") for d in days}

    for tx in txs:
        amt = to_decimal(tx.get("amount", 0))
        iso_date = str(tx.get("date") or "")[:10]
        if amt < 0:
            mag = -amt
            spend += mag
            cat = tx.get("category") or "Uncategorized"
            by_category[cat] = by_category.get(cat, Decimal("0")) + mag
            if iso_date in day_set:
                daily[iso_date] += mag
            elif modes.get(tx.get("id")) == "include":
                out_of_range_spend += mag
        elif amt > 0:
            income += amt

    active_days = [v for v in daily.values() if v > 0]
    num_days = len(days)
    avg_daily = round_money(spend / num_days) if num_days else 0.0
    active_avg = (
        round_money(sum(active_days, Decimal("0")) / len(active_days)) if active_days else 0.0
    )

    sorted_cats = {
        cat: round_money(val)
        for cat, val in sorted(by_category.items(), key=lambda kv: kv[1], reverse=True)
    }

    return {
        "id": group.get("id"),
        "name": group.get("name"),
        "destination": group.get("destination"),
        "start_date": group["start_date"],
        "end_date": group["end_date"],
        "days": num_days,
        "currency": "SGD",
        "spend_sgd": round_money(spend),
        "income_sgd": round_money(income),
        "net_sgd": round_money(income - spend),
        "avg_daily_spend_sgd": avg_daily,
        "active_day_avg_sgd": active_avg,
        "included_out_of_range_spend_sgd": round_money(out_of_range_spend),
        "transaction_count": len(txs),
        "category_breakdown": sorted_cats,
        "daily_spend": {d: round_money(v) for d, v in daily.items()},
    }
