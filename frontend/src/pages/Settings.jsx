import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getCategories, createCategory, deleteCategory } from "../api/client";
import { queryKeys } from "../api/queryKeys";
import { useAuth } from "../auth/AuthContext";
import ConfirmDialog from "../components/ConfirmDialog";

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

  return (
    <>
      <section className="card" style={{ maxWidth: 560 }}>
        <div className="card-head"><div className="card-title">Account</div></div>
        <button type="button" className="btn btn-outline" onClick={signOut}>
          Sign out
        </button>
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
