// @ts-check
export const BASE_CURRENCY = "SGD";
export const BASE_SYMBOL = "S$";

export const CAT_COLORS = [
  "#0b726e", "#2d9b97", "#7bc4c1", "#b8e0de",
  "#d48a1f", "#5b6ec4", "#c25b7c", "#95a5a6",
];

export function colorFor(index) {
  return CAT_COLORS[index % CAT_COLORS.length];
}

export function currencySymbol(currency) {
  switch ((currency || BASE_CURRENCY).toUpperCase()) {
    case "SGD":
      return "S$";
    case "USD":
      return "US$";
    case "CNY":
    case "RMB":
      return "CN¥";
    case "JPY":
      return "¥";
    case "EUR":
      return "€";
    case "GBP":
      return "£";
    default:
      return `${String(currency).toUpperCase()} `;
  }
}

export function roundCents(n) {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

// "S$1,254.95" — unsigned canonical SGD by default
export function money(n, symbol = BASE_SYMBOL) {
  return symbol + Math.abs(Number(n) || 0).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

// "S$1,254.95" — explicit SGD alias
export function sgd(n) {
  return money(n, BASE_SYMBOL);
}

// "US$1,254.95" — explicit USD formatting
export function usd(n) {
  return money(n, "US$");
}

// "CN¥88.00" / "US$242.18" — explicit foreign currency formatting
export function foreignMoney(n, currency) {
  return money(n, currencySymbol(currency));
}

// "+S$3,000.00" / "−S$150.00"
export function signed(n, symbol = BASE_SYMBOL) {
  return (Number(n) >= 0 ? "+" : "−") + money(n, symbol);
}

// "−CN¥30.00" / "+US$12.50"
export function signedForeign(n, currency) {
  return signed(n, currencySymbol(currency));
}

// Uses local year/month rather than UTC so UTC+8 users don't land on last month
// between midnight and 8:00 AM on the 1st of the month.
export function currentMonth(now = new Date()) {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  return `${year}-${month}`;
}

export function monthLabel(ym) {
  const [y, m] = ym.split("-");
  return new Date(Number(y), Number(m) - 1).toLocaleString("en", {
    month: "long",
    year: "numeric",
  });
}

// Build a conic-gradient string from [{ value, color }] segments.
export function donutGradient(segments) {
  const total = segments.reduce((s, x) => s + x.value, 0) || 1;
  let acc = 0;
  const stops = segments.map(({ value, color }) => {
    const start = (acc / total) * 100;
    acc += value;
    const end = (acc / total) * 100;
    return `${color} ${start.toFixed(1)}% ${end.toFixed(1)}%`;
  });
  return `conic-gradient(${stops.join(",")})`;
}
