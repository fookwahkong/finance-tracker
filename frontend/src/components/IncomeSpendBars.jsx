import {
  BarChart, Bar, XAxis, YAxis, Tooltip, Legend, CartesianGrid, ResponsiveContainer,
} from "recharts";
import { money } from "../lib/format";

const MONTH_ABBR = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export default function IncomeSpendBars({ data }) {
  const chartData = data.map((d, i) => ({
    name: MONTH_ABBR[i],
    Income: d.income,
    Spent: d.spending,
  }));
  return (
    <ResponsiveContainer width="100%" height={320}>
      <BarChart data={chartData} margin={{ top: 8, right: 8, left: 8, bottom: 0 }}>
        <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--line)" />
        <XAxis dataKey="name" tick={{ fontSize: 12, fill: "var(--muted)" }} />
        <YAxis tick={{ fontSize: 12, fill: "var(--muted)" }} tickFormatter={(v) => money(v).replace(/\.\d+$/, "")} width={68} />
        <Tooltip formatter={(v) => money(v)} />
        <Legend />
        <Bar dataKey="Income" fill="#147a3f" radius={[4, 4, 0, 0]} />
        <Bar dataKey="Spent" fill="#c43022" radius={[4, 4, 0, 0]} />
      </BarChart>
    </ResponsiveContainer>
  );
}
