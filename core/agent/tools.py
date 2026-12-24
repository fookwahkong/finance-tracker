"""Read-only, transport-agnostic tool registry for the finance AI agent.

Each tool's `run(db, **input)` executes against a user-scoped database client —
either an RLS `user_client(jwt)` (web) or a `ScopedDB(service_client, user_id)`
(Telegram / future MCP) — so every query is strictly tenant-isolated.

All monetary outputs use canonical SGD (matching the live web app), with
claim-adjusted spending by default and graceful fallback if external quote/FX
providers fail.
"""

from datetime import date, datetime, timedelta
from decimal import Decimal
from zoneinfo import ZoneInfo

from core.accounts import (
    cash_for_month,
    compute_account_balances,
    compute_net_worth_summary,
    is_transfer_tx,
    net_flow_map,
    reconcile_subscriptions,
)
from core.calc import budget_status, month_range, monthly_summary
from core.claims import apply_claim_adjustments, enrich_claim
from core.fx import FxClient
from core.investments.positions import build_positions, enrich_positions, portfolio_totals
from core.investments.providers.finnhub import FinnhubClient
from core.investments.providers.fmp import FMPClient
from core.money import round_money, sub_money, to_decimal
from core.savings import goal_progress
from core.travel import trip_summary

SGT = ZoneInfo("Asia/Singapore")

finnhub = FinnhubClient()
fmp = FMPClient()
fx = FxClient()


def _today_sgt() -> date:
    return datetime.now(SGT).date()


def _is_missing_table_error(exc: Exception) -> bool:
    msg = str(exc).lower()
    return any(
        code in msg for code in ("42p01", "pgrst205", "does not exist", "could not find the table")
    )


def _fetch_claims_and_links(db) -> tuple[list[dict], list[dict]]:
    claims = db.table("claims").select("*").execute().data or []
    if not claims:
        return [], []
    links = db.table("claim_credits").select("*").execute().data or []
    return claims, links


def _usd_to_sgd_rate() -> dict | None:
    try:
        data = fx.rate("USD", "SGD")
        if isinstance(data, dict) and data.get("rate"):
            return {"rate": float(data["rate"]), "date": data.get("date")}
    except Exception:
        return None
    return None


def _price_portfolio(db) -> dict:
    """Build and price live portfolio holdings in USD + SGD with graceful degradation."""
    transactions = (
        db.table("invest_transactions").select("*").order("purchase_date").execute().data or []
    )
    positions = build_positions(transactions)
    quotes: dict[str, dict | None] = {}
    quote_warnings: list[str] = []
    for pos in positions:
        ticker = pos["ticker"]
        try:
            quotes[ticker] = finnhub.quote(ticker)
        except Exception:
            quotes[ticker] = None
            quote_warnings.append(f"Live quote unavailable for {ticker}")

    enriched = enrich_positions(positions, quotes)
    totals = portfolio_totals(enriched)
    fx_info = _usd_to_sgd_rate()
    fx_rate = to_decimal(fx_info["rate"]) if fx_info else None

    holdings_out = []
    for h in enriched:
        item = dict(h)
        if fx_rate is not None:
            item["cost_basis_sgd"] = round_money(to_decimal(h["costBasis"]) * fx_rate)
            item["value_sgd"] = (
                round_money(to_decimal(h["value"]) * fx_rate)
                if h.get("value") is not None
                else None
            )
            item["total_return_sgd"] = (
                round_money(to_decimal(h["totalReturn"]) * fx_rate)
                if h.get("totalReturn") is not None
                else None
            )
        holdings_out.append(item)

    totals_sgd = None
    if fx_rate is not None:
        totals_sgd = {
            "value_sgd": round_money(to_decimal(totals["value"]) * fx_rate),
            "cost_basis_sgd": round_money(to_decimal(totals["costBasis"]) * fx_rate),
            "day_change_sgd": round_money(to_decimal(totals["dayChange"]) * fx_rate),
            "total_return_sgd": round_money(to_decimal(totals["totalReturn"]) * fx_rate),
        }

    result: dict = {
        "currency": "USD",
        "fx_usd_to_sgd": fx_info,
        "holdings": holdings_out,
        "totals": totals,
        "totals_sgd": totals_sgd,
    }
    if quote_warnings:
        result["warnings"] = quote_warnings
    if fx_info is None and positions:
        result.setdefault("warnings", []).append("USD to SGD exchange rate temporarily unavailable")
    return result


def _get_spending_summary(db, month: str) -> dict:
    start, end = month_range(month)
    raw_rows = (
        db.table("transactions").select("*").gte("date", start).lt("date", end).execute().data or []
    )
    claims, links = _fetch_claims_and_links(db)
    adjusted_rows = apply_claim_adjustments(raw_rows, claims, links)

    adj_summary = monthly_summary(adjusted_rows)
    raw_summary = monthly_summary(raw_rows)
    # Claim adjustment reduces spend magnitude (raw_expenses is negative, adj is less negative).
    spend_adj = sub_money(abs(raw_summary["total_expenses"]), abs(adj_summary["total_expenses"]))
    income_adj = sub_money(raw_summary["total_income"], adj_summary["total_income"])

    return {
        "month": month,
        "currency": "SGD",
        "claim_adjusted": True,
        **adj_summary,
        "raw_total_income": raw_summary["total_income"],
        "raw_total_expenses": raw_summary["total_expenses"],
        "raw_net": raw_summary["net"],
        "claim_adjustment_spend_sgd": spend_adj,
        "claim_adjustment_income_sgd": income_adj,
    }


def _get_budget_status(db, month: str | None = None) -> list[dict]:
    month = month or _today_sgt().strftime("%Y-%m")
    budgets = db.table("budgets").select("*").order("category").execute().data or []
    start, end = month_range(month)
    raw_rows = (
        db.table("transactions").select("*").gte("date", start).lt("date", end).execute().data or []
    )
    claims, links = _fetch_claims_and_links(db)
    adjusted_rows = apply_claim_adjustments(raw_rows, claims, links)

    adj_breakdown = monthly_summary(adjusted_rows)["breakdown"]
    raw_breakdown = monthly_summary(raw_rows)["breakdown"]
    result = []
    for b in budgets:
        cat = b["category"]
        spend = round_money(max(Decimal("0"), -to_decimal(adj_breakdown.get(cat, 0))))
        raw_spend = round_money(max(Decimal("0"), -to_decimal(raw_breakdown.get(cat, 0))))
        entry = {
            "category": cat,
            "spend": spend,
            "budget": b["amount"],
            "status": budget_status(spend, b["amount"]),
        }
        if abs(raw_spend - spend) >= 0.01:
            entry["raw_spend"] = raw_spend
            entry["claim_adjustment_sgd"] = sub_money(raw_spend, spend)
        result.append(entry)
    return result


def _get_savings_goal_progress(db) -> list[dict]:
    goals = db.table("saving_goals").select("*").order("created_at").execute().data or []
    contributions = (
        db.table("saving_contributions").select("*").order("created_at").execute().data or []
    )
    return goal_progress(goals, contributions)


def _analyze_stock(db, symbol: str) -> dict:
    symbol = symbol.upper().strip()
    today = _today_sgt()
    to = today.isoformat()
    from_ = (today - timedelta(days=7)).isoformat()
    warnings: list[str] = []

    try:
        profile = finnhub.company_profile(symbol)
    except Exception:
        profile = None
        warnings.append("Company profile unavailable")

    try:
        ratios = (fmp.ratios(symbol) or [])[:5]
    except Exception:
        ratios = []
        warnings.append("Financial ratios unavailable")

    try:
        raw_news = finnhub.company_news(symbol, from_, to) or []
        news = [n.get("headline", "") for n in raw_news[:10] if n.get("headline")]
    except Exception:
        news = []
        warnings.append("Recent news unavailable")

    result = {
        "symbol": symbol,
        "profile": profile,
        "ratios": ratios,
        "news": news,
    }
    if warnings:
        result["warnings"] = warnings
    return result


def _get_portfolio_holdings(db) -> dict:
    return _price_portfolio(db)


def _get_accounts(db) -> dict:
    try:
        accounts = db.table("accounts").select("*").order("type").order("name").execute().data or []
        migrated = True
    except Exception as exc:
        if _is_missing_table_error(exc):
            return {
                "currency": "SGD",
                "migrated": False,
                "accounts": [],
                "total_assets_sgd": 0.0,
                "total_liabilities_sgd": 0.0,
                "net_accounts_sgd": 0.0,
            }
        raise

    transactions = (
        db.table("transactions")
        .select("id,date,amount,account_id,transfer_account_id,tx_type")
        .execute()
        .data
        or []
    )
    enriched = compute_account_balances(accounts, transactions)
    summary = compute_net_worth_summary(enriched, live_investment_sgd=0.0)
    return {
        "currency": "SGD",
        "migrated": migrated,
        "accounts": [
            {
                "id": a["id"],
                "name": a["name"],
                "type": a["type"],
                "currency": a.get("currency", "SGD"),
                "current_balance": a["current_balance"],
                "reconciled_balance": a.get("reconciled_balance"),
                "reconciled_date": a.get("reconciled_date"),
                "is_liability": a["is_liability"],
            }
            for a in enriched
        ],
        "total_assets_sgd": summary["total_assets"],
        "total_liabilities_sgd": summary["total_liabilities"],
        "net_accounts_sgd": summary["net_worth"],
        "by_type": summary["by_type"],
    }


def _get_net_worth(db, month: str | None = None) -> dict:
    current_month = _today_sgt().strftime("%Y-%m")
    target_month = month or current_month
    is_current = target_month == current_month

    try:
        accounts = db.table("accounts").select("*").order("type").order("name").execute().data or []
    except Exception as exc:
        if _is_missing_table_error(exc):
            accounts = []
        else:
            raise

    try:
        snapshots = db.table("net_worth_snapshots").select("*").order("month").execute().data or []
    except Exception as exc:
        if _is_missing_table_error(exc):
            snapshots = []
        else:
            raise

    anchors = db.table("net_worth").select("*").order("month").execute().data or []
    transactions = (
        db.table("transactions")
        .select("id,date,amount,account_id,transfer_account_id,tx_type")
        .execute()
        .data
        or []
    )

    # For past months, prefer stored point-in-time snapshot so past values aren't
    # distorted by today's live stock prices (matches NetWorthCard.jsx).
    if not is_current:
        snap = next((s for s in snapshots if s.get("month") == target_month), None)
        if snap is not None:
            return {
                "currency": "SGD",
                "month": target_month,
                "mode": "snapshot",
                "net_worth_sgd": round_money(snap.get("net_worth_sgd", 0)),
                "total_assets_sgd": round_money(snap.get("assets_sgd", 0)),
                "total_liabilities_sgd": round_money(snap.get("liabilities_sgd", 0)),
                "investments_sgd": round_money(snap.get("investment_sgd", 0)),
                "recent_snapshots": snapshots[-6:],
            }
        flow_map = net_flow_map(transactions)
        cash_val = cash_for_month(anchors, flow_map, target_month)
        return {
            "currency": "SGD",
            "month": target_month,
            "mode": "legacy_cash_trace",
            "net_worth_sgd": cash_val,
            "cash_sgd": cash_val,
            "note": "No monthly snapshot saved for this past month; showing traced cash anchor.",
            "recent_snapshots": snapshots[-6:],
        }

    # Live current-month calculation (matches NetWorthCard.jsx).
    portfolio = _price_portfolio(db)
    investments_usd = portfolio["totals"]["value"] if portfolio["holdings"] else 0.0
    investments_sgd = (
        portfolio["totals_sgd"]["value_sgd"] if portfolio["totals_sgd"] is not None else None
    )
    warnings = list(portfolio.get("warnings", []))

    if accounts:
        enriched_accounts = compute_account_balances(accounts, transactions)
        nw = compute_net_worth_summary(
            enriched_accounts,
            live_investment_sgd=investments_sgd or 0.0,
        )
        assets_ex_invest = sub_money(nw["total_assets"], investments_sgd or 0.0)
        result: dict = {
            "currency": "SGD",
            "month": target_month,
            "mode": "accounts",
            "net_worth_sgd": nw["net_worth"],
            "total_assets_sgd": nw["total_assets"],
            "cash_and_assets_sgd": assets_ex_invest,
            "total_liabilities_sgd": nw["total_liabilities"],
            "investments_sgd": investments_sgd,
            "investments_usd": investments_usd,
            "fx_usd_to_sgd": portfolio["fx_usd_to_sgd"],
            "by_type": nw["by_type"],
            "recent_snapshots": snapshots[-6:],
        }
        if warnings:
            result["warnings"] = warnings
        return result

    flow_map = net_flow_map(transactions)
    cash_val = cash_for_month(anchors, flow_map, target_month)
    total_nw = round_money(to_decimal(cash_val or 0) + to_decimal(investments_sgd or 0))
    result = {
        "currency": "SGD",
        "month": target_month,
        "mode": "legacy_cash_anchor",
        "net_worth_sgd": total_nw,
        "cash_sgd": cash_val,
        "investments_sgd": investments_sgd,
        "investments_usd": investments_usd,
        "fx_usd_to_sgd": portfolio["fx_usd_to_sgd"],
        "recent_snapshots": snapshots[-6:],
    }
    if warnings:
        result["warnings"] = warnings
    return result


def _get_claims(db, status: str | None = None) -> dict:
    query = db.table("claims").select("*")
    if status in {"open", "settled"}:
        claims = query.eq("status", status).execute().data or []
    else:
        claims = query.execute().data or []

    if not claims:
        return {
            "currency": "SGD",
            "count": 0,
            "open_count": 0,
            "total_remaining_sgd": 0.0,
            "claims": [],
        }

    links = db.table("claim_credits").select("*").execute().data or []
    participants = db.table("claim_participants").select("*").execute().data or []
    txs = db.table("transactions").select("id,item,date,category,amount").execute().data or []
    tx_by_id = {t["id"]: t for t in txs if t.get("id")}

    links_by_claim: dict[str, list[dict]] = {}
    for link in links:
        links_by_claim.setdefault(link["claim_id"], []).append(link)
    parts_by_claim: dict[str, list[dict]] = {}
    for p in participants:
        parts_by_claim.setdefault(p["claim_id"], []).append(p)

    enriched_claims = []
    open_count = 0
    total_remaining = Decimal("0")
    for claim in claims:
        item = enrich_claim(
            claim,
            links_by_claim.get(claim["id"], []),
            parts_by_claim.get(claim["id"], []),
        )
        debit_tx = tx_by_id.get(claim.get("debit_tx_id"))
        if claim.get("status") == "open":
            open_count += 1
            rem = to_decimal(item.get("remaining", 0))
            if rem > 0:
                total_remaining += rem

        summary_entry = {
            "id": item["id"],
            "status": item.get("status"),
            "item": debit_tx.get("item") if debit_tx else None,
            "date": debit_tx.get("date") if debit_tx else None,
            "category": item.get("category"),
            "counterparty": item.get("counterparty"),
            "total_sgd": item.get("total"),
            "my_share_sgd": item.get("my_share"),
            "expected_sgd": item.get("expected"),
            "received_sgd": item.get("received"),
            "remaining_sgd": item.get("remaining"),
        }
        if item.get("participants"):
            summary_entry["participants"] = [
                {
                    "name": p["name"],
                    "is_owner": bool(p.get("is_owner")),
                    "owed_sgd": p.get("share_amount"),
                    "received_sgd": p.get("received"),
                    "remaining_sgd": p.get("remaining"),
                    "overpaid_sgd": p.get("overpaid"),
                }
                for p in item["participants"]
            ]
        enriched_claims.append(summary_entry)

    return {
        "currency": "SGD",
        "count": len(enriched_claims),
        "open_count": open_count,
        "total_remaining_sgd": round_money(total_remaining),
        "claims": enriched_claims,
    }


def _search_transactions(
    db,
    query: str | None = None,
    category: str | None = None,
    start_date: str | None = None,
    end_date: str | None = None,
    min_amount: float | None = None,
    max_amount: float | None = None,
    currency: str | None = None,
    account_name: str | None = None,
    include_transfers: bool = False,
    limit: int = 25,
) -> dict:
    q = db.table("transactions").select("*").order("date", desc=True)
    if start_date:
        q = q.gte("date", start_date)
    if end_date:
        q = q.lte("date", end_date)
    rows = q.execute().data or []

    matched_account_ids: set[str] | None = None
    if account_name:
        needle = account_name.strip().lower()
        try:
            accts = db.table("accounts").select("id,name").execute().data or []
            matched_account_ids = {
                str(a["id"]) for a in accts if needle in str(a.get("name") or "").lower()
            }
        except Exception as exc:
            if _is_missing_table_error(exc):
                matched_account_ids = set()
            else:
                raise

    query_lc = query.strip().lower() if query else None
    cat_lc = category.strip().lower() if category else None
    cur_uc = currency.strip().upper() if currency else None

    matched: list[dict] = []
    total_spend = Decimal("0")
    total_income = Decimal("0")

    for tx in rows:
        if not include_transfers and is_transfer_tx(tx):
            continue
        if query_lc:
            haystack = " ".join(
                str(tx.get(k) or "") for k in ("item", "category", "source")
            ).lower()
            if query_lc not in haystack:
                continue
        if cat_lc:
            tx_cat = str(tx.get("category") or "Uncategorized").lower()
            if cat_lc not in tx_cat:
                continue
        if cur_uc:
            tx_cur = str(tx.get("currency") or "SGD").upper()
            if tx_cur != cur_uc:
                continue
        if matched_account_ids is not None:
            src = str(tx.get("account_id") or "")
            dst = str(tx.get("transfer_account_id") or "")
            if src not in matched_account_ids and dst not in matched_account_ids:
                continue

        amt = to_decimal(tx.get("amount", 0))
        mag = abs(amt)
        if min_amount is not None and mag < to_decimal(abs(min_amount)):
            continue
        if max_amount is not None and mag > to_decimal(abs(max_amount)):
            continue

        if amt < 0:
            total_spend += -amt
        elif amt > 0:
            total_income += amt
        matched.append(tx)

    capped_limit = max(1, min(int(limit or 25), 50))
    return {
        "currency": "SGD",
        "total_matches": len(matched),
        "shown": min(len(matched), capped_limit),
        "total_spend_sgd": round_money(total_spend),
        "total_income_sgd": round_money(total_income),
        "net_sgd": round_money(total_income - total_spend),
        "transactions": [
            {
                "id": t.get("id"),
                "date": str(t.get("date") or "")[:10],
                "item": t.get("item"),
                "category": t.get("category") or "Uncategorized",
                "amount_sgd": round_money(t.get("amount", 0)),
                "currency": t.get("currency") or "SGD",
                "foreign_amount": t.get("foreign_amount"),
                "source": t.get("source"),
                "tx_type": t.get("tx_type") or "standard",
            }
            for t in matched[:capped_limit]
        ],
    }


def _get_upcoming_bills(db, month: str | None = None) -> dict:
    today = _today_sgt()
    target_month = month or today.strftime("%Y-%m")
    subs = db.table("subscriptions").select("*").order("day_of_month").execute().data or []
    start, end = month_range(target_month)
    txs = (
        db.table("transactions").select("*").gte("date", start).lt("date", end).execute().data or []
    )

    reconciled = reconcile_subscriptions(subs, txs, target_month, today=today)
    rec_by_id = {r["subscription_id"]: r for r in reconciled}

    items = []
    monthly_bills = Decimal("0")
    monthly_income = Decimal("0")
    counts: dict[str, int] = {
        "paid": 0,
        "received": 0,
        "price_changed": 0,
        "overdue": 0,
        "upcoming": 0,
    }

    for sub in subs:
        rec = rec_by_id.get(sub.get("id"), {})
        status = rec.get("status", "upcoming")
        counts[status] = counts.get(status, 0) + 1
        amt = abs(to_decimal(sub.get("amount", 0)))
        if sub.get("type") == "income":
            monthly_income += amt
        else:
            monthly_bills += amt
        items.append(
            {
                "item": sub.get("item"),
                "type": sub.get("type"),
                "amount_sgd": round_money(amt),
                "day_of_month": sub.get("day_of_month"),
                "category": sub.get("category"),
                "source": sub.get("source"),
                "status": status,
                "matched_date": rec.get("matched_date"),
                "matched_amount_sgd": rec.get("matched_amount"),
                "amount_delta_sgd": rec.get("amount_delta", 0.0),
            }
        )

    return {
        "month": target_month,
        "currency": "SGD",
        "total_bills_sgd": round_money(monthly_bills),
        "total_recurring_income_sgd": round_money(monthly_income),
        "net_monthly_sgd": round_money(monthly_income - monthly_bills),
        "status_counts": counts,
        "items": items,
    }


def _get_travel_summary(db, trip_name: str | None = None) -> dict:
    groups = (
        db.table("travel_groups").select("*").order("start_date", desc=True).execute().data or []
    )
    if trip_name:
        needle = trip_name.strip().lower()
        groups = [
            g
            for g in groups
            if needle in str(g.get("name") or "").lower()
            or needle in str(g.get("destination") or "").lower()
        ]

    if not groups:
        return {"currency": "SGD", "claim_adjusted": True, "count": 0, "trips": []}

    overrides = db.table("travel_group_transactions").select("*").execute().data or []
    overrides_by_group: dict[str, list[dict]] = {}
    for ov in overrides:
        overrides_by_group.setdefault(ov["group_id"], []).append(ov)

    raw_txs = db.table("transactions").select("*").execute().data or []
    claims, links = _fetch_claims_and_links(db)
    adjusted_txs = apply_claim_adjustments(raw_txs, claims, links)

    trips = [trip_summary(adjusted_txs, g, overrides_by_group.get(g["id"], [])) for g in groups]
    return {
        "currency": "SGD",
        "claim_adjusted": True,
        "count": len(trips),
        "trips": trips,
    }


TOOLS = {
    "get_spending_summary": {
        "description": (
            "Get claim-adjusted total income, total expenses, net, and per-category breakdown "
            "in SGD for a given month (plus raw totals and claim adjustment deltas)."
        ),
        "input_schema": {
            "type": "object",
            "properties": {"month": {"type": "string", "description": "YYYY-MM"}},
            "required": ["month"],
        },
        "run": _get_spending_summary,
    },
    "get_budget_status": {
        "description": (
            "Get each category's claim-adjusted SGD spend vs its monthly budget, with on/watch/over "
            "status, for a given month (defaults to the current Singapore month)."
        ),
        "input_schema": {
            "type": "object",
            "properties": {
                "month": {"type": "string", "description": "YYYY-MM, defaults to current SGT month"}
            },
            "required": [],
        },
        "run": _get_budget_status,
    },
    "get_savings_goal_progress": {
        "description": "Get each savings goal's target, amount contributed so far (SGD), and progress percentage.",
        "input_schema": {"type": "object", "properties": {}, "required": []},
        "run": _get_savings_goal_progress,
    },
    "get_accounts": {
        "description": (
            "Get all user accounts (cash/bank, CPF/assets, brokerage, credit cards, loans) with "
            "live rolled-forward SGD balances, reconciled dates, and total assets/liabilities."
        ),
        "input_schema": {"type": "object", "properties": {}, "required": []},
        "run": _get_accounts,
    },
    "get_net_worth": {
        "description": (
            "Get canonical SGD net worth (assets + live USD-to-SGD investments minus liabilities) "
            "for the current month or a historical month (using saved snapshots or cash trace)."
        ),
        "input_schema": {
            "type": "object",
            "properties": {
                "month": {
                    "type": "string",
                    "description": "Optional YYYY-MM; omit for live current-month net worth",
                }
            },
            "required": [],
        },
        "run": _get_net_worth,
    },
    "get_claims": {
        "description": (
            "Get shared-expense claims (who owes you money, per-participant shares, repayments received, "
            "and remaining SGD owed). Filter optionally by status ('open' or 'settled')."
        ),
        "input_schema": {
            "type": "object",
            "properties": {
                "status": {
                    "type": "string",
                    "enum": ["open", "settled"],
                    "description": "Optional filter: 'open' or 'settled'",
                }
            },
            "required": [],
        },
        "run": _get_claims,
    },
    "search_transactions": {
        "description": (
            "Search and filter individual transactions by keyword/merchant, category, date range, "
            "amount range, currency, or account name. Returns SGD totals across all matches plus "
            "up to 50 newest matching transactions."
        ),
        "input_schema": {
            "type": "object",
            "properties": {
                "query": {
                    "type": "string",
                    "description": "Keyword matching item, category, or source",
                },
                "category": {"type": "string", "description": "Category filter (case-insensitive)"},
                "start_date": {"type": "string", "description": "Inclusive start date YYYY-MM-DD"},
                "end_date": {"type": "string", "description": "Inclusive end date YYYY-MM-DD"},
                "min_amount": {
                    "type": "number",
                    "description": "Minimum SGD magnitude (positive number)",
                },
                "max_amount": {
                    "type": "number",
                    "description": "Maximum SGD magnitude (positive number)",
                },
                "currency": {
                    "type": "string",
                    "description": "Original transaction currency, e.g. SGD, CNY",
                },
                "account_name": {
                    "type": "string",
                    "description": "Account name filter (case-insensitive)",
                },
                "include_transfers": {
                    "type": "boolean",
                    "description": "Include internal account transfers (default false)",
                },
                "limit": {
                    "type": "integer",
                    "description": "Max transactions to return (1-50, default 25)",
                },
            },
            "required": [],
        },
        "run": _search_transactions,
    },
    "get_upcoming_bills": {
        "description": (
            "Get recurring bills and income subscriptions reconciled against actual transactions "
            "for a month (defaults to current SGT month), showing paid, received, price_changed, "
            "overdue, and upcoming statuses in SGD."
        ),
        "input_schema": {
            "type": "object",
            "properties": {
                "month": {"type": "string", "description": "YYYY-MM, defaults to current SGT month"}
            },
            "required": [],
        },
        "run": _get_upcoming_bills,
    },
    "get_travel_summary": {
        "description": (
            "Get travel trips with claim-adjusted SGD spending, daily totals, average daily spend, "
            "and category breakdown (honoring pre-trip include and mid-trip exclude overrides). "
            "Optionally filter by trip name or destination."
        ),
        "input_schema": {
            "type": "object",
            "properties": {
                "trip_name": {
                    "type": "string",
                    "description": "Optional substring matching trip name or destination",
                }
            },
            "required": [],
        },
        "run": _get_travel_summary,
    },
    "analyze_stock": {
        "description": (
            "Get a stock's company profile, financial ratios, and recent headlines for analysis. "
            "Does not generate an opinion itself — reason over the returned data to answer the user."
        ),
        "input_schema": {
            "type": "object",
            "properties": {"symbol": {"type": "string", "description": "Stock ticker, e.g. AAPL"}},
            "required": ["symbol"],
        },
        "run": _analyze_stock,
    },
    "get_portfolio_holdings": {
        "description": (
            "Get current investment portfolio holdings (shares, cost basis, live value, return) "
            "and totals in both USD and live-converted SGD."
        ),
        "input_schema": {"type": "object", "properties": {}, "required": []},
        "run": _get_portfolio_holdings,
    },
}
