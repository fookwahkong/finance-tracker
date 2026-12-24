from unittest.mock import MagicMock

from fastapi.testclient import TestClient

from backend.main import app
from tests.test_agent_tools import make_db


def _update(chat_id: int, text: str) -> dict:
    return {"message": {"chat": {"id": chat_id}, "text": text}}


def test_telegram_fails_closed_when_allowlist_unset_or_unmatched(monkeypatch):
    monkeypatch.delenv("TELEGRAM_ALLOWED_CHAT_IDS", raising=False)
    sent = []
    monkeypatch.setattr(
        "backend.routers.telegram._send_telegram_text", lambda cid, txt: sent.append((cid, txt))
    )
    agent_mock = MagicMock()
    monkeypatch.setattr("backend.routers.telegram.run_agent_turn", agent_mock)

    client = TestClient(app)
    resp = client.post("/api/webhook", json=_update(999, "What is my net worth?"))
    assert resp.status_code == 200
    assert sent == []
    agent_mock.assert_not_called()

    monkeypatch.setenv("TELEGRAM_ALLOWED_CHAT_IDS", "111,222")
    resp2 = client.post("/api/webhook", json=_update(999, "What is my net worth?"))
    assert resp2.status_code == 200
    assert sent == []
    agent_mock.assert_not_called()


def test_telegram_plain_text_routes_to_agent_statelessly(monkeypatch):
    monkeypatch.setenv("TELEGRAM_ALLOWED_CHAT_IDS", "12345")
    sent = []
    monkeypatch.setattr(
        "backend.routers.telegram._send_telegram_text", lambda cid, txt: sent.append((cid, txt))
    )
    fake_db = make_db({})
    monkeypatch.setattr("backend.routers.telegram.scoped_client", lambda uid: fake_db)
    agent_mock = MagicMock(return_value={"reply": "Your net worth is S$50,000.", "history": []})
    monkeypatch.setattr("backend.routers.telegram.run_agent_turn", agent_mock)

    client = TestClient(app)
    resp = client.post("/api/webhook", json=_update(12345, "What is my net worth?"))
    assert resp.status_code == 200
    agent_mock.assert_called_once_with(fake_db, message="What is my net worth?", history=[])
    assert sent == [(12345, "Your net worth is S$50,000.")]


def test_telegram_summary_and_help_do_not_call_llm(monkeypatch):
    monkeypatch.setenv("TELEGRAM_ALLOWED_CHAT_IDS", "12345")
    sent = []
    monkeypatch.setattr(
        "backend.routers.telegram._send_telegram_text", lambda cid, txt: sent.append((cid, txt))
    )
    monkeypatch.setattr("backend.routers.telegram.scoped_client", lambda uid: make_db({}))
    agent_mock = MagicMock()
    monkeypatch.setattr("backend.routers.telegram.run_agent_turn", agent_mock)

    client = TestClient(app)
    client.post("/api/webhook", json=_update(12345, "/help"))
    client.post("/api/webhook", json=_update(12345, "/summary"))

    agent_mock.assert_not_called()
    assert "/log" in sent[0][1]
    assert "Open claims:" in sent[1][1]


def test_telegram_log_command_records_transaction(monkeypatch):
    monkeypatch.setenv("TELEGRAM_ALLOWED_CHAT_IDS", "12345")
    sent = []
    monkeypatch.setattr(
        "backend.routers.telegram._send_telegram_text", lambda cid, txt: sent.append((cid, txt))
    )

    inserted_tx = {
        "item": "Coffee",
        "amount": -4.5,
        "category": "Food",
        "date": "2026-08-12",
        "currency": "SGD",
    }

    class FakeScopedDB:
        def table(self, name):
            m = MagicMock()
            if name == "categories":
                m.select.return_value.execute.return_value.data = [{"name": "Food"}]
            elif name == "transactions":
                m.insert.return_value.execute.return_value.data = [inserted_tx]
            return m

    monkeypatch.setattr("backend.routers.telegram.scoped_client", lambda uid: FakeScopedDB())
    monkeypatch.setattr(
        "backend.routers.telegram.parse_transaction",
        lambda text, cats: {
            "date": "2026-08-12",
            "item": "Coffee",
            "amount": -4.5,
            "category": "Food",
            "currency": "SGD",
        },
    )

    client = TestClient(app)
    client.post("/api/webhook", json=_update(12345, "/log"))
    assert "Usage: /log" in sent[0][1]

    client.post("/api/webhook", json=_update(12345, "/log Coffee 4.50 Food"))
    assert "Recorded: Coffee" in sent[1][1]
    assert "Amount: -4.5" in sent[1][1]
