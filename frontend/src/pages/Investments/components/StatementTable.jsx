import { statementColumns, statementRows } from "../lib/statement";
import TermInfo from "./TermInfo";

export default function StatementTable({ periods, fields }) {
  const cols = statementColumns(periods);
  const rows = statementRows(periods, fields);
  return (
    <div className="table-scroll">
      <table className="tbl">
        <thead>
          <tr>
            <th></th>
            {cols.map((c) => <th key={c} className="num">{c}</th>)}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.label}>
              <td style={{ color: "var(--ink-2)", fontWeight: 500, whiteSpace: "nowrap" }}><TermInfo label={r.label} /></td>
              {r.values.map((v, i) => (
                <td key={i} className="num">{v}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
