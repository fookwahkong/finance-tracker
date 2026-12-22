import { useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { parseStatement, importStatement, getCategories, getTransactions } from "../api/client";
import { queryKeys } from "../api/queryKeys";
import { roundCents, signed } from "../lib/format";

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
  const [rows, setRows] = useState([]);
  const [fileName, setFileName] = useState("");
  const [busy, setBusy] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  const fileRef = useRef(null);

  const knownNames = useMemo(() => new Set(categories.map((c) => c.name)), [categories]);
  const existingFingerprints = useMemo(
    () => new Set(existingTransactions.map(transactionFingerprint)),
    [existingTransactions]
  );

  // Full dropdown list: existing categories plus any new ones the LLM proposed
  // (or the user typed) across the parsed rows.
  const categoryOptions = useMemo(() => {
    const names = new Set(categories.map((c) => c.name));
    rows.forEach((r) => { if (r.category) names.add(r.category); });
    return Array.from(names).sort((a, b) => a.localeCompare(b));
  }, [categories, rows]);

  async function onFile(e) {
    const file = e.target.files[0];
    if (!file) return;
    setFileName(file.name);
    setBusy(true); setError(""); setDone("");
    try {
      const data = await parseStatement(file);
      const seenInFile = new Set();
      setRows(data.rows.map((r) => {
        const fp = transactionFingerprint(r);
        const possibleDuplicate = existingFingerprints.has(fp) || seenInFile.has(fp);
        seenInFile.add(fp);
        return {
          ...r,
          category: r.suggested_category || "",
          possibleDuplicate,
          include: !possibleDuplicate,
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
    setRows([]); setFileName(""); setError("");
    if (!keepDone) setDone("");
    if (fileRef.current) fileRef.current.value = "";
  }

  async function onImport() {
    setBusy(true); setImporting(true); setError(""); setDone("");
    const payload = rows
      .filter((r) => r.include)
      .map(({ date, item, amount, source, category }) => ({
        date, item, amount, source, category: category || null,
      }));
    try {
      const res = await importStatement(payload);
      queryClient.invalidateQueries({ queryKey: ["transactions"] });
      queryClient.invalidateQueries({ queryKey: queryKeys.categories });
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
  const duplicateCount = rows.filter((r) => r.possibleDuplicate).length;
  const newCatCount = new Set(
    included.map((r) => r.category).filter((c) => c && !knownNames.has(c))
  ).size;
  const net = included.reduce((s, r) => s + r.amount, 0);

  return (
    <>
      {/* Upload */}
      <section className="card">
        <div className="card-head">
          <div className="card-title">Import Statement</div>
        </div>
        <p style={{ margin: "0 0 14px", color: "var(--muted)", fontSize: 14 }}>
          Upload a digital DBS/POSB PDF statement to extract transactions, automatically detect duplicates, review, and import.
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
          {duplicateCount > 0 && (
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
              Detected and unchecked {duplicateCount} possible duplicate{duplicateCount === 1 ? "" : "s"} already in your records. Re-check any row if it was a separate purchase.
            </div>
          )}

          {/* Summary */}
          <div className="grid-4">
            <div className="stat">
              <div className="stat-label">Rows Found</div>
              <div className="stat-value">{rows.length}</div>
              <div className="stat-note">Parsed from statement</div>
            </div>
            <div className="stat accent">
              <div className="stat-label">Selected</div>
              <div className="stat-value">{selectedCount}</div>
              <div className="stat-note">Will be imported</div>
            </div>
            <div className="stat">
              <div className="stat-label">New Categories</div>
              <div className="stat-value">{newCatCount}</div>
              <div className="stat-note">Created on import</div>
            </div>
            <div className="stat">
              <div className="stat-label">Net</div>
              <div className="stat-value">{signed(net)}</div>
              <div className="stat-note">Selected rows</div>
            </div>
          </div>

          {/* Review table */}
          <section className="card">
            <div className="card-head">
              <div className="card-title">Review Transactions</div>
              <span className="pill tnum" style={{ marginLeft: "auto" }}>{selectedCount} of {rows.length} selected</span>
            </div>
            <div className="table-scroll">
              <table className="tbl">
                <thead>
                  <tr>
                    <th style={{ width: 36 }}></th>
                    <th>Date</th>
                    <th>Item</th>
                    <th>Source</th>
                    <th>Category</th>
                    <th className="num">Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r, i) => {
                    const income = r.amount > 0;
                    const isNew = r.category && !knownNames.has(r.category);
                    return (
                      <tr key={i} style={{ opacity: r.include ? 1 : 0.5 }}>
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
                        <td style={{ minWidth: 200 }}>
                          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                            <input
                              className="input"
                              aria-label={`Item name for row ${i + 1}`}
                              value={r.item}
                              disabled={busy}
                              onChange={(e) => update(i, "item", e.target.value)}
                            />
                            {r.possibleDuplicate && <span className="dup-badge" style={{ alignSelf: "flex-start" }}>Possible duplicate</span>}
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
