import { AreaChart, Area, XAxis, YAxis, Tooltip, ResponsiveContainer } from "recharts";
import { money, usd } from "../../../lib/format";
import { barsFromAggregates, sliceRange } from "../lib/chart";
import Section from "./Section";

export default function PriceChart({ aggregates, range, fxRate = null }) {
  const axisFmt = (v) => (fxRate ? money(v) : usd(v)).replace(/\.\d+$/, "");
  const tipFmt = (v) => (fxRate ? money(v) : usd(v));

  return (
    <Section section={aggregates} isEmpty={(d) => barsFromAggregates(d).length === 0}>
      {(data) => {
        const bars = sliceRange(barsFromAggregates(data), range).map((b) => ({
          date: new Date(b.t).toLocaleDateString("en-US", { month: "short", day: "numeric" }),
          close: fxRate ? b.c * fxRate : b.c,
        }));
        return (
          <ResponsiveContainer width="100%" height={300}>
            <AreaChart data={bars} margin={{ top: 8, right: 8, left: 4, bottom: 0 }}>
              <defs>
                <linearGradient id="stockPriceFill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0" stopColor="#0b726e" stopOpacity="0.16" />
                  <stop offset="1" stopColor="#0b726e" stopOpacity="0" />
                </linearGradient>
              </defs>
              <XAxis dataKey="date" tick={{ fontSize: 12, fill: "var(--muted)" }} minTickGap={40} />
              <YAxis domain={["auto", "auto"]} tick={{ fontSize: 12, fill: "var(--muted)" }}
                tickFormatter={axisFmt} width={74} />
              <Tooltip formatter={tipFmt} />
              <Area type="monotone" dataKey="close" stroke="#0b726e"
                fill="url(#stockPriceFill)" strokeWidth={2.25} />
            </AreaChart>
          </ResponsiveContainer>
        );
      }}
    </Section>
  );
}
