import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getBudgets, upsertBudget, getTransactions, getCategories } from "../api/client";
import { queryKeys } from "../api/queryKeys";
import { CATEGORIES, categoryType, emojiFor, isTransferCategory } from "../lib/categories";
import { money } from "../lib/format";
import { yearsInData, categoryYearStats, budgetStatus } from "../lib/aggregate";
import SavingsGoals from "./SavingsGoals";

const MONTH_ABBR = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const STATUS_META = {
  on: { label: "On track", cls: "status-on" },
  watch: { label: "Watch", cls: "status-watch" },
  over: { label: "Over", cls: "status-over" },
};

export default function Budget() {
  const queryClient = useQueryClient();
  const { data: budgetRows = [], isLoading: budgetsLoading } = useQuery({ queryKey: queryKeys.budgets, queryFn: getBudgets });
  const budgets = useMemo(
    () => Object.fromEntries(budgetRows.map((b) => [b.category, b.amount])),
    [budgetRows]
  );
  const { data: transactions = [], isLoading: txLoading } = useQuery({
    queryKey: queryKeys.transactions(),
    queryFn: () => getTransactions(),
  });
  const { data: userCategories = [] } = useQuery({
    queryKey: queryKeys.categories,
    queryFn: () => (getCategories ? getCategories().catch(() => []) : Promise.resolve([])),
    retry: false,
  });
  const [drafts, setDrafts] = useState({});
  const [savingCat, setSavingCat] = useState(null);
  const [saveError, setSaveError] = useState("");
  const [year, setYear] = useState(String(new Date().getFullYear()));
  const [tab, setTab] = useState("budget");

  const years = useMemo(() => yearsInData(transactions), [transactions]);

  const budgetCategories = useMemo(() => {
    const expenseList = (userCategories || [])
      .filter((c) => c?.name && !isTransferCategory(c.name) && categoryType(c) === "expense")
      .map((c) => c.name);
    return expenseList.length > 0 ? expenseList : CATEGORIES;
  }, [userCategories]);

  const rows = useMemo(() => budgetCategories.map((cat) => {
    const { months, average } = categoryYearStats(transactions, Number(year), cat);
    const budget = budgets[cat] || 0;
    return { cat, months, average, budget, status: budgetStatus(average, budget) };
  }), [budgetCategories, transactions, year, budgets]);

  const counts = useMemo(
    () => rows.reduce((acc, r) => { acc[r.status] += 1; return acc; }, { on: 0, watch: 0, over: 0 }),
    [rows],
  );

  async function save(category) {
    const raw = drafts[category];
    const amount = Number(raw);
    if (raw === undefined || Number.isNaN(amount) || amount < 0) {
      setSaveError(`Enter a valid non-negative budget for ${category}.`);
      return;
    }
    setSavingCat(category);
    setSaveError("");
    try {
      await upsertBudget(category, amount);
      await queryClient.invalidateQueries({ queryKey: queryKeys.budgets });
      setDrafts((d) => { const next = { ...d }; delete next[category]; return next; });
    } catch (err) {
      setSaveError(err?.response?.data?.detail || `Could not save budget for ${category}.`);
    } finally {
      setSavingCat(null);
    }
  }

  return (
    <>
      <div className="tabbar" role="tablist" aria-label="Budget sections">
        <button
          type="button"
          role="tab"
          aria-selected={tab === "budget"}
          className={`tab${tab === "budget" ? " is-active" : ""}`}
          onClick={() => setTab("budget")}
        >
          Budget by Category
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "goals"}
          className={`tab${tab === "goals" ? " is-active" : ""}`}
          onClick={() => setTab("goals")}
        >
          Savings Goals
        </button>
      </div>
      {tab === "goals" ? <SavingsGoals /> : <>
        <div className="grid-3">
          <div className="stat">
            <div className="stat-label"><span className="status-badge status-on">On track</span></div>
            <div className="stat-value pos">{counts.on}</div>
            <div className="stat-note">avg under 80% of budget</div>
          </div>
          <div className="stat">
            <div className="stat-label"><span className="status-badge status-watch">Watch</span></div>
            <div className="stat-value" style={{ color: "var(--amber)" }}>{counts.watch}</div>
            <div className="stat-note">avg 80–100% of budget</div>
          </div>
          <div className="stat">
            <div className="stat-label"><span className="status-badge status-over">Over</span></div>
            <div className="stat-value neg">{counts.over}</div>
            <div className="stat-note">avg above budget</div>
          </div>
        </div>

        <section className="card">
          <div className="card-head">
            <div className="card-title">Budget by Category - {year}</div>
            <select
              className="select"
              aria-label="Budget year"
              style={{ width: "auto", marginLeft: "auto" }}
              value={year}
              onChange={(e) => setYear(e.target.value)}
            >
              {years.map((y) => <option key={y} value={String(y)}>{y}</option>)}
            </select>
          </div>
          {saveError && <div className="form-error" role="alert">{saveError}</div>}
          {budgetsLoading || txLoading ? (
            <div className="skeleton-stack" aria-busy="true" aria-label="Loading budgets">
              <div className="skeleton skeleton-line" style={{ height: 38 }} />
              <div className="skeleton skeleton-line" style={{ height: 38 }} />
              <div className="skeleton skeleton-line" style={{ height: 38 }} />
            </div>
          ) : (
            <div className="table-scroll">
              <table className="budget-tbl">
                <thead>
                  <tr>
                    <th>Category</th>
                    {MONTH_ABBR.map((m) => <th key={m}>{m}</th>)}
                    <th>Average</th>
                    <th style={{ textAlign: "left" }}>Budget /mo</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => {
                    const draft = drafts[r.cat];
                    const value = draft !== undefined ? draft : (r.budget ? String(r.budget) : "");
                    const meta = STATUS_META[r.status];
                    return (
                      <tr key={r.cat}>
                        <td><span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}><span aria-hidden="true">{emojiFor(r.cat)}</span> <b style={{ fontWeight: 600 }}>{r.cat}</b></span></td>
                        {r.months.map((amt, i) => {
                          const isOver = r.budget > 0 && amt > r.budget;
                          return (
                            <td key={i} className={isOver ? "over-cell" : undefined}>
                              {isOver && <span className="over-dot" aria-hidden="true" />}
                              {amt ? money(amt).replace(/\.\d+$/, "") : "—"}
                            </td>
                          );
                        })}
                        <td style={{ fontWeight: 700 }}>{r.average ? money(r.average).replace(/\.\d+$/, "") : "—"}</td>
                        <td style={{ textAlign: "left" }}>
                          <span style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
                            <input
                              className="input tnum"
                              type="number"
                              step="1"
                              min="0"
                              placeholder="0"
                              aria-label={`${r.cat} monthly budget`}
                              style={{ width: 92 }}
                              value={value}
                              onChange={(e) => { setDrafts((d) => ({ ...d, [r.cat]: e.target.value })); setSaveError(""); }}
                            />
                            <button type="button" className="btn btn-outline btn-sm" onClick={() => save(r.cat)} disabled={savingCat === r.cat || draft === undefined}>
                              {savingCat === r.cat ? "…" : "Save"}
                            </button>
                          </span>
                        </td>
                        <td><span className={`status-badge ${meta.cls}`}>{meta.label}</span></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </>}
    </>
  );
}
