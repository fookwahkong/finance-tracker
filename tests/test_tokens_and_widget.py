from datetime import datetime, timedelta, timezone
from unittest.mock import MagicMock
from zoneinfo import ZoneInfo

from fastapi.testclient import TestClient

from backend.deps import current_user_id, get_db
from backend.main import app
from backend.rate_limit import reset_rate_limits
from core.db import ScopedDB
from core.tokens import generate_api_token, hash_token, verify_api_token
from core.widget import compute_widget_summary, format_widget_summary_text
from tests.test_agent_tools import make_db


def test_scoped_db_injects_user_id_on_every_operation():
    raw_client = MagicMock()
    table_mock = MagicMock()
    raw_client.table.return_value = table_mock

    scoped = ScopedDB(raw_client, "user-123")
    scoped.table("transactions").select("*")
    table_mock.select.return_value.eq.assert_called_once_with("user_id", "user-123")

    scoped.table("transactions").insert({"item": "Coffee"})
    table_mock.insert.assert_called_once_with({"item": "Coffee", "user_id": "user-123"})

    scoped.table("transactions").update({"item": "Tea"})
    table_mock.update.return_value.eq.assert_called_once_with("user_id", "user-123")

    scoped.table("transactions").delete()
    table_mock.delete.return_value.eq.assert_called_once_with("user_id", "user-123")


def test_verify_api_token_checks_hash_revocation_expiry_and_scope():
    raw, prefix, digest = generate_api_token()
    assert raw.startswith("ft_")
    assert prefix == raw[:12]
    assert digest == hash_token(raw)

    now = datetime(2026, 8, 12, 12, 0, tzinfo=timezone.utc)
    active_row = {
        "id": "tok-1",
        "user_id": "u-1",
        "name": "iPhone Widget",
        "token_hash": digest,
        "scopes": ["widget:read"],
        "expires_at": (now + timedelta(days=30)).isoformat(),
        "revoked_at": None,
    }
    db = make_db({"api_tokens": [active_row]})
    # Add update stub for last_used_at stamp
    verified = verify_api_token(db, raw, "widget:read", now=now)
    assert verified == {
        "id": "tok-1",
        "user_id": "u-1",
        "name": "iPhone Widget",
        "scopes": ["widget:read"],
    }

    # Wrong scope rejected
    assert verify_api_token(db, raw, "mcp:read", now=now) is None
    # Bad prefix rejected
    assert verify_api_token(db, "not-a-token", "widget:read", now=now) is None

    # Expired token rejected
    expired_row = {**active_row, "expires_at": (now - timedelta(minutes=1)).isoformat()}
    assert (
        verify_api_token(make_db({"api_tokens": [expired_row]}), raw, "widget:read", now=now)
        is None
    )

    # Revoked token rejected
    revoked_row = {**active_row, "revoked_at": now.isoformat()}
    assert (
        verify_api_token(make_db({"api_tokens": [revoked_row]}), raw, "widget:read", now=now)
        is None
    )


def test_compute_widget_summary_sgt_claims_and_inline_foreign(monkeypatch):
    # 1st of Sept SGT: yesterday is 31st of August (cross-month boundary!)
    now_sgt = datetime(2026, 9, 1, 15, 0, tzinfo=ZoneInfo("Asia/Singapore"))
    db = make_db(
        {
            "transactions": [
                # Today (Sep 1): 30 SGD normal + 100 SGD split 50/50 claim (repaid 50) + CNY coffee
                {"id": "t_today_1", "date": "2026-09-01", "amount": -30.0, "currency": "SGD"},
                {"id": "t_today_claim", "date": "2026-09-01", "amount": -100.0, "currency": "SGD"},
                {
                    "id": "t_today_cny",
                    "date": "2026-09-01",
                    "amount": -18.5,
                    "currency": "CNY",
                    "foreign_amount": -100.0,
                },
                # Transfer should be ignored
                {"id": "t_xfer", "date": "2026-09-01", "amount": -500.0, "tx_type": "transfer"},
                # Yesterday (Aug 31): pure SGD, NO foreign key should appear!
                {"id": "t_yest", "date": "2026-08-31", "amount": -42.0, "currency": "SGD"},
            ],
            "claims": [
                {
                    "id": "cl1",
                    "debit_tx_id": "t_today_claim",
                    "total": 100.0,
                    "my_share": 50.0,
                    "expected": 50.0,
                    "status": "open",
                },
                {
                    "id": "cl2",
                    "debit_tx_id": "t_other",
                    "total": 80.0,
                    "my_share": 40.0,
                    "expected": 40.0,
                    "status": "open",
                },
            ],
            "claim_credits": [
                {"id": "lk1", "claim_id": "cl1", "credit_tx_id": "c1", "allocated_amount": 50.0}
            ],
            "claim_participants": [],
        }
    )

    summary = compute_widget_summary(db, now=now_sgt)
    assert summary["currency"] == "SGD"
    assert summary["date"] == "2026-09-01"
    assert summary["yesterday_date"] == "2026-08-31"
    assert summary["month"] == "2026-09"
    # Today: 30 + (100 - 50) + 18.5 = 98.5
    assert summary["today_spend"] == {"sgd": 98.5, "foreign": {"CNY": 100.0}}
    # Yesterday: pure SGD -> no `foreign` key
    assert summary["yesterday_spend"] == {"sgd": 42.0}
    assert "foreign" not in summary["yesterday_spend"]
    # Month spend (Sep only, excludes Aug 31 yesterday)
    assert summary["month_spend"] == 98.5
    # Open claims: cl1 remaining 0, cl2 remaining 40 -> count 2, remaining 40
    assert summary["open_claims"] == {"count": 2, "remaining_sgd": 40.0}

    text = format_widget_summary_text(summary)
    assert "CNY 100.00" in text
    assert "S$42.00" in text


def test_compute_widget_summary_graceful_fx_degradation_when_sgd_missing(monkeypatch):
    now_sgt = datetime(2026, 9, 5, 10, 0, tzinfo=ZoneInfo("Asia/Singapore"))
    monkeypatch.setattr("core.widget.fx_cache._read", lambda _k: (None, None))

    db = make_db(
        {
            "transactions": [
                # Earlier in month (Sep 2): foreign spend older than yesterday -> not rendered in foreign!
                {
                    "id": "t_old",
                    "date": "2026-09-02",
                    "amount": -20.0,
                    "currency": "CNY",
                    "foreign_amount": -110.0,
                },
                # Today: missing SGD amount + cache miss -> graceful degradation
                {
                    "id": "t_today",
                    "date": "2026-09-05",
                    "amount": 0.0,
                    "currency": "JPY",
                    "foreign_amount": -3000.0,
                },
            ]
        }
    )
    summary = compute_widget_summary(db, now=now_sgt)
    assert summary["fx_degraded"] is True
    assert summary["today_spend"] == {"sgd": 0.0, "foreign": {"JPY": 3000.0}}
    assert "foreign" not in summary["yesterday_spend"]
    assert summary["month_spend"] == 20.0


def test_tokens_router_blocks_demo_user_and_manages_tokens(monkeypatch):
    client = TestClient(app)

    # Demo user blocked (403)
    app.dependency_overrides[current_user_id] = lambda: "00000000-0000-0000-0000-000000000002"
    app.dependency_overrides[get_db] = lambda: make_db({})
    try:
        resp = client.post("/api/tokens", json={"name": "Demo Phone"})
        assert resp.status_code == 403
    finally:
        app.dependency_overrides.clear()

    # Real user can create & list & revoke
    inserted = []

    class TokenDB:
        def table(self, name):
            assert name == "api_tokens"
            m = MagicMock()

            def do_insert(payload):
                row = {
                    "id": "tok-abc",
                    "created_at": "2026-08-12T00:00:00Z",
                    "last_used_at": None,
                    "revoked_at": None,
                    **payload,
                }
                inserted.append(row)
                r = MagicMock()
                r.execute.return_value.data = [row]
                return r

            m.insert.side_effect = do_insert
            m.select.return_value.order.return_value.execute.return_value.data = inserted

            def do_update(payload):
                u = MagicMock()
                updated = {**inserted[0], **payload}
                u.eq.return_value.execute.return_value.data = [updated]
                return u

            m.update.side_effect = do_update
            return m

    app.dependency_overrides[current_user_id] = lambda: "00000000-0000-0000-0000-000000000001"
    app.dependency_overrides[get_db] = lambda: TokenDB()
    try:
        res_create = client.post(
            "/api/tokens", json={"name": "iPhone Widget", "expires_in_days": 90}
        )
        assert res_create.status_code == 201
        body = res_create.json()
        assert body["token"].startswith("ft_")
        assert "token_hash" not in body
        assert body["scopes"] == ["widget:read"]

        res_list = client.get("/api/tokens")
        assert res_list.status_code == 200
        assert res_list.json()["migrated"] is True
        assert len(res_list.json()["tokens"]) == 1
        assert "token" not in res_list.json()["tokens"][0]

        res_revoke = client.delete("/api/tokens/tok-abc")
        assert res_revoke.status_code == 200
        assert res_revoke.json()["revoked_at"] is not None
    finally:
        app.dependency_overrides.clear()


def test_widget_summary_endpoint_auth_and_rate_limit(monkeypatch):
    reset_rate_limits()
    client = TestClient(app)

    # Missing bearer token -> 401
    assert client.get("/api/widget/summary").status_code == 401

    monkeypatch.setattr(
        "core.tokens.verify_api_token",
        lambda _db, raw, scope: (
            {"id": "tok-1", "user_id": "u-1", "name": "Phone", "scopes": ["widget:read"]}
            if raw == "ft_valid" and scope == "widget:read"
            else None
        ),
    )
    monkeypatch.setattr(
        "backend.routers.widget.scoped_client",
        lambda uid: make_db({"transactions": [], "claims": []}),
    )

    assert (
        client.get("/api/widget/summary", headers={"Authorization": "Bearer ft_bad"}).status_code
        == 401
    )

    ok = client.get("/api/widget/summary", headers={"Authorization": "Bearer ft_valid"})
    assert ok.status_code == 200
    assert ok.json()["currency"] == "SGD"

    # Trigger 60/min rate limit
    for _ in range(59):
        assert (
            client.get(
                "/api/widget/summary", headers={"Authorization": "Bearer ft_valid"}
            ).status_code
            == 200
        )
    limited = client.get("/api/widget/summary", headers={"Authorization": "Bearer ft_valid"})
    assert limited.status_code == 429
    reset_rate_limits()
