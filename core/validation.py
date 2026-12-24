from datetime import date, timedelta

from pydantic import ValidationError as PydanticValidationError

from core.fx import FxClient
from core.models import TransactionCreate

MAX_TEXT_LEN = 500
MAX_ITEM_LEN = 200
MIN_DATE = date(2000, 1, 1)
DEFAULT_CATEGORY = "Others"
ALLOWED_CURRENCIES = {"SGD", "CNY"}


class ValidationError(Exception):
    pass


def validate_raw_text(text: str) -> str:
    cleaned = text.strip()
    if not cleaned:
        raise ValidationError("Message is empty.")
    if len(cleaned) > MAX_TEXT_LEN:
        raise ValidationError(f"Message too long (max {MAX_TEXT_LEN} characters).")
    return cleaned


def validate_transaction(data, known_categories: list[str]) -> TransactionCreate:
    try:
        tx = TransactionCreate.model_validate(data)
    except PydanticValidationError as exc:
        raise ValidationError(f"Invalid transaction: {exc}") from exc

    if tx.currency not in ALLOWED_CURRENCIES:
        raise ValidationError(f"Unsupported currency: {tx.currency}")

    from core.money import mul_money, round_money

    if tx.currency == "SGD":
        if tx.amount is None:
            raise ValidationError("Amount is required.")
        tx.amount = round_money(tx.amount)
        tx.foreign_amount = None
    else:
        if tx.foreign_amount is None:
            raise ValidationError("Amount is required.")
        rate = FxClient().rate(tx.currency, "SGD")["rate"]
        tx.foreign_amount = round_money(tx.foreign_amount)
        tx.amount = mul_money(tx.foreign_amount, rate)

    if tx.amount == 0:
        raise ValidationError("Amount cannot be zero.")

    max_date = date.today() + timedelta(days=1)
    if tx.date < MIN_DATE or tx.date > max_date:
        raise ValidationError(f"Date {tx.date.isoformat()} is out of range.")

    item = tx.item.strip()
    if not item:
        raise ValidationError("Item is required.")
    if len(item) > MAX_ITEM_LEN:
        raise ValidationError(f"Item too long (max {MAX_ITEM_LEN} characters).")
    tx.item = item

    cat_clean = (tx.category or "").strip()
    cat_lc = cat_clean.lower()
    if cat_lc == "transfer":
        tx.category = "Transfer"
        tx.tx_type = "transfer"
    elif cat_lc == "investment":
        tx.category = "Investment"
        tx.tx_type = "transfer"
    elif not cat_clean or cat_clean not in known_categories:
        tx.category = DEFAULT_CATEGORY

    return tx
