import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { sendAgentChat } from "../api/agent";
import { useModalFocus } from "../hooks/useModalFocus";

export default function AssistantWidget({
  open: controlledOpen,
  onOpenChange,
  hideTrigger = false,
}) {
  const [internalOpen, setInternalOpen] = useState(false);
  const isControlled = controlledOpen !== undefined;
  const open = isControlled ? controlledOpen : internalOpen;
  const setOpen = (next) => {
    const val = typeof next === "function" ? next(open) : next;
    if (!isControlled) setInternalOpen(val);
    onOpenChange?.(val);
  };

  const [input, setInput] = useState("");
  const [messages, setMessages] = useState([]);
  const [history, setHistory] = useState([]);
  const [loading, setLoading] = useState(false);
  const dialogRef = useRef(null);
  const inputRef = useRef(null);

  useModalFocus(dialogRef, inputRef, () => setOpen(false), { open });

  useEffect(() => {
    const onKey = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((v) => !v);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  });

  const QUICK_PROMPTS = [
    "What's my net worth?",
    "How much did I spend this month?",
    "Who owes me money?",
    "Which bills are due or overdue?",
    "Summarize my trips",
  ];

  async function submitMessage(rawText) {
    const text = rawText.trim();
    if (!text || loading) return;
    setMessages((m) => [...m, { role: "user", text }]);
    setInput("");
    setLoading(true);
    try {
      const result = await sendAgentChat(text, history);
      setHistory(result.history);
      setMessages((m) => [...m, { role: "assistant", text: result.reply }]);
    } catch (err) {
      const rateLimited = err.status === 429;
      setMessages((m) => [
        ...m,
        {
          role: "assistant",
          text: rateLimited ? "Rate limited — try again tomorrow." : "Something went wrong. Try again.",
          kind: rateLimited ? "rate-limited" : "error",
        },
      ]);
    } finally {
      setLoading(false);
    }
  }

  async function send(e) {
    e.preventDefault();
    await submitMessage(input);
  }

  return (
    <>
      {!hideTrigger && (
        <button
          type="button"
          className="cmd-trigger"
          aria-label={open ? "Close assistant" : "Open assistant"}
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          <svg width="16" height="16" viewBox="0 0 20 20" fill="none" aria-hidden="true">
            <path d="M10 2.5l1.9 4.7 4.6 1.8-4.6 1.8L10 15.5l-1.9-4.7-4.6-1.8 4.6-1.8L10 2.5z" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
          </svg>
          <span className="cmd-trigger-label">Ask assistant</span>
          <kbd className="cmd-kbd">⌘K</kbd>
        </button>
      )}
      {open && createPortal(
        <div className="modal-backdrop" role="presentation" onMouseDown={() => setOpen(false)}>
          <div
            ref={dialogRef}
            className="modal-panel assistant-sheet"
            role="dialog"
            aria-modal="true"
            aria-label="Finance assistant"
            onMouseDown={(e) => e.stopPropagation()}
          >
            <div className="modal-head">
              <div>
                <div className="modal-title">Finance Assistant</div>
                <div className="modal-sub">Ask about spending, budgets, net worth, accounts, claims, bills, trips, or holdings.</div>
              </div>
              <button
                type="button"
                className="btn btn-ghost btn-icon"
                aria-label="Close assistant"
                onClick={() => setOpen(false)}
              >
                ×
              </button>
            </div>
            <div className="assistant-messages">
              {messages.length === 0 && (
                <div className="empty" style={{ margin: "auto" }}>
                  <div className="empty-title">Ask anything about your finances</div>
                  <div className="empty-desc">All numbers are live and in SGD, with shared claims factored in.</div>
                  <div className="assistant-prompts">
                    {QUICK_PROMPTS.map((prompt) => (
                      <button
                        key={prompt}
                        type="button"
                        className="assistant-prompt-chip"
                        onClick={() => submitMessage(prompt)}
                        disabled={loading}
                      >
                        {prompt}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              {messages.map((m, i) => (
                <div
                  key={i}
                  className={`assistant-msg assistant-msg-${m.role}${m.kind ? ` assistant-msg-${m.kind}` : ""}`}
                >
                  {m.role === "assistant" ? (
                    <ReactMarkdown remarkPlugins={[remarkGfm]}>{m.text}</ReactMarkdown>
                  ) : (
                    m.text
                  )}
                </div>
              ))}
              {loading && <div className="assistant-msg assistant-msg-assistant assistant-msg-loading">…</div>}
            </div>
            <form className="assistant-input-row" onSubmit={send}>
              <input
                ref={inputRef}
                className="input"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                placeholder="Ask about your finances…"
                aria-label="Ask about your finances"
                disabled={loading}
              />
              <button type="submit" className="btn btn-primary" disabled={loading || !input.trim()}>
                Send
              </button>
            </form>
          </div>
        </div>,
        document.body
      )}
    </>
  );
}
