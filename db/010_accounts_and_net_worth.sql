-- Accounts, internal transfers, liabilities, and monthly Net Worth snapshots.
-- Backward-compatible with existing `net_worth` cash anchors and `transactions`.
--
-- Apply in the Supabase SQL editor.

begin;

-- ── Accounts (Assets & Liabilities) ──────────────────────────────────────────
-- Each account tracks a reconciled balance checkpoint as of `reconciled_date`.
-- Live balances roll forward automatically from transactions dated strictly
-- after `reconciled_date` linked via `account_id` or `transfer_account_id`.
create table if not exists accounts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id),
  name text not null check (char_length(trim(name)) > 0),
  type text not null check (type in ('cash', 'investment', 'asset', 'credit_card', 'loan')),
  currency text not null default 'SGD',
  reconciled_balance numeric not null default 0,
  reconciled_date date not null default current_date,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists accounts_user_type_idx
  on accounts (user_id, type, name);

-- ── Net Worth Monthly Snapshots ──────────────────────────────────────────────
-- Stores point-in-time monthly totals in canonical SGD so historical Net Worth
-- charts reflect actual past values rather than today's live portfolio price.
create table if not exists net_worth_snapshots (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id),
  month text not null check (month ~ '^\d{4}-\d{2}$'),
  assets_sgd numeric not null default 0,
  liabilities_sgd numeric not null default 0,
  investment_sgd numeric not null default 0,
  net_worth_sgd numeric not null default 0,
  created_at timestamptz not null default now(),
  unique (user_id, month)
);

create index if not exists net_worth_snapshots_user_month_idx
  on net_worth_snapshots (user_id, month desc);

-- ── Non-breaking Transaction Ledger Columns ──────────────────────────────────
-- `tx_type = 'transfer'` moves funds between `account_id` (from) and
-- `transfer_account_id` (to) without counting toward Income or Spending.
alter table transactions
  add column if not exists account_id uuid references accounts(id) on delete set null;

alter table transactions
  add column if not exists transfer_account_id uuid references accounts(id) on delete set null;

alter table transactions
  add column if not exists tx_type text not null default 'standard'
  check (tx_type in ('standard', 'transfer'));

create index if not exists transactions_account_idx
  on transactions (user_id, account_id, date desc);

-- ── Row Level Security ───────────────────────────────────────────────────────
alter table accounts enable row level security;
alter table net_worth_snapshots enable row level security;

drop policy if exists accounts_owner on accounts;
create policy accounts_owner on accounts
  using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists net_worth_snapshots_owner on net_worth_snapshots;
create policy net_worth_snapshots_owner on net_worth_snapshots
  using (user_id = auth.uid()) with check (user_id = auth.uid());

commit;
