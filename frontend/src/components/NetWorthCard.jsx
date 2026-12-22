import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router-dom";
import { getNetWorth, upsertNetWorth, deleteNetWorth } from "../api/client";
import { cashForMonth, netFlowMap } from "../lib/aggregate";
import { money, usd, currentMonth, monthLabel } from "../lib/format";
import { usePortfolioValue } from "../pages/Investments/hooks/usePortfolioValue";
import { useUsdToSgd } from "../hooks/useUsdToSgd";
import { useModalFocus } from "../hooks/useModalFocus";
import ConfirmDialog from "./ConfirmDialog";

export default function NetWorthCard({ transactions }) {
  const [month, setMonth] = useState(currentMonth());
  const [anchors, setAnchors] = useState([]);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [confirmRemove, setConfirmRemove] = useState(false);
  const dialogRef = useRef(null);
  const inputRef = useRef(null);

  // Whether the selected month already has a saved anchor (enables removal).
  const hasAnchor = anchors.some((a) => a.month === month);

  useModalFocus(dialogRef, inputRef, () => {
    if (!saving) setOpen(false);
  }, { open: open && !confirmRemove, blocked: saving });

  function load() {
    getNetWorth().then(setAnchors).catch(() => setAnchors([]));
  }
  useEffect(() => { load(); }, []);

  // Precompute the month->net-flow map once per transaction list, so changing
  // the selected month is just O(1) lookups rather than a full rescan.
  const flowMap = useMemo(() => netFlowMap(transactions), [transactions]);
  const cash = useMemo(
    () => cashForMonth(anchors, flowMap, month),
    [anchors, flowMap, month],
  );

  const { valueUsd } = usePortfolioValue();
  const { rate: fxRate } = useUsdToSgd();
  const investmentSgd = valueUsd != null && fxRate != null ? valueUsd * fxRate : null;
  const netWorth = (cash || 0) + (investmentSgd ?? 0);

  function openCash() {
    const existing = anchors.find((a) => a.month === month);
    setDraft(existing ? String(existing.cash) : "");
    setError("");
    setOpen(true);
  }

  async function save(e) {
    e.preventDefault();
    const amount = Number(draft);
    if (draft.trim() === "" || Number.isNaN(amount)) {
      setError("Enter a valid numeric cash balance.");
      return;
    }
    setSaving(true);
    setError("");
    try {
      await upsertNetWorth(month, amount);
      setOpen(false);
      load();
    } catch (err) {
      setError(err?.response?.data?.detail || "Unable to save cash balance. Please try again.");
    } finally {
      setSaving(false);
    }
  }

  async function remove() {
    setSaving(true);
    setError("");
    try {
      await deleteNetWorth(month);
      setConfirmRemove(false);
      setOpen(false);
      load();
    } catch (err) {
      setError(err?.response?.data?.detail || "Unable to remove cash anchor.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="card">
      <div className="card-head">
        <div className="card-sub">Net Worth</div>
        <input
          className="input"
          type="month"
          aria-label="Net worth month"
          style={{ width: "auto", marginLeft: "auto" }}
          value={month}
          onChange={(e) => setMonth(e.target.value)}
        />
      </div>
      <div className="nw-hero">
        <div className="nw-balance">{money(netWorth)}</div>
        <div className="nw-period">{monthLabel(month)}</div>
      </div>
      <div className="networth-split">
        <button type="button" onClick={openCash} className="nw-tile">
          <div className="stat-label">Cash</div>
          <div className="nw-tile-val">{cash === null ? "—" : (cash < 0 ? "−" : "") + money(cash)}</div>
          <div className="nw-tile-note">Tap to set this month</div>
        </button>
        <Link to="/investment" className="nw-tile">
          <div className="stat-label">Investment</div>
          <div className="nw-tile-val">
            {valueUsd == null ? "—" : investmentSgd != null ? money(investmentSgd) : usd(valueUsd)}
          </div>
          {valueUsd != null && investmentSgd != null && (
            <div className="fx-sub">{usd(valueUsd)} · 1 USD = {fxRate} SGD</div>
          )}
          <div className="nw-tile-note">
            {valueUsd == null
              ? "Add trades on Investments"
              : investmentSgd != null
                ? "Converted at daily SGD rate"
                : "Converting USD holdings…"}
          </div>
        </Link>
      </div>

      {open && createPortal(
        <div className="modal-backdrop" role="presentation" onMouseDown={() => !saving && setOpen(false)}>
          <div
            ref={dialogRef}
            className="modal-panel"
            role="dialog"
            aria-modal="true"
            aria-labelledby="nw-modal-title"
            onMouseDown={(e) => e.stopPropagation()}
          >
            <div className="modal-head">
              <div>
                <div id="nw-modal-title" className="modal-title">Cash for {monthLabel(month)}</div>
                <div className="modal-sub">Set your cash anchor balance for this month.</div>
              </div>
              <button type="button" className="btn btn-ghost btn-icon" aria-label="Close" onClick={() => setOpen(false)} disabled={saving}>×</button>
            </div>
            <form onSubmit={save}>
              {error && <div className="form-error" role="alert">{error}</div>}
              <div className="field">
                <label className="field-label" htmlFor="nw-cash-input">Cash balance</label>
                <input
                  ref={inputRef}
                  id="nw-cash-input"
                  className="input tnum"
                  type="number"
                  step="0.01"
                  required
                  value={draft}
                  onChange={(e) => { setDraft(e.target.value); setError(""); }}
                />
              </div>
              <div className="modal-actions">
                {hasAnchor && (
                  <button
                    type="button"
                    className="btn btn-danger"
                    style={{ marginRight: "auto" }}
                    onClick={() => setConfirmRemove(true)}
                    disabled={saving}
                  >
                    Remove anchor
                  </button>
                )}
                <button type="button" className="btn btn-outline" onClick={() => setOpen(false)} disabled={saving}>Cancel</button>
                <button type="submit" className="btn btn-primary" disabled={saving}>{saving ? "Saving…" : "Save"}</button>
              </div>
            </form>
          </div>
        </div>,
        document.body
      )}

      <ConfirmDialog
        open={confirmRemove}
        title={`Remove ${monthLabel(month)} anchor?`}
        body="Cash for this month will fall back to being derived from your previous anchor and transactions."
        confirmLabel="Remove anchor"
        busy={saving}
        error={error}
        onConfirm={remove}
        onCancel={() => { setConfirmRemove(false); setError(""); }}
      />
    </section>
  );
}
