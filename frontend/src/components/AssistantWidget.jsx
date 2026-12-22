import { useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { sendAgentChat } from "../api/agent";

export default function AssistantWidget() {
  const [open, setOpen] = useState(false);
  const [input, setInput] = useState("");
  const [messages, setMessages] = useState([]);
  const [history, setHistory] = useState([]);
  const [loading, setLoading] = useState(false);

  async function send(e) {
    e.preventDefault();
    const text = input.trim();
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

  return (
    <div className="assistant-widget">
      <button
        type="button"
        className="assistant-bubble"
        aria-label={open ? "Close assistant" : "Open assistant"}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        {open ? (
          <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true">
            <path d="M4.5 4.5l9 9M13.5 4.5l-9 9" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
          </svg>
        ) : (
          <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true">
            <path d="M4 5.5A2.5 2.5 0 0 1 6.5 3h7A2.5 2.5 0 0 1 16 5.5v5A2.5 2.5 0 0 1 13.5 13H9l-3.5 3v-3H6.5A2.5 2.5 0 0 1 4 10.5v-5z" stroke="currentColor" strokeWidth="1.65" strokeLinejoin="round" />
          </svg>
        )}
      </button>
      {open && (
        <div className="assistant-panel" role="dialog" aria-label="Finance assistant">
          <div className="assistant-messages">
            {messages.length === 0 && (
              <div className="empty" style={{ margin: "auto" }}>
                <div className="empty-title">Finance Assistant</div>
                <div className="empty-desc">Ask about your spending, budgets, or recent transactions.</div>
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
      )}
    </div>
  );
}
