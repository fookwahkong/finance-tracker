import { money, usd, signed } from "../../../lib/format";
import { barsFromAggregates } from "../lib/chart";
import { latestBar, dayChange } from "../lib/stats";
import Section from "./Section";

const RANGES = ["1M", "6M", "YTD", "1Y", "MAX"];

export default function PriceHeader({ symbol, profile, aggregates, range, onRange, fxRate = null }) {
  const p = profile && profile.status === "ok" ? profile.data : null;
  const exchange = p && p.exchange ? p.exchange : "—";
  return (
    <div className="price-header">
      <div className="price-header-id">
        {p && p.logo ? (
          <img src={p.logo} alt="" width={36} height={36} style={{ borderRadius: 9, flexShrink: 0 }} />
        ) : (
          <div aria-hidden="true" style={{
            width: 36, height: 36, borderRadius: 9, background: "var(--ink)", color: "#fff",
            display: "flex", alignItems: "center", justifyContent: "center", fontSize: 15, fontWeight: 700, flexShrink: 0,
          }}>
            {symbol.slice(0, 2)}
          </div>
        )}
        <div style={{ minWidth: 0 }}>
          <div style={{ fontSize: 12, color: "var(--muted)", fontWeight: 500 }}>{symbol} · {exchange}</div>
          <h2 style={{ margin: 0, fontSize: 18, fontWeight: 700, letterSpacing: "-0.02em" }}>{p ? p.name || p.ticker || symbol : symbol}</h2>
        </div>
      </div>

      <Section section={aggregates} isEmpty={(d) => barsFromAggregates(d).length === 0}>
        {(data) => {
          const bars = barsFromAggregates(data);
          const last = latestBar(bars);
          const dc = dayChange(bars);
          const up = dc && dc.abs >= 0;
          const primaryPrice = fxRate ? money(last.c * fxRate) : usd(last.c);
          const primaryDelta = dc ? (fxRate ? signed(dc.abs * fxRate) : signed(dc.abs, "US$")) : null;
          return (
            <div className="price-header-quote">
              <div className="price-header-val">{primaryPrice}</div>
              {fxRate && <div className="fx-sub">{usd(last.c)}</div>}
              {dc && (
                <div className="price-header-delta" style={{ color: up ? "var(--green)" : "var(--red)" }}>
                  {up ? "↑" : "↓"} {primaryDelta} ({dc.pct >= 0 ? "+" : "−"}{Math.abs(dc.pct).toFixed(2)}%)
                </div>
              )}
            </div>
          );
        }}
      </Section>

      <div className="price-header-ranges">
        <div className="range-tabs" role="group" aria-label="Price range">
          {RANGES.map((r) => (
            <button
              key={r}
              type="button"
              className={`range-tab${r === range ? " is-active" : ""}`}
              aria-pressed={r === range}
              onClick={() => onRange(r)}
            >
              {r}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
