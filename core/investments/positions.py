"""Portfolio math over invest_transactions rows + live quotes.

Average-cost method: a SELL removes shares at the running average cost.
Uses Decimal arithmetic internally so fractional share counts and cost basis
never accumulate IEEE-754 float noise.
Mirrors frontend/src/pages/Investments/lib/portfolio.js.
"""

from decimal import Decimal

from core.money import round_money, round_qty, to_decimal

_DUST_SHARES = Decimal("1e-9")


def build_positions(transactions: list[dict]) -> list[dict]:
    sorted_tx = sorted(transactions, key=lambda t: t["purchase_date"])
    positions: dict[str, dict[str, Decimal | str]] = {}
    for t in sorted_tx:
        p = positions.setdefault(
            t["ticker"],
            {"ticker": t["ticker"], "shares": Decimal("0"), "costBasis": Decimal("0")},
        )
        qty = to_decimal(t["quantity"])
        if t["type"] == "BUY":
            p["shares"] = p["shares"] + qty
            p["costBasis"] = p["costBasis"] + qty * to_decimal(t["price_per_share"])
        else:
            avg = p["costBasis"] / p["shares"] if p["shares"] > 0 else Decimal("0")
            p["shares"] = p["shares"] - qty
            p["costBasis"] = p["costBasis"] - qty * avg
            if p["shares"] <= _DUST_SHARES:
                p["shares"] = Decimal("0")
                p["costBasis"] = Decimal("0")

    result = []
    for p in positions.values():
        shares = p["shares"]
        if shares <= 0:
            continue
        cost_basis = p["costBasis"]
        avg_cost = cost_basis / shares
        result.append(
            {
                "ticker": p["ticker"],
                "shares": round_qty(shares),
                "costBasis": round_money(cost_basis),
                "avgCost": float(avg_cost),
            }
        )
    return result


def enrich_positions(positions: list[dict], quotes: dict) -> list[dict]:
    enriched = []
    for p in positions:
        q = quotes.get(p["ticker"])
        price = q["c"] if q else None
        prev_close = q["pc"] if q else None
        shares = to_decimal(p["shares"])
        cost_basis = to_decimal(p["costBasis"])
        value_dec = shares * to_decimal(price) if price is not None else None
        day_change_dec = (
            (to_decimal(price) - to_decimal(prev_close)) * shares
            if price is not None and prev_close is not None
            else None
        )
        total_return_dec = value_dec - cost_basis if value_dec is not None else None
        enriched.append(
            {
                **p,
                "price": price,
                "value": round_money(value_dec) if value_dec is not None else None,
                "dayChange": round_money(day_change_dec) if day_change_dec is not None else None,
                "totalReturn": (
                    round_money(total_return_dec) if total_return_dec is not None else None
                ),
            }
        )
    return enriched


def portfolio_totals(enriched: list[dict]) -> dict:
    priced = [p for p in enriched if p["value"] is not None]
    value = sum((to_decimal(p["value"]) for p in priced), Decimal("0"))
    cost_basis = sum((to_decimal(p["costBasis"]) for p in priced), Decimal("0"))
    day_change = sum((to_decimal(p["dayChange"] or 0) for p in priced), Decimal("0"))
    prev_value = value - day_change
    total_return = value - cost_basis
    return {
        "value": round_money(value),
        "costBasis": round_money(cost_basis),
        "dayChange": round_money(day_change),
        "dayChangePct": float(day_change / prev_value * Decimal("100")) if prev_value else 0,
        "totalReturn": round_money(total_return),
        "totalReturnPct": float(total_return / cost_basis * Decimal("100")) if cost_basis else 0,
        "complete": len(priced) == len(enriched),
    }
