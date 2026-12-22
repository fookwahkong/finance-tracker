import { donutGradient, colorFor, money, usd } from "../../../lib/format";

export default function AllocationDonut({ allocations, fxRate = null }) {
  if (!allocations.length) return null;
  const segments = allocations.map((a, i) => ({ value: a.value, color: colorFor(i) }));
  return (
    <div className="alloc-donut">
      <div
        className="alloc-donut-ring"
        style={{
          background: donutGradient(segments),
          WebkitMask: "radial-gradient(circle at center, transparent 60%, #000 61%)",
          mask: "radial-gradient(circle at center, transparent 60%, #000 61%)",
        }}
      />
      <div className="alloc-donut-legend">
        {allocations.map((a, i) => (
          <div key={a.ticker} className="alloc-donut-row">
            <span style={{ width: 10, height: 10, borderRadius: 3, background: colorFor(i), flexShrink: 0 }} />
            <span style={{ fontWeight: 700 }}>{a.ticker}</span>
            <span style={{ color: "var(--muted)", justifySelf: "end" }}>{a.pct.toFixed(1)}%</span>
            <span style={{ color: "var(--ink)", fontWeight: 600, justifySelf: "end", textAlign: "right" }}>
              {fxRate ? money(a.value * fxRate) : usd(a.value)}
              {fxRate && <span className="fx-sub">{usd(a.value)}</span>}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}
