"""Canonical Decimal arithmetic for all monetary and portfolio calculations.

Postgres already stores financial columns as exact `numeric`. Converting through
binary `float` introduces penny drift (e.g. `0.1 + 0.2 == 0.30000000000000004`).
All aggregations, FX conversions, splits, and cost-basis calculations go through
these helpers with explicit `ROUND_HALF_UP` rounding before serializing to JSON.
"""

from collections.abc import Iterable
from decimal import ROUND_HALF_UP, Decimal

_CENT = Decimal("0.01")
_QTY_UNIT = Decimal("0.000001")
_ZERO = Decimal("0")


def to_decimal(value: int | float | str | Decimal | None) -> Decimal:
    if value is None:
        return _ZERO
    if isinstance(value, Decimal):
        return value
    return Decimal(str(value))


def round_money(value: int | float | str | Decimal) -> float:
    return float(to_decimal(value).quantize(_CENT, rounding=ROUND_HALF_UP))


def sum_money(values: Iterable[int | float | str | Decimal]) -> float:
    total = sum((to_decimal(v) for v in values), _ZERO)
    return float(total.quantize(_CENT, rounding=ROUND_HALF_UP))


def sub_money(a: int | float | str | Decimal, b: int | float | str | Decimal) -> float:
    return float((to_decimal(a) - to_decimal(b)).quantize(_CENT, rounding=ROUND_HALF_UP))


def mul_money(a: int | float | str | Decimal, b: int | float | str | Decimal) -> float:
    return float((to_decimal(a) * to_decimal(b)).quantize(_CENT, rounding=ROUND_HALF_UP))


def round_qty(value: int | float | str | Decimal) -> float:
    return float(to_decimal(value).quantize(_QTY_UNIT, rounding=ROUND_HALF_UP))
