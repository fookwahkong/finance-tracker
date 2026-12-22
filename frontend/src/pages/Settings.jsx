import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  getCategories, createCategory, deleteCategory,
  getTransactions, getBudgets, getSubscriptions, getSavings, getNetWorth,
} from "../api/client";
import { getClaims } from "../api/claims";
import { getTravelGroups } from "../api/travel";
import { getInvestTransactions } from "../api/investments";
import { queryKeys } from "../api/queryKeys";
import { useAuth } from "../auth/AuthContext";
import ConfirmDialog from "../components/ConfirmDialog";

function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export default function Settings() {
  const { signOut } = useAuth();
  const queryClient = useQueryClient();
  const { data: categories = [], isLoading } = useQuery({
    queryKey: queryKeys.categories,
    queryFn: getCategories,
  });
  const [newName, setNewName] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [pendingDelete, setPendingDelete] = useState(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const [exporting, setExporting] = useState(false);
  const [exportStatus, setExportStatus] = useState("");

  async function handleAdd(e) {
    e.preventDefault();
    if (!newName.trim()) return;
    setSaving(true);
    try {
      await createCategory(newName.trim());
      setNewName("");
      setError("");
      queryClient.invalidateQueries({ queryKey: queryKeys.categories });
    } catch (err) {
      setError(err?.response?.data?.detail || "Failed to add category.");
    } finally {
      setSaving(false);
    }
  }

  async function confirmDelete() {
    if (!pendingDelete) return;
    setDeleting(true);
    setDeleteError("");
    try {
      await deleteCategory(pendingDelete.id);
      setPendingDelete(null);
      queryClient.invalidateQueries({ queryKey: queryKeys.categories });
    } catch (err) {
      setDeleteError(err?.response?.data?.detail || "Failed to delete category.");
    } finally {
      setDeleting(false);
    }
  }

  async function exportAllJson() {
    setExporting(true);
    setExportStatus("");
    try {
      const results = await Promise.allSettled([
        getTransactions(),
        getCategories(),
        getBudgets(),
        getSubscriptions(),
        getSavings(),
        getNetWorth(),
        getClaims(),
        getTravelGroups(),
        getInvestTransactions(),
      ]);
      const pick = (i, fallback) => (results[i].status === "fulfilled" ? results[i].value : fallback);
      const snapshot = {
        exported_at: new Date().toISOString(),
        base_currency: "SGD",
        transactions: pick(0, []),
        categories: pick(1, []),
        budgets: pick(2, []),
        subscriptions: pick(3, []),
        savings: pick(4, null),
        net_worth: pick(5, []),
        claims: pick(6, []),
        travel_groups: pick(7, []),
        invest_transactions: pick(8, []),
      };
      const stamp = new Date().toISOString().slice(0, 10);
      triggerDownload(
        new Blob([JSON.stringify(snapshot, null, 2)], { type: "application/json" }),
        `finance-tracker-backup-${stamp}.json`
      );
      setExportStatus("Full backup downloaded.");
    } catch {
      setExportStatus("Unable to export backup right now.");
    } finally {
      setExporting(false);
    }
  }

  async function exportAllCsv() {
    setExporting(true);
    setExportStatus("");
    try {
      const txs = await getTransactions();
      const head = ["date", "item", "category", "amount_sgd", "currency", "foreign_amount", "source"];
      const rows = (txs || []).map((t) =>
        [t.date, t.item, t.category || "", t.amount, t.currency || "SGD", t.foreign_amount ?? "", t.source || ""]
          .map((v) => `"${String(v).replace(/"/g, '""')}"`).join(",")
      );
      const stamp = new Date().toISOString().slice(0, 10);
      triggerDownload(
        new Blob([[head.join(","), ...rows].join("\n")], { type: "text/csv" }),
        `finance-tracker-transactions-${stamp}.csv`
      );
      setExportStatus(`Exported ${rows.length} transactions as CSV.`);
    } catch {
      setExportStatus("Unable to export CSV right now.");
    } finally {
      setExporting(false);
    }
  }

  return (
    <>
      <section className="card" style={{ maxWidth: 560 }}>
        <div className="card-head"><div className="card-title">Account &amp; Data Export</div></div>
        <p style={{ margin: "0 0 14px", fontSize: 13.5, color: "var(--muted)" }}>
          Download a portable copy of your records anytime, or sign out of this device.
        </p>
        {exportStatus && <div className="form-ok" role="status">{exportStatus}</div>}
        <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
          <button type="button" className="btn btn-outline" onClick={exportAllJson} disabled={exporting}>
            {exporting ? "Exporting…" : "Export full backup (JSON)"}
          </button>
          <button type="button" className="btn btn-outline" onClick={exportAllCsv} disabled={exporting}>
            Export all transactions (CSV)
          </button>
          <button type="button" className="btn btn-danger" onClick={signOut}>
            Sign out
          </button>
        </div>
      </section>

      <section className="card" style={{ maxWidth: 560 }}>
        <div className="card-head"><div className="card-title">Categories</div></div>

        <form onSubmit={handleAdd} style={{ display: "flex", gap: 10, marginBottom: 20 }}>
          <div style={{ flex: 1 }}>
            <input
              className="input"
              type="text"
              placeholder="New category name…"
              value={newName}
              onChange={(e) => { setNewName(e.target.value); setError(""); }}
              aria-label="New category name"
            />
            {error && <p className="field-error" role="alert">{error}</p>}
          </div>
          <button type="submit" className="btn btn-primary" disabled={saving || !newName.trim()}>
            {saving ? "Adding…" : "Add"}
          </button>
        </form>

        {isLoading ? (
          <div className="skeleton-stack" aria-busy="true" aria-label="Loading categories">
            <div className="skeleton skeleton-line" style={{ height: 34 }} />
            <div className="skeleton skeleton-line" style={{ height: 34 }} />
          </div>
        ) : categories.length === 0 ? (
          <div className="empty">No categories yet. Add one above.</div>
        ) : (
          categories.map((cat) => (
            <div className="row" key={cat.id}>
              <span className="chip">{cat.name}</span>
              <button
                type="button"
                className="btn btn-danger btn-sm"
                style={{ marginLeft: "auto" }}
                onClick={() => { setDeleteError(""); setPendingDelete(cat); }}
                aria-label={`Delete ${cat.name}`}
              >
                Delete
              </button>
            </div>
          ))
        )}
      </section>

      <ConfirmDialog
        open={pendingDelete !== null}
        title={`Delete "${pendingDelete?.name}"?`}
        body="This category will be removed from your list. Existing transactions keep their current category label."
        confirmLabel="Delete"
        busy={deleting}
        error={deleteError}
        onConfirm={confirmDelete}
        onCancel={() => { setPendingDelete(null); setDeleteError(""); }}
      />
    </>
  );
}
