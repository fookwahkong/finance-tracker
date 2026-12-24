-- User preference memory: merchant -> category, clean display name, and default account.
-- Learned automatically from manual edits/creations or seeded from transaction history.
--
-- Apply in the Supabase SQL Editor.

begin;

create table if not exists merchant_rules (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  merchant_key text not null check (char_length(trim(merchant_key)) between 1 and 120),
  match_type text not null default 'exact' check (match_type in ('exact', 'contains')),
  display_name text,
  category text not null check (char_length(trim(category)) > 0),
  default_account_id uuid references accounts(id) on delete set null,
  hit_count integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, merchant_key)
);

create index if not exists merchant_rules_user_updated_idx
  on merchant_rules (user_id, updated_at desc);

alter table merchant_rules enable row level security;

drop policy if exists merchant_rules_owner on merchant_rules;
create policy merchant_rules_owner on merchant_rules
  using (user_id = auth.uid()) with check (user_id = auth.uid());

commit;
