import {
  LineChart, Line, XAxis, YAxis, Tooltip, CartesianGrid, ResponsiveContainer,
} from "recharts";
import { money } from "../lib/format";

const MONTH_ABBR = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export default function CategoryLine({ data }) {
  const chartData = data.map((d, i) => ({ name: MONTH_ABBR[i], amount: d.amount }));
  return (
    <ResponsiveContainer width="100%" height={320}>
      <LineChart data={chartData} margin={{ top: 8, right: 8, left: 8, bottom: 0 }}>
        <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--line)" />
        <XAxis dataKey="name" tick={{ fontSize: 12, fill: "var(--muted)" }} />
        <YAxis tick={{ fontSize: 12, fill: "var(--muted)" }} tickFormatter={(v) => money(v).replace(/\.\d+$/, "")} width={68} />
        <Tooltip formatter={(v) => money(v)} />
        <Line type="monotone" dataKey="amount" stroke="#0b726e" strokeWidth={2.25} dot={{ r: 3 }} activeDot={{ r: 5 }} />
      </LineChart>
    </ResponsiveContainer>
  );
}
