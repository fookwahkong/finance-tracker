// @ts-check
export const queryKeys = {
  transactions: (month) => ["transactions", month || "all"],
  categories: ["categories"],
  budgets: ["budgets"],
  subscriptions: ["subscriptions"],
  subscriptionReconcile: (month) => ["subscriptionReconcile", month],
  savings: ["savings"],
  monthlyReport: (month) => ["monthlyReport", month],
  claims: ["claims"],
  travelGroups: ["travelGroups"],
  investTransactions: ["investTransactions"],
  accounts: ["accounts"],
  apiTokens: ["apiTokens"],
  merchantRules: ["merchantRules"],
  fx: (base, target) => ["fx", base, target],
};
