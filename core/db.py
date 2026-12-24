import os

from dotenv import load_dotenv
from supabase import Client, create_client

load_dotenv(dotenv_path=os.path.join(os.path.dirname(__file__), "..", ".env"))

url: str = os.environ["SUPABASE_URL"]
_service_key: str = os.environ.get("SUPABASE_SERVICE_KEY") or os.environ["SUPABASE_KEY"]

# Service-role client: bypasses RLS. Used only by trusted server jobs
# (email cron, Telegram, demo reset) and readiness checks.
service_client: Client = create_client(url, _service_key)

# Backwards-compatible alias so trusted routers can keep `from core.db import supabase`.
supabase: Client = service_client


def user_client(jwt: str) -> Client:
    """A request-scoped client that acts as the caller. RLS is enforced."""
    anon_key = os.environ["SUPABASE_ANON_KEY"]
    client = create_client(url, anon_key)
    client.postgrest.auth(jwt)
    return client


class _ScopedTable:
    """Table query proxy that injects `user_id` scoping on every operation."""

    def __init__(self, table, user_id: str):
        self._table = table
        self._user_id = user_id

    def select(self, *args, **kwargs):
        return self._table.select(*args, **kwargs).eq("user_id", self._user_id)

    def update(self, *args, **kwargs):
        return self._table.update(*args, **kwargs).eq("user_id", self._user_id)

    def delete(self, *args, **kwargs):
        return self._table.delete(*args, **kwargs).eq("user_id", self._user_id)

    def insert(self, data, *args, **kwargs):
        if isinstance(data, list):
            scoped = [{**row, "user_id": self._user_id} for row in data]
        elif isinstance(data, dict):
            scoped = {**data, "user_id": self._user_id}
        else:
            scoped = data
        return self._table.insert(scoped, *args, **kwargs)

    def upsert(self, data, *args, **kwargs):
        if isinstance(data, list):
            scoped = [{**row, "user_id": self._user_id} for row in data]
        elif isinstance(data, dict):
            scoped = {**data, "user_id": self._user_id}
        else:
            scoped = data
        return self._table.upsert(scoped, *args, **kwargs)


class ScopedDB:
    """Service-role client wrapper strictly scoped to a single `user_id`."""

    def __init__(self, client: Client, user_id: str):
        if not user_id or not isinstance(user_id, str):
            raise ValueError("user_id is required for ScopedDB")
        self._client = client
        self._user_id = user_id

    @property
    def user_id(self) -> str:
        return self._user_id

    def table(self, name: str):
        return _ScopedTable(self._client.table(name), self._user_id)


def scoped_client(user_id: str) -> ScopedDB:
    """Return a service-role client strictly isolated to `user_id`."""
    return ScopedDB(service_client, user_id)


def ping() -> bool:
    """Lightweight readiness check: can we reach Supabase?"""
    try:
        service_client.table("transactions").select("id").limit(1).execute()
        return True
    except Exception:
        return False
