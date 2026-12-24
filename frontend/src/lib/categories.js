// Canonical category set, shared by Spending, Budget, Dashboard and the
// emoji icons. Names must match the backend `categories` seed.
export const CATEGORY_EMOJI = {
  "Groceries": "🛒",
  "Food & Drink": "🍔",
  "Transport": "🚆",
  "Personal": "🧴",
  "Pets": "🐾",
  "Gym": "🏋️",
  "Shopping": "🛍️",
  "Education": "📚",
  "Car": "🚗",
  "Housing": "🏠",
  "Gifts": "🎁",
  "Work": "💼",
  "Sports & Hobby": "⚽",
  "Beauty": "💄",
  "Others": "📦",
  "Travel": "✈️",
  "Utilities": "🛠️",
  "Income": "💰",
  "Extra Income": "💵",
  "Salary": "💼",
  "Transfer": "🔁",
  "Investment": "📊",
};

// Special non-spending transfer categories (excluded from Spending & Budgets,
// managed inside Accounts & Liabilities).
export const TRANSFER_CATEGORIES = ["Transfer", "Investment"];
const TRANSFER_SET = new Set(["transfer", "investment"]);

const INCOME_HINTS = new Set([
  "income",
  "extra income",
  "salary",
  "bonus",
  "dividend",
  "dividends",
  "interest",
  "refund",
  "reimbursement",
  "freelance",
  "side income",
  "allowance",
]);

export function isTransferCategory(name) {
  return TRANSFER_SET.has(String(name || "").trim().toLowerCase());
}

export function isTransferTx(tx) {
  if (!tx) return false;
  if (tx.tx_type === "transfer") return true;
  return isTransferCategory(tx.category);
}

// Resolve a category row's type ('expense' | 'income'), falling back gracefully
// when the `type` column has not yet been migrated.
export function categoryType(cat) {
  if (cat && (cat.type === "income" || cat.type === "expense")) return cat.type;
  const name = typeof cat === "string" ? cat : cat?.name;
  return INCOME_HINTS.has(String(name || "").trim().toLowerCase()) ? "income" : "expense";
}

// Default expenditure categories (used as fallback when budgets render before
// custom categories are loaded). Excludes Income, Transfer, and Investment.
export const CATEGORIES = [
  "Groceries",
  "Food & Drink",
  "Transport",
  "Personal",
  "Pets",
  "Gym",
  "Shopping",
  "Education",
  "Car",
  "Housing",
  "Gifts",
  "Work",
  "Sports & Hobby",
  "Beauty",
  "Others",
  "Travel",
  "Utilities",
];

// Emoji for a category name; falls back to a neutral box for unknown or
// user-added categories (and for transactions with no category).
export function emojiFor(name) {
  return CATEGORY_EMOJI[name] || "📦";
}
