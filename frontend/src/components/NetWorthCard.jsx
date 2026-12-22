import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ResponsiveContainer, AreaChart, Area, XAxis, YAxis, Tooltip } from "recharts";
import { getNetWorth, upsertNetWorth, deleteNetWorth } from "../api/client";
import {
  getAccounts, createAccount, reconcileAccount, deleteAccount, createTransfer, upsertNetWorthSnapshot,
} from "../api/accounts";
import { queryKeys } from "../api/queryKeys";
import { buildNetWorthSeries, cashForMonth, netFlowMap } from "../lib/aggregate";
import { money, usd, currentMonth, monthLabel } from "../lib/format";
import { usePortfolioValue } from "../pages/Investments/hooks/usePortfolioValue";
import { useUsdToSgd } from "../hooks/useUsdToSgd";
import { useModalFocus } from "../hooks/useModalFocus";
import ConfirmDialog from "./ConfirmDialog";

const ACCOUNT_TYPES = [
  { value: "cash", label: "Cash / Bank" },
  { value: "asset", label: "CPF / Fixed Asset" },
  { value: "investment", label: "Investment Cash / Brokerage" },
  { value: "credit_card", label: "Credit Card (Liability)" },
  { value: "loan", label: "Loan / Mortgage (Liability)" },
];

const TYPE_LABELS = Object.fromEntries(ACCOUNT_TYPES.map((t) => [t.value, t.label]));
const todayIso = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

export default function NetWorthCard({ transactions }) {
  const queryClient = useQueryClient();
  const thisMonth = currentMonth();
  const [month, setMonth] = useState(thisMonth);
  const [anchors, setAnchors] = useState([]);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [confirmRemove, setConfirmRemove] = useState(false);
  const dialogRef = useRef(null);
  const inputRef = useRef(null);

  // Accounts + Transfers + Net Worth Snapshots modal state
  const { data: workspace = { accounts: [], snapshots: [], migrated: false } } = useQuery({
    queryKey: queryKeys.accounts,
    queryFn: getAccounts,
    retry: false,
  });
  const accounts = workspace.accounts || [];
  const snapshots = workspace.snapshots || [];
  const hasAccounts = accounts.length > 0;

  const [acctOpen, setAcctOpen] = useState(false);
  const [acctTab, setAcctTab] = useState("list"); // list | add | transfer
  const [acctBusy, setAcctBusy] = useState(false);
  const [acctError, setAcctError] = useState("");
  const [reconcileFor, setReconcileFor] = useState(null);
  const [reconcileDraft, setReconcileDraft] = useState("");
  const [pendingDeleteAcct, setPendingDeleteAcct] = useState(null);
  const [newAcct, setNewAcct] = useState({
    name: "", type: "cash", reconciled_balance: "", reconciled_date: todayIso(),
  });
  const [transfer, setTransfer] = useState({
    date: todayIso(), from_account_id: "", to_account_id: "", amount: "", note: "",
  });
  const [snapSaving, setSnapSaving] = useState(false);
  const [snapMsg, setSnapMsg] = useState("");
  const acctDialogRef = useRef(null);
  const acctFirstRef = useRef(null);

  const hasAnchor = anchors.some((a) => a.month === month);

  useModalFocus(dialogRef, inputRef, () => {
    if (!saving) setOpen(false);
  }, { open: open && !confirmRemove, blocked: saving });

  useModalFocus(acctDialogRef, acctFirstRef, () => {
    if (!acctBusy) setAcctOpen(false);
  }, { open: acctOpen && !pendingDeleteAcct, blocked: acctBusy });

  function loadAnchors() {
    getNetWorth().then(setAnchors).catch(() => setAnchors([]));
  }
  useEffect(() => { loadAnchors(); }, []);

  const flowMap = useMemo(() => netFlowMap(transactions), [transactions]);
  const cash = useMemo(
    () => cashForMonth(anchors, flowMap, month),
    [anchors, flowMap, month],
  );

  const { valueUsd } = usePortfolioValue();
  const { rate: fxRate } = useUsdToSgd();
  const investmentSgd = valueUsd != null && fxRate != null ? valueUsd * fxRate : null;

  // Accounts mode totals: Assets = non-liability accounts + live SGD investments;
  // Liabilities = credit cards + loans.
  const accountTotals = useMemo(() => {
    let assetsExInvest = 0;
    let liabilities = 0;
    for (const a of accounts) {
      const bal = Number(a.current_balance ?? a.reconciled_balance ?? 0);
      if (a.is_liability || a.type === "credit_card" || a.type === "loan") liabilities += bal;
      else assetsExInvest += bal;
    }
    const totalAssets = assetsExInvest + (investmentSgd ?? 0);
    return {
      assetsExInvest,
      totalAssets,
      liabilities,
      netWorth: totalAssets - liabilities,
    };
  }, [accounts, investmentSgd]);

  // Historical month lookup: prefer stored snapshot for past months so past
  // months aren't distorted by today's live stock prices.
  const monthSnapshot = useMemo(
    () => snapshots.find((s) => s.month === month) || null,
    [snapshots, month],
  );

  const isCurrentMonth = month === thisMonth;
  const displayNetWorth = monthSnapshot && !isCurrentMonth
    ? Number(monthSnapshot.net_worth_sgd)
    : hasAccounts
      ? accountTotals.netWorth
      : (cash || 0) + (isCurrentMonth ? (investmentSgd ?? 0) : 0);

  const historySeries = useMemo(
    () => buildNetWorthSeries({
      snapshots,
      anchors,
      flowMap,
      currentMonthKey: thisMonth,
      currentNetWorth: hasAccounts ? accountTotals.netWorth : (cash != null || investmentSgd != null ? (cash || 0) + (investmentSgd ?? 0) : null),
    }),
    [snapshots, anchors, flowMap, thisMonth, hasAccounts, accountTotals.netWorth, cash, investmentSgd],
  );

  function openCash() {
    const existing = anchors.find((a) => a.month === month);
    setDraft(existing ? String(existing.cash) : "");
    setError("");
    setOpen(true);
  }

  async function saveAnchor(e) {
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
      loadAnchors();
    } catch (err) {
      setError(err?.response?.data?.detail || "Unable to save cash balance. Please try again.");
    } finally {
      setSaving(false);
    }
  }

  async function removeAnchor() {
    setSaving(true);
    setError("");
    try {
      await deleteNetWorth(month);
      setConfirmRemove(false);
      setOpen(false);
      loadAnchors();
    } catch (err) {
      setError(err?.response?.data?.detail || "Unable to remove cash anchor.");
    } finally {
      setSaving(false);
    }
  }

  async function saveSnapshot() {
    setSnapSaving(true);
    setSnapMsg("");
    try {
      const assets = hasAccounts ? accountTotals.totalAssets : (cash || 0) + (investmentSgd ?? 0);
      const liabilities = hasAccounts ? accountTotals.liabilities : 0;
      await upsertNetWorthSnapshot({
        month: thisMonth,
        assets_sgd: assets,
        liabilities_sgd: liabilities,
        investment_sgd: investmentSgd ?? 0,
        net_worth_sgd: assets - liabilities,
      });
      await queryClient.invalidateQueries({ queryKey: queryKeys.accounts });
      setSnapMsg(`Saved ${monthLabel(thisMonth)} snapshot.`);
    } catch (err) {
      setSnapMsg(err?.response?.data?.detail || "Run db/010_accounts_and_net_worth.sql in Supabase first.");
    } finally {
      setSnapSaving(false);
    }
  }

  async function submitNewAccount(e) {
    e.preventDefault();
    const bal = Number(newAcct.reconciled_balance);
    if (!newAcct.name.trim() || Number.isNaN(bal)) {
      setAcctError("Enter an account name and valid balance.");
      return;
    }
    setAcctBusy(true);
    setAcctError("");
    try {
      await createAccount({
        name: newAcct.name.trim(),
        type: newAcct.type,
        currency: "SGD",
        reconciled_balance: bal,
        reconciled_date: newAcct.reconciled_date || todayIso(),
      });
      await queryClient.invalidateQueries({ queryKey: queryKeys.accounts });
      setNewAcct({ name: "", type: "cash", reconciled_balance: "", reconciled_date: todayIso() });
      setAcctTab("list");
    } catch (err) {
      setAcctError(err?.response?.data?.detail || "Unable to add account.");
    } finally {
      setAcctBusy(false);
    }
  }

  async function submitReconcile(e) {
    e.preventDefault();
    if (!reconcileFor) return;
    const bal = Number(reconcileDraft);
    if (reconcileDraft.trim() === "" || Number.isNaN(bal)) {
      setAcctError("Enter a valid numeric balance.");
      return;
    }
    setAcctBusy(true);
    setAcctError("");
    try {
      await reconcileAccount(reconcileFor.id, {
        reconciled_balance: bal,
        reconciled_date: todayIso(),
      });
      await queryClient.invalidateQueries({ queryKey: queryKeys.accounts });
      setReconcileFor(null);
      setReconcileDraft("");
    } catch (err) {
      setAcctError(err?.response?.data?.detail || "Unable to reconcile account.");
    } finally {
      setAcctBusy(false);
    }
  }

  async function confirmDeleteAccount() {
    if (!pendingDeleteAcct) return;
    setAcctBusy(true);
    setAcctError("");
    try {
      await deleteAccount(pendingDeleteAcct.id);
      await queryClient.invalidateQueries({ queryKey: queryKeys.accounts });
      setPendingDeleteAcct(null);
    } catch (err) {
      setAcctError(err?.response?.data?.detail || "Unable to delete account.");
    } finally {
      setAcctBusy(false);
    }
  }

  async function submitTransfer(e) {
    e.preventDefault();
    const amt = Number(transfer.amount);
    if (!transfer.from_account_id || !transfer.to_account_id || !(amt > 0)) {
      setAcctError("Choose two accounts and a positive transfer amount.");
      return;
    }
    setAcctBusy(true);
    setAcctError("");
    try {
      await createTransfer({
        date: transfer.date || todayIso(),
        from_account_id: transfer.from_account_id,
        to_account_id: transfer.to_account_id,
        amount: amt,
        note: transfer.note.trim() || "Account transfer",
      });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.accounts }),
        queryClient.invalidateQueries({ queryKey: ["transactions"] }),
      ]);
      setTransfer({ date: todayIso(), from_account_id: "", to_account_id: "", amount: "", note: "" });
      setAcctTab("list");
    } catch (err) {
      setAcctError(err?.response?.data?.detail || "Unable to record transfer.");
    } finally {
      setAcctBusy(false);
    }
  }

  return (
    <section className="card">
      <div className="card-head" style={{ flexWrap: "wrap" }}>
        <div className="card-sub">Net Worth</div>
        <div style={{ marginLeft: "auto", display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <button
            type="button"
            className="btn btn-outline btn-sm"
            onClick={() => { setAcctError(""); setAcctTab("list"); setAcctOpen(true); }}
          >
            {hasAccounts ? `Accounts (${accounts.length})` : "Accounts & Liabilities"}
          </button>
          <input
            className="input"
            type="month"
            aria-label="Net worth month"
            style={{ width: "auto" }}
            value={month}
            onChange={(e) => setMonth(e.target.value)}
          />
        </div>
      </div>

      <div className="nw-hero">
        <div className="nw-balance">
          {displayNetWorth < 0 ? "−" : ""}{money(displayNetWorth)}
        </div>
        <div className="nw-period">
          {monthLabel(month)}
          {monthSnapshot && !isCurrentMonth && " · Snapshot"}
          {!isCurrentMonth && !monthSnapshot && " · Cash trace"}
        </div>
      </div>

      {hasAccounts ? (
        <div className="networth-split">
          <button type="button" onClick={() => { setAcctTab("list"); setAcctOpen(true); }} className="nw-tile">
            <div className="stat-label">Cash &amp; Assets</div>
            <div className="nw-tile-val">{money(accountTotals.assetsExInvest)}</div>
            <div className="nw-tile-note">
              {accounts.filter((a) => !a.is_liability).length} asset account{accounts.filter((a) => !a.is_liability).length === 1 ? "" : "s"} · Tap to reconcile
            </div>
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
              {accountTotals.liabilities > 0
                ? `Liabilities: −${money(accountTotals.liabilities)}`
                : "Converted at daily SGD rate"}
            </div>
          </Link>
        </div>
      ) : (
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
      )}

      {historySeries.length >= 2 && (
        <div style={{ marginTop: 14, paddingTop: 12, borderTop: "1px solid var(--line)" }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 6 }}>
            <span className="row-sub" style={{ fontWeight: 600 }}>Net Worth Trend</span>
            {workspace.migrated && (
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={saveSnapshot}
                disabled={snapSaving}
              >
                {snapSaving ? "Saving…" : "Save month snapshot"}
              </button>
            )}
          </div>
          {snapMsg && <div className="row-sub" role="status" style={{ marginBottom: 6 }}>{snapMsg}</div>}
          <ResponsiveContainer width="100%" height={96}>
            <AreaChart data={historySeries} margin={{ top: 4, right: 6, left: 0, bottom: 0 }}>
              <defs>
                <linearGradient id="nwTrendFill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#0b726e" stopOpacity="0.16" />
                  <stop offset="100%" stopColor="#0b726e" stopOpacity="0" />
                </linearGradient>
              </defs>
              <XAxis dataKey="label" tick={{ fontSize: 11, fill: "var(--muted)" }} axisLine={false} tickLine={false} />
              <YAxis hide domain={["auto", "auto"]} />
              <Tooltip formatter={(v) => [money(v), "Net Worth"]} />
              <Area type="monotone" dataKey="netWorth" stroke="var(--teal)" fill="url(#nwTrendFill)" strokeWidth={2} />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      )}

      {/* Cash Anchor Modal (legacy fallback when no accounts are configured yet) */}
      {open && createPortal(
        <div className="modal-backdrop" role="presentation" onMouseDown={() => !saving && setOpen(false)}>
          <div
            ref={dialogRef}
            className="modal-panel"
            role="dialog"
            aria-modal="true"
            aria-labelledby="nw-cash-title"
            style={{ width: 420 }}
            onMouseDown={(e) => e.stopPropagation()}
          >
            <div className="modal-head">
              <div>
                <div id="nw-cash-title" className="modal-title">Cash Balance — {monthLabel(month)}</div>
                <div className="modal-sub">
                  Set your total cash for this month. Later months automatically trace from this anchor using your transactions.
                </div>
              </div>
              <button type="button" className="btn btn-ghost btn-icon" aria-label="Close" onClick={() => setOpen(false)} disabled={saving}>×</button>
            </div>
            <form onSubmit={saveAnchor}>
              {error && <div className="form-error" role="alert">{error}</div>}
              <div className="field">
                <label className="field-label" htmlFor="nw-cash-input">Cash amount (S$)</label>
                <input
                  ref={inputRef}
                  id="nw-cash-input"
                  className="input tnum"
                  type="number"
                  step="0.01"
                  required
                  placeholder="e.g. 12500.00"
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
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
                    Remove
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

      {/* Accounts, Reconcile & Internal Transfers Modal */}
      {acctOpen && createPortal(
        <div className="modal-backdrop" role="presentation" onMouseDown={() => !acctBusy && setAcctOpen(false)}>
          <div
            ref={acctDialogRef}
            className="modal-panel"
            role="dialog"
            aria-modal="true"
            aria-labelledby="accounts-modal-title"
            style={{ width: "min(560px, 100%)" }}
            onMouseDown={(e) => e.stopPropagation()}
          >
            <div className="modal-head">
              <div>
                <div id="accounts-modal-title" className="modal-title">Accounts &amp; Liabilities</div>
                <div className="modal-sub">Track bank accounts, CPF, credit cards, loans, and internal transfers.</div>
              </div>
              <button ref={acctFirstRef} type="button" className="btn btn-ghost btn-icon" aria-label="Close" onClick={() => setAcctOpen(false)} disabled={acctBusy}>×</button>
            </div>

            {!workspace.migrated && (
              <div className="form-error" role="status" style={{ background: "var(--amber-soft)", color: "var(--amber)" }}>
                Run <code>db/010_accounts_and_net_worth.sql</code> in your Supabase SQL Editor to enable persistent Accounts, Liabilities, and Net Worth Snapshots.
              </div>
            )}

            <div className="tabbar" role="tablist" style={{ marginBottom: 14 }}>
              <button type="button" role="tab" aria-selected={acctTab === "list"} className={`tab${acctTab === "list" ? " is-active" : ""}`} onClick={() => { setAcctError(""); setAcctTab("list"); }}>
                Accounts ({accounts.length})
              </button>
              <button type="button" role="tab" aria-selected={acctTab === "add"} className={`tab${acctTab === "add" ? " is-active" : ""}`} onClick={() => { setAcctError(""); setAcctTab("add"); }}>
                + Add account
              </button>
              <button type="button" role="tab" aria-selected={acctTab === "transfer"} className={`tab${acctTab === "transfer" ? " is-active" : ""}`} onClick={() => { setAcctError(""); setAcctTab("transfer"); }}>
                Transfer
              </button>
            </div>

            {acctError && <div className="form-error" role="alert">{acctError}</div>}

            {acctTab === "list" && (
              <div>
                {accounts.length === 0 ? (
                  <div className="empty">
                    <div className="empty-title">No accounts added yet</div>
                    <div className="empty-desc">Add your checking, savings, CPF, credit card, or loan accounts for accurate Net Worth tracking.</div>
                    <button type="button" className="btn btn-primary btn-sm" onClick={() => setAcctTab("add")}>+ Add first account</button>
                  </div>
                ) : (
                  accounts.map((a) => (
                    <div key={a.id} style={{ padding: "10px 0", borderBottom: "1px solid var(--line)" }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div className="row-name">{a.name}</div>
                          <div className="row-sub">
                            {TYPE_LABELS[a.type] || a.type} · Reconciled {a.reconciled_date}
                          </div>
                        </div>
                        <div className="amount-cell" style={{ color: a.is_liability ? "var(--red)" : "var(--ink)" }}>
                          {a.is_liability ? "−" : ""}{money(a.current_balance)}
                        </div>
                      </div>
                      {reconcileFor?.id === a.id ? (
                        <form onSubmit={submitReconcile} style={{ display: "flex", gap: 8, marginTop: 8 }}>
                          <input
                            className="input tnum"
                            type="number"
                            step="0.01"
                            aria-label={`New balance for ${a.name}`}
                            value={reconcileDraft}
                            onChange={(e) => setReconcileDraft(e.target.value)}
                            style={{ flex: 1 }}
                          />
                          <button type="submit" className="btn btn-primary btn-sm" disabled={acctBusy}>Save</button>
                          <button type="button" className="btn btn-outline btn-sm" onClick={() => setReconcileFor(null)}>Cancel</button>
                        </form>
                      ) : (
                        <div style={{ display: "flex", gap: 8, marginTop: 6 }}>
                          <button
                            type="button"
                            className="btn btn-outline btn-sm"
                            onClick={() => { setReconcileFor(a); setReconcileDraft(String(a.current_balance ?? a.reconciled_balance ?? 0)); }}
                          >
                            Reconcile
                          </button>
                          <button
                            type="button"
                            className="btn btn-danger btn-sm"
                            onClick={() => setPendingDeleteAcct(a)}
                          >
                            Delete
                          </button>
                        </div>
                      )}
                    </div>
                  ))
                )}
              </div>
            )}

            {acctTab === "add" && (
              <form onSubmit={submitNewAccount}>
                <div className="form-grid modal-form-grid">
                  <div className="field">
                    <label className="field-label" htmlFor="acct-name">Account name</label>
                    <input id="acct-name" className="input" required placeholder="e.g. DBS Multiplier, CPF OA" value={newAcct.name} onChange={(e) => setNewAcct({ ...newAcct, name: e.target.value })} />
                  </div>
                  <div className="field">
                    <label className="field-label" htmlFor="acct-type">Type</label>
                    <select id="acct-type" className="select" value={newAcct.type} onChange={(e) => setNewAcct({ ...newAcct, type: e.target.value })}>
                      {ACCOUNT_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
                    </select>
                  </div>
                  <div className="field">
                    <label className="field-label" htmlFor="acct-bal">Current balance (S$)</label>
                    <input id="acct-bal" className="input tnum" type="number" step="0.01" required placeholder="e.g. 25000.00" value={newAcct.reconciled_balance} onChange={(e) => setNewAcct({ ...newAcct, reconciled_balance: e.target.value })} />
                  </div>
                  <div className="field">
                    <label className="field-label" htmlFor="acct-date">As of date</label>
                    <input id="acct-date" className="input" type="date" required value={newAcct.reconciled_date} onChange={(e) => setNewAcct({ ...newAcct, reconciled_date: e.target.value })} />
                  </div>
                </div>
                <div className="modal-actions">
                  <button type="button" className="btn btn-outline" onClick={() => setAcctTab("list")}>Cancel</button>
                  <button type="submit" className="btn btn-primary" disabled={acctBusy}>{acctBusy ? "Saving…" : "Add account"}</button>
                </div>
              </form>
            )}

            {acctTab === "transfer" && (
              accounts.length < 2 ? (
                <div className="empty">
                  <div className="empty-title">Add at least two accounts</div>
                  <div className="empty-desc">Internal transfers move balances between accounts (e.g. paying a credit card bill) without counting as income or spending.</div>
                </div>
              ) : (
                <form onSubmit={submitTransfer}>
                  <div className="form-grid modal-form-grid">
                    <div className="field">
                      <label className="field-label" htmlFor="tr-from">From account</label>
                      <select id="tr-from" className="select" required value={transfer.from_account_id} onChange={(e) => setTransfer({ ...transfer, from_account_id: e.target.value })}>
                        <option value="">Select account…</option>
                        {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                      </select>
                    </div>
                    <div className="field">
                      <label className="field-label" htmlFor="tr-to">To account</label>
                      <select id="tr-to" className="select" required value={transfer.to_account_id} onChange={(e) => setTransfer({ ...transfer, to_account_id: e.target.value })}>
                        <option value="">Select account…</option>
                        {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                      </select>
                    </div>
                    <div className="field">
                      <label className="field-label" htmlFor="tr-amt">Amount (S$)</label>
                      <input id="tr-amt" className="input tnum" type="number" step="0.01" min="0.01" required placeholder="e.g. 1200.00" value={transfer.amount} onChange={(e) => setTransfer({ ...transfer, amount: e.target.value })} />
                    </div>
                    <div className="field">
                      <label className="field-label" htmlFor="tr-date">Date</label>
                      <input id="tr-date" className="input" type="date" required value={transfer.date} onChange={(e) => setTransfer({ ...transfer, date: e.target.value })} />
                    </div>
                  </div>
                  <div className="field" style={{ marginTop: 12 }}>
                    <label className="field-label" htmlFor="tr-note">Note (optional)</label>
                    <input id="tr-note" className="input" placeholder="e.g. Credit card bill payment" value={transfer.note} onChange={(e) => setTransfer({ ...transfer, note: e.target.value })} />
                  </div>
                  <div className="modal-actions">
                    <button type="button" className="btn btn-outline" onClick={() => setAcctTab("list")}>Cancel</button>
                    <button type="submit" className="btn btn-primary" disabled={acctBusy}>{acctBusy ? "Recording…" : "Record transfer"}</button>
                  </div>
                </form>
              )
            )}
          </div>
        </div>,
        document.body
      )}

      <ConfirmDialog
        open={confirmRemove}
        title={`Remove cash anchor for ${monthLabel(month)}?`}
        body="This month's cash balance will trace forward from the previous anchor instead."
        confirmLabel="Remove"
        busy={saving}
        error={error}
        onConfirm={removeAnchor}
        onCancel={() => setConfirmRemove(false)}
      />

      <ConfirmDialog
        open={pendingDeleteAcct !== null}
        title={`Delete "${pendingDeleteAcct?.name}"?`}
        body="Existing transactions will be kept, but this account will no longer appear in your Net Worth breakdown."
        confirmLabel="Delete"
        busy={acctBusy}
        error={acctError}
        onConfirm={confirmDeleteAccount}
        onCancel={() => setPendingDeleteAcct(null)}
      />
    </section>
  );
}
