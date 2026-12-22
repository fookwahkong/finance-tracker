import { barsFromAggregates } from "../lib/chart";
import { buildStatGrid } from "../lib/stats";
import StatGrid from "./StatGrid";
import ProfileBlurb from "./ProfileBlurb";
import NewsList from "./NewsList";

export default function OverviewTab({ symbol, aggregates, profile, dividends, ticker, news }) {
  const bars = aggregates.status === "ok" ? barsFromAggregates(aggregates.data) : [];
  const prof = profile.status === "ok" ? profile.data : null;
  const div = dividends.status === "ok" ? dividends.data : null;
  const grid = buildStatGrid({ bars, profile: prof, dividends: div });
  // The company name lets a story qualify on "Nvidia" as well as "NVDA".
  const name = ticker.status === "ok" ? ticker.data?.results?.name : null;
  return (
    <div style={{ display: "grid", gap: 18 }}>
      <section><StatGrid grid={grid} /></section>
      <section className="card">
        <div className="card-head"><h3 className="card-title">About</h3></div>
        <ProfileBlurb ticker={ticker} />
      </section>
      <section className="card">
        <div className="card-head"><h3 className="card-title">News</h3></div>
        <NewsList news={news} symbol={symbol} name={name} />
      </section>
    </div>
  );
}
