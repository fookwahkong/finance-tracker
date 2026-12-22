import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { addSavingContribution, createSavingGoal, getSavings, syncSavings, upsertSavingProfile } from "../api/client";
import { queryKeys } from "../api/queryKeys";
import { money } from "../lib/format";

export default function SavingsGoals() {
  const client = useQueryClient();
  const [profile, setProfile] = useState({ salary: "", payday: "" });
  const [goal, setGoal] = useState({ name: "", target_amount: "", allocation_percentage: "" });
  const [extra, setExtra] = useState({});
  const [error, setError] = useState("");
  const { data = { goals: [], contributions: [] }, isLoading } = useQuery({ queryKey: queryKeys.savings, queryFn: getSavings });

  useEffect(() => { syncSavings().then(() => client.invalidateQueries({ queryKey: queryKeys.savings })).catch(() => {}); }, [client]);
  useEffect(() => { if (data.profile) setProfile({ salary: data.profile.salary, payday: data.profile.payday }); }, [data.profile]);
  const total = useMemo(() => data.goals.reduce((sum, item) => sum + Number(item.allocation_percentage), 0), [data.goals]);
  const refresh = () => client.invalidateQueries({ queryKey: queryKeys.savings });
  const savedFor = (id) => data.contributions.filter((c) => c.goal_id === id).reduce((sum, c) => sum + Number(c.amount), 0);

  async function saveProfile(e) {
    e.preventDefault();
    setError("");
    try {
      await upsertSavingProfile({ salary: Number(profile.salary), payday: Number(profile.payday) });
      await syncSavings();
      refresh();
    } catch (err) {
      setError(err.response?.data?.detail || "Could not save salary settings.");
    }
  }

  async function addGoal(e) {
    e.preventDefault();
    setError("");
    const percent = Number(goal.allocation_percentage);
    if (total + percent > 100) return setError("All savings-goal allocations together cannot exceed 100%.");
    try {
      await createSavingGoal({ ...goal, target_amount: Number(goal.target_amount), allocation_percentage: percent });
      setGoal({ name: "", target_amount: "", allocation_percentage: "" });
      await syncSavings();
      refresh();
    } catch (err) {
      setError(err.response?.data?.detail || "Could not create savings goal.");
    }
  }

  async function addExtra(id) {
    const amount = Number(extra[id]);
    if (!amount) return;
    setError("");
    try {
      await addSavingContribution(id, amount);
      setExtra((old) => ({ ...old, [id]: "" }));
      refresh();
    } catch (err) {
      setError(err.response?.data?.detail || "Could not add extra cash.");
    }
  }

  return (
    <div style={{ display: "grid", gap: 18 }}>
      {error && <div className="form-error" role="alert" style={{ marginBottom: 0 }}>{error}</div>}

      <section className="card">
        <div className="card-head"><div className="card-title">Monthly salary</div></div>
        <form onSubmit={saveProfile} className="form-grid">
          <div className="field">
            <label className="field-label" htmlFor="sg-salary">Salary amount</label>
            <input id="sg-salary" className="input tnum" type="number" min="0" required placeholder="5000" value={profile.salary} onChange={(e) => setProfile({ ...profile, salary: e.target.value })} />
          </div>
          <div className="field">
            <label className="field-label" htmlFor="sg-payday">Payday (1–31)</label>
            <input id="sg-payday" className="input tnum" type="number" min="1" max="31" required placeholder="25" value={profile.payday} onChange={(e) => setProfile({ ...profile, payday: e.target.value })} />
          </div>
          <button className="btn btn-primary" type="submit">Save salary</button>
        </form>
      </section>

      <section className="card">
        <div className="card-head">
          <div className="card-title">Add savings goal</div>
          <span className={`status-badge tnum ${total > 100 ? "status-over" : "status-on"}`}>{total}% allocated</span>
        </div>
        <form onSubmit={addGoal} className="form-grid">
          <div className="field">
            <label className="field-label" htmlFor="sg-name">Goal name</label>
            <input id="sg-name" className="input" required placeholder="Emergency fund" value={goal.name} onChange={(e) => setGoal({ ...goal, name: e.target.value })} />
          </div>
          <div className="field">
            <label className="field-label" htmlFor="sg-target">Target amount</label>
            <input id="sg-target" className="input tnum" type="number" min="1" required placeholder="20000" value={goal.target_amount} onChange={(e) => setGoal({ ...goal, target_amount: e.target.value })} />
          </div>
          <div className="field">
            <label className="field-label" htmlFor="sg-pct">Salary %</label>
            <input id="sg-pct" className="input tnum" type="number" min="0" max="100" required placeholder="15" value={goal.allocation_percentage} onChange={(e) => setGoal({ ...goal, allocation_percentage: e.target.value })} />
          </div>
          <button className="btn btn-primary" type="submit">Add goal</button>
        </form>
      </section>

      {isLoading ? (
        <div className="grid-3" aria-busy="true">
          <div className="card skeleton" style={{ height: 150 }} />
          <div className="card skeleton" style={{ height: 150 }} />
        </div>
      ) : data.goals.length === 0 ? (
        <section className="card">
          <div className="empty">
            <div className="empty-title">No savings goals yet</div>
            <div className="empty-desc">Add a goal above to automatically track progress from your monthly salary allocation.</div>
          </div>
        </section>
      ) : (
        <div className="grid-3">
          {data.goals.map((item) => {
            const saved = savedFor(item.id);
            const progress = Math.min(100, saved / Number(item.target_amount) * 100);
            const monthly = Number(profile.salary || 0) * Number(item.allocation_percentage) / 100;
            return (
              <section className="card" key={item.id}>
                <div className="card-title" style={{ marginBottom: 6 }}>{item.name}</div>
                <div className="stat-value" style={{ fontSize: 22 }}>
                  {money(saved)} <span className="row-sub tnum" style={{ fontWeight: 500 }}>/ {money(item.target_amount)}</span>
                </div>
                <div className="row-sub tnum" style={{ marginTop: 4 }}>{item.allocation_percentage}% · {money(monthly)}/month</div>
                <div className="progress" style={{ margin: "14px 0" }}>
                  <span style={{ width: `${progress}%`, background: "var(--green)" }} />
                </div>
                <div style={{ display: "flex", gap: 8 }}>
                  <input
                    className="input tnum"
                    type="number"
                    min="0.01"
                    step="0.01"
                    placeholder="Extra cash"
                    aria-label={`Extra contribution for ${item.name}`}
                    value={extra[item.id] || ""}
                    onChange={(e) => setExtra({ ...extra, [item.id]: e.target.value })}
                  />
                  <button className="btn btn-outline btn-sm" type="button" disabled={progress >= 100} onClick={() => addExtra(item.id)}>Add</button>
                </div>
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}
