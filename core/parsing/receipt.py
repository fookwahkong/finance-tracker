"""Claude Vision parser for Telegram receipt photos and bank activity screenshots."""

import base64
import json
import os
import re
from datetime import datetime
from zoneinfo import ZoneInfo

import anthropic

SGT = ZoneInfo("Asia/Singapore")
MODEL = os.environ.get("STATEMENT_VISION_MODEL", "claude-sonnet-5")

_RECEIPT_SYSTEM_PROMPT = """You extract personal finance transactions from a receipt photo or bank-app screenshot.

Return ONLY valid JSON: an array of transaction objects, with no markdown fences or extra prose.

Rules:
1. For a SINGLE store/restaurant receipt (even with many line items), return EXACTLY ONE object representing the grand total paid — NEVER individual line items.
2. For a bank/card activity screenshot listing multiple separate transactions, return one object per transaction row.
3. Each object must have:
   - "date": "YYYY-MM-DD" (default to today's SGT date if not legible)
   - "item": concise shop or merchant name (strip noisy branch codes or card numbers)
   - "currency": "SGD" or "CNY" (default "SGD"; only use "CNY" if clearly ¥ / RMB / CNY)
   - "amount": signed number in SGD if currency is "SGD" (negative for expenses, positive for refunds/incoming); omit or null if currency is "CNY"
   - "foreign_amount": signed number in CNY if currency is "CNY" (negative for expenses); null if "SGD"
   - "category": best match from the provided categories list (or "Others")
   - "source": one of "card", "paynow", "paylah", "cash", "giro" (best guess, default "card")
4. If the user supplied a caption (e.g. "lunch", "CNY", "cash"), honor that context.
5. If the image is not a receipt or financial screenshot, return [].
"""

_FENCE_RE = re.compile(r"^```(?:json)?\s*|\s*```$", re.MULTILINE)


def _extract_json_array(raw: str) -> list[dict]:
    cleaned = _FENCE_RE.sub("", (raw or "").strip()).strip()
    data = json.loads(cleaned)
    if isinstance(data, dict):
        return [data]
    if not isinstance(data, list):
        raise ValueError("Expected JSON array from receipt vision model")
    return [row for row in data if isinstance(row, dict)]


def parse_receipt_image(
    image_bytes: bytes,
    *,
    media_type: str = "image/jpeg",
    categories: list[str] | None = None,
    caption: str = "",
) -> list[dict]:
    """Parse a receipt photo or bank screenshot into 1+ candidate transaction dicts."""
    today = datetime.now(SGT).date().isoformat()
    cats_text = ", ".join(categories or []) or "Others"
    user_prompt = (
        f"Today (Singapore time): {today}\n"
        f"Available categories: {cats_text}\n"
        + (f"User caption: {caption}\n" if caption else "")
        + "Extract the transaction(s) as JSON."
    )

    client = anthropic.Anthropic(api_key=os.environ["ANTHROPIC_API_KEY"])
    b64 = base64.standard_b64encode(image_bytes).decode("ascii")
    response = client.messages.create(
        model=MODEL,
        max_tokens=2048,
        system=_RECEIPT_SYSTEM_PROMPT,
        messages=[
            {
                "role": "user",
                "content": [
                    {
                        "type": "image",
                        "source": {"type": "base64", "media_type": media_type, "data": b64},
                    },
                    {"type": "text", "text": user_prompt},
                ],
            }
        ],
    )
    text = "".join(b.text for b in response.content if getattr(b, "type", None) == "text")
    return _extract_json_array(text)
