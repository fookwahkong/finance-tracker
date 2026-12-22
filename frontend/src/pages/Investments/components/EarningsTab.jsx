import Section from "./Section";
import TermInfo from "./TermInfo";

const DASH = "—";
const num = (v) => (v == null ? DASH : v.toLocaleString("en-US"));

export default function EarningsTab({ earnings }) {
  return (
    <Section
      section={earnings}
      isEmpty={(d) => !(d && Array.isArray(d.earningsCalendar) && d.earningsCalendar.length)}
    >
      {(data) => (
        <div className="table-scroll">
          <table className="tbl">
            <thead>
              <tr>
                <th><TermInfo label="Date" /></th>
                {["Period", "EPS est.", "EPS actual", "Rev. est.", "Rev. actual"].map((h) => (
                  <th key={h} className="num">
                    <TermInfo label={h} />
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.earningsCalendar.map((e) => (
                <tr key={e.date}>
                  <td className="tnum" style={{ whiteSpace: "nowrap" }}>{e.date}</td>
                  <td className="num">
                    {e.year ? `Q${e.quarter} ${e.year}` : DASH}
                  </td>
                  <td className="num">{e.epsEstimate ?? DASH}</td>
                  <td className="num">{e.epsActual ?? DASH}</td>
                  <td className="num">{num(e.revenueEstimate)}</td>
                  <td className="num">{num(e.revenueActual)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Section>
  );
}
