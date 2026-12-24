-- Split categories into Expenditure ('expense') and Income ('income'),
-- and treat Transfer / Investment as non-spending account transfers.
--
-- Apply in the Supabase SQL Editor.

begin;

-- 1. Add `type` column to `categories` ('expense' | 'income')
alter table categories
  add column if not exists type text not null default 'expense'
  check (type in ('expense', 'income'));

-- 2. Tag existing income-related categories as 'income'
update categories
set type = 'income'
where lower(trim(name)) in (
  'income',
  'extra income',
  'salary',
  'bonus',
  'dividend',
  'dividends',
  'interest',
  'refund',
  'reimbursement',
  'freelance',
  'side income',
  'allowance'
);

-- 3. Remove 'Transfer' and 'Investment' from regular spending/income categories
--    (they are special non-spending transfer types managed under Accounts)
delete from categories
where lower(trim(name)) in ('transfer', 'investment');

-- 4. Backfill existing Transfer / Investment transactions to tx_type = 'transfer'
--    so they move out of Spending and into Accounts -> Transfers immediately.
update transactions
set tx_type = 'transfer'
where lower(trim(coalesce(category, ''))) in ('transfer', 'investment')
  and tx_type <> 'transfer';

commit;
