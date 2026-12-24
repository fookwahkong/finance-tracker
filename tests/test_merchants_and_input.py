from datetime import date
from unittest.mock import MagicMock

from core.email_parser import parse, parse_with_llm_fallback
from core.merchants import (
    find_duplicate_transaction,
    match_merchant_rule,
    normalize_merchant,
    reconcile_statement_rows,
    seed_rules_from_history,
)
from core.models import MerchantRuleApplyRequest, MerchantRuleUpsert, QuickIngestRequest


def test_normalize_merchant_cleans_noisy_singapore_strings():
    assert normalize_merchant("GRAB*A-123456789 SINGAPORE SG") == "grab"
    assert normalize_merchant("FAIRPRICE FINEST 0123") == "fairprice finest"
    assert normalize_merchant("PAYNOW-FAST TO COFFEE BEAN (MOBILE ending 3348)") == "coffee bean"
    assert normalize_merchant("FOMO PAY PTE. LTD.") == "fomo pay"
    assert normalize_merchant("YA KUN KAYA TOAST #01-12 SG 14AUG") == "ya kun kaya toast"


def test_match_merchant_rule_exact_then_longest_contains():
    rules = [
        {"merchant_key": "fairprice", "match_type": "contains", "category": "Groceries"},
        {"merchant_key": "fairprice finest", "match_type": "exact", "category": "Supermarket"},
        {"merchant_key": "grab", "match_type": "contains", "category": "Transport"},
        {"merchant_key": "grabfood", "match_type": "contains", "category": "Food & Drink"},
    ]
    assert match_merchant_rule("FAIRPRICE FINEST 0123", rules)["category"] == "Supermarket"
    assert match_merchant_rule("FAIRPRICE XPRESS 999", rules)["category"] == "Groceries"
    assert match_merchant_rule("GRABFOOD*ORDER99881 SG", rules)["category"] == "Food & Drink"
    assert match_merchant_rule("GRAB*A-12345678 SG", rules)["category"] == "Transport"
    assert match_merchant_rule("Unknown Shop", rules) is None


def test_find_duplicate_transaction_within_day_window():
    existing = [
        {
            "id": "t1",
            "date": "2026-08-10",
            "item": "FairPrice Finest",
            "amount": -24.5,
            "tx_type": "standard",
        },
        {
            "id": "t2",
            "date": "2026-08-10",
            "item": "Card payment",
            "amount": -24.5,
            "tx_type": "transfer",
        },
    ]
    # Same amount, +1 day, noisy bank string -> duplicate!
    dup = find_duplicate_transaction(
        {"date": "2026-08-11", "item": "FAIRPRICE FINEST 0123 SG", "amount": -24.5},
        existing,
        day_window=1,
    )
    assert dup is not None and dup["id"] == "t1"

    # Outside ±1 day window -> not a duplicate
    assert (
        find_duplicate_transaction(
            {"date": "2026-08-13", "item": "FairPrice Finest", "amount": -24.5},
            existing,
            day_window=1,
        )
        is None
    )

    # Different amount -> not a duplicate
    assert (
        find_duplicate_transaction(
            {"date": "2026-08-10", "item": "FairPrice Finest", "amount": -25.0},
            existing,
            day_window=1,
        )
        is None
    )


def test_reconcile_statement_rows_three_states():
    existing = [
        {
            "id": "tx1",
            "date": "2026-08-10",
            "item": "FairPrice",
            "amount": -20.0,
            "category": "Groceries",
        },
        {
            "id": "tx2",
            "date": "2026-08-11",
            "item": "Ya Kun Toast",
            "amount": -5.5,
            "category": "Food",
        },
    ]
    stmt_rows = [
        {"date": "2026-08-10", "item": "FAIRPRICE 0123 SG", "amount": -20.0},
        # Charged -7.50 on statement vs -5.50 logged -> Discrepancy!
        {"date": "2026-08-12", "item": "YA KUN TOAST NEX", "amount": -7.5},
        # Never logged -> Missing!
        {"date": "2026-08-12", "item": "Cold Storage", "amount": -15.0},
    ]
    res = reconcile_statement_rows(stmt_rows, existing, day_window=3)
    assert res[0]["reconcile_status"] == "matched"
    assert res[0]["matched_tx"]["id"] == "tx1"

    assert res[1]["reconcile_status"] == "discrepancy"
    assert res[1]["matched_tx"]["id"] == "tx2"
    assert res[1]["amount_delta"] == -2.0

    assert res[2]["reconcile_status"] == "missing"
    assert res[2]["matched_tx"] is None


def test_seed_rules_from_history_uses_majority_and_skips_others():
    txs = [
        {
            "date": "2026-08-01",
            "item": "FairPrice 01",
            "category": "Groceries",
            "account_id": "acc1",
        },
        {
            "date": "2026-08-05",
            "item": "FairPrice 02",
            "category": "Groceries",
            "account_id": "acc1",
        },
        {"date": "2026-08-02", "item": "FairPrice", "category": "Food", "account_id": None},
        {"date": "2026-08-03", "item": "Random Store", "category": "Others"},
        {"date": "2026-08-03", "item": "One-Off Prize Shop", "category": "Shopping"},
        {"date": "2026-08-04", "item": "Already Known", "category": "Transport"},
        {"date": "2026-08-05", "item": "Already Known", "category": "Transport"},
        # Manual account-to-account transfer (source='transfer') is skipped
        {
            "date": "2026-08-04",
            "item": "DBS -> YouTrip",
            "category": "Transfer",
            "tx_type": "transfer",
            "source": "transfer",
        },
        {
            "date": "2026-08-05",
            "item": "DBS -> YouTrip",
            "category": "Transfer",
            "tx_type": "transfer",
            "source": "transfer",
        },
        # Bank-ingested Transfer merchant (2+ times) IS seeded so future top-ups auto-tag as Transfer
        {
            "date": "2026-08-06",
            "item": "YOU TECHNOLOGIES GROUP payment",
            "category": "Transfer",
            "tx_type": "transfer",
            "source": "giro",
        },
        {
            "date": "2026-08-07",
            "item": "YOU TECHNOLOGIES GROUP payment",
            "category": "Transfer",
            "tx_type": "transfer",
            "source": "giro",
        },
    ]
    existing = [{"merchant_key": "already known", "category": "Transport"}]
    seeded = seed_rules_from_history(txs, existing, min_occurrences=2)
    by_key = {r["merchant_key"]: r for r in seeded}
    assert set(by_key.keys()) == {"fairprice", "you technologies group payment"}
    assert by_key["fairprice"]["category"] == "Groceries"
    assert by_key["fairprice"]["default_account_id"] == "acc1"
    assert by_key["you technologies group payment"]["category"] == "Transfer"


def test_email_parser_year_boundary_card_alert_and_fallback():
    dec31 = "Date & Time:    31 Dec 23:55 (SGT)\nAmount:    SGD12.00\nTo:    KOPI TIAM\n"
    parsed = parse(dec31, reference_date=date(2027, 1, 1))
    assert parsed["date"] == "2026-12-31"

    card_alert = (
        "Transaction Amount: SGD 24.50\n"
        "Merchant: FAIRPRICE FINEST\n"
        "Date & Time: 12 Aug 2026 14:10 (SGT)\n"
    )
    card = parse(card_alert)
    assert card["format"] == "card"
    assert card["merchant"] == "FAIRPRICE FINEST"
    assert card["amount"] == 24.50
    assert card["date"] == "2026-08-12"

    # Non-alert noise must NOT trigger LLM fallback
    try:
        parse_with_llm_fallback("Your monthly e-statement is now ready to view.")
        raise AssertionError("Expected ValueError for non-alert email")
    except ValueError:
        pass


def test_quick_ingest_uses_memory_and_deduplicates(monkeypatch):
    import backend.routers.ingest as ingest
    from tests.test_agent_tools import make_db

    inserted_rows = []
    base_db = make_db(
        {
            "categories": [{"name": "Groceries"}, {"name": "Food"}],
            "merchant_rules": [
                {
                    "id": "r1",
                    "merchant_key": "fairprice",
                    "match_type": "contains",
                    "display_name": "FairPrice",
                    "category": "Groceries",
                    "default_account_id": "acc-uob",
                }
            ],
            "accounts": [{"id": "acc-uob", "name": "UOB One"}],
            "transactions": [],
        }
    )

    class CapturingDB:
        def table(self, name):
            q = base_db.table(name)
            if name == "transactions":
                orig_exec = q.execute

                def do_insert(payload):
                    row = {"id": f"tx-{len(inserted_rows) + 1}", **payload}
                    inserted_rows.append(row)
                    m = MagicMock()
                    m.execute.return_value.data = [row]
                    return m

                q.insert = do_insert
                q.execute = lambda: (
                    MagicMock(data=list(inserted_rows)) if inserted_rows else orig_exec()
                )
            return q

    monkeypatch.setattr("backend.routers.ingest.scoped_client", lambda uid: CapturingDB())
    # Ensure LLM is NOT called when merchant rule matches!
    monkeypatch.setattr(
        "backend.routers.ingest.parse_transaction",
        lambda *a, **kw: (_ for _ in ()).throw(
            AssertionError("LLM should be skipped on memory hit")
        ),
    )

    token_info = {
        "id": "tok-1",
        "user_id": "u-1",
        "name": "Apple Pay",
        "scopes": ["transactions:write"],
    }
    res = ingest.quick_ingest(
        QuickIngestRequest(merchant="FAIRPRICE FINEST 0123", amount=18.40, card_name="UOB One"),
        token_info=token_info,
    )
    assert res["status"] == "created"
    assert res["matched_rule"] is True
    assert res["transaction"]["item"] == "FairPrice"
    assert res["transaction"]["category"] == "Groceries"
    assert res["transaction"]["amount"] == -18.40
    assert res["transaction"]["account_id"] == "acc-uob"

    # Second identical tap -> deduplicated!
    res_dup = ingest.quick_ingest(
        QuickIngestRequest(merchant="FAIRPRICE FINEST 0123", amount=18.40, card_name="UOB One"),
        token_info=token_info,
    )
    assert res_dup["status"] == "duplicate"
    assert len(inserted_rows) == 1


def test_merchant_rules_router_apply_respects_rename_flag():
    import backend.routers.merchant_rules as mr

    updates = []

    class FakeDB:
        def table(self, name):
            m = MagicMock()
            if name == "merchant_rules":
                m.select.return_value.eq.return_value.execute.return_value.data = [
                    {
                        "id": "r1",
                        "merchant_key": "fairprice",
                        "match_type": "contains",
                        "display_name": "FairPrice",
                        "category": "Groceries",
                        "default_account_id": "acc1",
                    }
                ]
            elif name == "transactions":
                m.select.return_value.execute.return_value.data = [
                    {"id": "t1", "item": "FAIRPRICE 001", "category": "Others", "account_id": None},
                    {
                        "id": "t2",
                        "item": "FAIRPRICE 002",
                        "category": "Others",
                        "account_id": "existing-acc",
                    },
                ]

                def do_update(patch):
                    u = MagicMock()

                    def do_eq(_col, tid):
                        updates.append((tid, patch))
                        e = MagicMock()
                        e.execute.return_value.data = [{"id": tid, **patch}]
                        return e

                    u.eq.side_effect = do_eq
                    return u

                m.update.side_effect = do_update
            return m

    # Default rename_items=False: updates category + missing account_id only, preserves item text & existing account
    res = mr.apply_merchant_rule("r1", MerchantRuleApplyRequest(rename_items=False), db=FakeDB())
    assert res == {"updated": 2}
    assert updates[0] == ("t1", {"category": "Groceries", "account_id": "acc1"})
    assert updates[1] == ("t2", {"category": "Groceries"})

    # With rename_items=True: also renames item to display_name
    updates.clear()
    res2 = mr.apply_merchant_rule("r1", MerchantRuleApplyRequest(rename_items=True), db=FakeDB())
    assert res2 == {"updated": 2}
    assert updates[0][1]["item"] == "FairPrice"


def test_telegram_photo_records_receipt_with_memory(monkeypatch):
    import backend.routers.telegram as tg
    from tests.test_agent_tools import make_db

    inserted = []
    base_db = make_db(
        {
            "categories": [{"name": "Food & Drink"}],
            "merchant_rules": [
                {
                    "id": "r1",
                    "merchant_key": "ya kun",
                    "match_type": "contains",
                    "display_name": "Ya Kun Kaya Toast",
                    "category": "Food & Drink",
                    "default_account_id": None,
                }
            ],
            "transactions": [],
        }
    )

    class FakeDB:
        def table(self, name):
            q = base_db.table(name)
            if name == "transactions":

                def do_insert(payload):
                    row = {"id": "tx-p1", **payload}
                    inserted.append(row)
                    m = MagicMock()
                    m.execute.return_value.data = [row]
                    return m

                q.insert = do_insert
            return q

    monkeypatch.setattr(tg, "_download_telegram_photo", lambda fid: (b"fake-jpg", "image/jpeg"))
    monkeypatch.setattr(
        tg,
        "parse_receipt_image",
        lambda *_a, **_kw: [
            {
                "date": "2026-08-12",
                "item": "YA KUN KAYA TOAST NEX",
                "amount": -6.30,
                "currency": "SGD",
                "category": "Others",
                "source": "card",
            }
        ],
    )
    reply = tg._record_photo(
        FakeDB(), [{"file_id": "small"}, {"file_id": "large"}], caption="breakfast"
    )
    assert "Recorded: Ya Kun Kaya Toast" in reply
    assert "Category: Food & Drink" in reply
    assert len(inserted) == 1


def test_transfer_and_investment_categories_excluded_everywhere():
    from core.accounts import is_transfer_tx, net_flow_map
    from core.calc.reports import monthly_summary
    from core.travel import transactions_for_group
    from core.validation import validate_transaction
    from core.widget import compute_widget_summary

    txs = [
        {
            "id": "t1",
            "date": "2026-08-10",
            "item": "Dinner",
            "amount": -40.0,
            "category": "Food & Drink",
            "tx_type": "standard",
            "account_id": "a1",
        },
        {
            "id": "t2",
            "date": "2026-08-11",
            "item": "YOU TECHNOLOGIES GROUP payment",
            "amount": -500.0,
            "category": "Transfer",
            "tx_type": "standard",
            "account_id": "a1",
        },
        {
            "id": "t3",
            "date": "2026-08-12",
            "item": "Syfe Top-up",
            "amount": -1000.0,
            "category": "Investment",
            "account_id": "a1",
        },
        {
            "id": "t4",
            "date": "2026-08-13",
            "item": "Salary",
            "amount": 4000.0,
            "category": "Salary",
        },
    ]

    assert is_transfer_tx(txs[0]) is False
    assert is_transfer_tx(txs[1]) is True
    assert is_transfer_tx(txs[2]) is True

    # Monthly summary excludes Transfer and Investment
    summary = monthly_summary(txs)
    assert summary["total_expenses"] == -40.0
    assert summary["total_income"] == 4000.0
    assert "Transfer" not in summary["breakdown"]
    assert "Investment" not in summary["breakdown"]

    # Widget summary excludes Transfer and Investment
    from datetime import datetime, timezone

    from tests.test_agent_tools import make_db

    wdb = make_db(
        {
            "transactions": txs,
            "claims": [],
            "claim_links": [],
        }
    )
    widget = compute_widget_summary(wdb, now=datetime(2026, 8, 15, 12, 0, tzinfo=timezone.utc))
    assert widget["month_spend"] == 40.0

    # Travel transactions exclude Transfer and Investment
    group = {"id": "g1", "start_date": "2026-08-01", "end_date": "2026-08-31"}
    trip_txs = transactions_for_group(txs, group, [])
    assert [t["id"] for t in trip_txs] == ["t1", "t4"]

    # net_flow_map excludes Transfer and Investment
    assert net_flow_map(txs) == {"2026-08": 3960.0}

    # validate_transaction accepts Transfer & Investment even when not in categories table,
    # and automatically marks tx_type = "transfer".
    val_transfer = validate_transaction(
        {"date": "2026-08-11", "item": "YouTrip top-up", "amount": -200, "category": "transfer"},
        ["Food & Drink", "Others"],
    )
    assert val_transfer.category == "Transfer"
    assert val_transfer.tx_type == "transfer"

    val_invest = validate_transaction(
        {"date": "2026-08-12", "item": "Syfe", "amount": -500, "category": "Investment"},
        ["Food & Drink", "Others"],
    )
    assert val_invest.category == "Investment"
    assert val_invest.tx_type == "transfer"


def test_clear_merchant_rules_router():
    import backend.routers.merchant_rules as mr

    deleted_ids = []

    class FakeDB:
        def table(self, name):
            assert name == "merchant_rules"
            m = MagicMock()
            m.select.return_value.execute.return_value.data = [
                {"id": "r1"},
                {"id": "r2"},
            ]

            def do_in(col, ids):
                assert col == "id"
                deleted_ids.extend(ids)
                e = MagicMock()
                e.execute.return_value.data = [{"id": i} for i in ids]
                return e

            m.delete.return_value.in_.side_effect = do_in
            return m

    res = mr.clear_merchant_rules(db=FakeDB())
    assert res == {"deleted": 2}
    assert deleted_ids == ["r1", "r2"]


def test_quick_ingest_learns_shop_memory_on_first_auto_log(monkeypatch):
    import backend.routers.ingest as ingest
    from tests.test_agent_tools import make_db

    inserted_rows = []
    learned_calls = []
    base_db = make_db(
        {
            "categories": [
                {"name": "Food & Drink", "type": "expense"},
                {"name": "Salary", "type": "income"},
            ],
            "merchant_rules": [],
            "accounts": [],
            "transactions": [],
        }
    )

    class CapturingDB:
        def table(self, name):
            q = base_db.table(name)
            if name == "transactions":

                def do_insert(payload):
                    row = {"id": f"tx-{len(inserted_rows) + 1}", **payload}
                    inserted_rows.append(row)
                    m = MagicMock()
                    m.execute.return_value.data = [row]
                    return m

                q.insert = do_insert
            return q

    monkeypatch.setattr("backend.routers.ingest.scoped_client", lambda uid: CapturingDB())
    monkeypatch.setattr(
        "backend.routers.ingest.parse_transaction",
        lambda *_a, **_kw: {
            "date": "2026-08-12",
            "item": "ABC XYZ",
            "amount": -8.50,
            "currency": "SGD",
            "category": "Food & Drink",
            "source": "card",
        },
    )
    monkeypatch.setattr(
        "backend.routers.ingest.learn_merchant_rule",
        lambda _db, **kw: learned_calls.append(kw) or {"id": "r-new", **kw},
    )

    token_info = {
        "id": "tok-1",
        "user_id": "u-1",
        "name": "Apple Pay",
        "scopes": ["transactions:write"],
    }
    res = ingest.quick_ingest(
        QuickIngestRequest(merchant="ABC XYZ", amount=8.50),
        token_info=token_info,
    )
    assert res["status"] == "created"
    assert res["matched_rule"] is False
    assert len(learned_calls) == 1
    assert learned_calls[0]["item"] == "ABC XYZ"
    assert learned_calls[0]["category"] == "Food & Drink"
