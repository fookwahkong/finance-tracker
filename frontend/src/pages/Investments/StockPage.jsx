import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  getTicker, getAggregates, getDividends, getProfile, getNews, getInvestTransactions,
} from "../../api/investments";
import { queryKeys } from "../../api/queryKeys";
import { money, usd, signed } from "../../lib/format";
import { useUsdToSgd } from "../../hooks/useUsdToSgd";
import { buildPositions } from "./lib/portfolio";
import { barsFromAggregates } from "./lib/chart";
import { latestBar } from "./lib/stats";
import PriceHeader from "./components/PriceHeader";
import PriceChart from "./components/PriceChart";
import OverviewTab from "./components/OverviewTab";

const LOADING = { status: "loading", data: null, error: null };

// Fetch one source into a named section; never throws.
async function load(setSections, name, fn) {
  try {
    const data = await fn();
    setSections((s) => ({ ...s, [name]: { status: "ok", data, error: null } }));
  } catch (e) {
    const error = e?.response?.data?.detail || e.message || "Failed to load";
    setSections((s) => ({ ...s, [name]: { status: "error", data: null, error } }));
  }
}

const SECTIONS = {
  ticker: getTicker,
  aggregates: getAggregates,
  dividends: getDividends,
  profile: getProfile,
  news: getNews,
};

export default function StockPage({ symbol }) {
  const { rate: fxRate } = useUsdToSgd();
  const { data: trades = [] } = useQuery({
    queryKey: queryKeys.investTransactions,
    queryFn: getInvestTransactions,
  });
  const [sections, setSections] = useState(
    Object.fromEntries(Object.keys(SECTIONS).map((k) => [k, LOADING]))
  );
  const [range, setRange] = useState("6M");

  useEffect(() => {
    // allSettled semantics: each section resolves independently.
    Object.entries(SECTIONS).forEach(([name, fn]) =>
      load(setSections, name, () => fn(symbol))
    );
  }, [symbol]);

  const positionSummary = useMemo(() => {
    const positions = buildPositions(trades);
    const match = positions.find((p) => p.ticker.toUpperCase() === symbol.toUpperCase());
    if (!match) return null;
    const totalCost = positions.reduce((s, p) => s + p.costBasis, 0);
    const bars = sections.aggregates.status === "ok" ? barsFromAggregates(sections.aggregates.data) : [];
    const last = latestBar(bars);
    const priceUsd = last ? last.c : null;
    const marketValueUsd = priceUsd != null ? match.shares * priceUsd : null;
    const gainUsd = marketValueUsd != null ? marketValueUsd - match.costBasis : null;
    const gainPct = gainUsd != null && match.costBasis > 0 ? (gainUsd / match.costBasis) * 100 : null;
    const costSharePct = totalCost > 0 ? (match.costBasis / totalCost) * 100 : null;
    return { ...match, marketValueUsd, gainUsd, gainPct, costSharePct };
  }, [trades, symbol, sections.aggregates]);

  const fmtPrimary = (v) => (fxRate ? money(v * fxRate) : usd(v));
  const fmtPrimarySigned = (v) => (fxRate ? signed(v * fxRate) : signed(v, "US$"));

  return (
    <div className="invest-page">
      <section className="card">
        <PriceHeader
          symbol={symbol}
          profile={sections.profile}
          aggregates={sections.aggregates}
          range={range}
          onRange={setRange}
          fxRate={fxRate}
        />
        <PriceChart aggregates={sections.aggregates} range={range} fxRate={fxRate} />
      </section>

      {positionSummary && (
        <section className="card">
          <div className="card-head">
            <h3 className="card-title">Your Position</h3>
            {positionSummary.costSharePct != null && (
              <span className="pill tnum" style={{ marginLeft: "auto" }}>
                {positionSummary.costSharePct.toFixed(1)}% of cost basis
              </span>
            )}
          </div>
          <div className="position-grid">
            <div className="position-metric">
              <div className="position-metric-label">Shares</div>
              <div className="position-metric-val">{Number(positionSummary.shares.toFixed(4))}</div>
            </div>
            <div className="position-metric">
              <div className="position-metric-label">Avg Cost</div>
              <div className="position-metric-val">{fmtPrimary(positionSummary.avgCost)}</div>
              {fxRate && <div className="fx-sub">{usd(positionSummary.avgCost)}</div>}
            </div>
            <div className="position-metric">
              <div className="position-metric-label">Market Value</div>
              <div className="position-metric-val">
                {positionSummary.marketValueUsd != null ? fmtPrimary(positionSummary.marketValueUsd) : "—"}
              </div>
              {fxRate && positionSummary.marketValueUsd != null && (
                <div className="fx-sub">{usd(positionSummary.marketValueUsd)}</div>
              )}
            </div>
            <div className="position-metric">
              <div className="position-metric-label">Total Return</div>
              <div
                className="position-metric-val"
                style={{
                  color: positionSummary.gainUsd == null
                    ? "var(--ink)"
                    : positionSummary.gainUsd >= 0 ? "var(--green)" : "var(--red)",
                }}
              >
                {positionSummary.gainUsd != null
                  ? `${positionSummary.gainUsd >= 0 ? "↑" : "↓"} ${fmtPrimarySigned(positionSummary.gainUsd)}`
                  : "—"}
              </div>
              {positionSummary.gainPct != null && (
                <div className="fx-sub">
                  {positionSummary.gainPct >= 0 ? "+" : "−"}{Math.abs(positionSummary.gainPct).toFixed(2)}%
                  {fxRate ? ` · ${signed(positionSummary.gainUsd, "US$")}` : ""}
                </div>
              )}
            </div>
          </div>
        </section>
      )}

      <OverviewTab
        symbol={symbol}
        aggregates={sections.aggregates}
        profile={sections.profile}
        dividends={sections.dividends}
        ticker={sections.ticker}
        news={sections.news}
      />
    </div>
  );
}
