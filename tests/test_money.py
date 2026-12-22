from core.calc.reports import monthly_summary
from core.claims import expected_amount, received_total, remaining
from core.investments.positions import build_positions
from core.money import mul_money, round_money, sub_money, sum_money


def test_decimal_eliminates_binary_float_drift():
    assert sum_money([0.1, 0.2]) == 0.30
    assert sub_money(1.0, 0.9) == 0.10
    assert mul_money(-30, 0.19) == -5.70
    assert round_money(1.005) == 1.01
    assert round_money(-1.005) == -1.01


def test_monthly_summary_avoids_float_drift():
    res = monthly_summary(
        [{"amount": -0.1, "category": "Food"}, {"amount": -0.2, "category": "Food"}]
    )
    assert res["total_expenses"] == -0.30
    assert res["breakdown"]["Food"] == -0.30


def test_claims_math_avoids_float_drift():
    assert expected_amount(100.0, 33.34) == 66.66
    links = [{"allocated_amount": 22.22}, {"allocated_amount": 44.44}]
    assert received_total(links) == 66.66
    assert remaining(66.66, links) == 0.0


def test_fractional_share_positions_avoid_float_noise():
    positions = build_positions(
        [
            {
                "ticker": "AAPL",
                "type": "BUY",
                "quantity": 0.1,
                "price_per_share": 100,
                "purchase_date": "2026-01-01",
            },
            {
                "ticker": "AAPL",
                "type": "BUY",
                "quantity": 0.2,
                "price_per_share": 100,
                "purchase_date": "2026-01-02",
            },
        ]
    )
    assert positions[0]["shares"] == 0.3
    assert positions[0]["costBasis"] == 30.0
