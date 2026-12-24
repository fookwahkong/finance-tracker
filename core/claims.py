"""Pure, DB-free settlement math for shared-expense claims.

A claim's effect at settle reduces to subtracting `min(received, expected)`
from both the claim category's spending and from income, in the debit's month.
Gift income (variance > 0) and absorbed shortfall (variance < 0) emerge from
the residual real rows. See docs/superpowers/specs/2026-06-30-shared-expense-claims-design.md.
"""

from decimal import ROUND_HALF_UP, Decimal


def participant_split(
    total: float,
    participant_names: list[str],
    split_mode: str,
    owner_percent: float | None = None,
) -> list[dict]:
    """Return the exact, server-authoritative shares for a new claim."""
    clean_names = [str(name).strip() for name in participant_names]
    name_keys = [name.casefold() for name in clean_names]
    if not clean_names or any(not name for name in clean_names):
        raise ValueError("Add at least one participant name.")
    if "you" in name_keys or len(set(name_keys)) != len(name_keys):
        raise ValueError("Participant names must be unique and cannot be You.")
    if split_mode not in {"equal", "custom"}:
        raise ValueError("Split mode must be equal or custom.")

    total_cents = int((Decimal(str(total)) * 100).quantize(Decimal("1"), rounding=ROUND_HALF_UP))
    if total_cents <= 0:
        raise ValueError("Claim total must be positive.")

    participant_count = len(clean_names)
    if split_mode == "equal":
        # Leftover cent from the integer split goes to the owner (You).
        named_cents_each = total_cents // (participant_count + 1)
        owner_share_percent = 100 / (participant_count + 1)
        named_share_percent = owner_share_percent
        owner_cents = total_cents - (named_cents_each * participant_count)
        named_cents = [named_cents_each] * participant_count
    else:
        if owner_percent is None:
            raise ValueError("A custom split requires your percentage.")
        owner_share_percent = float(owner_percent)
        if not 0 <= owner_share_percent < 100:
            raise ValueError("Your share must be at least 0% and less than 100%.")
        owner_cents = int(
            (Decimal(total_cents) * Decimal(str(owner_share_percent)) / 100).quantize(
                Decimal("1"), rounding=ROUND_HALF_UP
            )
        )
        named_share_percent = (100 - owner_share_percent) / participant_count
        # Owner's cents are exactly the requested percentage; the leftover
        # cent from dividing the remainder goes to a participant instead, so
        # an explicit 0% (or any %) request is honored exactly.
        named_total_cents = total_cents - owner_cents
        named_cents_each = named_total_cents // participant_count
        named_cents = [named_cents_each] * participant_count
        named_cents[-1] += named_total_cents - (named_cents_each * participant_count)

    participants = [
        {
            "name": "You",
            "is_owner": True,
            "share_amount": owner_cents / 100,
            "share_percent": owner_share_percent,
        }
    ]
    participants.extend(
        {
            "name": name,
            "is_owner": False,
            "share_amount": cents / 100,
            "share_percent": named_share_percent,
        }
        for name, cents in zip(clean_names, named_cents)
    )
    return participants


def expected_amount(total: float, my_share: float) -> float:
    from core.money import sub_money

    return sub_money(total, my_share)


def received_total(links: list[dict]) -> float:
    from core.money import sum_money

    return sum_money(link["allocated_amount"] for link in links)


def remaining(expected: float, links: list[dict]) -> float:
    from core.money import sub_money

    return sub_money(expected, received_total(links))


def variance(received: float, expected: float) -> float:
    from core.money import sub_money

    return sub_money(received, expected)


def settlement_amount(expected: float, received: float) -> float:
    from core.money import round_money, to_decimal

    return round_money(min(to_decimal(received), to_decimal(expected)))


def settlement_effects(claim: dict, links: list[dict]) -> dict:
    expected = claim["expected"]
    received = received_total(links)
    var = variance(received, expected)
    return {
        "category": claim.get("category"),
        "category_credit_back": expected,
        "excluded_income": min(received, expected),
        "variance_line": var,
    }


def enrich_claim(claim: dict, links: list[dict], participants: list[dict]) -> dict:
    """Attach per-participant balances and rolled-up received/remaining totals to a claim."""
    from core.money import round_money, sub_money, to_decimal

    enriched = dict(claim)
    if not participants:
        received = received_total(links)
        expected = round_money(to_decimal(claim.get("expected", 0)))
        rem = sub_money(expected, received)
        enriched["links"] = links
        enriched["received"] = received
        enriched["remaining"] = rem
        enriched["overpaid"] = round_money(max(Decimal("0"), -to_decimal(rem)))
        return enriched

    total_expected = Decimal("0")
    total_received = Decimal("0")
    enriched_participants = []
    for participant in participants:
        p_links = [link for link in links if link.get("participant_id") == participant["id"]]
        received = to_decimal(received_total(p_links))
        owed = to_decimal(participant.get("share_amount", 0))
        rem = owed - received
        enriched_participants.append(
            {
                **participant,
                "links": p_links,
                "received": round_money(received),
                "remaining": round_money(rem),
                "overpaid": round_money(max(Decimal("0"), -rem)),
            }
        )
        if not participant.get("is_owner"):
            total_expected += owed
            total_received += received

    owner = next((p for p in participants if p.get("is_owner")), None)
    enriched["participants"] = enriched_participants
    enriched["links"] = links
    enriched["my_share"] = round_money(to_decimal(owner["share_amount"])) if owner else 0.0
    enriched["expected"] = round_money(total_expected)
    enriched["received"] = round_money(total_received)
    enriched["remaining"] = round_money(total_expected - total_received)
    return enriched


def apply_claim_adjustments(
    transactions: list[dict],
    claims: list[dict],
    links: list[dict],
) -> list[dict]:
    """Mirror frontend/src/lib/claims.js:applyClaimAdjustments using Decimal math.

    For any claim (open or settled) with linked repayments:
    - Claimed debit's amount is increased by `min(received, expected)` (reducing spend magnitude).
    - Linked credit's amount is decreased by total `allocated_amount` (floored at 0).
    Returns shallow copies; input dicts are never mutated.
    """
    from core.money import round_money, to_decimal

    if not claims or not links:
        return [dict(tx) for tx in transactions]

    received_by_claim: dict[str, Decimal] = {}
    allocated_by_credit: dict[str, Decimal] = {}
    for link in links:
        cid = link.get("claim_id")
        amt = to_decimal(link.get("allocated_amount", 0))
        if cid:
            received_by_claim[cid] = received_by_claim.get(cid, Decimal("0")) + amt
        credit_id = link.get("credit_tx_id")
        if credit_id:
            allocated_by_credit[credit_id] = allocated_by_credit.get(credit_id, Decimal("0")) + amt

    claim_by_debit = {c["debit_tx_id"]: c for c in claims if c.get("debit_tx_id") and c.get("id")}

    adjusted = []
    for tx in transactions:
        copy = dict(tx)
        tx_id = tx.get("id")
        raw_amt = to_decimal(tx.get("amount", 0))

        claim = claim_by_debit.get(tx_id) if tx_id else None
        if claim is not None:
            received = received_by_claim.get(claim["id"], Decimal("0"))
            expected = to_decimal(claim.get("expected", 0))
            adjustment = min(received, expected)
            if adjustment > 0:
                copy["amount"] = round_money(raw_amt + adjustment)
                if copy.get("foreign_amount") is not None and raw_amt < 0:
                    ratio = to_decimal(copy["amount"]) / raw_amt
                    copy["foreign_amount"] = round_money(
                        to_decimal(copy["foreign_amount"]) * max(Decimal("0"), ratio)
                    )
        elif tx_id and tx_id in allocated_by_credit:
            allocated = allocated_by_credit[tx_id]
            copy["amount"] = round_money(max(Decimal("0"), raw_amt - allocated))

        adjusted.append(copy)
    return adjusted


def summarize_open_claims(
    claims: list[dict],
    links: list[dict],
    participants: list[dict],
) -> dict:
    """Compute open claim count and total remaining SGD owed to the user."""
    from core.money import round_money, to_decimal

    links_by_claim: dict[str, list[dict]] = {}
    for link in links:
        links_by_claim.setdefault(link["claim_id"], []).append(link)
    participants_by_claim: dict[str, list[dict]] = {}
    for p in participants:
        participants_by_claim.setdefault(p["claim_id"], []).append(p)

    open_enriched = []
    total_remaining = Decimal("0")
    for claim in claims:
        if claim.get("status") != "open":
            continue
        item = enrich_claim(
            claim,
            links_by_claim.get(claim["id"], []),
            participants_by_claim.get(claim["id"], []),
        )
        open_enriched.append(item)
        rem = to_decimal(item.get("remaining", 0))
        if rem > 0:
            total_remaining += rem

    return {
        "count": len(open_enriched),
        "remaining_sgd": round_money(total_remaining),
        "claims": open_enriched,
    }
