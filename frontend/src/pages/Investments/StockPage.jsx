import { useEffect, useState } from "react";
import {
  getTicker, getAggregates, getDividends, getProfile, getNews,
  getEarnings, getIncome, getBalance, getCashflow, getRatios,
} from "../../api/investments";
import AnalysisTab from "./components/AnalysisTab";
import PriceHeader from "./components/PriceHeader";
import PriceChart from "./components/PriceChart";
import Tabs from "./components/Tabs";
import OverviewTab from "./components/OverviewTab";
import EarningsTab from "./components/EarningsTab";
import FinancialsTab from "./components/FinancialsTab";
import { useUsdToSgd } from "../../hooks/useUsdToSgd";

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
  ticker: getTicker, aggregates: getAggregates, dividends: getDividends,
  profile: getProfile, news: getNews, earnings: getEarnings,
  income: getIncome, balance: getBalance, cashflow: getCashflow,
  ratios: getRatios,
};

export default function StockPage({ symbol }) {
  const { rate: fxRate } = useUsdToSgd();
  const [sections, setSections] = useState(
    Object.fromEntries(Object.keys(SECTIONS).map((k) => [k, LOADING]))
  );
  const [tab, setTab] = useState("overview");
  const [range, setRange] = useState("6M");

  useEffect(() => {
    // allSettled semantics: each section resolves independently.
    Object.entries(SECTIONS).forEach(([name, fn]) =>
      load(setSections, name, () => fn(symbol))
    );
  }, [symbol]);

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
      <Tabs active={tab} onChange={setTab} />
      {tab === "overview" && (
        <OverviewTab
          symbol={symbol}
          aggregates={sections.aggregates}
          profile={sections.profile}
          dividends={sections.dividends}
          ticker={sections.ticker}
          news={sections.news}
        />
      )}
      {tab === "analysis" && (
        <section className="card">
          <AnalysisTab symbol={symbol} aggregates={sections.aggregates} ratios={sections.ratios} />
        </section>
      )}
      {tab === "earnings" && (
        <section className="card">
          <EarningsTab earnings={sections.earnings} />
        </section>
      )}
      {tab === "financials" && (
        <section className="card">
          <FinancialsTab
            income={sections.income}
            balance={sections.balance}
            cashflow={sections.cashflow}
          />
        </section>
      )}
    </div>
  );
}
