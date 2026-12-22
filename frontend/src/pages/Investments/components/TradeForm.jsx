import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  createInvestTransaction, updateInvestTransaction, deleteInvestTransaction,
} from "../../../api/investments";
import { useModalFocus } from "../../../hooks/useModalFocus";
import ConfirmDialog from "../../../components/ConfirmDialog";

const EMPTY = { ticker: "", type: "BUY", quantity: "", price_per_share: "", purchase_date: "" };

export default function TradeForm({ open, editing, onClose, onSaved }) {
  const [draft, setDraft] = useState(EMPTY);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const dialogRef = useRef(null);
  const tickerRef = useRef(null);

  useEffect(() => {
    if (open) {
      setDraft(editing ? {
        ticker: editing.ticker,
        type: editing.type,
        quantity: String(editing.quantity),
        price_per_share: String(editing.price_per_share),
        purchase_date: editing.purchase_date,
      } : EMPTY);
      setError("");
      setConfirmDelete(false);
    }
  }, [open, editing]);

  useModalFocus(dialogRef, tickerRef, () => {
    if (!saving) onClose();
  }, { open: open && !confirmDelete, blocked: saving });

  if (!open) return null;

  const set = (k) => (e) => {
    setDraft((d) => ({ ...d, [k]: e.target.value }));
    setError("");
  };

  async function save(e) {
    e.preventDefault();
    const payload = {
      ticker: draft.ticker.trim().toUpperCase(),
      type: draft.type,
      quantity: Number(draft.quantity),
      price_per_share: Number(draft.price_per_share),
      purchase_date: draft.purchase_date,
    };
    if (!payload.ticker || !(payload.quantity > 0) || !(payload.price_per_share > 0) || !payload.purchase_date) {
      setError("Enter a ticker, positive quantity, positive price, and date.");
      return;
    }
    setSaving(true);
    setError("");
    try {
      if (editing) await updateInvestTransaction(editing.id, payload);
      else await createInvestTransaction(payload);
      onSaved();
      onClose();
    } catch (err) {
      setError(err?.response?.data?.detail || "Unable to save trade. Please try again.");
    } finally {
      setSaving(false);
    }
  }

  async function remove() {
    setSaving(true);
    setError("");
    try {
      await deleteInvestTransaction(editing.id);
      setConfirmDelete(false);
      onSaved();
      onClose();
    } catch (err) {
      setError(err?.response?.data?.detail || "Unable to delete trade.");
    } finally {
      setSaving(false);
    }
  }

  return createPortal(
    <>
      <div className="modal-backdrop" role="presentation" onMouseDown={() => !saving && onClose()}>
        <div
          ref={dialogRef}
          className="modal-panel"
          role="dialog"
          aria-modal="true"
          aria-labelledby="trade-modal-title"
          onMouseDown={(e) => e.stopPropagation()}
        >
          <div className="modal-head">
            <div id="trade-modal-title" className="modal-title">{editing ? "Edit trade" : "Add trade"}</div>
            <button type="button" className="btn btn-ghost btn-icon" aria-label="Close" onClick={onClose} disabled={saving}>×</button>
          </div>
          <form onSubmit={save}>
            {error && <div className="form-error" role="alert">{error}</div>}
            <div className="modal-form-grid">
              <div className="field">
                <label className="field-label" htmlFor="trade-ticker">Ticker</label>
                <input
                  ref={tickerRef}
                  id="trade-ticker"
                  className="input"
                  required
                  value={draft.ticker}
                  onChange={(e) => { setDraft((d) => ({ ...d, ticker: e.target.value.toUpperCase() })); setError(""); }}
                />
              </div>
              <div className="field">
                <label className="field-label" htmlFor="trade-type">Type</label>
                <select id="trade-type" className="select" value={draft.type} onChange={set("type")}>
                  <option value="BUY">Buy</option>
                  <option value="SELL">Sell</option>
                </select>
              </div>
              <div className="field">
                <label className="field-label" htmlFor="trade-qty">Quantity</label>
                <input id="trade-qty" className="input tnum" type="number" step="any" min="0" required value={draft.quantity} onChange={set("quantity")} />
              </div>
              <div className="field">
                <label className="field-label" htmlFor="trade-price">Price per share (USD)</label>
                <input id="trade-price" className="input tnum" type="number" step="0.01" min="0" required value={draft.price_per_share} onChange={set("price_per_share")} />
              </div>
              <div className="field">
                <label className="field-label" htmlFor="trade-date">Date</label>
                <input id="trade-date" className="input" type="date" required value={draft.purchase_date} onChange={set("purchase_date")} />
              </div>
            </div>
            <div className="modal-actions">
              {editing && (
                <button
                  type="button"
                  className="btn btn-danger"
                  style={{ marginRight: "auto" }}
                  onClick={() => setConfirmDelete(true)}
                  disabled={saving}
                >
                  Delete
                </button>
              )}
              <button type="button" className="btn btn-outline" onClick={onClose} disabled={saving}>Cancel</button>
              <button type="submit" className="btn btn-primary" disabled={saving}>{saving ? "Saving…" : "Save"}</button>
            </div>
          </form>
        </div>
      </div>

      <ConfirmDialog
        open={confirmDelete}
        title={`Delete ${editing?.ticker || "this"} trade?`}
        body="This trade will be permanently removed and your position history recalculated. This cannot be undone."
        confirmLabel="Delete trade"
        busy={saving}
        error={error}
        onConfirm={remove}
        onCancel={() => { setConfirmDelete(false); setError(""); }}
      />
    </>,
    document.body
  );
}
