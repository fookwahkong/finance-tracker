from datetime import date
from unittest.mock import MagicMock

from core.agent.tools import TOOLS


def make_db(tables: dict, missing_tables: set[str] | None = None):
    db = MagicMock()
    missing = missing_tables or set()

    def table(name):
        if name in missing:
            m = MagicMock()
            m.select.return_value = m
            m.order.return_value = m
            m.execute.side_effect = RuntimeError(f'relation "{name}" does not exist (42P01)')
            return m

        rows = list(tables.get(name, []))
        filters: list = []

        class Query:
            def select(self, *_a, **_kw):
                return self

            def order(self, col, desc=False):
                filters.append(("order", col, desc))
                return self

            def eq(self, col, val):
                filters.append(("eq", col, val))
                return self

            def gte(self, col, val):
                filters.append(("gte", col, val))
                return self

            def lte(self, col, val):
                filters.append(("lte", col, val))
                return self

            def lt(self, col, val):
                filters.append(("lt", col, val))
                return self

            def limit(self, n):
                filters.append(("limit", n))
                return self

            def execute(self):
                data = list(rows)
                for f in filters:
                    kind = f[0]
                    if kind == "eq":
                        data = [r for r in data if r.get(f[1]) == f[2]]
                    elif kind == "gte":
                        data = [r for r in data if str(r.get(f[1]) or "") >= str(f[2])]
                    elif kind == "lte":
                        data = [r for r in data if str(r.get(f[1]) or "") <= str(f[2])]
                    elif kind == "lt":
                        data = [r for r in data if str(r.get(f[1]) or "") < str(f[2])]
                    elif kind == "order":
                        data = sorted(data, key=lambda r: str(r.get(f[1]) or ""), reverse=f[2])
                    elif kind == "limit":
                        data = data[: f[1]]
                res = MagicMock()
                res.data = data
                return res

        return Query()

    db.table.side_effect = table
    return db


def test_get_spending_summary_wraps_monthly_summary():
    db = make_db(
        {
            "transactions": [
                {"id": "t1", "date": "2026-08-01", "amount": 3000.0, "category": "Income"},
                {"id": "t2", "date": "2026-08-05", "amount": -20.0, "category": "Food"},
                {
                    "id": "t3",
                    "date": "2026-08-06",
                    "amount": -500.0,
                    "category": "Transfer",
                    "tx_type": "transfer",
                },
            ]
        }
    )
    result = TOOLS["get_spending_summary"]["run"](db, month="2026-08")
    assert result["month"] == "2026-08"
    assert result["currency"] == "SGD"
    assert result["total_income"] == 3000.0
    assert result["total_expenses"] == -20.0
    assert result["breakdown"] == {"Income": 3000.0, "Food": -20.0}


def test_get_spending_summary_applies_claim_adjustments_and_reports_raw():
    db = make_db(
        {
            "transactions": [
                {"id": "d1", "date": "2026-08-10", "amount": -100.0, "category": "Food"},
                {"id": "c1", "date": "2026-08-11", "amount": 50.0, "category": "Income"},
            ],
            "claims": [
                {
                    "id": "cl1",
                    "debit_tx_id": "d1",
                    "total": 100.0,
                    "my_share": 50.0,
                    "expected": 50.0,
                    "category": "Food",
                    "status": "open",
                }
            ],
            "claim_credits": [
                {"id": "lk1", "claim_id": "cl1", "credit_tx_id": "c1", "allocated_amount": 50.0}
            ],
        }
    )
    result = TOOLS["get_spending_summary"]["run"](db, month="2026-08")
    assert result["total_expenses"] == -50.0
    assert result["total_income"] == 0.0
    assert result["raw_total_expenses"] == -100.0
    assert result["raw_total_income"] == 50.0
    assert result["claim_adjustment_spend_sgd"] == 50.0


def test_get_budget_status_classifies_each_category_with_claims():
    db = make_db(
        {
            "budgets": [{"category": "Food", "amount": 100.0}],
            "transactions": [
                {"id": "d1", "date": "2026-08-05", "amount": -120.0, "category": "Food"},
            ],
        }
    )
    result = TOOLS["get_budget_status"]["run"](db, month="2026-08")
    assert result == [{"category": "Food", "spend": 120.0, "budget": 100.0, "status": "over"}]

    # With claim repayment of 40 SGD, net spend drops to 80 ("watch") while raw_spend is preserved.
    db_claimed = make_db(
        {
            "budgets": [{"category": "Food", "amount": 100.0}],
            "transactions": [
                {"id": "d1", "date": "2026-08-05", "amount": -120.0, "category": "Food"},
            ],
            "claims": [{"id": "cl1", "debit_tx_id": "d1", "expected": 60.0, "status": "open"}],
            "claim_credits": [
                {"id": "lk1", "claim_id": "cl1", "credit_tx_id": "c1", "allocated_amount": 40.0}
            ],
        }
    )
    claimed = TOOLS["get_budget_status"]["run"](db_claimed, month="2026-08")
    assert claimed[0]["spend"] == 80.0
    assert claimed[0]["status"] == "watch"
    assert claimed[0]["raw_spend"] == 120.0
    assert claimed[0]["claim_adjustment_sgd"] == 40.0


def test_get_budget_status_defaults_to_current_month_when_omitted():
    db = make_db({"budgets": [], "transactions": []})
    result = TOOLS["get_budget_status"]["run"](db, month=None)
    assert result == []


def test_get_savings_goal_progress_joins_goals_and_contributions():
    db = make_db(
        {
            "saving_goals": [{"id": "g1", "name": "Emergency Fund", "target_amount": 1000}],
            "saving_contributions": [{"goal_id": "g1", "amount": 250}],
        }
    )
    result = TOOLS["get_savings_goal_progress"]["run"](db)
    assert result == [
        {
            "goal_id": "g1",
            "name": "Emergency Fund",
            "target_amount": 1000,
            "contributed": 250,
            "progress_pct": 25.0,
        }
    ]


def test_analyze_stock_returns_raw_data_and_degrades_gracefully(monkeypatch):
    finnhub = MagicMock()
    finnhub.company_profile.return_value = {"name": "Apple"}
    finnhub.company_news.return_value = [{"headline": "h1"}]
    fmp = MagicMock()
    fmp.ratios.return_value = [{"priceToEarningsRatio": 30}]
    monkeypatch.setattr("core.agent.tools.finnhub", finnhub)
    monkeypatch.setattr("core.agent.tools.fmp", fmp)

    result = TOOLS["analyze_stock"]["run"](None, symbol="aapl")
    assert result["symbol"] == "AAPL"
    assert result["profile"] == {"name": "Apple"}
    assert result["ratios"] == [{"priceToEarningsRatio": 30}]
    assert result["news"] == ["h1"]

    fmp.ratios.side_effect = RuntimeError("FMP down")
    partial = TOOLS["analyze_stock"]["run"](None, symbol="aapl")
    assert partial["profile"] == {"name": "Apple"}
    assert partial["ratios"] == []
    assert "Financial ratios unavailable" in partial["warnings"]


def test_get_portfolio_holdings_prices_positions_with_sgd_and_partial_fallback(monkeypatch):
    db = make_db(
        {
            "invest_transactions": [
                {
                    "ticker": "AAPL",
                    "type": "BUY",
                    "quantity": 10,
                    "price_per_share": 100,
                    "purchase_date": "2026-01-01",
                },
            ]
        }
    )
    finnhub = MagicMock()
    finnhub.quote.return_value = {"c": 150, "pc": 140}
    fx_mock = MagicMock()
    fx_mock.rate.return_value = {"rate": 1.35, "date": "2026-08-12"}
    monkeypatch.setattr("core.agent.tools.finnhub", finnhub)
    monkeypatch.setattr("core.agent.tools.fx", fx_mock)

    result = TOOLS["get_portfolio_holdings"]["run"](db)
    assert result["holdings"][0]["ticker"] == "AAPL"
    assert result["holdings"][0]["value"] == 1500
    assert result["holdings"][0]["value_sgd"] == 2025.0
    assert result["totals"]["value"] == 1500
    assert result["totals"]["complete"] is True
    assert result["totals_sgd"]["value_sgd"] == 2025.0

    # FX outage degrades cleanly without failing the tool
    fx_mock.rate.side_effect = RuntimeError("FX down")
    degraded = TOOLS["get_portfolio_holdings"]["run"](db)
    assert degraded["totals"]["value"] == 1500
    assert degraded["totals_sgd"] is None
    assert degraded["warnings"]


def test_get_accounts_and_missing_table_fallback():
    db = make_db(
        {
            "accounts": [
                {
                    "id": "a1",
                    "name": "DBS Multiplier",
                    "type": "cash",
                    "currency": "SGD",
                    "reconciled_balance": 10000.0,
                    "reconciled_date": "2026-08-01",
                },
                {
                    "id": "a2",
                    "name": "UOB Card",
                    "type": "credit_card",
                    "currency": "SGD",
                    "reconciled_balance": 500.0,
                    "reconciled_date": "2026-08-01",
                },
            ],
            "transactions": [
                {
                    "id": "t1",
                    "date": "2026-08-05",
                    "amount": -200.0,
                    "account_id": "a2",
                    "tx_type": "standard",
                }
            ],
        }
    )
    res = TOOLS["get_accounts"]["run"](db)
    assert res["migrated"] is True
    assert res["total_assets_sgd"] == 10000.0
    assert res["total_liabilities_sgd"] == 700.0
    assert res["net_accounts_sgd"] == 9300.0

    unmigrated = make_db({}, missing_tables={"accounts"})
    res_unmigrated = TOOLS["get_accounts"]["run"](unmigrated)
    assert res_unmigrated["migrated"] is False
    assert res_unmigrated["accounts"] == []


def test_get_net_worth_accounts_mode_and_past_snapshot(monkeypatch):
    monkeypatch.setattr("core.agent.tools._today_sgt", lambda: date(2026, 8, 12))
    finnhub = MagicMock()
    finnhub.quote.return_value = {"c": 100, "pc": 100}
    fx_mock = MagicMock()
    fx_mock.rate.return_value = {"rate": 1.30, "date": "2026-08-12"}
    monkeypatch.setattr("core.agent.tools.finnhub", finnhub)
    monkeypatch.setattr("core.agent.tools.fx", fx_mock)

    db = make_db(
        {
            "accounts": [
                {
                    "id": "a1",
                    "name": "DBS",
                    "type": "cash",
                    "reconciled_balance": 20000.0,
                    "reconciled_date": "2026-08-01",
                },
                {
                    "id": "a2",
                    "name": "Card",
                    "type": "credit_card",
                    "reconciled_balance": 1000.0,
                    "reconciled_date": "2026-08-01",
                },
            ],
            "invest_transactions": [
                {
                    "ticker": "MSFT",
                    "type": "BUY",
                    "quantity": 10,
                    "price_per_share": 80,
                    "purchase_date": "2026-01-01",
                }
            ],
            "net_worth_snapshots": [
                {
                    "month": "2026-07",
                    "assets_sgd": 19500.0,
                    "liabilities_sgd": 500.0,
                    "investment_sgd": 1200.0,
                    "net_worth_sgd": 19000.0,
                }
            ],
            "transactions": [],
        }
    )

    live = TOOLS["get_net_worth"]["run"](db)
    assert live["mode"] == "accounts"
    assert live["investments_usd"] == 1000.0
    assert live["investments_sgd"] == 1300.0
    assert live["net_worth_sgd"] == 20300.0

    past = TOOLS["get_net_worth"]["run"](db, month="2026-07")
    assert past["mode"] == "snapshot"
    assert past["net_worth_sgd"] == 19000.0


def test_get_claims_returns_per_participant_balances():
    db = make_db(
        {
            "claims": [
                {
                    "id": "cl1",
                    "debit_tx_id": "t1",
                    "total": 90.0,
                    "my_share": 30.0,
                    "expected": 60.0,
                    "category": "Food",
                    "counterparty": "Alice, Bob",
                    "status": "open",
                }
            ],
            "claim_participants": [
                {
                    "id": "p0",
                    "claim_id": "cl1",
                    "name": "You",
                    "is_owner": True,
                    "share_amount": 30.0,
                },
                {
                    "id": "p1",
                    "claim_id": "cl1",
                    "name": "Alice",
                    "is_owner": False,
                    "share_amount": 30.0,
                },
                {
                    "id": "p2",
                    "claim_id": "cl1",
                    "name": "Bob",
                    "is_owner": False,
                    "share_amount": 30.0,
                },
            ],
            "claim_credits": [
                {
                    "id": "lk1",
                    "claim_id": "cl1",
                    "participant_id": "p1",
                    "credit_tx_id": "c1",
                    "allocated_amount": 30.0,
                }
            ],
            "transactions": [
                {
                    "id": "t1",
                    "item": "Hotpot",
                    "date": "2026-08-10",
                    "category": "Food",
                    "amount": -90.0,
                }
            ],
        }
    )
    res = TOOLS["get_claims"]["run"](db, status="open")
    assert res["open_count"] == 1
    assert res["total_remaining_sgd"] == 30.0
    assert res["claims"][0]["item"] == "Hotpot"
    alice = next(p for p in res["claims"][0]["participants"] if p["name"] == "Alice")
    bob = next(p for p in res["claims"][0]["participants"] if p["name"] == "Bob")
    assert alice["remaining_sgd"] == 0.0
    assert bob["remaining_sgd"] == 30.0


def test_search_transactions_filters_and_excludes_transfers_by_default():
    db = make_db(
        {
            "transactions": [
                {
                    "id": "1",
                    "date": "2026-08-10",
                    "item": "GrabFood Sushi",
                    "category": "Food",
                    "amount": -25.0,
                    "currency": "SGD",
                },
                {
                    "id": "2",
                    "date": "2026-08-09",
                    "item": "Luckin Coffee",
                    "category": "Food",
                    "amount": -6.5,
                    "currency": "CNY",
                    "foreign_amount": -35.0,
                },
                {
                    "id": "3",
                    "date": "2026-08-08",
                    "item": "Card payment",
                    "category": "Transfer",
                    "amount": -500.0,
                    "tx_type": "transfer",
                },
            ]
        }
    )
    res = TOOLS["search_transactions"]["run"](db, query="coffee", currency="cny")
    assert res["total_matches"] == 1
    assert res["total_spend_sgd"] == 6.5
    assert res["transactions"][0]["item"] == "Luckin Coffee"

    all_no_transfers = TOOLS["search_transactions"]["run"](db)
    assert all_no_transfers["total_matches"] == 2
    with_transfers = TOOLS["search_transactions"]["run"](db, include_transfers=True)
    assert with_transfers["total_matches"] == 3


def test_get_upcoming_bills_reconciles_with_sgt_today(monkeypatch):
    monkeypatch.setattr("core.agent.tools._today_sgt", lambda: date(2026, 8, 12))
    db = make_db(
        {
            "subscriptions": [
                {
                    "id": "s1",
                    "type": "bill",
                    "item": "Netflix",
                    "amount": 15.98,
                    "day_of_month": 5,
                    "category": "Entertainment",
                    "source": "card",
                },
                {
                    "id": "s2",
                    "type": "bill",
                    "item": "Phone Bill",
                    "amount": 25.0,
                    "day_of_month": 10,
                    "category": "Bills",
                    "source": "giro",
                },
                {
                    "id": "s3",
                    "type": "bill",
                    "item": "Gym",
                    "amount": 80.0,
                    "day_of_month": 20,
                    "category": "Health",
                    "source": "card",
                },
            ],
            "transactions": [
                {
                    "id": "t1",
                    "date": "2026-08-05",
                    "item": "Netflix SG",
                    "amount": -15.98,
                    "category": "Entertainment",
                },
            ],
        }
    )
    res = TOOLS["get_upcoming_bills"]["run"](db, month="2026-08")
    by_item = {i["item"]: i["status"] for i in res["items"]}
    assert by_item == {"Netflix": "paid", "Phone Bill": "overdue", "Gym": "upcoming"}
    assert res["total_bills_sgd"] == 120.98


def test_get_travel_summary_honors_overrides_and_claims():
    db = make_db(
        {
            "travel_groups": [
                {
                    "id": "g1",
                    "name": "Tokyo Autumn",
                    "destination": "Japan",
                    "start_date": "2026-10-01",
                    "end_date": "2026-10-03",
                }
            ],
            "travel_group_transactions": [
                {"group_id": "g1", "transaction_id": "flight", "mode": "include"},
                {"group_id": "g1", "transaction_id": "rent", "mode": "exclude"},
            ],
            "transactions": [
                {
                    "id": "flight",
                    "date": "2026-09-01",
                    "item": "ANA Flight",
                    "category": "Travel",
                    "amount": -600.0,
                },
                {
                    "id": "rent",
                    "date": "2026-10-01",
                    "item": "Home Rent",
                    "category": "Housing",
                    "amount": -1500.0,
                },
                {
                    "id": "ramen",
                    "date": "2026-10-02",
                    "item": "Ramen",
                    "category": "Food",
                    "amount": -40.0,
                },
            ],
            "claims": [{"id": "cl1", "debit_tx_id": "ramen", "expected": 20.0, "status": "open"}],
            "claim_credits": [
                {"id": "lk1", "claim_id": "cl1", "credit_tx_id": "c1", "allocated_amount": 20.0}
            ],
        }
    )
    res = TOOLS["get_travel_summary"]["run"](db, trip_name="tokyo")
    assert res["count"] == 1
    trip = res["trips"][0]
    assert trip["spend_sgd"] == 620.0
    assert trip["included_out_of_range_spend_sgd"] == 600.0
    assert trip["days"] == 3
    assert trip["daily_spend"]["2026-10-02"] == 20.0
