import { useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { parseStatement, importStatement, getCategories, getTransactions } from "../api/client";
import { getAccounts } from "../api/accounts";
import { queryKeys } from "../api/queryKeys";
import { roundCents, signed } from "../lib/format";
import { TRANSFER_CATEGORIES } from "../lib/categories";

const SOURCE_LABELS = {
  cash: "Cash", paynow: "PayNow", paylah: "PayLah", card: "Card", giro: "GIRO",
};
const sourceLabel = (s) => SOURCE_LABELS[s] || s;

export function transactionFingerprint({ date, amount, item }) {
  const iso = String(date || "").slice(0, 10);
  const amt = roundCents(amount).toFixed(2);
  const name = String(item || "").trim().toLowerCase().replace(/\s+/g, " ");
  return `${iso}|${amt}|${name}`;
}

export default function Import() {
  const queryClient = useQueryClient();
  const { data: categories = [] } = useQuery({
    queryKey: queryKeys.categories,
    queryFn: getCategories,
  });
  const { data: existingTransactions = [] } = useQuery({
    queryKey: queryKeys.transactions("all"),
    queryFn: () => getTransactions(),
  });
  const { data: accountWorkspace = { accounts: [] } } = useQuery({
    queryKey: queryKeys.accounts,
    queryFn: getAccounts,
    retry: false,
  });
  const accounts = accountWorkspace?.accounts || [];

  const [rows, setRows] = useState([]);
  const [fileName, setFileName] = useState("");
  const [statusFilter, setStatusFilter] = useState("all"); // all | discrepancy | missing | matched
  const [targetAccountId, setTargetAccountId] = useState("");
  const [busy, setBusy] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  const fileRef = useRef(null);

  const knownNames = useMemo(
    () => new Set([...categories.map((c) => c.name), ...TRANSFER_CATEGORIES]),
    [categories],
  );
  const existingFingerprints = useMemo(
    () => new Set(existingTransactions.map(transactionFingerprint)),
    [existingTransactions]
  );

  // Full dropdown list: existing categories, transfer types, plus any new ones
  // the LLM proposed across the parsed rows.
  const categoryOptions = useMemo(() => {
    const names = new Set([...categories.map((c) => c.name), ...TRANSFER_CATEGORIES]);
    rows.forEach((r) => { if (r.category) names.add(r.category); });
    return Array.from(names).sort((a, b) => a.localeCompare(b));
  }, [categories, rows]);

  async function onFile(e) {
    const file = e.target.files[0];
    if (!file) return;
    setFileName(file.name);
    setStatusFilter("all");
    setBusy(true); setError(""); setDone("");
    try {
      const data = await parseStatement(file);
      const seenInFile = new Set();
      setRows(data.rows.map((r) => {
        const fp = transactionFingerprint(r);
        const clientDup = existingFingerprints.has(fp) || seenInFile.has(fp);
        seenInFile.add(fp);
        const serverStatus = r.reconcile_status;
        const reconcileStatus = serverStatus
          ? (serverStatus === "missing" && clientDup ? "matched" : serverStatus)
          : (clientDup ? "matched" : "missing");
        const possibleDuplicate = reconcileStatus === "matched" || clientDup;
        return {
          ...r,
          category: r.suggested_category || "",
          account_id: r.default_account_id || "",
          reconcileStatus,
          possibleDuplicate,
          // Default to importing missing rows only; matched & discrepancies require explicit review.
          include: reconcileStatus === "missing",
        };
      }));
    } catch (err) {
      setError(
        err.status === 429
          ? err.message
          : err.message || "Failed to parse statement."
      );
      setRows([]);
    } finally {
      setBusy(false);
    }
  }

  function update(i, field, value) {
    setRows((rs) => rs.map((r, idx) => (idx === i ? { ...r, [field]: value } : r)));
  }

  function clearAll({ keepDone = false } = {}) {
    setRows([]); setFileName(""); setError(""); setStatusFilter("all");
    if (!keepDone) setDone("");
    if (fileRef.current) fileRef.current.value = "";
  }

  async function onImport() {
    setBusy(true); setImporting(true); setError(""); setDone("");
    const payload = rows
      .filter((r) => r.include)
      .map(({ date, item, amount, source, category, account_id }) => ({
        date,
        item,
        amount,
        source,
        category: category || null,
        ...(account_id || targetAccountId ? { account_id: account_id || targetAccountId } : {}),
      }));
    try {
      const res = await importStatement(payload);
      queryClient.invalidateQueries({ queryKey: ["transactions"] });
      queryClient.invalidateQueries({ queryKey: queryKeys.categories });
      queryClient.invalidateQueries({ queryKey: queryKeys.accounts });
      queryClient.invalidateQueries({ queryKey: queryKeys.merchantRules });
      clearAll({ keepDone: true });
      setDone(`Imported ${res.inserted} transactions.`);
    } catch (err) {
      setError(err.response?.data?.detail || "Import failed.");
    } finally {
      setBusy(false); setImporting(false);
    }
  }

  const included = rows.filter((r) => r.include);
  const selectedCount = included.length;
  const matchedCount = rows.filter((r) => r.reconcileStatus === "matched").length;
  const discrepancyCount = rows.filter((r) => r.reconcileStatus === "discrepancy").length;
  const missingCount = rows.filter((r) => r.reconcileStatus === "missing").length;
  const net = included.reduce((s, r) => s + r.amount, 0);

  const indexedRows = useMemo(
    () => rows
      .map((row, idx) => ({ row, idx }))
      .filter(({ row }) => statusFilter === "all" || row.reconcileStatus === statusFilter),
    [rows, statusFilter],
  );

  return (
    <>
      {/* Upload */}
      <section className="card">
        <div className="card-head">
          <div className="card-title">Import &amp; Reconcile Statement</div>
        </div>
        <p style={{ margin: "0 0 14px", color: "var(--muted)", fontSize: 14 }}>
          Upload a DBS/POSB PDF statement to reconcile against your ledger — spot amount discrepancies for disputes, skip already-logged rows, and import missing transactions with your remembered shop categories.
        </p>
        {error && <div className="form-error" role="alert">{error}</div>}
        {done && <div className="form-ok" role="status">{done}</div>}
        <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
          <label className="btn btn-outline" style={{ cursor: busy ? "default" : "pointer" }}>
            {busy ? (importing ? "Importing…" : "Parsing statement…") : "Choose PDF"}
            <input
              ref={fileRef}
              type="file"
              accept="application/pdf"
              onChange={onFile}
              disabled={busy}
              style={{ display: "none" }}
            />
          </label>
          {fileName && <span className="row-sub">{fileName}</span>}
          {rows.length > 0 && accounts.length > 0 && (
            <select
              className="select"
              aria-label="Default account for imported rows"
              style={{ width: "auto" }}
              value={targetAccountId}
              onChange={(e) => setTargetAccountId(e.target.value)}
            >
              <option value="">Account: auto / none</option>
              {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
          )}
          {rows.length > 0 && (
            <button type="button" className="btn btn-ghost" style={{ marginLeft: "auto" }} onClick={() => clearAll()} disabled={busy}>
              Clear
            </button>
          )}
        </div>
        {busy && !importing && (
          <div className="skeleton-stack" style={{ marginTop: 16 }} aria-busy="true" aria-label="Parsing PDF statement">
            <div className="skeleton skeleton-line" style={{ width: "60%" }} />
            <div className="skeleton skeleton-line" style={{ height: 36 }} />
            <div className="skeleton skeleton-line" style={{ height: 36 }} />
          </div>
        )}
      </section>

      {rows.length > 0 && (
        <>
          {discrepancyCount > 0 && (
            <div
              role="alert"
              style={{
                padding: "12px 16px",
                borderRadius: "var(--radius-md)",
                background: "var(--red-soft)",
                color: "var(--red)",
                fontSize: 13.5,
                fontWeight: 500,
              }}
            >
              Found {discrepancyCount} amount discrepanc{discrepancyCount === 1 ? "y" : "ies"} against your logged transactions — review highlighted rows below for potential billing disputes.
            </div>
          )}

          {matchedCount > 0 && (
            <div
              role="status"
              style={{
                padding: "12px 16px",
                borderRadius: "var(--radius-md)",
                background: "var(--amber-soft)",
                color: "var(--amber)",
                fontSize: 13.5,
                fontWeight: 500,
              }}
            >
              Matched and unchecked {matchedCount} already-logged transaction{matchedCount === 1 ? "" : "s"}. Re-check any row if it was a separate purchase.
            </div>
          )}

          {/* 3-State Reconciliation Summary */}
          <div className="grid-4">
            <div className="stat" style={discrepancyCount > 0 ? { borderColor: "var(--red)" } : undefined}>
              <div className="stat-label">Discrepancies</div>
              <div className="stat-value" style={discrepancyCount > 0 ? { color: "var(--red)" } : undefined}>{discrepancyCount}</div>
              <div className="stat-note">Amount mismatch (±3d)</div>
            </div>
            <div className="stat accent">
              <div className="stat-label">Missing</div>
              <div className="stat-value">{missingCount}</div>
              <div className="stat-note">Not in ledger yet</div>
            </div>
            <div className="stat">
              <div className="stat-label">Matched</div>
              <div className="stat-value">{matchedCount}</div>
              <div className="stat-note">Already logged</div>
            </div>
            <div className="stat">
              <div className="stat-label">Selected Net</div>
              <div className="stat-value">{signed(net)}</div>
              <div className="stat-note">{selectedCount} row{selectedCount === 1 ? "" : "s"} to import</div>
            </div>
          </div>

          {/* Review table */}
          <section className="card">
            <div className="card-head" style={{ flexWrap: "wrap", gap: 8 }}>
              <div className="card-title">Reconciliation Review</div>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginLeft: "auto" }}>
                {[
                  { key: "all", label: `All (${rows.length})` },
                  { key: "discrepancy", label: `Discrepancies (${discrepancyCount})` },
                  { key: "missing", label: `Missing (${missingCount})` },
                  { key: "matched", label: `Matched (${matchedCount})` },
                ].map((tab) => (
                  <button
                    key={tab.key}
                    type="button"
                    className={`btn btn-sm ${statusFilter === tab.key ? "btn-primary" : "btn-outline"}`}
                    onClick={() => setStatusFilter(tab.key)}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="table-scroll">
              <table className="tbl">
                <thead>
                  <tr>
                    <th style={{ width: 36 }}></th>
                    <th>Date</th>
                    <th>Item &amp; Status</th>
                    <th>Source</th>
                    <th>Category</th>
                    <th className="num">Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {indexedRows.map(({ row: r, idx: i }) => {
                    const income = r.amount > 0;
                    const isNew = r.category && !knownNames.has(r.category);
                    const isDiscrepancy = r.reconcileStatus === "discrepancy";
                    const isMatched = r.reconcileStatus === "matched";
                    return (
                      <tr
                        key={i}
                        style={{
                          opacity: r.include || isDiscrepancy ? 1 : 0.55,
                          background: isDiscrepancy ? "var(--red-soft)" : undefined,
                        }}
                      >
                        <td>
                          <input
                            type="checkbox"
                            aria-label={`Include ${r.item}`}
                            checked={r.include}
                            disabled={busy}
                            onChange={(e) => update(i, "include", e.target.checked)}
                          />
                        </td>
                        <td className="tnum" style={{ color: "var(--muted)", whiteSpace: "nowrap" }}>{r.date}</td>
                        <td style={{ minWidth: 220 }}>
                          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                            <input
                              className="input"
                              aria-label={`Item name for row ${i + 1}`}
                              value={r.item}
                              disabled={busy}
                              onChange={(e) => update(i, "item", e.target.value)}
                            />
                            <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                              {isDiscrepancy && (
                                <span className="chip" style={{ background: "var(--red)", color: "#fff", fontSize: 11 }}>
                                  Discrepancy ({signed(r.amount_delta)})
                                </span>
                              )}
                              {isMatched && <span className="dup-badge">Possible duplicate</span>}
                              {r.from_memory && (
                                <span className="chip" style={{ fontSize: 11 }}>Remembered</span>
                              )}
                            </div>
                            {r.matched_tx && (
                              <div className="row-sub">
                                Ledger: {r.matched_tx.date} · {r.matched_tx.item} ({signed(r.matched_tx.amount)})
                              </div>
                            )}
                          </div>
                        </td>
                        <td>{r.source ? <span className="chip">{sourceLabel(r.source)}</span> : <span className="row-sub">—</span>}</td>
                        <td style={{ minWidth: 170 }}>
                          <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                            <select
                              className="select"
                              aria-label={`Category for ${r.item}`}
                              value={r.category}
                              disabled={busy}
                              onChange={(e) => update(i, "category", e.target.value)}
                            >
                              <option value="">Uncategorized</option>
                              {categoryOptions.map((name) => (
                                <option key={name} value={name}>{name}</option>
                              ))}
                            </select>
                            {isNew && <span className="chip">NEW</span>}
                          </span>
                        </td>
                        <td className="num" style={{ fontWeight: 700, color: income ? "var(--green)" : "var(--ink)" }}>
                          {signed(r.amount)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div className="modal-actions">
              <button type="button" className="btn btn-outline" onClick={() => clearAll()} disabled={busy}>
                Cancel
              </button>
              <button type="button" className="btn btn-primary" onClick={onImport} disabled={busy || selectedCount === 0}>
                {importing ? "Importing…" : `Import ${selectedCount} selected`}
              </button>
            </div>
          </section>
        </>
      )}
    </>
  );
}
