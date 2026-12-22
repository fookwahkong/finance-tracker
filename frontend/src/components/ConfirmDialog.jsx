import { useRef } from "react";
import { createPortal } from "react-dom";
import { useModalFocus } from "../hooks/useModalFocus";

// Styled confirmation sheet/dialog replacing browser window.confirm() and
// guarding destructive actions with clear impact copy and focus trapping.
export default function ConfirmDialog({
  open,
  title,
  body,
  confirmLabel = "Delete",
  tone = "danger",
  busy = false,
  error = null,
  onConfirm,
  onCancel,
}) {
  const dialogRef = useRef(null);
  const cancelRef = useRef(null);
  useModalFocus(dialogRef, cancelRef, onCancel, { open, blocked: busy });

  if (!open) return null;

  const confirmClass = tone === "danger" ? "btn btn-danger-solid" : "btn btn-primary";

  return createPortal(
    <div className="modal-backdrop" role="presentation" onMouseDown={() => !busy && onCancel()}>
      <div
        ref={dialogRef}
        className="modal-panel confirm-panel"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="confirm-dialog-title"
        aria-describedby="confirm-dialog-body"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="modal-head">
          <div id="confirm-dialog-title" className="modal-title">{title}</div>
        </div>
        <p id="confirm-dialog-body" className="confirm-body">{body}</p>
        {error && <p className="confirm-error" role="alert">{error}</p>}
        <div className="modal-actions">
          <button
            ref={cancelRef}
            type="button"
            className="btn btn-outline"
            onClick={onCancel}
            disabled={busy}
          >
            Cancel
          </button>
          <button
            type="button"
            className={confirmClass}
            onClick={onConfirm}
            disabled={busy}
          >
            {busy ? "Working…" : confirmLabel}
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}
