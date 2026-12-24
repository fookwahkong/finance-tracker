"""Claude tool-use loop for the read-only personal finance AI agent.

Transport-agnostic: called by both the web chat router (client-held history,
RLS Supabase client) and Telegram webhook (stateless single-turn, ScopedDB).
"""

import json
import os
from datetime import datetime
from zoneinfo import ZoneInfo

import anthropic

from core.agent.tools import TOOLS

MODEL = os.environ.get("AGENT_CLAUDE_MODEL", "claude-sonnet-5")
MAX_TOOL_ITERATIONS = 8
INVESTMENT_TOOLS = frozenset({"analyze_stock", "get_portfolio_holdings"})

_SYSTEM = (
    "You are a helpful assistant inside a Singapore-based personal finance app. "
    "Answer questions about the user's spending, budgets, accounts, net worth, "
    "shared-expense claims, individual transactions, recurring bills, travel trips, "
    "savings goals, and investment portfolio. Always call a tool to look up real "
    "numbers instead of guessing or recalling from earlier in the conversation. "
    "All monetary summaries are in SGD (with US stocks shown in both USD and SGD "
    "when FX is available), and spending/budget/travel totals are claim-adjusted by "
    "default (you may mention raw totals and claim adjustments when relevant). "
    'When the user references a relative date ("this month", "yesterday", "last week", '
    '"today"), resolve it against the Singapore date given at the start of the '
    "conversation. Format replies in concise markdown — bold for key figures, "
    "bullet lists for multiple items — and keep prose tight, no filler. "
    "Whenever you discuss individual stocks or investment portfolio performance, "
    'end with a brief "Not financial advice." note.'
)

_RATE_LIMIT_REPLY = "I'm rate-limited right now — try again tomorrow."
_ITERATIONS_EXCEEDED_REPLY = "I wasn't able to finish that within the allowed number of steps — try asking something narrower."
_NFA_NOTE = "\n\n_Not financial advice._"

_client = anthropic.Anthropic(api_key=os.environ["ANTHROPIC_API_KEY"])


def _tool_specs() -> list[dict]:
    return [
        {"name": name, "description": tool["description"], "input_schema": tool["input_schema"]}
        for name, tool in TOOLS.items()
    ]


def _block_to_dict(block) -> dict:
    if block.type == "text":
        return {"type": "text", "text": block.text}
    if block.type == "thinking":
        return {"type": "thinking", "thinking": block.thinking, "signature": block.signature}
    if block.type == "redacted_thinking":
        return {"type": "redacted_thinking", "data": block.data}
    return {"type": "tool_use", "id": block.id, "name": block.name, "input": block.input}


def _reply_text(content_blocks: list[dict]) -> str:
    return "".join(b["text"] for b in content_blocks if b["type"] == "text")


def _now_sgt() -> datetime:
    return datetime.now(ZoneInfo("Asia/Singapore"))


def _with_date_context(message: str) -> str:
    now = _now_sgt()
    context = (
        f"(Context: today is {now.strftime('%A, %Y-%m-%d %H:%M')} Singapore time (UTC+8). "
        'Resolve relative dates like "this month", "last week", or "today" against this date.)'
    )
    return f"{context}\n\n{message}"


def _execute_tool(db, name: str, tool_input: dict):
    tool = TOOLS.get(name)
    if tool is None:
        return {"error": f"Unknown tool: {name}"}
    try:
        return tool["run"](db, **(tool_input or {}))
    except Exception as exc:
        return {"error": f"Tool {name} failed: {exc}"}


def run_agent_turn(db, message: str, history: list[dict]) -> dict:
    if not history:
        message = _with_date_context(message)
    messages = [*history, {"role": "user", "content": message}]
    used_investment_tool = False

    for _ in range(MAX_TOOL_ITERATIONS):
        try:
            response = _client.messages.create(
                model=MODEL,
                max_tokens=1024,
                system=_SYSTEM,
                tools=_tool_specs(),
                messages=messages,
            )
        except anthropic.APIStatusError:
            return {"reply": _RATE_LIMIT_REPLY, "history": history}

        content = [_block_to_dict(b) for b in response.content]
        messages.append({"role": "assistant", "content": content})

        if response.stop_reason != "tool_use":
            reply = _reply_text(content)
            if used_investment_tool and "not financial advice" not in reply.lower():
                reply = f"{reply.rstrip()}{_NFA_NOTE}"
            return {"reply": reply, "history": messages}

        tool_results = []
        for block in content:
            if block["type"] != "tool_use":
                continue
            if block["name"] in INVESTMENT_TOOLS:
                used_investment_tool = True
            result = _execute_tool(db, block["name"], block["input"])
            tool_results.append(
                {
                    "type": "tool_result",
                    "tool_use_id": block["id"],
                    "content": json.dumps(result, default=str),
                }
            )
        messages.append({"role": "user", "content": tool_results})

    return {"reply": _ITERATIONS_EXCEEDED_REPLY, "history": messages}
