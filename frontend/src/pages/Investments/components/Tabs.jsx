const TABS = [
  { key: "overview", label: "Overview" },
  { key: "analysis", label: "Analysis" },
  { key: "earnings", label: "Earnings" },
  { key: "financials", label: "Financials" },
];

export default function Tabs({ active, onChange }) {
  return (
    <div className="tabbar" role="tablist" aria-label="Stock details">
      {TABS.map((t) => (
        <button
          key={t.key}
          type="button"
          role="tab"
          aria-selected={t.key === active}
          className={`tab${t.key === active ? " is-active" : ""}`}
          onClick={() => onChange(t.key)}
        >
          {t.label}
          {t.soon && <span style={{ color: "var(--muted)", fontSize: "0.75rem" }}> · Soon</span>}
        </button>
      ))}
    </div>
  );
}
