import { money, usd } from "../../../lib/format";
import { useTickerNames } from "../hooks/useTickerNames";

const ACTION = { BUY: "Purchase", SELL: "Sale" };

const shortDate = (v) =>
  v ? new Date(v).toLocaleDateString("en-GB", { day: "numeric", month: "numeric", year: "2-digit" }) : "";

export default function TransactionsTable({ transactions, onEdit, fxRate = null }) {
  const names = useTickerNames(transactions.map((t) => t.ticker));

  // Newest first — the reference orders by transaction date descending, while
  // the API returns ascending for the portfolio maths.
  const rows = [...transactions].sort((a, b) =>
    a.purchase_date < b.purchase_date ? 1 : -1
  );

  return (
    <div className="table-scroll">
      <table className="tx-tbl">
        <thead>
          <tr>
            <th>Transaction date</th>
            <th>Symbol</th>
            <th>Action</th>
            <th className="num">Price</th>
            <th className="num">Shares</th>
            <th className="num">Amount</th>
            <th className="col-actions" />
          </tr>
        </thead>
        <tbody>
          {rows.map((t) => {
            const priceUsd = Number(t.price_per_share);
            const amountUsd = Number(t.quantity) * priceUsd;
            return (
              <tr key={t.id}>
                <td>{shortDate(t.purchase_date)}</td>
                <td className="sym-cell">
                  <span className="sym-ticker">{t.ticker}</span>
                  <span className="sym-name">{names[t.ticker] || ""}</span>
                </td>
                <td>{ACTION[t.type] || t.type}</td>
                <td className="num">
                  <span className="cell-main">{fxRate ? money(priceUsd * fxRate) : usd(priceUsd)}</span>
                  {fxRate && <span className="cell-sub">{usd(priceUsd)}</span>}
                </td>
                <td className="num">{Number(t.quantity)}</td>
                <td className="num">
                  <span className="cell-main">
                    {fxRate ? money(amountUsd * fxRate) : usd(amountUsd)}
                  </span>
                  {fxRate && <span className="cell-sub">{usd(amountUsd)}</span>}
                  {!fxRate && t.created_at && (
                    <span className="cell-sub">Added on {shortDate(t.created_at)}</span>
                  )}
                </td>
                <td className="col-actions">
                  <button type="button" className="btn btn-ghost" onClick={() => onEdit(t)}>
                    Edit
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
