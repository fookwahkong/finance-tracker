import re
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

# Supported bank alert email formats (deterministic regex first, safe LLM fallback available):
#
# 1. Transfer out (PayNow / PayLah! / Scan & Pay) — money leaving, e.g.:
#       Date & Time:    20 Jun 22:11 (SGT)
#       Amount:         SGD47.00
#       To:             CHXX WEX LX DAXX (MOBILE ending 3348)
#    The "To:" value is the payee; any trailing "(MOBILE ending ...)" is dropped.
#
# 2. GIRO deduction — money leaving, e.g.:
#       Date and Time:    23 Jun 17:30 (SGT)
#       Paying to:        SYFE PTE. LTD. 8 CROSS STREET #21-01 ...
#       Payment amount:   SGD 133.73
#
# 3. Received via PayNow — money coming in, narrative form, e.g.:
#       You have received SGD 116.15 via PayNow on 06 Jun 2026 00:05 SGT.
#       From: CHUA WEN LI DANA
#    The "From:" value is the payer.
#
# 4. Card transaction alert — money leaving on debit/credit card, e.g.:
#       Transaction Amount: SGD 24.50
#       Merchant:           FAIRPRICE FINEST
#       Date & Time:        20 Jun 2026 14:10 (SGT)
#    or narrative: "A transaction of SGD 24.50 was made at FAIRPRICE FINEST on 20 Jun 2026."

SGT = ZoneInfo("Asia/Singapore")

_AMOUNT_RE = re.compile(r"Amount:\s*SGD\s*([\d,]+\.\d{2})", re.IGNORECASE)
_DATE_RE = re.compile(r"Date\s*&\s*Time:\s*(\d{1,2}\s+[A-Za-z]+(?:\s+\d{4})?)\s+\d{1,2}:\d{2}")
_MERCHANT_RE = re.compile(r"^\s*To:\s*(.+?)(?:\s*\(.*\))?$", re.MULTILINE)

_GIRO_AMOUNT_RE = re.compile(r"Payment amount:\s*SGD\s*([\d,]+\.\d{2})", re.IGNORECASE)
_GIRO_DATE_RE = re.compile(r"Date and Time:\s*(\d{1,2}\s+[A-Za-z]+(?:\s+\d{4})?)\s+\d{1,2}:\d{2}")
_GIRO_MERCHANT_RE = re.compile(r"Paying to:\s*(.+)")

_RECEIVED_AMOUNT_RE = re.compile(r"received\s*SGD\s*([\d,]+\.\d{2})", re.IGNORECASE)
_RECEIVED_DATE_RE = re.compile(r"on\s+(\d{1,2}\s+[A-Za-z]+\s+\d{4})")
_RECEIVED_MERCHANT_RE = re.compile(r"From:\s*(.+)")

_CARD_AMOUNT_RE = re.compile(
    r"(?:Transaction\s+Amount|Amount\s+Charged|transaction\s+of|charged|spent)\s*:?\s*SGD\s*([\d,]+\.\d{2})",
    re.IGNORECASE,
)
_CARD_MERCHANT_RE = re.compile(
    r"(?:^\s*(?:Merchant|At|Location)\s*:\s*(.+?)$|\bat\s+([A-Z0-9][^\n.]{1,80}?)\s+on\s+\d{1,2}\s+[A-Za-z]+)",
    re.IGNORECASE | re.MULTILINE,
)
_CARD_DATE_RE = re.compile(
    r"(?:Date(?:\s*(?:&|and)\s*Time)?\s*:\s*|on\s+)(\d{1,2}\s+[A-Za-z]+(?:\s+\d{4})?)",
    re.IGNORECASE,
)

# Heuristic gate so LLM fallback only runs on plausible transaction alert emails.
_ALERT_SIGNAL_RE = re.compile(
    r"(?:SGD|S\$|CNY|RMB)\s*[\d,]+\.\d{2}|(?:charged|debited|credited|transferred|paid|spent|received).{0,40}[\d,]+\.\d{2}",
    re.IGNORECASE | re.DOTALL,
)


def _today_sgt() -> date:
    return datetime.now(SGT).date()


def _to_date(captured: str, has_year: bool, *, reference_date: date | None = None) -> str:
    text = captured.strip()
    if has_year or re.search(r"\b\d{4}\b", text):
        parsed = datetime.strptime(text, "%d %b %Y").date()
        return parsed.isoformat()

    ref = reference_date or _today_sgt()
    # Handle Dec 31 -> Jan 1 year boundary: if a yearless date lands >7 days
    # in the future (e.g. "31 Dec" parsed on 1 Jan), roll back to previous year.
    try:
        parsed = datetime.strptime(f"{text} {ref.year}", "%d %b %Y").date()
    except ValueError:
        # Handle Feb 29 on a non-leap year by stepping back a year.
        parsed = datetime.strptime(f"{text} {ref.year - 1}", "%d %b %Y").date()
    if parsed > ref + timedelta(days=7):
        parsed = parsed.replace(year=parsed.year - 1)
    return parsed.isoformat()


def parse(body: str, *, reference_date: date | None = None) -> dict:
    if _RECEIVED_AMOUNT_RE.search(body):
        return _parse(
            body,
            _RECEIVED_AMOUNT_RE,
            _RECEIVED_DATE_RE,
            _RECEIVED_MERCHANT_RE,
            fmt="received",
            direction="in",
            date_has_year=True,
            reference_date=reference_date,
        )
    if _GIRO_AMOUNT_RE.search(body):
        return _parse(
            body,
            _GIRO_AMOUNT_RE,
            _GIRO_DATE_RE,
            _GIRO_MERCHANT_RE,
            fmt="giro",
            direction="out",
            date_has_year=False,
            reference_date=reference_date,
        )
    if _MERCHANT_RE.search(body) and _AMOUNT_RE.search(body):
        return _parse(
            body,
            _AMOUNT_RE,
            _DATE_RE,
            _MERCHANT_RE,
            fmt="transfer",
            direction="out",
            date_has_year=False,
            reference_date=reference_date,
        )
    if _CARD_AMOUNT_RE.search(body) and _CARD_MERCHANT_RE.search(body):
        return _parse_card(body, reference_date=reference_date)
    return _parse(
        body,
        _AMOUNT_RE,
        _DATE_RE,
        _MERCHANT_RE,
        fmt="transfer",
        direction="out",
        date_has_year=False,
        reference_date=reference_date,
    )


def _parse_card(body: str, *, reference_date: date | None = None) -> dict:
    amount_m = _CARD_AMOUNT_RE.search(body)
    merchant_m = _CARD_MERCHANT_RE.search(body)
    date_m = _CARD_DATE_RE.search(body)

    merchant = None
    if merchant_m:
        merchant = (merchant_m.group(1) or merchant_m.group(2) or "").strip()

    missing = [
        name
        for name, val in [("amount", amount_m), ("merchant", merchant), ("date", date_m)]
        if not val
    ]
    if missing:
        raise ValueError(f"Could not extract {', '.join(missing)} from email body")

    return {
        "merchant": merchant,
        "amount": float(amount_m.group(1).replace(",", "")),
        "date": _to_date(date_m.group(1), False, reference_date=reference_date),
        "format": "card",
        "direction": "out",
    }


def _parse(
    body,
    amount_re,
    date_re,
    merchant_re,
    fmt: str,
    direction: str,
    date_has_year: bool,
    *,
    reference_date: date | None = None,
) -> dict:
    amount_m = amount_re.search(body)
    merchant_m = merchant_re.search(body)
    date_m = date_re.search(body)

    missing = [
        name
        for name, m in [("amount", amount_m), ("merchant", merchant_m), ("date", date_m)]
        if m is None
    ]
    if missing:
        raise ValueError(f"Could not extract {', '.join(missing)} from email body")

    return {
        "merchant": merchant_m.group(1).strip(),
        "amount": float(amount_m.group(1).replace(",", "")),
        "date": _to_date(date_m.group(1), date_has_year, reference_date=reference_date),
        "format": fmt,
        "direction": direction,
    }


def parse_with_llm_fallback(
    body: str,
    categories: list[str] | None = None,
    *,
    reference_date: date | None = None,
) -> dict:
    """Try deterministic regex parsers first; fall back to LLM only for plausible bank alerts."""
    try:
        return parse(body, reference_date=reference_date)
    except ValueError:
        if not _ALERT_SIGNAL_RE.search(body or ""):
            raise

    from core.parsing import parse_transaction

    snippet = (body or "").strip()[:1200]
    parsed = parse_transaction(snippet, categories or [])
    item = str(parsed.get("item") or "").strip()
    amt = parsed.get("amount")
    if not item or amt is None or float(amt) == 0:
        raise ValueError("LLM fallback could not extract a valid bank transaction")

    val = float(amt)
    return {
        "merchant": item,
        "amount": abs(val),
        "date": parsed.get("date") or (reference_date or _today_sgt()).isoformat(),
        "format": parsed.get("source") or "card",
        "direction": "in" if val > 0 else "out",
        "category": parsed.get("category"),
        "currency": parsed.get("currency") or "SGD",
        "foreign_amount": parsed.get("foreign_amount"),
    }
