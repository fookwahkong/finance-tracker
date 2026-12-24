import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  createTransaction, updateTransaction, deleteTransaction, getFxRate,
} from "../../api/client";
import { createClaim, linkCredit, settleClaim, reopenClaim, deleteClaim } from "../../api/claims";
import { getAccounts } from "../../api/accounts";
import { getMerchantRules } from "../../api/merchantRules";
import { money, signed, sgd, signedForeign, currentMonth, colorFor, donutGradient } from "../../lib/format";
import { emojiFor, categoryType, isTransferCategory, isTransferTx, TRANSFER_CATEGORIES } from "../../lib/categories";
import { monthPeriod, yearsInData } from "../../lib/aggregate";
import { matchMerchantRule } from "../../lib/merchants";
import { applyClaimAdjustments, receivedTotal, variance, allocatedByCredit, claimCreatePayload, linksForClaims, participantBalance, participantsForClaim } from "../../lib/claims";
import ClaimSplitDialog from "./ClaimSplitDialog";
import ClaimRepaymentDialog from "./ClaimRepaymentDialog";
import { useModalFocus } from "../../hooks/useModalFocus";
import ConfirmDialog from "../../components/ConfirmDialog";
import Toast from "../../components/Toast";

const METHODS = [
  { value: "cash", label: "Cash" },
  { value: "paynow", label: "PayNow" },
  { value: "paylah", label: "PayLah" },
  { value: "card", label: "Card" },
  { value: "giro", label: "GIRO" },
];
const METHOD_LABELS = Object.fromEntries(METHODS.map((m) => [m.value, m.label]));
const methodLabel = (s) => METHOD_LABELS[s] || s;

const CURRENCIES = [
  { value: "SGD", label: "SGD" },
  { value: "CNY", label: "CNY (¥)" },
];

const EMPTY_FORM = {
  date: "",
  item: "",
  amount: "",
  category: "",
  source: "cash",
  currency: "SGD",
  account_id: "",
};

// Renders one period's spending: the category breakdowns, the donut, and the
// transaction list. The period is a plain {start, end, label, slug} range, so
// the same component serves a calendar month (Spending) and a trip's date
// range (Travel) — see docs/design/travel-tab.md. `periodSelector` is the slot
// where each host renders its own way of choosing that period.
export default function Overview({
  transactions,
  categories,
  claims = [],
  claimLinks = [],
  loading = false,
  onChanged,
  reloadClaims,
  period,
  // Travel overrides this: a trip's membership is its date range PLUS the
  // include/exclude overrides that pull in a pre-booked flight or push out
  // mid-trip rent, which a plain range check cannot express.
  isInPeriod = null,
  periodSelector = null,
  defaultDate = null,
  emptyMessage = "No transactions in this month.",
  extraRowActions = null,
}) {
  // Falling back to the current month keeps the component usable on its own,
  // which is also its historical behaviour.
  const activePeriod = useMemo(() => period || monthPeriod(currentMonth()), [period]);
  const formDate = () => defaultDate || new Date().toISOString().slice(0, 10);

  const [merchantRules, setMerchantRules] = useState([]);
  const [accounts, setAccounts] = useState([]);
  const accountById = useMemo(
    () => Object.fromEntries(accounts.map((a) => [a.id, a])),
    [accounts],
  );

  const expenseCategories = useMemo(
    () => categories.filter((c) => !isTransferCategory(c.name) && categoryType(c) === "expense"),
    [categories],
  );
  const incomeCategories = useMemo(
    () => categories.filter((c) => !isTransferCategory(c.name) && categoryType(c) === "income"),
    [categories],
  );

  function categoriesForSign(isIncome) {
    const primary = isIncome ? incomeCategories : expenseCategories;
    return primary.length > 0 ? primary : categories.filter((c) => !isTransferCategory(c.name));
  }

  function refreshRules() {
    getMerchantRules()
      .then((res) => setMerchantRules(res?.rules || []))
      .catch(() => {});
  }

  useEffect(() => {
    refreshRules();
    getAccounts()
      .then((res) => setAccounts(res?.accounts || []))
      .catch(() => {});
  }, []);

  const [catFilter, setCatFilter] = useState("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [form, setForm] = useState(() => ({ ...EMPTY_FORM, date: formDate() }));
  const [cnySgdRate, setCnySgdRate] = useState(null);
  const [adding, setAdding] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [saving, setSaving] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const [menuFor, setMenuFor] = useState(null);
  const [shareFor, setShareFor] = useState(null);
  const [shareError, setShareError] = useState("");
  const [sharing, setSharing] = useState(false);
  const [expandedClaims, setExpandedClaims] = useState({});
  const [repayment, setRepayment] = useState(null);
  const [repaymentSaving, setRepaymentSaving] = useState(false);
  const [repaymentError, setRepaymentError] = useState("");
  const [showAllOut, setShowAllOut] = useState(false);
  const [showAllIn, setShowAllIn] = useState(false);
  const [confirmAction, setConfirmAction] = useState(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [confirmError, setConfirmError] = useState("");
  const [undoToast, setUndoToast] = useState(null);

  // Compact Quick-Add bar state (expense by default, zero-latency merchant autocomplete)
  const [quick, setQuick] = useState(() => ({
    isIncome: false,
    item: "",
    amount: "",
    category: "",
    account_id: "",
    date: formDate(),
    catTouched: false,
    acctTouched: false,
    matchedRule: null,
  }));
  const [quickSaving, setQuickSaving] = useState(false);
  const [quickError, setQuickError] = useState("");
  const quickItemRef = useRef(null);

  // Inline click-to-edit state: `{ txId, field, value }`
  const [inlineEdit, setInlineEdit] = useState(null);
  const [inlineSavingId, setInlineSavingId] = useState(null);

  const txDialogRef = useRef(null);
  const txDateRef = useRef(null);

  // Live rate for the grey SGD preview under a CNY amount in the form —
  // fetched once, the first time the currency is switched to CNY.
  useEffect(() => {
    if (form.currency !== "CNY" || cnySgdRate != null) return;
    getFxRate("CNY", "SGD").then((fx) => setCnySgdRate(fx.rate)).catch(() => {});
  }, [form.currency, cnySgdRate]);

  const years = useMemo(() => yearsInData(transactions), [transactions]);

  // Transactions inside the selected period (backend returns date-desc
  // overall). ISO dates compare correctly as strings, so an inclusive range
  // check is all a period needs — the same property the old
  // `slice(0, 7) === month` filter relied on.
  const inPeriod = isInPeriod || ((t) => {
    const date = String(t.date || "").slice(0, 10);
    return date >= activePeriod.start && date <= activePeriod.end;
  });
  const nonTransferTransactions = useMemo(
    () => transactions.filter((t) => !isTransferTx(t)),
    [transactions],
  );
  const monthTx = useMemo(
    () => nonTransferTransactions.filter(inPeriod),
    [nonTransferTransactions, activePeriod, isInPeriod],
  );

  const creditAllocations = useMemo(
    () => allocatedByCredit(claimLinks),
    [claimLinks]
  )

  const availableCredits = useMemo(() => nonTransferTransactions
    .filter((transaction) => Number(transaction.amount) > 0)
    .map((transaction) => ({
      ...transaction,
      available: Math.round((Number(transaction.amount) - (creditAllocations[transaction.id] || 0)) * 100) / 100,
    }))
    .filter((transaction) => transaction.available > 0), [nonTransferTransactions, creditAllocations]);

  const claimByDebit = useMemo(() => {
    const map = {};
    for (const c of claims) map[c.debit_tx_id] = c;
    return map;
  }, [claims]);

  // The claim-adjusted transaction list is the source of truth for every
  // spend/income total on this page (and Month vs Month / Insights) — a
  // claimed debit's magnitude already reflects what's been reimbursed, and
  // a claimed credit's magnitude already reflects what's not real income.
  const adjustedTransactions = useMemo(
    () => applyClaimAdjustments(nonTransferTransactions, claims, claimLinks),
    [nonTransferTransactions, claims, claimLinks],
  );
  const adjustedMonthTx = useMemo(
    () => adjustedTransactions.filter(inPeriod),
    [adjustedTransactions, activePeriod, isInPeriod],
  );

  useEffect(() => {
    if (!menuFor) return;
    const close = () => setMenuFor(null);
    const onKey = (e) => { if (e.key === "Escape") setMenuFor(null); };
    document.addEventListener("click", close);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("click", close);
      document.removeEventListener("keydown", onKey);
    };
  }, [menuFor]);

  const normalizedQuery = searchQuery.trim().toLowerCase();
  const isSearching = normalizedQuery.length > 0;

  const filtered = useMemo(() => {
    const base = isSearching ? nonTransferTransactions : monthTx;
    return base.filter((t) => {
      if (catFilter !== "all" && (t.category || "Uncategorized") !== catFilter) return false;
      if (!isSearching) return true;
      const haystack = `${t.item || ""} ${t.category || ""} ${t.source || ""} ${methodLabel(t.source)} ${t.date || ""}`.toLowerCase();
      return haystack.includes(normalizedQuery);
    });
  }, [nonTransferTransactions, monthTx, catFilter, isSearching, normalizedQuery]);

  const catRows = useMemo(() => {
    // Money Out and Money In are computed independently per category, from
    // claim-adjusted amounts — never netted against each other. A category
    // with both spend and income shows as two separate, honest rows (e.g.
    // -15 spend and +100 +100 income in the same category shows "−$15" in
    // Money Out and "+$200" in Money In, not one masked "+$185").
    const spend = {};
    const income = {};
    adjustedMonthTx.forEach((t) => {
      if (isTransferTx(t)) return;
      const name = t.category || "Uncategorized";
      if (t.amount < 0) spend[name] = (spend[name] || 0) + (-t.amount);
      else if (t.amount > 0) income[name] = (income[name] || 0) + Number(t.amount);
    });
    const build = (map, sign) => Object.entries(map)
      .filter(([, magnitude]) => magnitude > 0)
      .sort((a, b) => b[1] - a[1])
      .map(([name, magnitude], i) => ({ name, value: sign * magnitude, color: colorFor(i) }));
    return { moneyOut: build(spend, -1), moneyIn: build(income, 1) };
  }, [adjustedMonthTx]);
  // The donut/Share % read directly from the Money Out rows above — there is
  // no separate "gross spend" total to disagree with them.
  const breakdownSpend = catRows.moneyOut.reduce((s, c) => s - c.value, 0);
  const totalMoneyIn = catRows.moneyIn.reduce((s, c) => s + c.value, 0);

  const groups = useMemo(() => {
    const order = [];
    const map = {};
    const visible = filtered.filter((t) => {
      if (t.amount <= 0) return true;
      const allocated = creditAllocations[t.id] || 0;
      return t.amount - allocated > 0.005; // hide only once fully claimed
    });
    visible.forEach((t) => {
      if (!map[t.date]) { map[t.date] = []; order.push(t.date); } //for bucketing the transaction into dates
      map[t.date].push(t);
    });
    return order.map((date) => ({ date, items: map[date] }));
  }, [filtered, creditAllocations]);

  function renderCatRow(c, shareLabel) {
    const active = catFilter === c.name;
    const toggle = () => setCatFilter(active ? "all" : c.name);
    return (
      <tr key={c.name} className={`cat-row${active ? " is-active" : ""}`} role="button" tabIndex={0} aria-pressed={active} onClick={toggle}
        onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggle(); } }}>
        <td>
          <span style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <span className="legend-dot" style={{ width: 10, height: 10, background: c.color }} />
            <b style={{ fontWeight: 600 }}>{c.name}</b>
          </span>
        </td>
        <td className={`num ${c.value < 0 ? "neg" : "pos"}`} style={{ fontWeight: 700 }}>{signed(c.value)}</td>
        <td className="num" style={{ color: "var(--muted)" }}>{shareLabel}</td>
      </tr>
    );
  }

  function resetForm() {
    setForm({ ...EMPTY_FORM, date: formDate() });
    setAdding(false);
    setEditingId(null);
    setSubmitError("");
  }
  function openAdd() {
    setForm({ ...EMPTY_FORM, date: formDate() });
    setEditingId(null);
    setSubmitError("");
    setAdding(true);
  }
  function closeTransactionModal() {
    if (saving) return;
    resetForm();
  }
  function startEdit(t) {
    const currency = t.currency || "SGD";
    const rawAmount = currency === "CNY" ? t.foreign_amount : t.amount;
    setForm({
      date: String(t.date || "").slice(0, 10),
      item: t.item || "",
      amount: rawAmount == null ? "" : String(rawAmount),
      category: t.category || "",
      source: t.source || "cash",
      currency,
      account_id: t.account_id || "",
    });
    setEditingId(t.id);
    setSubmitError("");
    setAdding(true);
  }

  function notifyIfTransfer(saved) {
    if (saved && isTransferTx(saved)) {
      setUndoToast({
        message: `Moved “${saved.item}” to Accounts (${saved.category || "Transfer"}) — excluded from Spending.`,
        snapshot: null,
      });
    }
  }

  function handleQuickItemChange(value) {
    const matched = matchMerchantRule(value, merchantRules);
    setQuick((prev) => ({
      ...prev,
      item: value,
      matchedRule: matched,
      category: !prev.catTouched && matched?.category ? matched.category : prev.category,
      account_id: !prev.acctTouched && matched?.default_account_id ? matched.default_account_id : prev.account_id,
    }));
    setQuickError("");
  }

  async function handleQuickSubmit(e) {
    e.preventDefault();
    const item = quick.item.trim();
    const rawAmt = Number(quick.amount);
    if (!item || !rawAmt || Number.isNaN(rawAmt)) {
      setQuickError("Enter an item and non-zero amount.");
      return;
    }
    const signedAmt = quick.isIncome ? Math.abs(rawAmt) : -Math.abs(rawAmt);
    setQuickSaving(true);
    setQuickError("");
    try {
      const payload = {
        date: quick.date || formDate(),
        item,
        amount: signedAmt,
        category: quick.category || null,
        source: "card",
        currency: "SGD",
        ...(quick.account_id ? { account_id: quick.account_id } : {}),
      };
      const saved = await createTransaction(payload);
      setQuick((prev) => ({
        ...prev,
        item: "",
        amount: "",
        category: "",
        account_id: "",
        catTouched: false,
        acctTouched: false,
        matchedRule: null,
      }));
      onChanged?.();
      refreshRules();
      notifyIfTransfer(saved);
      quickItemRef.current?.focus();
    } catch (err) {
      const detail = err?.response?.data?.detail;
      setQuickError(typeof detail === "string" ? detail : "Unable to add transaction.");
    } finally {
      setQuickSaving(false);
    }
  }

  async function commitInlineEdit(tx, field, rawValue) {
    setInlineEdit(null);
    let patch = null;
    if (field === "category") {
      const next = rawValue || null;
      if ((tx.category || null) === next) return;
      patch = { category: next };
    } else if (field === "account_id") {
      const next = rawValue || null;
      if ((tx.account_id || null) === next) return;
      patch = { account_id: next };
    } else if (field === "item") {
      const next = String(rawValue || "").trim();
      if (!next || next === tx.item) return;
      patch = { item: next };
    } else if (field === "amount") {
      const next = Number(rawValue);
      if (Number.isNaN(next) || next === 0 || next === Number(tx.amount)) return;
      patch = { amount: next };
    }
    if (!patch) return;

    setInlineSavingId(tx.id);
    try {
      const saved = await updateTransaction(tx.id, patch);
      onChanged?.();
      refreshRules();
      notifyIfTransfer(saved);
    } catch {
      setUndoToast({ message: "Unable to save inline edit.", snapshot: null });
    } finally {
      setInlineSavingId(null);
    }
  }

  async function handleSubmit(e) {
    e.preventDefault();
    setSaving(true);
    setSubmitError("");
    try {
      const payload = {
        date: form.date,
        item: form.item,
        category: form.category || null,
        source: form.source || null,
        currency: form.currency,
        account_id: form.account_id || null,
        ...(form.currency === "CNY"
          ? { foreign_amount: Number(form.amount) }
          : { amount: Number(form.amount) }),
      };
      const saved = editingId !== null
        ? await updateTransaction(editingId, payload)
        : await createTransaction(payload);
      resetForm();
      onChanged();
      refreshRules();
      notifyIfTransfer(saved);
    } catch (err) {
      const detail = err?.response?.data?.detail;
      setSubmitError(typeof detail === "string" ? detail : "Unable to save transaction. Check the API connection and try again.");
    } finally {
      setSaving(false);
    }
  }

  function openShareDialog(t) {
    setShareFor(t);
    setShareError("");
  }

  async function submitShare(split) {
    setSharing(true);
    setShareError("");
    try {
      await createClaim(claimCreatePayload(shareFor.id, split));
      setShareFor(null);
      reloadClaims?.();
    } catch (err) {
      const detail = err?.response?.data?.detail;
      setShareError(typeof detail === "string" ? detail : "Unable to mark as shared.");
    } finally {
      setSharing(false);
    }
  }
  function toggleClaim(id) {
    setExpandedClaims((m) => ({ ...m, [id]: !m[id] }));
  }

  function onSettle(claimId) {
    setConfirmError("");
    setConfirmAction({
      title: "Close this claim?",
      body: "Mark this claim as all accounted for? You can reopen it later if needed.",
      confirmLabel: "Close claim",
      tone: "primary",
      run: async () => {
        await settleClaim(claimId);
        reloadClaims?.();
      },
    });
  }

  async function onReopen(claimId) {
    await reopenClaim(claimId);
    reloadClaims?.();
  }

  function onDelete(claimId) {
    setConfirmError("");
    setConfirmAction({
      title: "Remove shared claim?",
      body: "Mark this transaction as not shared? This deletes any linked credits to the claim.",
      confirmLabel: "Delete claim",
      tone: "danger",
      run: async () => {
        await deleteClaim(claimId);
        reloadClaims?.();
      },
    });
  }

  function openRepaymentForPerson(claim, participant, debitDate) {
    setRepayment({
      claim,
      participant,
      claimMonth: String(debitDate || "").slice(0, 7),
      claimDate: String(debitDate || "").slice(0, 10),
    });
    setRepaymentError("");
  }

  function openRepaymentPicker(claim, people, debitDate) {
    if (people.length === 0) return;
    setRepayment({
      claim,
      participant: people[0],
      participants: people,
      claimMonth: String(debitDate || "").slice(0, 7),
      claimDate: String(debitDate || "").slice(0, 10),
    });
    setRepaymentError("");
  }

  async function submitRepayment(data) {
    if (!repayment) return;
    setRepaymentSaving(true);
    setRepaymentError("");
    try {
      const { participant_id, ...payload } = data;
      await linkCredit(repayment.claim.id, participant_id, payload);
      setRepayment(null);
      reloadClaims?.();
      onChanged?.();
    } catch (err) {
      const detail = err?.response?.data?.detail;
      setRepaymentError(typeof detail === "string" ? detail : "Unable to assign this repayment.");
    } finally {
      setRepaymentSaving(false);
    }
  }

  function handleDelete(tx) {
    setConfirmError("");
    const snapshot = {
      date: String(tx.date || "").slice(0, 10),
      item: tx.item,
      category: tx.category || null,
      source: tx.source || "cash",
      currency: tx.currency || "SGD",
      ...(tx.currency === "CNY" && tx.foreign_amount != null
        ? { foreign_amount: Number(tx.foreign_amount) }
        : { amount: Number(tx.amount) }),
    };
    setConfirmAction({
      title: "Delete transaction?",
      body: `Remove "${tx.item}" from your records? You can undo right after deleting.`,
      confirmLabel: "Delete",
      tone: "danger",
      run: async () => {
        await deleteTransaction(tx.id);
        onChanged();
        setUndoToast({ message: `Deleted "${tx.item}"`, snapshot });
      },
    });
  }

  async function undoDelete() {
    if (!undoToast?.snapshot) return;
    const snap = undoToast.snapshot;
    setUndoToast(null);
    try {
      await createTransaction(snap);
      onChanged();
    } catch {
      // If restore fails, let the user know subtly.
      setUndoToast({ message: "Unable to restore transaction.", snapshot: null });
    }
  }

  async function runConfirmedAction() {
    if (!confirmAction) return;
    setConfirmBusy(true);
    setConfirmError("");
    try {
      await confirmAction.run();
      setConfirmAction(null);
    } catch (err) {
      const detail = err?.response?.data?.detail;
      setConfirmError(typeof detail === "string" ? detail : "Action failed. Please try again.");
    } finally {
      setConfirmBusy(false);
    }
  }

  useModalFocus(txDialogRef, txDateRef, closeTransactionModal, { open: adding, blocked: saving });

  function downloadCsv() {
    const head = ["date", "item", "category", "amount", "source"];
    const rows = filtered.map((t) =>
      [t.date, t.item, t.category || "", t.amount, t.source || ""]
        .map((v) => `"${String(v).replace(/"/g, '""')}"`).join(",")
    );
    const blob = new Blob([[head.join(","), ...rows].join("\n")], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `spending-${activePeriod.slug}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <>
      {periodSelector}

      {/* Toolbar */}
      <div className="card" style={{ padding: "14px 18px" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
          <div className="search-input-wrap">
            <input
              type="search"
              className="input"
              aria-label="Search transactions"
              placeholder="Search all months (item, category, method)…"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
            {searchQuery && (
              <button
                type="button"
                className="search-clear"
                aria-label="Clear search"
                onClick={() => setSearchQuery("")}
              >
                ×
              </button>
            )}
          </div>
          <div className="field" style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <label className="field-label" htmlFor="overview-cat-filter">Category</label>
            <select id="overview-cat-filter" className="select" style={{ width: "auto" }} value={catFilter} onChange={(e) => setCatFilter(e.target.value)}>
              <option value="all">All categories</option>
              {categories.map((c) => <option key={c.id} value={c.name}>{c.name}</option>)}
              <option value="Uncategorized">Uncategorized</option>
            </select>
          </div>
          <div style={{ marginLeft: "auto", display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button type="button" className="btn btn-outline" onClick={downloadCsv}>⤓ Download CSV</button>
            <button type="button" className="btn btn-primary" onClick={openAdd}>+ New transaction</button>
          </div>
        </div>
      </div>

      {/* Compact Quick-Add bar (expense by default, zero-latency merchant autocomplete) */}
      <form className="card quick-add-bar" onSubmit={handleQuickSubmit} aria-label="Quick add transaction">
        <button
          type="button"
          className={`btn btn-sm ${quick.isIncome ? "btn-primary" : "btn-outline"}`}
          onClick={() => setQuick((prev) => ({ ...prev, isIncome: !prev.isIncome }))}
          aria-label={quick.isIncome ? "Switch to expense" : "Switch to income"}
          title={quick.isIncome ? "Income (+)" : "Expense (−)"}
          style={{ minWidth: 36 }}
        >
          {quick.isIncome ? "+" : "−"}
        </button>
        <input
          ref={quickItemRef}
          className="input"
          type="text"
          list="merchant-memory-suggestions"
          placeholder="Quick add shop or item (e.g. Kopi, FairPrice)…"
          aria-label="Quick add item"
          value={quick.item}
          onChange={(e) => handleQuickItemChange(e.target.value)}
          disabled={quickSaving}
          style={{ flex: "2 1 180px" }}
        />
        <datalist id="merchant-memory-suggestions">
          {merchantRules.map((r) => (
            <option key={r.id || r.merchant_key} value={r.display_name || r.merchant_key} />
          ))}
        </datalist>
        <input
          className="input tnum"
          type="number"
          step="0.01"
          min="0.01"
          placeholder="S$ 0.00"
          aria-label="Quick add amount"
          value={quick.amount}
          onChange={(e) => { setQuick((prev) => ({ ...prev, amount: e.target.value })); setQuickError(""); }}
          disabled={quickSaving}
          style={{ width: 105 }}
        />
        <select
          className="select"
          aria-label="Quick add category"
          value={quick.category}
          onChange={(e) => setQuick((prev) => ({ ...prev, category: e.target.value, catTouched: true }))}
          disabled={quickSaving}
          style={{ width: "auto", minWidth: 125 }}
        >
          <option value="">{quick.matchedRule ? `Auto: ${quick.matchedRule.category}` : "Category…"}</option>
          {categoriesForSign(quick.isIncome).map((c) => <option key={c.id} value={c.name}>{c.name}</option>)}
          <optgroup label="Transfers (moves to Accounts)">
            {TRANSFER_CATEGORIES.filter((t) => !quick.isIncome || t === "Transfer").map((t) => (
              <option key={t} value={t}>{t}</option>
            ))}
          </optgroup>
        </select>
        {accounts.length > 0 && (
          <select
            className="select"
            aria-label="Quick add account"
            value={quick.account_id}
            onChange={(e) => setQuick((prev) => ({ ...prev, account_id: e.target.value, acctTouched: true }))}
            disabled={quickSaving}
            style={{ width: "auto", minWidth: 125 }}
          >
            <option value="">Account…</option>
            {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
        )}
        <input
          className="input"
          type="date"
          aria-label="Quick add date"
          value={quick.date}
          onChange={(e) => setQuick((prev) => ({ ...prev, date: e.target.value }))}
          disabled={quickSaving}
          style={{ width: "auto" }}
        />
        <button
          type="submit"
          className="btn btn-primary btn-sm"
          disabled={quickSaving || !quick.item.trim() || !quick.amount}
        >
          {quickSaving ? "Adding…" : "Add"}
        </button>
        {quickError && (
          <div className="field-error" role="alert" style={{ flexBasis: "100%", margin: 0 }}>
            {quickError}
          </div>
        )}
      </form>

      {adding && createPortal(
        <div className="modal-backdrop" role="presentation" onMouseDown={closeTransactionModal}>
          <div ref={txDialogRef} className="modal-panel" role="dialog" aria-modal="true" aria-labelledby="transaction-modal-title" onMouseDown={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <div>
                <div id="transaction-modal-title" className="modal-title">
                  {editingId ? "Edit transaction" : "New transaction"}
                </div>
                <div className="modal-sub">
                  {editingId ? "Update the transaction details and save your changes." : "Enter the transaction details and save it."}
                </div>
              </div>
              <button type="button" className="btn btn-ghost btn-icon" aria-label="Close" onClick={closeTransactionModal} disabled={saving}>×</button>
            </div>
            <form onSubmit={handleSubmit}>
              {submitError && <div className="form-error" role="alert">{submitError}</div>}
              <div className="form-grid modal-form-grid">
                <div className="field">
                  <label className="field-label" htmlFor="tx-date">Date</label>
                  <input ref={txDateRef} id="tx-date" className="input" type="date" required value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} />
                </div>
                <div className="field">
                  <label className="field-label" htmlFor="tx-item">Item</label>
                  <input id="tx-item" className="input" type="text" required placeholder="Coffee, Salary…" value={form.item} onChange={(e) => setForm({ ...form, item: e.target.value })} />
                </div>
                <div className="field">
                  <label className="field-label" htmlFor="tx-amount">Amount</label>
                  <input id="tx-amount" className="input tnum" type="number" step="0.01" required placeholder="-50 or +1000" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} />
                  {form.currency === "CNY" && (
                    <div className="tnum" style={{ marginTop: 4, fontSize: 12, color: "var(--muted)" }}>
                      {form.amount && cnySgdRate != null
                        ? `≈ ${sgd(Number(form.amount) * cnySgdRate)}`
                        : "Fetching SGD rate…"}
                    </div>
                  )}
                </div>
                <div className="field">
                  <label className="field-label" htmlFor="tx-currency">Currency</label>
                  <select id="tx-currency" className="select" value={form.currency} onChange={(e) => setForm({ ...form, currency: e.target.value })}>
                    {CURRENCIES.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
                  </select>
                </div>
                <div className="field">
                  <label className="field-label" htmlFor="tx-category">Category</label>
                  <select id="tx-category" className="select" value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}>
                    <option value="">None</option>
                    {categoriesForSign(Number(form.amount) > 0).map((c) => <option key={c.id} value={c.name}>{c.name}</option>)}
                    <optgroup label="Transfers (moves to Accounts)">
                      {TRANSFER_CATEGORIES.map((t) => <option key={t} value={t}>{t}</option>)}
                    </optgroup>
                  </select>
                </div>
                <div className="field">
                  <label className="field-label" htmlFor="tx-method">Method</label>
                  <select id="tx-method" className="select" value={form.source} onChange={(e) => setForm({ ...form, source: e.target.value })}>
                    {METHODS.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
                  </select>
                </div>
                {accounts.length > 0 && (
                  <div className="field">
                    <label className="field-label" htmlFor="tx-account">Account</label>
                    <select id="tx-account" className="select" value={form.account_id} onChange={(e) => setForm({ ...form, account_id: e.target.value })}>
                      <option value="">None</option>
                      {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                    </select>
                  </div>
                )}
              </div>
              <div className="modal-actions">
                <button type="button" className="btn btn-outline" onClick={closeTransactionModal} disabled={saving}>Cancel</button>
                <button type="submit" className="btn btn-primary" disabled={saving}>
                  {saving ? "Saving…" : editingId ? "Save changes" : "Save transaction"}
                </button>
              </div>
            </form>
          </div>
        </div>,
        document.body
      )}

      {shareFor && createPortal(
        <div className="modal-backdrop" role="presentation" onMouseDown={() => !sharing && setShareFor(null)}>
          <ClaimSplitDialog
            transaction={shareFor}
            saving={sharing}
            serverError={shareError}
            onClose={() => setShareFor(null)}
            onSubmit={submitShare}
          />
        </div>,
        document.body
      )}
      {loading ? (
        <section className="card skeleton-stack" aria-busy="true" aria-label="Loading spending">
          <div className="skeleton skeleton-title" />
          <div className="skeleton skeleton-line" style={{ height: 44 }} />
          <div className="skeleton skeleton-line" style={{ height: 44 }} />
          <div className="skeleton skeleton-line" style={{ height: 44 }} />
        </section>
      ) : !isSearching && monthTx.length === 0 ? (
        <section className="card">
          <div className="empty">
            <div className="empty-title">{emptyMessage}</div>
            <button type="button" className="btn btn-primary btn-sm" onClick={openAdd}>+ New transaction</button>
          </div>
        </section>
      ) : (
        <>
          {/* Money out */}
          <section className="card">
            <div className="card-head"><div className="card-title">Money out</div></div>
            {catRows.moneyOut.length === 0 ? (
              <div className="empty">No spending for this selection.</div>
            ) : (
              <div className="grid-cols">
                <div>
                  <table className="tbl">
                    <thead>
                      <tr><th>Category</th><th className="num">Amount</th><th className="num">Share</th></tr>
                    </thead>
                    <tbody>
                      {(showAllOut ? catRows.moneyOut : catRows.moneyOut.slice(0, 4)).map((c) => renderCatRow(
                        c,
                        `${Math.round((-c.value / breakdownSpend) * 100)}%`,
                      ))}
                    </tbody>
                  </table>
                  {catRows.moneyOut.length > 4 && (
                    <button type="button" className="btn btn-ghost" onClick={() => setShowAllOut((v) => !v)}>
                      {showAllOut ? "Show less" : `Show ${catRows.moneyOut.length - 4} more`}
                    </button>
                  )}
                </div>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "center" }}>
                  <div className="donut" style={{ width: 200, height: 200 }}>
                    <div className="donut-ring" style={{ width: 200, height: 200, background: donutGradient(catRows.moneyOut.map((c) => ({ value: -c.value, color: c.color }))) }} />
                    <div className="donut-hole" style={{ inset: 36 }}>
                      <div style={{ fontSize: 12, color: "var(--muted)" }}>Total spending</div>
                      <div className="tnum" style={{ fontSize: 24, fontWeight: 700, letterSpacing: "-0.025em" }}>{money(breakdownSpend).replace(/\.\d+$/, "")}</div>
                    </div>
                  </div>
                </div>
              </div>
            )}
          </section>

          {/* Money in */}
          <section className="card">
            <div className="card-head"><div className="card-title">Money in</div></div>
            {catRows.moneyIn.length === 0 ? (
              <div className="empty">No income for this selection.</div>
            ) : (
              <>
                <table className="tbl">
                  <thead>
                    <tr><th>Category</th><th className="num">Amount</th><th className="num">Share</th></tr>
                  </thead>
                  <tbody>
                    {(showAllIn ? catRows.moneyIn : catRows.moneyIn.slice(0, 4)).map((c) => renderCatRow(
                      c,
                      `${Math.round((c.value / totalMoneyIn) * 100)}%`,
                    ))}
                  </tbody>
                </table>
                {catRows.moneyIn.length > 4 && (
                  <button type="button" className="btn btn-ghost" onClick={() => setShowAllIn((v) => !v)}>
                    {showAllIn ? "Show less" : `Show ${catRows.moneyIn.length - 4} more`}
                  </button>
                )}
              </>
            )}
          </section>

          {/* Transactions by date */}
          <section className="card">
            <div className="card-head">
              <div className="card-title">{isSearching ? "Search Results" : "Transactions by Date"}</div>
              <span className="pill tnum" style={{ marginLeft: "auto" }}>
                {isSearching
                  ? `${filtered.length} match${filtered.length === 1 ? "" : "es"} across all months`
                  : `${activePeriod.label} · ${catFilter === "all" ? "All categories" : catFilter}`}
              </span>
            </div>
            {groups.length === 0 ? (
              <div className="empty">
                {isSearching
                  ? `No transactions match "${searchQuery.trim()}".`
                  : "No transactions. Add one with “+ New transaction”."}
              </div>
            ) : (
              groups.map((g) => (
                <div key={g.date}>
                  <div className="date-label">{g.date}</div>
                  {g.items.map((t) => {
                    const income = t.amount > 0;
                    const claim = claimByDebit[t.id];
                    const claimLinks = claim ? linksForClaims([claim]) : [];
                    const creditAllocated = income ? (creditAllocations[t.id] || 0) : 0;
                    const displayAmount = claim ? t.amount + receivedTotal(claimLinks) : t.amount - creditAllocated;
                    const v = claim ? variance(receivedTotal(claimLinks), claim.expected) : 0;
                    const settled = claim?.status === "settled";
                    return (
                      <div key={t.id}>
                        <div className="row" style={inlineSavingId === t.id ? { opacity: 0.65 } : undefined}>
                          <div className="row-ico" style={{ background: income ? "var(--green-soft)" : "var(--teal-soft)" }} aria-hidden="true">
                            {emojiFor(t.category)}
                          </div>
                          <div style={{ minWidth: 0, flex: 1 }}>
                            {inlineEdit?.txId === t.id && inlineEdit.field === "item" ? (
                              <input
                                className="input"
                                autoFocus
                                aria-label="Edit item name"
                                value={inlineEdit.value}
                                onChange={(e) => setInlineEdit((cur) => ({ ...cur, value: e.target.value }))}
                                onBlur={() => commitInlineEdit(t, "item", inlineEdit.value)}
                                onKeyDown={(e) => {
                                  if (e.key === "Enter") { e.preventDefault(); commitInlineEdit(t, "item", inlineEdit.value); }
                                  if (e.key === "Escape") setInlineEdit(null);
                                }}
                                style={{ padding: "3px 8px", fontSize: 14, maxWidth: 280 }}
                              />
                            ) : (
                              <div
                                className="row-name inline-edit-trigger"
                                title="Click to rename"
                                onClick={() => setInlineEdit({ txId: t.id, field: "item", value: t.item || "" })}
                              >
                                {t.item}
                              </div>
                            )}
                            <div className="row-meta">
                              {inlineEdit?.txId === t.id && inlineEdit.field === "category" ? (
                                <select
                                  className="select"
                                  autoFocus
                                  aria-label={`Change category for ${t.item}`}
                                  value={inlineEdit.value}
                                  onChange={(e) => commitInlineEdit(t, "category", e.target.value)}
                                  onBlur={() => setInlineEdit(null)}
                                  style={{ padding: "2px 6px", fontSize: 12, width: "auto" }}
                                >
                                  <option value="">Uncategorized</option>
                                  {categoriesForSign(income).map((c) => <option key={c.id} value={c.name}>{c.name}</option>)}
                                  <optgroup label="Transfers (moves to Accounts)">
                                    {TRANSFER_CATEGORIES.filter((tr) => !income || tr === "Transfer").map((tr) => (
                                      <option key={tr} value={tr}>{tr}</option>
                                    ))}
                                  </optgroup>
                                </select>
                              ) : (
                                <button
                                  type="button"
                                  className="chip inline-chip-btn"
                                  title="Click to change category"
                                  onClick={() => setInlineEdit({ txId: t.id, field: "category", value: t.category || "" })}
                                >
                                  {t.category || "+ Category"}
                                </button>
                              )}
                              {accounts.length > 0 && (
                                inlineEdit?.txId === t.id && inlineEdit.field === "account_id" ? (
                                  <select
                                    className="select"
                                    autoFocus
                                    aria-label={`Change account for ${t.item}`}
                                    value={inlineEdit.value}
                                    onChange={(e) => commitInlineEdit(t, "account_id", e.target.value)}
                                    onBlur={() => setInlineEdit(null)}
                                    style={{ padding: "2px 6px", fontSize: 12, width: "auto" }}
                                  >
                                    <option value="">No account</option>
                                    {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                                  </select>
                                ) : (
                                  <button
                                    type="button"
                                    className="chip inline-chip-btn"
                                    title="Click to link account"
                                    onClick={() => setInlineEdit({ txId: t.id, field: "account_id", value: t.account_id || "" })}
                                  >
                                    {accountById[t.account_id]?.name || "+ Account"}
                                  </button>
                                )
                              )}
                              {t.source && <span className="row-sub">· {methodLabel(t.source)}</span>}
                              {creditAllocated > 0 && (
                                <span className="chip tnum" style={{ background: "var(--amber-soft)", color: "var(--amber)" }}>
                                  {money(creditAllocated)} claimed
                                </span>
                              )}
                              {v !== 0 && (
                                <span
                                  className="chip tnum"
                                  style={
                                    settled
                                      ? { background: v > 0 ? "var(--green-soft)" : "var(--red-soft)", color: v > 0 ? "var(--green)" : "var(--red)" }
                                      : { background: "var(--amber-soft)", color: "var(--amber)" }
                                  }
                                >
                                  {settled ? (v > 0 ? "Gift" : "Shortfall") : (v > 0 ? "Over so far" : "Short so far")} {signed(v)}
                                </span>
                              )}
                              {v === 0 && claim && (
                                <span
                                  className="chip"
                                  style={
                                    settled
                                      ? { background: "var(--ink)", color: "#fff" }
                                      : { background: "var(--green)", color: "#fff" }
                                  }
                                >
                                  {settled ? "Closed" : "All accounted for"}
                                </span>
                              )}
                            </div>
                          </div>
                          <div className="amount-cell">
                            {inlineEdit?.txId === t.id && inlineEdit.field === "amount" ? (
                              <input
                                className="input tnum"
                                type="number"
                                step="0.01"
                                autoFocus
                                aria-label="Edit amount"
                                value={inlineEdit.value}
                                onChange={(e) => setInlineEdit((cur) => ({ ...cur, value: e.target.value }))}
                                onBlur={() => commitInlineEdit(t, "amount", inlineEdit.value)}
                                onKeyDown={(e) => {
                                  if (e.key === "Enter") { e.preventDefault(); commitInlineEdit(t, "amount", inlineEdit.value); }
                                  if (e.key === "Escape") setInlineEdit(null);
                                }}
                                style={{ padding: "3px 6px", fontSize: 13.5, width: 92, textAlign: "right" }}
                              />
                            ) : (
                              <div
                                className={`row-name${!claim && (!t.currency || t.currency === "SGD") ? " inline-edit-trigger" : ""}`}
                                style={{ color: income ? "var(--green)" : "var(--ink)" }}
                                title={!claim && (!t.currency || t.currency === "SGD") ? "Click to edit amount" : undefined}
                                onClick={() => {
                                  if (!claim && (!t.currency || t.currency === "SGD")) {
                                    setInlineEdit({ txId: t.id, field: "amount", value: String(t.amount) });
                                  }
                                }}
                              >
                                {signed(displayAmount)}
                              </div>
                            )}
                            {t.currency && t.currency !== "SGD" && t.foreign_amount != null && (
                              <div className="fx-sub">{signedForeign(t.foreign_amount, t.currency)}</div>
                            )}
                          </div>
                          <div className="dd" style={{ flex: "none" }}>
                            <button
                              type="button"
                              className="btn btn-ghost btn-icon"
                              aria-label="Transaction actions"
                              aria-expanded={menuFor === t.id}
                              onClick={(e) => { e.stopPropagation(); setMenuFor(menuFor === t.id ? null : t.id); }}
                            >
                              ⋯
                            </button>
                            {menuFor === t.id && (
                              <div className="dd-menu" role="menu" style={{ top: 38, minWidth: 165 }}>
                                <button type="button" role="menuitem" className="dd-item" onClick={(e) => { e.stopPropagation(); setMenuFor(null); startEdit(t); }}>✎ Edit</button>
                                {t.amount < 0 && !claimByDebit[t.id] && (
                                  <button type="button" role="menuitem" className="dd-item" onClick={(e) => { e.stopPropagation(); setMenuFor(null); openShareDialog(t); }}>Mark as shared</button>
                                )}
                                {extraRowActions?.(t)?.map((action) => (
                                  <button type="button" role="menuitem" key={action.label} className="dd-item" onClick={(e) => { e.stopPropagation(); setMenuFor(null); action.onClick(t); }}>{action.label}</button>
                                ))}
                                <button type="button" role="menuitem" className="dd-item is-danger" onClick={(e) => { e.stopPropagation(); setMenuFor(null); handleDelete(t); }}>✕ Delete</button>
                              </div>
                            )}
                          </div>
                        </div>
                        {claimByDebit[t.id] && (() => {
                          const claim = claimByDebit[t.id];
                          const people = participantsForClaim(claim).filter((participant) => !participant.isOwner);
                          return (
                            <div className="claim-nest">
                              <div className="claim-nest-bar">
                                <button
                                  type="button"
                                  className="btn btn-ghost btn-icon"
                                  onClick={() => toggleClaim(claim.id)}
                                  aria-label="Toggle linked credits"
                                  aria-expanded={!!expandedClaims[claim.id]}
                                >
                                  {expandedClaims[claim.id] ? "▾" : "▸"}
                                </button>
                                {!settled && <span className="row-sub">Shared with {people.map((p) => p.name).join(", ")}</span>}
                                <span className="claim-nest-actions">
                                  {!settled && <button type="button" className="btn btn-outline btn-sm" onClick={() => onSettle(claim.id)}>Close claim</button>}
                                  {settled && <button type="button" className="btn btn-ghost btn-sm" onClick={() => onReopen(claim.id)}>Reopen</button>}
                                  {!settled && <button type="button" className="btn btn-outline btn-sm" onClick={() => openRepaymentPicker(claim, people, t.date)}>Choose repayment</button>}
                                  {!settled && <button type="button" className="btn btn-danger btn-sm" onClick={() => onDelete(claim.id)}>Delete</button>}
                                </span>
                              </div>
                              {expandedClaims[claim.id] && people.map((participant) => {
                                const balance = participantBalance(participant);
                                return (
                                  <article
                                    className="claim-person claim-person-in-overview"
                                    aria-label={`${participant.name} repayment`}
                                    key={participant.id}
                                  >
                                    <div className="claim-person-head">
                                      <div className="split-avatar" aria-hidden="true">{participant.name.slice(0, 1).toUpperCase()}</div>
                                      <div>
                                        <h3>{participant.name}</h3>
                                        <span>{Number(participant.sharePercent || 0).toFixed(2)}% of this expense</span>
                                      </div>
                                      {!settled && (
                                        <button
                                          type="button"
                                          className="btn btn-outline btn-sm"
                                          style={{ marginLeft: "auto" }}
                                          onClick={() => openRepaymentForPerson(claim, participant, t.date)}
                                        >
                                          Assign repayment
                                        </button>
                                      )}
                                    </div>
                                    <div className="claim-person-progress" role="progressbar" aria-label={`${participant.name} repayment progress`} aria-valuemin="0" aria-valuemax="100" aria-valuenow={Math.round(balance.progress * 100)}>
                                      <span style={{ width: `${balance.progress * 100}%` }} />
                                    </div>
                                    <div className="claim-person-metrics">
                                      <div><span>Owed</span><strong>{money(balance.owed)}</strong></div>
                                      <div><span>Received</span><strong>{money(balance.received)}</strong></div>
                                      {balance.overpaid > 0
                                        ? <div className="is-overpaid"><span>Overpaid</span><strong>{money(balance.overpaid)}</strong></div>
                                        : <div><span>Remaining</span><strong>{money(balance.remaining)}</strong></div>}
                                    </div>
                                  </article>
                                );
                              })}
                            </div>
                          );
                        })()}
                      </div>
                    );
                  })}
                </div>
              ))
            )}
          </section>
          {repayment && (
            <ClaimRepaymentDialog
              credits={availableCredits}
              initialCreditId={repayment.creditId}
              participant={repayment.participant}
              participants={repayment.participants}
              claimMonth={repayment.claimMonth}
              claimDate={repayment.claimDate}
              years={years}
              saving={repaymentSaving}
              serverError={repaymentError}
              onClose={() => !repaymentSaving && setRepayment(null)}
              onSubmit={submitRepayment}
            />
          )}
        </>
      )}

      <ConfirmDialog
        open={confirmAction !== null}
        title={confirmAction?.title || ""}
        body={confirmAction?.body || ""}
        confirmLabel={confirmAction?.confirmLabel || "Confirm"}
        tone={confirmAction?.tone || "danger"}
        busy={confirmBusy}
        error={confirmError}
        onConfirm={runConfirmedAction}
        onCancel={() => { setConfirmAction(null); setConfirmError(""); }}
      />

      <Toast
        message={undoToast?.message}
        actionLabel={undoToast?.snapshot ? "Undo" : undefined}
        onAction={undoDelete}
        onDismiss={() => setUndoToast(null)}
      />
    </>
  );
}
