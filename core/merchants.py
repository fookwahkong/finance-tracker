"""Merchant preference memory, normalization, deduplication, and 3-state reconciliation.

Pure deterministic normalization handles noisy Singapore bank / Apple Pay / statement
merchant strings (e.g. `GRAB*A-123456 SINGAPORE SG`, `FAIRPRICE FINEST 0123`,
`PAYNOW-FAST TO COFFEE BEAN (MOBILE ending 3348)`).

All DB helpers fail open when `merchant_rules` has not yet been migrated so
existing flows keep working seamlessly before applying `db/012_merchant_rules.sql`.
"""

import re
from collections import Counter, defaultdict
from datetime import date, datetime, timezone

from core.money import round_money, sub_money

_SKIP_LEARN_CATEGORIES = frozenset({"", "others", "uncategorized"})

_LEADING_PREFIXES_RE = re.compile(
    r"^(?:paynow(?:-fast)?|paylah!?|fast\s+payment|nets\s*qr|nets|dbs|posb|uob|ocbc)\s*(?:to|from|transfer)?\s*[:\-]?\s*",
    re.IGNORECASE,
)
_PAREN_DETAIL_RE = re.compile(r"\([^)]*\)")
# e.g. GRAB*A-12345678 or GRAB*123456 -> GRAB
_STAR_ORDER_REF_RE = re.compile(r"\*[a-z0-9\-]{4,}\b", re.IGNORECASE)
_COUNTRY_DATE_TAIL_RE = re.compile(
    r"(?:\s+(?:singapore|sgp|sg))+(?:\s+\d{1,2}[a-z]{3})?\s*$",
    re.IGNORECASE,
)
_CORP_SUFFIX_RE = re.compile(
    r"\b(?:pte\.?\s*ltd\.?|private\s+limited|s\s*pte\s*ltd|ltd\.?|inc\.?|co\.?)\b",
    re.IGNORECASE,
)
_UNIT_OR_HASH_RE = re.compile(r"#\d{1,3}-\d{1,4}\b")
_LONG_REF_TOKEN_RE = re.compile(
    r"\b(?=[a-z0-9\-]*\d)(?=[a-z0-9\-]*[a-z])[a-z0-9\-]{8,}\b|\b\d{4,}\b", re.IGNORECASE
)
_NON_ALNUM_RE = re.compile(r"[^a-z0-9]+")


def is_missing_table_error(exc: Exception) -> bool:
    msg = str(exc).lower()
    return any(
        code in msg for code in ("42p01", "pgrst205", "does not exist", "could not find the table")
    )


def normalize_merchant(raw: str | None) -> str:
    """Reduce a noisy merchant/payee string to a canonical lowercase lookup key."""
    text = str(raw or "").strip()
    if not text:
        return ""

    text = _PAREN_DETAIL_RE.sub(" ", text)
    # Strip repeated bank prefixes (e.g. "DBS PAYNOW TO ...")
    for _ in range(2):
        cleaned = _LEADING_PREFIXES_RE.sub("", text).strip()
        if cleaned == text:
            break
        text = cleaned

    text = _STAR_ORDER_REF_RE.sub(" ", text)
    text = _UNIT_OR_HASH_RE.sub(" ", text)
    text = _COUNTRY_DATE_TAIL_RE.sub("", text)
    text = _CORP_SUFFIX_RE.sub(" ", text)
    text = _LONG_REF_TOKEN_RE.sub(" ", text)
    text = _NON_ALNUM_RE.sub(" ", text.lower()).strip()

    # Drop trailing short numeric branch codes (e.g. "fairprice 042" -> "fairprice")
    tokens = text.split()
    while len(tokens) > 1 and tokens[-1].isdigit():
        tokens.pop()
    return " ".join(tokens)[:120]


def _meaningful_tokens(norm_key: str) -> set[str]:
    return {t for t in norm_key.split() if len(t) >= 3}


def _keys_similar(key_a: str, key_b: str) -> bool:
    if not key_a or not key_b:
        return False
    if key_a == key_b:
        return True
    if len(key_a) >= 4 and len(key_b) >= 4 and (key_a in key_b or key_b in key_a):
        return True
    toks_a = _meaningful_tokens(key_a)
    toks_b = _meaningful_tokens(key_b)
    return bool(toks_a and toks_b and (toks_a & toks_b))


def match_merchant_rule(raw_merchant: str | None, rules: list[dict]) -> dict | None:
    """Resolve `raw_merchant` against `rules`: exact normalized key first, then longest contains."""
    key = normalize_merchant(raw_merchant)
    if not key or not rules:
        return None

    # Pass 1: exact match on normalized merchant_key
    for rule in rules:
        rkey = str(rule.get("merchant_key") or "").strip().lower()
        if rkey and rkey == key:
            return rule

    # Pass 2: longest substring/prefix match (contains rules, or exact keys embedded as whole phrase)
    best_rule = None
    best_len = 0
    padded_key = f" {key} "
    for rule in rules:
        rkey = str(rule.get("merchant_key") or "").strip().lower()
        if len(rkey) < 3:
            continue
        match_type = rule.get("match_type") or "exact"
        matched = False
        if match_type == "contains":
            matched = rkey in key
        else:
            # Allow clean word-boundary containment (e.g. rule "fairprice" matches "fairprice finest")
            matched = f" {rkey} " in padded_key
        if matched and len(rkey) > best_len:
            best_len = len(rkey)
            best_rule = rule

    return best_rule


def _parse_iso_date(val) -> date | None:
    text = str(val or "")[:10]
    if len(text) != 10:
        return None
    try:
        return date.fromisoformat(text)
    except ValueError:
        return None


def find_duplicate_transaction(
    candidate: dict,
    existing_txs: list[dict],
    *,
    day_window: int = 1,
) -> dict | None:
    """Return an existing transaction if `candidate` looks like a cross-channel duplicate.

    Matches non-transfer rows within `±day_window` days with identical SGD amount
    (< S$0.01 delta) and similar normalized merchant names.
    """
    cand_date = _parse_iso_date(candidate.get("date"))
    cand_amt = round_money(candidate.get("amount", 0))
    cand_key = normalize_merchant(candidate.get("item"))
    if cand_date is None or cand_amt == 0:
        return None

    for tx in existing_txs:
        if tx.get("tx_type") == "transfer":
            continue
        tx_date = _parse_iso_date(tx.get("date"))
        if tx_date is None or abs((cand_date - tx_date).days) > day_window:
            continue
        tx_amt = round_money(tx.get("amount", 0))
        if abs(tx_amt - cand_amt) >= 0.01:
            continue
        tx_key = normalize_merchant(tx.get("item"))
        if _keys_similar(cand_key, tx_key) or (
            cand_date == tx_date and not cand_key and not tx_key
        ):
            return tx
    return None


def reconcile_statement_rows(
    statement_rows: list[dict],
    existing_txs: list[dict],
    *,
    day_window: int = 3,
) -> list[dict]:
    """Classify each statement row into `matched`, `discrepancy`, or `missing`.

    Greedy 1-to-1 matching against existing non-transfer ledger rows within `±day_window` days:
    - `matched`: same sign, exact amount (< S$0.01), and similar merchant (or exact same date + exact amount)
    - `discrepancy`: same sign, similar merchant within `±day_window` days, but different amount (for dispute review)
    - `missing`: no match in existing ledger
    """
    pool = [tx for tx in existing_txs if tx.get("tx_type") != "transfer"]
    used_ids: set[str] = set()
    statuses: list[dict | None] = [None] * len(statement_rows)

    def _tx_summary(tx: dict) -> dict:
        return {
            "id": tx.get("id"),
            "date": str(tx.get("date") or "")[:10],
            "item": tx.get("item"),
            "amount": round_money(tx.get("amount", 0)),
            "category": tx.get("category"),
            "source": tx.get("source"),
        }

    # Pass 1: exact amount matches (preferring closest date + merchant similarity)
    for idx, row in enumerate(statement_rows):
        row_date = _parse_iso_date(row.get("date"))
        row_amt = round_money(row.get("amount", 0))
        row_key = normalize_merchant(row.get("item"))
        if row_date is None:
            continue

        best_tx = None
        best_score = -1
        for tx in pool:
            tid = str(tx.get("id") or id(tx))
            if tid in used_ids:
                continue
            tx_date = _parse_iso_date(tx.get("date"))
            if tx_date is None:
                continue
            day_diff = abs((row_date - tx_date).days)
            if day_diff > day_window:
                continue
            tx_amt = round_money(tx.get("amount", 0))
            if abs(tx_amt - row_amt) >= 0.01:
                continue
            tx_key = normalize_merchant(tx.get("item"))
            similar = _keys_similar(row_key, tx_key)
            if not similar and day_diff > 0:
                continue
            score = (10 if similar else 2) + (day_window - day_diff)
            if score > best_score:
                best_score = score
                best_tx = tx

        if best_tx is not None:
            used_ids.add(str(best_tx.get("id") or id(best_tx)))
            statuses[idx] = {
                "reconcile_status": "matched",
                "matched_tx": _tx_summary(best_tx),
                "amount_delta": 0.0,
            }

    # Pass 2: amount discrepancies (same sign + similar merchant within ±day_window, different amount)
    for idx, row in enumerate(statement_rows):
        if statuses[idx] is not None:
            continue
        row_date = _parse_iso_date(row.get("date"))
        row_amt = round_money(row.get("amount", 0))
        row_key = normalize_merchant(row.get("item"))
        if row_date is None or not row_key:
            continue

        best_tx = None
        best_diff = day_window + 1
        for tx in pool:
            tid = str(tx.get("id") or id(tx))
            if tid in used_ids:
                continue
            tx_date = _parse_iso_date(tx.get("date"))
            if tx_date is None:
                continue
            day_diff = abs((row_date - tx_date).days)
            if day_diff > day_window:
                continue
            tx_amt = round_money(tx.get("amount", 0))
            if (tx_amt < 0) != (row_amt < 0):
                continue
            tx_key = normalize_merchant(tx.get("item"))
            if not _keys_similar(row_key, tx_key):
                continue
            if day_diff < best_diff:
                best_diff = day_diff
                best_tx = tx

        if best_tx is not None:
            used_ids.add(str(best_tx.get("id") or id(best_tx)))
            tx_amt = round_money(best_tx.get("amount", 0))
            statuses[idx] = {
                "reconcile_status": "discrepancy",
                "matched_tx": _tx_summary(best_tx),
                "amount_delta": sub_money(row_amt, tx_amt),
            }

    out = []
    for idx, row in enumerate(statement_rows):
        info = statuses[idx] or {
            "reconcile_status": "missing",
            "matched_tx": None,
            "amount_delta": 0.0,
        }
        out.append({**row, **info})
    return out


def seed_rules_from_history(
    transactions: list[dict],
    existing_rules: list[dict],
    *,
    min_occurrences: int = 2,
) -> list[dict]:
    """Derive new merchant rules from repeated historical transactions (majority category).

    Requires at least `min_occurrences` (default 2) so one-off manual notes like
    "Throw ball shop for prize" don't clutter Shop Memory, while still allowing
    repeat bank transfers (e.g. YOU TECHNOLOGIES GROUP -> Transfer, SYFE -> Investment).
    """
    existing_keys = {str(r.get("merchant_key") or "").strip().lower() for r in existing_rules}
    by_key: dict[str, list[dict]] = defaultdict(list)

    for tx in transactions:
        # Skip synthetic internal transfers with generic label; keep bank-ingested Transfer/Investment merchants.
        if tx.get("source") == "transfer":
            continue
        cat = str(tx.get("category") or "").strip()
        if cat.lower() in _SKIP_LEARN_CATEGORIES:
            continue
        key = normalize_merchant(tx.get("item"))
        if not key or key in existing_keys:
            continue
        by_key[key].append(tx)

    seeded = []
    for key, rows in sorted(by_key.items()):
        if len(rows) < min_occurrences:
            continue
        # Sort newest first so tie-breaks prefer latest category & display name
        rows_sorted = sorted(rows, key=lambda r: str(r.get("date") or ""), reverse=True)
        cat_counts = Counter(str(r["category"]).strip() for r in rows_sorted)
        best_count = max(cat_counts.values())
        top_cats = {c for c, n in cat_counts.items() if n == best_count}
        chosen_cat = next(
            str(r["category"]).strip()
            for r in rows_sorted
            if str(r["category"]).strip() in top_cats
        )

        acct_ids = [r["account_id"] for r in rows_sorted if r.get("account_id")]
        chosen_acct = Counter(acct_ids).most_common(1)[0][0] if acct_ids else None
        display_name = str(rows_sorted[0].get("item") or "").strip() or None

        seeded.append(
            {
                "merchant_key": key,
                "match_type": "exact",
                "display_name": display_name,
                "category": chosen_cat,
                "default_account_id": chosen_acct,
                "hit_count": len(rows),
            }
        )
    return seeded


def count_merchant_occurrences(db, item: str) -> int:
    """Count how many transactions in `db` share `item`'s normalized merchant key."""
    key = normalize_merchant(item)
    if not key:
        return 0
    try:
        rows = db.table("transactions").select("id,item,source").execute().data or []
    except Exception:
        return 0
    return sum(
        1
        for r in rows
        if r.get("source") != "transfer" and normalize_merchant(r.get("item")) == key
    )


# ── DB Helpers (fail-open if db/012_merchant_rules.sql not yet applied) ───────


def load_merchant_rules(db) -> tuple[list[dict], bool]:
    """Return `(rules, migrated)` for the user's `db` client."""
    try:
        rows = (
            db.table("merchant_rules").select("*").order("updated_at", desc=True).execute().data
            or []
        )
        return rows, True
    except Exception as exc:
        if is_missing_table_error(exc):
            return [], False
        raise


def learn_merchant_rule(
    db,
    *,
    item: str,
    category: str | None,
    account_id: str | None = None,
    display_name: str | None = None,
) -> dict | None:
    """Silently upsert a merchant rule from a user's manual creation or edit."""
    cat = str(category or "").strip()
    if cat.lower() in _SKIP_LEARN_CATEGORIES:
        return None
    key = normalize_merchant(item)
    if not key:
        return None

    now_iso = datetime.now(timezone.utc).isoformat()
    clean_display = (display_name if display_name is not None else item).strip() or None

    try:
        existing_rows = (
            db.table("merchant_rules").select("*").eq("merchant_key", key).limit(1).execute().data
            or []
        )
        if existing_rows:
            cur = existing_rows[0]
            payload = {
                "category": cat,
                "display_name": clean_display or cur.get("display_name"),
                "hit_count": int(cur.get("hit_count") or 0) + 1,
                "updated_at": now_iso,
            }
            if account_id is not None:
                payload["default_account_id"] = account_id
            res = db.table("merchant_rules").update(payload).eq("id", cur["id"]).execute()
            return res.data[0] if res.data else {**cur, **payload}

        payload = {
            "merchant_key": key,
            "match_type": "exact",
            "display_name": clean_display,
            "category": cat,
            "default_account_id": account_id,
            "hit_count": 1,
            "updated_at": now_iso,
        }
        res = db.table("merchant_rules").insert(payload).execute()
        return res.data[0] if res.data else payload
    except Exception as exc:
        if is_missing_table_error(exc):
            return None
        return None


def find_similar_transactions(
    db,
    *,
    merchant_key: str,
    exclude_tx_id: str | None = None,
    target_category: str | None = None,
    target_account_id: str | None = None,
    match_type: str = "exact",
) -> list[dict]:
    """Find other non-transfer transactions matching `merchant_key` that differ from target."""
    if not merchant_key:
        return []
    rows = (
        db.table("transactions").select("id,item,category,account_id,tx_type").execute().data or []
    )
    matches = []
    padded_rule = f" {merchant_key} "
    for tx in rows:
        if tx.get("tx_type") == "transfer":
            continue
        if exclude_tx_id and tx.get("id") == exclude_tx_id:
            continue
        tx_key = normalize_merchant(tx.get("item"))
        if not tx_key:
            continue
        is_match = (
            merchant_key in tx_key
            if match_type == "contains"
            else (tx_key == merchant_key or padded_rule in f" {tx_key} ")
        )
        if not is_match:
            continue

        needs_cat = bool(target_category) and tx.get("category") != target_category
        needs_acct = bool(target_account_id) and not tx.get("account_id")
        if needs_cat or needs_acct:
            matches.append(tx)
    return matches
