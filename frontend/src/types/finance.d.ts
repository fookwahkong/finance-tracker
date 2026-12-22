export type CurrencyCode = "SGD" | "USD" | "CNY" | string;

export type AccountType = "cash" | "investment" | "asset" | "credit_card" | "loan";

export interface Transaction {
  id: string;
  date: string;
  item: string;
  category?: string | null;
  amount: number;
  source?: string | null;
  currency?: CurrencyCode;
  foreign_amount?: number | null;
  account_id?: string | null;
  transfer_account_id?: string | null;
  tx_type?: "standard" | "transfer";
}

export interface Account {
  id: string;
  name: string;
  type: AccountType;
  currency: CurrencyCode;
  reconciled_balance: number;
  reconciled_date: string;
  current_balance: number;
  is_liability: boolean;
}

export interface NetWorthSnapshot {
  id?: string;
  month: string;
  assets_sgd: number;
  liabilities_sgd: number;
  investment_sgd: number;
  net_worth_sgd: number;
}

export interface AccountsWorkspace {
  accounts: Account[];
  snapshots: NetWorthSnapshot[];
  migrated: boolean;
}

export interface SubscriptionReconciliationItem {
  subscription_id: string;
  status: "paid" | "received" | "price_changed" | "overdue" | "upcoming";
  matched_tx_id: string | null;
  matched_date: string | null;
  matched_amount: number | null;
  amount_delta: number;
}
