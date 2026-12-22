import { useEffect } from "react";

// Non-blocking feedback toast with optional Undo action (e.g. after deleting a transaction).
export default function Toast({ message, actionLabel, onAction, onDismiss, duration = 7000 }) {
  useEffect(() => {
    if (!message || !duration) return undefined;
    const id = setTimeout(() => onDismiss?.(), duration);
    return () => clearTimeout(id);
  }, [message, duration, onDismiss]);

  if (!message) return null;

  return (
    <div className="toast" role="status" aria-live="polite">
      <span className="toast-msg">{message}</span>
      {actionLabel && onAction && (
        <button type="button" className="toast-action" onClick={onAction}>
          {actionLabel}
        </button>
      )}
      <button type="button" className="toast-close" aria-label="Dismiss notification" onClick={onDismiss}>
        ×
      </button>
    </div>
  );
}
