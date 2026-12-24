"""Phone widget summary endpoint authenticated via revocable `widget:read` API tokens."""

from fastapi import APIRouter, Depends

from backend.deps import require_api_token
from core.db import scoped_client
from core.widget import compute_widget_summary

router = APIRouter()


@router.get("/summary")
def widget_summary(
    token_info: dict = Depends(require_api_token("widget:read", rate_limit_per_min=60)),
):
    db = scoped_client(token_info["user_id"])
    return compute_widget_summary(db)
