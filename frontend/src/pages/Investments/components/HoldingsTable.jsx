import { money, usd, signed } from "../../../lib/format";
import { useTickerNames } from "../hooks/useTickerNames";
import ColumnSettings from "./ColumnSettings";
import RowMenu from "./RowMenu";

const DASH = "—";

const pct = (v) => (v == null ? "" : `(${v >= 0 ? "+" : "−"}${Math.abs(v).toFixed(2)}%)`);
const tone = (v) => (v == null ? "var(--muted)" : v >= 0 ? "var(--green)" : "var(--red)");
// Fractional share counts carry float noise; 1.8110000000000002 → 1.811.
const qty = (n) => String(Number(n.toFixed(4)));

function DeltaCell({ value, percent, fxRate }) {
  if (value == null) return <td className="num">{DASH}</td>;
  const primary = fxRate ? signed(value * fxRate) : signed(value, "US$");
  return (
    <td className="num" style={{ color: tone(value) }}>
      <span className="cell-main">{primary}</span>
      <span className="cell-sub">{pct(percent)}</span>
    </td>
  );
}

function DualUsdCell({ value, fxRate }) {
  if (value == null) return <td className="num">{DASH}</td>;
  return (
    <td className="num">
      <span className="cell-main">{fxRate ? money(value * fxRate) : usd(value)}</span>
      {fxRate && <span className="cell-sub">{usd(value)}</span>}
    </td>
  );
}

export default function HoldingsTable({
  enriched, totalValue, columns, onColumnsChange, onOpen, onDelete, fxRate = null,
}) {
  const names = useTickerNames(enriched.map((p) => p.ticker));
  if (!enriched.length) return null;

  return (
    <div className="table-scroll">
      <table className="holdings-tbl">
        <thead>
          <tr>
            <th>Symbols</th>
            <th className="num">Price</th>
            <th className="num">Value</th>
            {columns.change && <th className="num">Change</th>}
            {columns.gain && <th className="num">Total gain/loss</th>}
            {columns.weight && <th className="num">% of portfolio</th>}
            <th className="num">Quantity</th>
            {columns.avgCost && <th className="num">Avg cost basis</th>}
            <th className="col-actions">
              <ColumnSettings columns={columns} onChange={onColumnsChange} />
            </th>
          </tr>
        </thead>
        <tbody>
          {enriched.map((p) => {
            const prevPrice =
              p.price != null && p.dayChange != null ? p.price - p.dayChange / p.shares : null;
            const dayPct = prevPrice ? ((p.dayChange / p.shares) / prevPrice) * 100 : null;
            const retPct =
              p.value != null && p.costBasis ? ((p.value - p.costBasis) / p.costBasis) * 100 : null;
            const weight = p.value != null && totalValue ? (p.value / totalValue) * 100 : null;
            return (
              <tr
                key={p.ticker}
                className="holdings-row"
                onClick={() => onOpen(p.ticker)}
              >
                <td className="sym-cell">
                  <button
                    type="button"
                    className="sym-link"
                    style={{ appearance: "none", border: "none", background: "none", padding: 0, textAlign: "left", cursor: "pointer", font: "inherit" }}
                    onClick={(e) => { e.stopPropagation(); onOpen(p.ticker); }}
                  >
                    <span className="sym-ticker">{p.ticker}</span>
                    <span className="sym-name">{names[p.ticker] || ""}</span>
                  </button>
                </td>
                <DualUsdCell value={p.price} fxRate={fxRate} />
                <DualUsdCell value={p.value} fxRate={fxRate} />
                {columns.change && <DeltaCell value={p.dayChange} percent={dayPct} fxRate={fxRate} />}
                {columns.gain && <DeltaCell value={p.totalReturn} percent={retPct} fxRate={fxRate} />}
                {columns.weight && (
                  <td className="num">{weight == null ? DASH : `${weight.toFixed(2)}%`}</td>
                )}
                <td className="num">{qty(p.shares)}</td>
                {columns.avgCost && <DualUsdCell value={p.avgCost} fxRate={fxRate} />}
                <td className="col-actions">
                  <RowMenu label={p.ticker} onDelete={() => onDelete(p)} />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
