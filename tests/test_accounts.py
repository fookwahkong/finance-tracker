from datetime import date

from core.accounts import (
    compute_account_balances,
    compute_net_worth_summary,
    reconcile_subscriptions,
)
from core.calc.reports import monthly_summary


def test_account_balances_roll_forward_and_handle_credit_card_transfers():
    accounts = [
        {
            "id": "acc-bank",
            "name": "DBS Multiplier",
            "type": "cash",
            "reconciled_balance": 10000.0,
            "reconciled_date": "2026-08-01",
        },
        {
            "id": "acc-card",
            "name": "Citi Rewards",
            "type": "credit_card",
            "reconciled_balance": 500.0,
            "reconciled_date": "2026-08-01",
        },
    ]
    transactions = [
        # Older than reconciled_date: ignored
        {"date": "2026-07-30", "amount": -99.0, "account_id": "acc-bank", "tx_type": "standard"},
        # Bank salary deposit +$5000
        {"date": "2026-08-05", "amount": 5000.0, "account_id": "acc-bank", "tx_type": "standard"},
        # Credit card spend -$120.50 -> increases card liability to 620.50
        {"date": "2026-08-06", "amount": -120.5, "account_id": "acc-card", "tx_type": "standard"},
        # Internal transfer paying off $500 from bank -> credit card
        {
            "date": "2026-08-10",
            "amount": -500.0,
            "account_id": "acc-bank",
            "transfer_account_id": "acc-card",
            "tx_type": "transfer",
        },
    ]

    result = compute_account_balances(accounts, transactions)
    by_id = {a["id"]: a for a in result}
    assert by_id["acc-bank"]["current_balance"] == 14500.0
    assert by_id["acc-card"]["current_balance"] == 120.5

    summary = compute_net_worth_summary(result, live_investment_sgd=20000.0)
    assert summary["total_assets"] == 34500.0
    assert summary["total_liabilities"] == 120.5
    assert summary["net_worth"] == 34379.5


def test_monthly_summary_excludes_internal_transfers():
    res = monthly_summary(
        [
            {"amount": 5000.0, "category": "Work", "tx_type": "standard"},
            {"amount": -120.5, "category": "Food", "tx_type": "standard"},
            {"amount": -500.0, "category": "Transfer", "tx_type": "transfer"},
        ]
    )
    assert res["total_income"] == 5000.0
    assert res["total_expenses"] == -120.5
    assert res["net"] == 4879.5


def test_reconcile_subscriptions_detects_paid_price_change_overdue_and_upcoming():
    subs = [
        {"id": "s1", "type": "bill", "item": "Netflix", "amount": 19.98, "day_of_month": 5},
        {"id": "s2", "type": "bill", "item": "Gym", "amount": 95.00, "day_of_month": 10},
        {"id": "s3", "type": "bill", "item": "Cloud Storage", "amount": 12.98, "day_of_month": 8},
        {"id": "s4", "type": "bill", "item": "Mobile Plan", "amount": 25.00, "day_of_month": 25},
    ]
    txs = [
        {"id": "t1", "date": "2026-08-05", "item": "Netflix SG", "amount": -19.98},
        {"id": "t2", "date": "2026-08-10", "item": "Anytime Gym", "amount": -105.00},
    ]
    out = reconcile_subscriptions(subs, txs, month="2026-08", today=date(2026, 8, 15))
    by_id = {r["subscription_id"]: r for r in out}

    assert by_id["s1"]["status"] == "paid"
    assert by_id["s1"]["amount_delta"] == 0.0

    assert by_id["s2"]["status"] == "price_changed"
    assert by_id["s2"]["amount_delta"] == 10.0

    assert by_id["s3"]["status"] == "overdue"
    assert by_id["s4"]["status"] == "upcoming"
