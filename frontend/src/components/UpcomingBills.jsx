import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  getSubscriptions, createSubscription, updateSubscription, deleteSubscription,
} from "../api/client";
import { getSubscriptionReconciliation } from "../api/accounts";
import { CATEGORIES, emojiFor } from "../lib/categories";
import { currentMonth, money, signed } from "../lib/format";
import { useModalFocus } from "../hooks/useModalFocus";
import ConfirmDialog from "./ConfirmDialog";

const SOURCES = [
  { value: "card", label: "Card" },
  { value: "giro", label: "GIRO" },
];

const EMPTY = { type: "bill", item: "", amount: "", day_of_month: "1", source: "card", category: "" };

const ordinal = (n) => {
  const s = ["th", "st", "nd", "rd"], v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
};

function ReconcileBadge({ entry }) {
  if (!entry) return null;
  if (entry.status === "paid" || entry.status === "received") {
    return <span className="status-badge status-on">{entry.status === "paid" ? "Paid" : "Received"}</span>;
  }
  if (entry.status === "price_changed") {
    return (
      <span className="status-badge status-watch tnum">
        Price {signed(entry.amount_delta)}
      </span>
    );
  }
  if (entry.status === "overdue") {
    return <span className="status-badge status-over">Unmatched</span>;
  }
  return null;
}

export default function UpcomingBills() {
  const [subs, setSubs] = useState([]);
  const [reconcileById, setReconcileById] = useState({});
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [form, setForm] = useState(EMPTY);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState("");
  const [menuFor, setMenuFor] = useState(null);
  const [pendingDelete, setPendingDelete] = useState(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const dialogRef = useRef(null);
  const itemRef = useRef(null);

  function load() {
    getSubscriptions()
      .then(setSubs)
      .catch(() => setSubs([]))
      .finally(() => setLoading(false));
    getSubscriptionReconciliation(currentMonth())
      .then((res) => {
        const map = {};
        for (const item of res?.items || []) map[item.subscription_id] = item;
        setReconcileById(map);
      })
      .catch(() => setReconcileById({}));
  }
  useEffect(() => { load(); }, []);

  useEffect(() => {
    if (!menuFor) return;
    const closeMenu = () => setMenuFor(null);
    const onKey = (e) => { if (e.key === "Escape") setMenuFor(null); };
    document.addEventListener("click", closeMenu);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("click", closeMenu);
      document.removeEventListener("keydown", onKey);
    };
  }, [menuFor]);

  const netMonthly = useMemo(() => subs.reduce(
    (s, x) => s + (x.type === "income" ? x.amount : -x.amount), 0,
  ), [subs]);

  function openNew() {
    setForm(EMPTY); setEditingId(null); setFormError(""); setOpen(true);
  }
  function openEdit(s) {
    setForm({
      type: s.type, item: s.item, amount: String(s.amount),
      day_of_month: String(s.day_of_month), source: s.source, category: s.category,
    });
    setEditingId(s.id); setFormError(""); setOpen(true);
  }
  function close() { if (!saving) { setOpen(false); setEditingId(null); setFormError(""); } }

  useModalFocus(dialogRef, itemRef, close, { open, blocked: saving });

  async function submit(e) {
    e.preventDefault();
    const amount = Number(form.amount);
    const day = Number(form.day_of_month);
    if (!form.item.trim() || Number.isNaN(amount) || amount < 0 || Number.isNaN(day) || day < 1 || day > 31) {
      setFormError("Please enter a valid item, amount, and day of month (1–31).");
      return;
    }
    setSaving(true);
    setFormError("");
    try {
      const payload = {
        type: form.type,
        item: form.item,
        amount,
        category: form.category,
        source: form.source,
        day_of_month: day,
      };
      if (editingId) await updateSubscription(editingId, payload);
      else await createSubscription(payload);
      setOpen(false); setEditingId(null);
      load();
    } catch (err) {
      setFormError(err?.response?.data?.detail || "Unable to save subscription. Please try again.");
    } finally {
      setSaving(false);
    }
  }

  async function confirmRemove() {
    if (!pendingDelete) return;
    setDeleting(true);
    setDeleteError("");
    try {
      await deleteSubscription(pendingDelete.id);
      setPendingDelete(null);
      load();
    } catch (err) {
      setDeleteError(err?.response?.data?.detail || "Unable to delete subscription.");
    } finally {
      setDeleting(false);
    }
  }

  return (
    <section className="card">
      <div className="card-head">
        <div>
          <div className="card-title">Upcoming Bills</div>
          <div className="tnum" style={{ fontSize: 12.5, fontWeight: 600, color: netMonthly >= 0 ? "var(--green)" : "var(--red)", marginTop: 2 }}>
            Net monthly {netMonthly >= 0 ? "+" : "−"}{money(netMonthly)}
          </div>
        </div>
        <button type="button" className="btn btn-outline btn-sm" style={{ marginLeft: "auto" }} onClick={openNew}>
          + New subscription
        </button>
      </div>

      {loading ? (
        <div className="skeleton-stack" aria-busy="true" aria-label="Loading subscriptions">
          <div className="skeleton skeleton-line" style={{ height: 42 }} />
          <div className="skeleton skeleton-line" style={{ height: 42 }} />
          <div className="skeleton skeleton-line" style={{ height: 42 }} />
        </div>
      ) : subs.length === 0 ? (
        <div className="empty">
          <div className="empty-title">No subscriptions yet</div>
          <div className="empty-desc">Track recurring bills and salary deposits to see your monthly net flow.</div>
          <button type="button" className="btn btn-outline btn-sm" onClick={openNew}>+ New subscription</button>
        </div>
      ) : (
        subs.map((s) => {
          const isIncome = s.type === "income";
          const rec = reconcileById[s.id];
          return (
            <div className="row" key={s.id}>
              <div className="row-ico" style={{ background: isIncome ? "var(--green-soft)" : "var(--teal-soft)" }} aria-hidden="true">
                {emojiFor(s.category)}
              </div>
              <div style={{ minWidth: 0, flex: 1 }}>
                <div className="row-name">{s.item}</div>
                <div className="row-meta">
                  <span className="row-sub">Reloads on the {ordinal(s.day_of_month)} · {s.source.toUpperCase()}</span>
                  <ReconcileBadge entry={rec} />
                </div>
              </div>
              <div className="row-name amount-cell" style={{ color: isIncome ? "var(--green)" : "var(--ink)" }}>
                {isIncome ? "+" : "−"}{money(s.amount)}
              </div>
              <div className="dd" style={{ flex: "none" }}>
                <button
                  type="button"
                  className="btn btn-ghost btn-icon"
                  aria-label="Subscription actions"
                  aria-expanded={menuFor === s.id}
                  onClick={(e) => { e.stopPropagation(); setMenuFor(menuFor === s.id ? null : s.id); }}
                >
                  ⋯
                </button>
                {menuFor === s.id && (
                  <div className="dd-menu" role="menu" style={{ top: 38, minWidth: 140 }}>
                    <button type="button" role="menuitem" className="dd-item" onClick={(e) => { e.stopPropagation(); setMenuFor(null); openEdit(s); }}>Edit</button>
                    <button type="button" role="menuitem" className="dd-item is-danger" onClick={(e) => { e.stopPropagation(); setMenuFor(null); setDeleteError(""); setPendingDelete(s); }}>Delete</button>
                  </div>
                )}
              </div>
            </div>
          );
        })
      )}

      {open && createPortal(
        <div className="modal-backdrop" role="presentation" onMouseDown={close}>
          <div
            ref={dialogRef}
            className="modal-panel"
            role="dialog"
            aria-modal="true"
            aria-labelledby="sub-modal-title"
            onMouseDown={(e) => e.stopPropagation()}
          >
            <div className="modal-head">
              <div id="sub-modal-title" className="modal-title">{editingId ? "Edit subscription" : "New subscription"}</div>
              <button type="button" className="btn btn-ghost btn-icon" aria-label="Close" onClick={close} disabled={saving}>×</button>
            </div>
            <form onSubmit={submit}>
              {formError && <div className="form-error" role="alert">{formError}</div>}
              <div className="form-grid modal-form-grid">
                <div className="field">
                  <label className="field-label" htmlFor="sub-type">Type</label>
                  <select id="sub-type" className="select" value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })}>
                    <option value="bill">Bill</option>
                    <option value="income">Income</option>
                  </select>
                </div>
                <div className="field">
                  <label className="field-label" htmlFor="sub-item">Item</label>
                  <input ref={itemRef} id="sub-item" className="input" required value={form.item} onChange={(e) => setForm({ ...form, item: e.target.value })} />
                </div>
                <div className="field">
                  <label className="field-label" htmlFor="sub-amount">Amount</label>
                  <input id="sub-amount" className="input tnum" type="number" step="0.01" min="0" required value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} />
                </div>
                <div className="field">
                  <label className="field-label" htmlFor="sub-day">Day of month</label>
                  <input id="sub-day" className="input tnum" type="number" min="1" max="31" required value={form.day_of_month} onChange={(e) => setForm({ ...form, day_of_month: e.target.value })} />
                </div>
                <div className="field">
                  <label className="field-label" htmlFor="sub-source">Source</label>
                  <select id="sub-source" className="select" value={form.source} onChange={(e) => setForm({ ...form, source: e.target.value })}>
                    {SOURCES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
                  </select>
                </div>
                <div className="field">
                  <label className="field-label" htmlFor="sub-category">Category</label>
                  <select id="sub-category" className="select" required value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}>
                    <option value="" disabled>Choose…</option>
                    {CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
                  </select>
                </div>
              </div>
              <div className="modal-actions">
                <button type="button" className="btn btn-outline" onClick={close} disabled={saving}>Cancel</button>
                <button type="submit" className="btn btn-primary" disabled={saving}>
                  {saving ? "Saving…" : editingId ? "Save changes" : "Add subscription"}
                </button>
              </div>
            </form>
          </div>
        </div>,
        document.body
      )}

      <ConfirmDialog
        open={pendingDelete !== null}
        title={`Delete ${pendingDelete?.item || "subscription"}?`}
        body="This recurring item will be removed from your upcoming bills list. Past transactions remain untouched."
        confirmLabel="Delete"
        busy={deleting}
        error={deleteError}
        onConfirm={confirmRemove}
        onCancel={() => { setPendingDelete(null); setDeleteError(""); }}
      />
    </section>
  );
}
