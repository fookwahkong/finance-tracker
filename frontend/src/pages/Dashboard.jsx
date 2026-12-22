import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import {
  ResponsiveContainer, AreaChart, Area, LineChart, Line,
  XAxis, YAxis, CartesianGrid, Tooltip, Legend,
} from "recharts";
import { getMonthlyReport, getTransactions, getBudgets, getSavings } from "../api/client";
import { queryKeys } from "../api/queryKeys";
import { money, usd, signed, signedForeign, currentMonth, monthLabel, colorFor, donutGradient } from "../lib/format";
import { emojiFor } from "../lib/categories";
import { lastSixMonths, monthlyTotals } from "../lib/aggregate";
import UpcomingBills from "../components/UpcomingBills";
import NetWorthCard from "../components/NetWorthCard";
import { useUsdToSgd } from "../hooks/useUsdToSgd";
import { usePortfolioValue } from "./Investments/hooks/usePortfolioValue";
import { usePortfolioHistory } from "./Investments/hooks/usePortfolioHistory";

const shortMonth = (ym) => monthLabel(ym).split(" ")[0];

// Static sample data for widgets that have no backend yet.
export default function Dashboard() {
  const [month, setMonth] = useState(currentMonth());
  const { data: budgets = [], isLoading: budgetsLoading } = useQuery({ queryKey: queryKeys.budgets, queryFn: getBudgets });
  const { data: savings = { goals: [], contributions: [] }, isLoading: savingsLoading } = useQuery({ queryKey: queryKeys.savings, queryFn: getSavings });
  const { data: allTx = [] } = useQuery({
    queryKey: queryKeys.transactions(),
    queryFn: () => getTransactions(),
  });
  const { data: report = null, isLoading: reportLoading } = useQuery({
    queryKey: queryKeys.monthlyReport(month),
    queryFn: () => getMonthlyReport(month),
  });
  const { data: monthTx = [], isLoading: monthTxLoading } = useQuery({
    queryKey: queryKeys.transactions(month),
    queryFn: () => getTransactions(month),
  });
  const recent = useMemo(() => monthTx.slice(0, 5), [monthTx]);
  const { valueUsd: portfolioValue, totals: portfolioTotalsData, loading: portfolioLoading } = usePortfolioValue();
  const { rate: fxRate } = useUsdToSgd();
  const { series: portfolioHistory } = usePortfolioHistory(120);

  const sixMonth = useMemo(() => monthlyTotals(allTx, lastSixMonths()), [allTx]);
  const cashFlowData = useMemo(
    () => sixMonth.map((d) => ({ ...d, label: shortMonth(d.month) })),
    [sixMonth]
  );
  const portfolioChartData = useMemo(
    () => portfolioHistory.map((d) => ({
      date: new Date(d.date).toLocaleDateString("en-US", { month: "short", day: "numeric" }),
      value: fxRate ? d.value * fxRate : d.value,
    })),
    [portfolioHistory, fxRate]
  );

  // Real budget status for the selected month.
  const spendByCatMonth = useMemo(() => {
    const acc = {};
    Object.entries(report?.breakdown || {}).forEach(([cat, v]) => {
      if (v < 0) acc[cat] = -v;
    });
    return acc;
  }, [report]);
  const budgetRows = budgets
    .map((b) => ({ category: b.category, amount: b.amount, spent: spendByCatMonth[b.category] || 0 }))
    .sort((a, b) => b.spent - a.spent);
  const totalBudget = budgetRows.reduce((s, b) => s + b.amount, 0);
  const totalBudgetSpent = budgetRows.reduce((s, b) => s + b.spent, 0);
  const budgetPct = totalBudget ? Math.round((totalBudgetSpent / totalBudget) * 100) : 0;

  const spendByCat = Object.entries(report?.breakdown || {})
    .filter(([, v]) => v < 0)
    .map(([name, v]) => ({ name, value: Math.abs(v) }))
    .sort((a, b) => b.value - a.value);
  const totalSpent = spendByCat.reduce((s, x) => s + x.value, 0);
  const segments = spendByCat.map((s, i) => ({ value: s.value, color: colorFor(i) }));

  return (
    <>
      {/* Net worth (real) + Net spending (real) */}
      <div className="grid-2">
        <NetWorthCard transactions={allTx} />

        <section className="card">
          <div className="card-head">
            <div className="card-sub">Net Spending</div>
            <input
              className="input"
              type="month"
              aria-label="Spending month"
              style={{ width: "auto", marginLeft: "auto" }}
              value={month}
              onChange={(e) => setMonth(e.target.value)}
            />
          </div>
          {reportLoading ? (
            <div className="skeleton-stack" aria-busy="true">
              <div className="skeleton" style={{ height: 138, borderRadius: 12 }} />
            </div>
          ) : totalSpent === 0 ? (
            <div className="empty">
              <div className="empty-title">No spending recorded</div>
              <div className="empty-desc">No spending recorded this month.</div>
              <Link to="/spending" className="btn btn-outline btn-sm">Add transaction</Link>
            </div>
          ) : (
            <div className="donut-wrap">
              <div className="donut" style={{ width: 146, height: 146 }}>
                <div className="donut-ring" style={{ width: 146, height: 146, background: donutGradient(segments) }} />
                <div className="donut-hole" style={{ inset: 22 }}>
                  <div className="tnum" style={{ fontSize: 18, fontWeight: 700, letterSpacing: "-0.02em" }}>{money(totalSpent).replace(/\.\d+$/, "")}</div>
                  <div style={{ fontSize: 11.5, color: "var(--muted)" }}>spent</div>
                </div>
              </div>
              <div className="legend">
                {spendByCat.slice(0, 5).map((s, i) => (
                  <div className="legend-row" key={s.name}>
                    <span className="legend-dot" style={{ background: colorFor(i) }} />
                    <span>{s.name}</span> <b>{Math.round((s.value / totalSpent) * 100)}%</b>
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>
      </div>

      {/* Cash flow + Budget */}
      <div className="grid-2">
        <section className="card">
          <div className="card-head">
            <div className="card-title">Cash Flow Overview</div>
            <span className="pill" style={{ marginLeft: "auto" }}>Last 6 months</span>
          </div>
          <ResponsiveContainer width="100%" height={200}>
            <LineChart data={cashFlowData} margin={{ top: 8, right: 8, left: 8, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--line)" vertical={false} />
              <XAxis dataKey="label" tick={{ fontSize: 12, fill: "var(--muted)" }} />
              <YAxis tick={{ fontSize: 12, fill: "var(--muted)" }} tickFormatter={(v) => money(v).replace(/\.\d+$/, "")} width={68} />
              <Tooltip formatter={(v) => money(v)} />
              <Legend wrapperStyle={{ fontSize: 12 }} />
              <Line type="monotone" dataKey="income" name="Income" stroke="var(--teal-3)" strokeWidth={2.5} dot={{ r: 3 }} activeDot={{ r: 5 }} />
              <Line type="monotone" dataKey="spending" name="Spending" stroke="var(--teal)" strokeWidth={3} dot={{ r: 3 }} activeDot={{ r: 5 }} />
            </LineChart>
          </ResponsiveContainer>
        </section>

        <section className="card">
          <div className="card-head">
            <div className="card-title">Budget Status</div>
            <span className="pill" style={{ marginLeft: "auto" }}>{monthLabel(month)}</span>
          </div>
          {budgetsLoading ? (
            <div className="skeleton-stack" aria-busy="true">
              <div className="skeleton skeleton-title" />
              <div className="skeleton skeleton-line" />
              <div className="skeleton skeleton-line" style={{ width: "80%" }} />
            </div>
          ) : budgetRows.length === 0 ? (
            <div className="empty">
              <div className="empty-title">No budgets set</div>
              <div className="empty-desc">Set category budgets to monitor your monthly spending pace.</div>
              <Link to="/budget" className="btn btn-outline btn-sm">Set budgets</Link>
            </div>
          ) : (
            <>
              <div style={{ display: "flex", alignItems: "baseline", flexWrap: "wrap", gap: "4px 10px", margin: "4px 0 12px" }}>
                <div className="tnum" style={{ fontSize: 32, fontWeight: 700, letterSpacing: "-0.03em" }}>{budgetPct}%</div>
                <div className="tnum" style={{ fontSize: 13, color: "var(--muted)" }}>of {money(totalBudget)} budget used</div>
              </div>
              <div className="progress" style={{ marginBottom: 18 }}>
                <span style={{ width: `${Math.min(100, budgetPct)}%`, background: budgetPct > 100 ? "var(--red)" : "var(--teal)" }} />
              </div>
              {budgetRows.slice(0, 3).map((b) => {
                const pct = b.amount ? Math.min(100, Math.round((b.spent / b.amount) * 100)) : 0;
                const over = b.amount > 0 && b.spent > b.amount;
                return (
                  <div key={b.category} style={{ marginBottom: 12 }}>
                    <div style={{ display: "flex", fontSize: 13.5, marginBottom: 6 }}>
                      <span>{emojiFor(b.category)} {b.category}</span>
                      <b className="tnum" style={{ marginLeft: "auto", color: over ? "var(--red)" : "inherit" }}>{pct}%</b>
                    </div>
                    <div className="progress sm"><span style={{ width: `${pct}%`, background: over ? "var(--red)" : "var(--teal-2)" }} /></div>
                  </div>
                );
              })}
            </>
          )}
        </section>
      </div>

      {/* Investment (real) + Upcoming bills (real) */}
      <div className="grid-2">
        <section className="card">
          <div className="card-head">
            <div className="card-title">Investment Performance</div>
          </div>
          {portfolioLoading ? (
            <div className="skeleton-stack" aria-busy="true">
              <div className="skeleton skeleton-title" />
              <div className="skeleton" style={{ height: 140 }} />
            </div>
          ) : portfolioValue == null ? (
            <div className="empty">
              <div className="empty-title">No holdings yet</div>
              <div className="empty-desc">Add trades on the Investment page to track your portfolio history.</div>
              <Link to="/investment" className="btn btn-outline btn-sm">Go to Investments</Link>
            </div>
          ) : (
            <>
              <Link to="/investment" style={{ display: "flex", alignItems: "baseline", flexWrap: "wrap", gap: "4px 10px", margin: "4px 0 6px", textDecoration: "none", color: "inherit" }}>
                <div>
                  <div className="tnum" style={{ fontSize: 30, fontWeight: 700, letterSpacing: "-0.03em" }}>
                    {fxRate ? money(portfolioValue * fxRate) : usd(portfolioValue)}
                  </div>
                  {fxRate && <div className="fx-sub">{usd(portfolioValue)}</div>}
                </div>
                {portfolioTotalsData?.complete && (
                  <div className="tnum" style={{ fontSize: 13, fontWeight: 600, color: portfolioTotalsData.dayChange >= 0 ? "var(--green)" : "var(--red)" }}>
                    {portfolioTotalsData.dayChange >= 0 ? "↑ +" : "↓ −"}{Math.abs(portfolioTotalsData.dayChangePct).toFixed(2)}%
                    <span style={{ color: "var(--muted)", fontWeight: 500 }}> today</span>
                  </div>
                )}
              </Link>
              {portfolioChartData.length > 1 ? (
                <ResponsiveContainer width="100%" height={150}>
                  <AreaChart data={portfolioChartData} margin={{ top: 8, right: 8, left: 8, bottom: 0 }}>
                    <defs>
                      <linearGradient id="invFill" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0" stopColor="#0b726e" stopOpacity="0.16" />
                        <stop offset="1" stopColor="#0b726e" stopOpacity="0" />
                      </linearGradient>
                    </defs>
                    <XAxis dataKey="date" tick={{ fontSize: 12, fill: "var(--muted)" }} minTickGap={40} />
                    <YAxis domain={["auto", "auto"]} tick={{ fontSize: 12, fill: "var(--muted)" }}
                      tickFormatter={(v) => (fxRate ? money(v) : usd(v)).replace(/\.\d+$/, "")} width={76} />
                    <Tooltip formatter={(v) => (fxRate ? money(v) : usd(v))} />
                    <Area type="monotone" dataKey="value" stroke="var(--teal)" fill="url(#invFill)" strokeWidth={2.25} />
                  </AreaChart>
                </ResponsiveContainer>
              ) : (
                <div className="empty">Building portfolio history…</div>
              )}
            </>
          )}
        </section>

        <UpcomingBills />
      </div>

      {/* Savings goals + Recent transactions */}
      <div className="grid-2b">
        <section className="card">
          <div className="card-head">
            <div className="card-title">Savings Goals</div>
          </div>
          {savingsLoading ? (
            <div className="skeleton-stack" aria-busy="true">
              <div className="skeleton skeleton-line" />
              <div className="skeleton skeleton-line" style={{ width: "85%" }} />
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
              {savings.goals.length === 0 ? (
                <div className="empty">
                  <div className="empty-title">No savings goals yet</div>
                  <div className="empty-desc">Create targets on the Budget page to allocate monthly savings.</div>
                  <Link to="/budget" className="btn btn-outline btn-sm">Add savings goal</Link>
                </div>
              ) : savings.goals.map((g) => {
                const saved = savings.contributions.filter((c) => c.goal_id === g.id).reduce((sum, c) => sum + Number(c.amount), 0);
                const pct = Math.min(100, Math.round(saved / Number(g.target_amount) * 100));
                return (
                  <div key={g.id}>
                    <div style={{ display: "flex", alignItems: "center", gap: 9, marginBottom: 8 }}>
                      <span style={{ fontWeight: 600, fontSize: 14 }}>{g.name}</span>
                      <span className="tnum" style={{ marginLeft: "auto", fontSize: 13, color: "var(--muted)" }}>{money(saved)} / {money(g.target_amount)}</span>
                    </div>
                    <div className="progress"><span style={{ width: pct + "%" }} /></div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        <section className="card">
          <div className="card-head">
            <div className="card-title">Recent Transactions</div>
            <Link to="/spending" style={{ marginLeft: "auto", fontSize: 13, fontWeight: 600, textDecoration: "none", color: "var(--teal)" }}>View all →</Link>
          </div>
          {monthTxLoading ? (
            <div className="skeleton-stack" aria-busy="true">
              <div className="skeleton skeleton-line" style={{ height: 42 }} />
              <div className="skeleton skeleton-line" style={{ height: 42 }} />
              <div className="skeleton skeleton-line" style={{ height: 42 }} />
            </div>
          ) : recent.length === 0 ? (
            <div className="empty">
              <div className="empty-title">No transactions this month</div>
              <Link to="/spending" className="btn btn-outline btn-sm">Open Spending</Link>
            </div>
          ) : (
            recent.map((t) => {
              const income = t.amount > 0;
              return (
                <div className="row" key={t.id}>
                  <div className="row-ico" style={{ background: income ? "var(--green-soft)" : "var(--teal-soft)", color: "var(--ink)" }} aria-hidden="true">
                    {emojiFor(t.category)}
                  </div>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div className="row-name">{t.item}</div>
                    <div className="row-sub tnum">{t.category || "Uncategorized"} · {t.date}</div>
                  </div>
                  <div className="amount-cell">
                    <div className="row-name" style={{ color: income ? "var(--green)" : "var(--ink)" }}>
                      {signed(t.amount)}
                    </div>
                    {t.currency && t.currency !== "SGD" && t.foreign_amount != null && (
                      <div className="fx-sub">{signedForeign(t.foreign_amount, t.currency)}</div>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </section>
      </div>
    </>
  );
}
