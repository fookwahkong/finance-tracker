import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  getCategories, createCategory, deleteCategory, updateCategoryType,
  getTransactions, getBudgets, getSubscriptions, getSavings, getNetWorth,
} from "../api/client";
import { getAccounts } from "../api/accounts";
import { getClaims } from "../api/claims";
import { getTravelGroups } from "../api/travel";
import { getInvestTransactions } from "../api/investments";
import { getApiTokens, createApiToken, revokeApiToken } from "../api/tokens";
import {
  getMerchantRules,
  upsertMerchantRule,
  deleteMerchantRule,
  clearMerchantRules,
  seedMerchantRules,
} from "../api/merchantRules";
import { queryKeys } from "../api/queryKeys";
import { useAuth } from "../auth/AuthContext";
import ConfirmDialog from "../components/ConfirmDialog";
import { TRANSFER_CATEGORIES, categoryType } from "../lib/categories";

function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function formatStamp(iso) {
  if (!iso) return "Never";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("en-SG", { year: "numeric", month: "short", day: "numeric" });
}

function tokenStatus(tok) {
  if (tok.revoked_at) return "Revoked";
  if (tok.expires_at && new Date(tok.expires_at).getTime() <= Date.now()) return "Expired";
  return "Active";
}

export default function Settings() {
  const { signOut } = useAuth();
  const queryClient = useQueryClient();
  const { data: categories = [], isLoading } = useQuery({
    queryKey: queryKeys.categories,
    queryFn: getCategories,
  });
  const {
    data: tokenWorkspace = { tokens: [], migrated: true },
    isLoading: tokensLoading,
  } = useQuery({
    queryKey: queryKeys.apiTokens,
    queryFn: getApiTokens,
    retry: false,
  });
  const {
    data: rulesWorkspace = { rules: [], migrated: true },
    isLoading: rulesLoading,
  } = useQuery({
    queryKey: queryKeys.merchantRules,
    queryFn: () => getMerchantRules().catch(() => ({ rules: [], migrated: true })),
    retry: false,
  });
  const { data: accountWorkspace = { accounts: [] } } = useQuery({
    queryKey: queryKeys.accounts,
    queryFn: () => getAccounts().catch(() => ({ accounts: [] })),
    retry: false,
  });

  const [newName, setNewName] = useState("");
  const [newType, setNewType] = useState("expense");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [switchingCatId, setSwitchingCatId] = useState(null);
  const [pendingDelete, setPendingDelete] = useState(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const [exporting, setExporting] = useState(false);
  const [exportStatus, setExportStatus] = useState("");

  // API token state
  const [tokenName, setTokenName] = useState("");
  const [expiresInDays, setExpiresInDays] = useState("");
  const [selectedScopes, setSelectedScopes] = useState({
    "widget:read": true,
    "transactions:write": false,
  });
  const [tokenBusy, setTokenBusy] = useState(false);
  const [tokenError, setTokenError] = useState("");
  const [createdToken, setCreatedToken] = useState(null);
  const [copiedMsg, setCopiedMsg] = useState("");
  const [pendingRevoke, setPendingRevoke] = useState(null);
  const [revoking, setRevoking] = useState(false);
  const [revokeError, setRevokeError] = useState("");

  // Shop Memory state
  const [ruleForm, setRuleForm] = useState({
    merchant_key: "",
    match_type: "exact",
    display_name: "",
    category: "",
    default_account_id: "",
  });
  const [showMoreRuleOpts, setShowMoreRuleOpts] = useState(false);
  const [ruleSearch, setRuleSearch] = useState("");
  const [ruleBusy, setRuleBusy] = useState(false);
  const [ruleStatus, setRuleStatus] = useState("");
  const [ruleError, setRuleError] = useState("");
  const [pendingClearRules, setPendingClearRules] = useState(false);
  const [clearingRules, setClearingRules] = useState(false);
  const [clearRulesError, setClearRulesError] = useState("");

  const tokens = tokenWorkspace?.tokens || [];
  const tokensMigrated = tokenWorkspace?.migrated !== false;
  const rules = rulesWorkspace?.rules || [];
  const rulesMigrated = rulesWorkspace?.migrated !== false;
  const accounts = accountWorkspace?.accounts || [];
  const accountById = useMemo(
    () => Object.fromEntries(accounts.map((a) => [a.id, a])),
    [accounts],
  );
  const expenseCategories = useMemo(
    () => categories.filter((c) => categoryType(c) === "expense"),
    [categories],
  );
  const incomeCategories = useMemo(
    () => categories.filter((c) => categoryType(c) === "income"),
    [categories],
  );
  const filteredRules = useMemo(() => {
    const q = ruleSearch.trim().toLowerCase();
    if (!q) return rules;
    return rules.filter((r) =>
      String(r.display_name || "").toLowerCase().includes(q)
      || String(r.merchant_key || "").toLowerCase().includes(q)
      || String(r.category || "").toLowerCase().includes(q)
    );
  }, [rules, ruleSearch]);
  const widgetUrl = `${window.location.origin}/api/widget/summary`;
  const quickIngestUrl = `${window.location.origin}/api/ingest/quick`;

  async function handleAdd(e) {
    e.preventDefault();
    if (!newName.trim()) return;
    setSaving(true);
    try {
      await createCategory(newName.trim(), newType);
      setNewName("");
      setError("");
      queryClient.invalidateQueries({ queryKey: queryKeys.categories });
    } catch (err) {
      setError(err?.response?.data?.detail || "Failed to add category.");
    } finally {
      setSaving(false);
    }
  }

  async function handleSwitchCategoryType(cat) {
    const nextType = categoryType(cat) === "income" ? "expense" : "income";
    setSwitchingCatId(cat.id);
    setError("");
    try {
      await updateCategoryType(cat.id, nextType);
      queryClient.invalidateQueries({ queryKey: queryKeys.categories });
    } catch (err) {
      setError(err?.response?.data?.detail || "Failed to update category type.");
    } finally {
      setSwitchingCatId(null);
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

  async function handleCreateToken(e) {
    e.preventDefault();
    if (!tokenName.trim()) return;
    const scopes = Object.entries(selectedScopes)
      .filter(([, checked]) => checked)
      .map(([scope]) => scope);
    if (scopes.length === 0) {
      setTokenError("Select at least one permission scope.");
      return;
    }
    setTokenBusy(true);
    setTokenError("");
    setCopiedMsg("");
    try {
      const payload = {
        name: tokenName.trim(),
        scopes,
      };
      if (expiresInDays) {
        payload.expires_in_days = Number(expiresInDays);
      }
      const created = await createApiToken(payload);
      setCreatedToken(created);
      setTokenName("");
      setExpiresInDays("");
      queryClient.invalidateQueries({ queryKey: queryKeys.apiTokens });
    } catch (err) {
      setTokenError(err?.response?.data?.detail || "Failed to create API token.");
    } finally {
      setTokenBusy(false);
    }
  }

  async function confirmRevokeToken() {
    if (!pendingRevoke) return;
    setRevoking(true);
    setRevokeError("");
    try {
      await revokeApiToken(pendingRevoke.id);
      setPendingRevoke(null);
      queryClient.invalidateQueries({ queryKey: queryKeys.apiTokens });
    } catch (err) {
      setRevokeError(err?.response?.data?.detail || "Failed to revoke API token.");
    } finally {
      setRevoking(false);
    }
  }

  async function handleSaveRule(e) {
    e.preventDefault();
    if (!ruleForm.merchant_key.trim() || !ruleForm.category) return;
    setRuleBusy(true);
    setRuleError("");
    setRuleStatus("");
    try {
      await upsertMerchantRule({
        merchant_key: ruleForm.merchant_key.trim(),
        match_type: ruleForm.match_type,
        display_name: ruleForm.display_name.trim() || null,
        category: ruleForm.category,
        default_account_id: ruleForm.default_account_id || null,
      });
      setRuleForm({
        merchant_key: "",
        match_type: "exact",
        display_name: "",
        category: "",
        default_account_id: "",
      });
      setRuleStatus("Merchant rule saved.");
      queryClient.invalidateQueries({ queryKey: queryKeys.merchantRules });
    } catch (err) {
      setRuleError(err?.response?.data?.detail || "Failed to save merchant rule.");
    } finally {
      setRuleBusy(false);
    }
  }

  async function handleSeedRules() {
    setRuleBusy(true);
    setRuleError("");
    setRuleStatus("");
    try {
      const res = await seedMerchantRules();
      setRuleStatus(
        res.created > 0
          ? `Learned ${res.created} shop rule${res.created === 1 ? "" : "s"} from your history.`
          : "No new shop rules to learn — you're already up to date."
      );
      queryClient.invalidateQueries({ queryKey: queryKeys.merchantRules });
    } catch (err) {
      setRuleError(err?.response?.data?.detail || "Unable to learn rules from history.");
    } finally {
      setRuleBusy(false);
    }
  }

  async function confirmClearRules() {
    setClearingRules(true);
    setClearRulesError("");
    setRuleError("");
    setRuleStatus("");
    try {
      await clearMerchantRules();
      setPendingClearRules(false);
      setRuleSearch("");
      setRuleStatus("Cleared all remembered shop rules.");
      queryClient.invalidateQueries({ queryKey: queryKeys.merchantRules });
    } catch (err) {
      setClearRulesError(err?.response?.data?.detail || "Unable to clear shop rules.");
    } finally {
      setClearingRules(false);
    }
  }

  async function handleDeleteRule(rule) {
    setRuleBusy(true);
    setRuleError("");
    setRuleStatus("");
    try {
      await deleteMerchantRule(rule.id);
      queryClient.invalidateQueries({ queryKey: queryKeys.merchantRules });
    } catch (err) {
      setRuleError(err?.response?.data?.detail || "Unable to delete rule.");
    } finally {
      setRuleBusy(false);
    }
  }

  async function copyText(text, label) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedMsg(`${label} copied.`);
    } catch {
      setCopiedMsg("Copy failed — select and copy manually.");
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
      <section className="card" style={{ maxWidth: 640 }}>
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

      <section className="card" style={{ maxWidth: 640 }}>
        <div className="card-head"><div className="card-title">Phone Widgets &amp; Shortcut API Tokens</div></div>
        <p style={{ margin: "0 0 14px", fontSize: 13.5, color: "var(--muted)" }}>
          Create revocable scoped tokens for iOS/Android widgets (<code>widget:read</code>) or Apple Pay / quick-log shortcuts (<code>transactions:write</code>).
        </p>

        {!tokensMigrated && (
          <div className="form-error" role="status" style={{ background: "var(--amber-soft)", color: "var(--amber)" }}>
            Run <code>db/011_api_tokens.sql</code> in Supabase SQL Editor to enable revocable API tokens.
          </div>
        )}

        {createdToken && (
          <div className="form-ok" role="status" style={{ marginBottom: 14 }}>
            <div style={{ fontWeight: 600, marginBottom: 4 }}>
              Token created for “{createdToken.name}” — copy it now, it won’t be shown again:
            </div>
            <code style={{ display: "block", wordBreak: "break-all", margin: "6px 0", fontSize: 12.5 }}>
              {createdToken.token}
            </code>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 8 }}>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => copyText(createdToken.token, "Token")}
              >
                Copy token
              </button>
              <button
                type="button"
                className="btn btn-outline btn-sm"
                onClick={() => copyText(`curl -H "Authorization: Bearer ${createdToken.token}" "${widgetUrl}"`, "curl command")}
              >
                Copy curl test
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => { setCreatedToken(null); setCopiedMsg(""); }}
              >
                Dismiss
              </button>
            </div>
            {copiedMsg && <div style={{ marginTop: 6, fontSize: 12 }}>{copiedMsg}</div>}
          </div>
        )}

        <form onSubmit={handleCreateToken} style={{ display: "flex", flexDirection: "column", gap: 10, marginBottom: 16 }}>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <input
              className="input"
              type="text"
              placeholder="Token name (e.g. iPhone Widget, Apple Pay)…"
              value={tokenName}
              onChange={(e) => { setTokenName(e.target.value); setTokenError(""); }}
              aria-label="API token name"
              style={{ flex: "1 1 200px" }}
            />
            <select
              className="select"
              aria-label="Token expiry"
              value={expiresInDays}
              onChange={(e) => setExpiresInDays(e.target.value)}
              style={{ width: "auto" }}
            >
              <option value="">Never expires</option>
              <option value="30">30 days</option>
              <option value="90">90 days</option>
              <option value="365">1 year</option>
            </select>
            <button type="submit" className="btn btn-primary" disabled={tokenBusy || !tokenName.trim()}>
              {tokenBusy ? "Creating…" : "Create token"}
            </button>
          </div>
          <div style={{ display: "flex", gap: 16, flexWrap: "wrap", fontSize: 13 }}>
            <label style={{ display: "inline-flex", alignItems: "center", gap: 6, cursor: "pointer" }}>
              <input
                type="checkbox"
                checked={selectedScopes["widget:read"]}
                onChange={(e) => setSelectedScopes((s) => ({ ...s, "widget:read": e.target.checked }))}
              />
              <code>widget:read</code> <span style={{ color: "var(--muted)" }}>(Phone widgets)</span>
            </label>
            <label style={{ display: "inline-flex", alignItems: "center", gap: 6, cursor: "pointer" }}>
              <input
                type="checkbox"
                checked={selectedScopes["transactions:write"]}
                onChange={(e) => setSelectedScopes((s) => ({ ...s, "transactions:write": e.target.checked }))}
              />
              <code>transactions:write</code> <span style={{ color: "var(--muted)" }}>(Apple Pay / Shortcuts quick-log)</span>
            </label>
          </div>
        </form>
        {tokenError && <p className="field-error" role="alert" style={{ marginTop: -8, marginBottom: 12 }}>{tokenError}</p>}

        {tokensLoading ? (
          <div className="skeleton-stack" aria-busy="true" aria-label="Loading API tokens">
            <div className="skeleton skeleton-line" style={{ height: 34 }} />
          </div>
        ) : tokens.length === 0 ? (
          <div className="empty">No API tokens yet. Create one above for your phone widget or shortcuts.</div>
        ) : (
          tokens.map((tok) => {
            const status = tokenStatus(tok);
            const active = status === "Active";
            return (
              <div className="row" key={tok.id} style={{ alignItems: "center", gap: 10 }}>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div className="row-name">
                    {tok.name}{" "}
                    <span className="chip" style={{ fontSize: 11, marginLeft: 4 }}>
                      {status}
                    </span>
                  </div>
                  <div className="row-sub">
                    <code>{tok.token_prefix}…</code> · {(tok.scopes || []).join(", ")} · Last used: {formatStamp(tok.last_used_at)}
                    {tok.expires_at ? ` · Expires ${formatStamp(tok.expires_at)}` : ""}
                  </div>
                </div>
                {active && (
                  <button
                    type="button"
                    className="btn btn-danger btn-sm"
                    onClick={() => { setRevokeError(""); setPendingRevoke(tok); }}
                    aria-label={`Revoke ${tok.name}`}
                  >
                    Revoke
                  </button>
                )}
              </div>
            );
          })
        )}

        <details style={{ marginTop: 14, fontSize: 12.5, color: "var(--muted)" }}>
          <summary style={{ cursor: "pointer", fontWeight: 600 }}>Quick iOS &amp; Android setup</summary>
          <div style={{ marginTop: 8, lineHeight: 1.6 }}>
            Widget endpoint: <code>GET {widgetUrl}</code><br />
            Quick-log endpoint: <code>POST {quickIngestUrl}</code> (send <code>{"{\"merchant\":\"FairPrice\",\"amount\":12.5}"}</code> or <code>{"{\"text\":\"kopi 3.50\"}"}</code>)<br />
            Header: <code>Authorization: Bearer ft_...</code><br />
            Full iOS Scriptable, Apple Pay Automation, and Android KWGT / HTTP Shortcuts recipes live in <code>docs/widgets.md</code>.
          </div>
        </details>
      </section>

      <section className="card" style={{ maxWidth: 640 }}>
        <div className="card-head" style={{ flexWrap: "wrap", gap: 8 }}>
          <div className="card-title">Shop Memory</div>
          <div style={{ display: "flex", gap: 8, marginLeft: "auto", flexWrap: "wrap" }}>
            <button
              type="button"
              className="btn btn-outline btn-sm"
              onClick={handleSeedRules}
              disabled={ruleBusy || !rulesMigrated}
            >
              Learn from my history
            </button>
            {rules.length > 0 && (
              <button
                type="button"
                className="btn btn-danger btn-sm"
                onClick={() => { setClearRulesError(""); setPendingClearRules(true); }}
                disabled={ruleBusy}
              >
                Clear all
              </button>
            )}
          </div>
        </div>
        <p style={{ margin: "0 0 14px", fontSize: 13.5, color: "var(--muted)" }}>
          Remembers each shop’s category for future auto-logged transactions (Gmail alerts, Apple Pay shortcuts, Telegram, and statements).
        </p>

        {!rulesMigrated && (
          <div className="form-error" role="status" style={{ background: "var(--amber-soft)", color: "var(--amber)" }}>
            Run <code>db/012_merchant_rules.sql</code> in Supabase SQL Editor to enable shop preference memory.
          </div>
        )}
        {ruleStatus && <div className="form-ok" role="status" style={{ marginBottom: 12 }}>{ruleStatus}</div>}
        {ruleError && <div className="form-error" role="alert" style={{ marginBottom: 12 }}>{ruleError}</div>}

        <form onSubmit={handleSaveRule} style={{ display: "flex", flexDirection: "column", gap: 8, marginBottom: 14 }}>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <input
              className="input"
              type="text"
              placeholder="Shop name (e.g. FairPrice, YouTrip)…"
              aria-label="Shop name"
              value={ruleForm.merchant_key}
              onChange={(e) => setRuleForm((f) => ({ ...f, merchant_key: e.target.value }))}
              style={{ flex: "1 1 180px" }}
            />
            <select
              className="select"
              aria-label="Rule category"
              value={ruleForm.category}
              onChange={(e) => setRuleForm((f) => ({ ...f, category: e.target.value }))}
              style={{ width: "auto", minWidth: 150 }}
              required
            >
              <option value="">Category…</option>
              {expenseCategories.length > 0 && (
                <optgroup label="Expenditure">
                  {expenseCategories.map((c) => <option key={c.id} value={c.name}>{c.name}</option>)}
                </optgroup>
              )}
              {incomeCategories.length > 0 && (
                <optgroup label="Income">
                  {incomeCategories.map((c) => <option key={c.id} value={c.name}>{c.name}</option>)}
                </optgroup>
              )}
              <optgroup label="Transfers (excluded from spending)">
                {TRANSFER_CATEGORIES.map((name) => <option key={name} value={name}>{name}</option>)}
              </optgroup>
            </select>
            <button
              type="submit"
              className="btn btn-primary btn-sm"
              disabled={ruleBusy || !ruleForm.merchant_key.trim() || !ruleForm.category}
            >
              Save
            </button>
          </div>

          <div>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              style={{ padding: "2px 6px", fontSize: 12, color: "var(--muted)" }}
              onClick={() => setShowMoreRuleOpts((v) => !v)}
            >
              {showMoreRuleOpts ? "Hide options" : "More options"}
            </button>
          </div>

          {showMoreRuleOpts && (
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <select
                className="select"
                aria-label="Match type"
                value={ruleForm.match_type}
                onChange={(e) => setRuleForm((f) => ({ ...f, match_type: e.target.value }))}
                style={{ width: "auto" }}
              >
                <option value="exact">Exact match</option>
                <option value="contains">Contains keyword</option>
              </select>
              <input
                className="input"
                type="text"
                placeholder="Clean display name (optional)"
                aria-label="Clean display name"
                value={ruleForm.display_name}
                onChange={(e) => setRuleForm((f) => ({ ...f, display_name: e.target.value }))}
                style={{ flex: "1 1 150px" }}
              />
              {accounts.length > 0 && (
                <select
                  className="select"
                  aria-label="Rule default account"
                  value={ruleForm.default_account_id}
                  onChange={(e) => setRuleForm((f) => ({ ...f, default_account_id: e.target.value }))}
                  style={{ width: "auto" }}
                >
                  <option value="">Account: any</option>
                  {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                </select>
              )}
            </div>
          )}
        </form>

        {rules.length > 5 && (
          <input
            className="input"
            type="search"
            placeholder="Search remembered shops…"
            aria-label="Search remembered shops"
            value={ruleSearch}
            onChange={(e) => setRuleSearch(e.target.value)}
            style={{ marginBottom: 12 }}
          />
        )}

        {rulesLoading ? (
          <div className="skeleton-stack" aria-busy="true" aria-label="Loading merchant rules">
            <div className="skeleton skeleton-line" style={{ height: 34 }} />
          </div>
        ) : rules.length === 0 ? (
          <div className="empty">
            No remembered shops yet. Edit any transaction’s category or click “Learn from my history” above.
          </div>
        ) : filteredRules.length === 0 ? (
          <div className="empty">No remembered shops match “{ruleSearch}”.</div>
        ) : (
          filteredRules.map((rule) => (
            <div className="row" key={rule.id} style={{ alignItems: "center", gap: 8 }}>
              <div style={{ minWidth: 0, flex: 1 }}>
                <div className="row-name" style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
                  <span>{rule.display_name || rule.merchant_key}</span>
                  <span className="chip" style={{ fontSize: 11 }}>{rule.category}</span>
                  {rule.match_type === "contains" && (
                    <span className="chip" style={{ fontSize: 11 }}>contains</span>
                  )}
                  {rule.default_account_id && accountById[rule.default_account_id] && (
                    <span className="row-sub" style={{ fontSize: 11.5 }}>
                      · {accountById[rule.default_account_id].name}
                    </span>
                  )}
                </div>
              </div>
              <button
                type="button"
                className="btn btn-danger btn-sm"
                onClick={() => handleDeleteRule(rule)}
                disabled={ruleBusy}
                aria-label={`Delete rule ${rule.merchant_key}`}
              >
                Delete
              </button>
            </div>
          ))
        )}
      </section>

      <section className="card" style={{ maxWidth: 640 }}>
        <div className="card-head"><div className="card-title">Categories</div></div>

        <form onSubmit={handleAdd} style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 20 }}>
          <div style={{ flex: "1 1 200px" }}>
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
          <select
            className="select"
            aria-label="Category type"
            value={newType}
            onChange={(e) => setNewType(e.target.value)}
            style={{ width: "auto" }}
          >
            <option value="expense">Expenditure</option>
            <option value="income">Income</option>
          </select>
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
          <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
            <div>
              <div style={{ fontSize: 12, fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.05em", color: "var(--muted)", marginBottom: 6 }}>
                Expenditure ({expenseCategories.length})
              </div>
              {expenseCategories.length === 0 ? (
                <div className="empty">No expenditure categories yet.</div>
              ) : (
                expenseCategories.map((cat) => (
                  <div className="row" key={cat.id} style={{ alignItems: "center", gap: 8 }}>
                    <span className="chip">{cat.name}</span>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      style={{ marginLeft: "auto", fontSize: 12 }}
                      onClick={() => handleSwitchCategoryType(cat)}
                      disabled={switchingCatId === cat.id}
                      aria-label={`Move ${cat.name} to Income`}
                    >
                      → Income
                    </button>
                    <button
                      type="button"
                      className="btn btn-danger btn-sm"
                      onClick={() => { setDeleteError(""); setPendingDelete(cat); }}
                      aria-label={`Delete ${cat.name}`}
                    >
                      Delete
                    </button>
                  </div>
                ))
              )}
            </div>

            <div>
              <div style={{ fontSize: 12, fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.05em", color: "var(--muted)", marginBottom: 6 }}>
                Income ({incomeCategories.length})
              </div>
              {incomeCategories.length === 0 ? (
                <div className="empty">No income categories yet.</div>
              ) : (
                incomeCategories.map((cat) => (
                  <div className="row" key={cat.id} style={{ alignItems: "center", gap: 8 }}>
                    <span className="chip">{cat.name}</span>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      style={{ marginLeft: "auto", fontSize: 12 }}
                      onClick={() => handleSwitchCategoryType(cat)}
                      disabled={switchingCatId === cat.id}
                      aria-label={`Move ${cat.name} to Expenditure`}
                    >
                      → Expenditure
                    </button>
                    <button
                      type="button"
                      className="btn btn-danger btn-sm"
                      onClick={() => { setDeleteError(""); setPendingDelete(cat); }}
                      aria-label={`Delete ${cat.name}`}
                    >
                      Delete
                    </button>
                  </div>
                ))
              )}
            </div>

            <div className="row-sub" style={{ fontSize: 12.5 }}>
              <strong>Transfer</strong> and <strong>Investment</strong> are built-in transfer types excluded from Spending &amp; Budgets and managed under Accounts &amp; Liabilities.
            </div>
          </div>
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

      <ConfirmDialog
        open={pendingRevoke !== null}
        title={`Revoke "${pendingRevoke?.name}"?`}
        body="Any phone widget or shortcut using this token will immediately lose access."
        confirmLabel="Revoke"
        busy={revoking}
        error={revokeError}
        onConfirm={confirmRevokeToken}
        onCancel={() => { setPendingRevoke(null); setRevokeError(""); }}
      />

      <ConfirmDialog
        open={pendingClearRules}
        title="Clear all remembered shops?"
        body="All saved shop rules will be removed. Existing transactions won't be changed, and you can re-learn from your history anytime."
        confirmLabel="Clear all"
        busy={clearingRules}
        error={clearRulesError}
        onConfirm={confirmClearRules}
        onCancel={() => { setPendingClearRules(false); setClearRulesError(""); }}
      />
    </>
  );
}
