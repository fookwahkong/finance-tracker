-- Scoped, revocable personal API tokens (phone widgets, future MCP clients).
-- Raw tokens (`ft_...`) are shown once on creation; only their SHA-256 hash is stored.
--
-- Apply in the Supabase SQL Editor.

begin;

create table if not exists api_tokens (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  name text not null check (char_length(trim(name)) between 1 and 80),
  token_prefix text not null,
  token_hash text not null unique,
  scopes text[] not null default array['widget:read']::text[],
  expires_at timestamptz,
  revoked_at timestamptz,
  last_used_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists api_tokens_user_created_idx
  on api_tokens (user_id, created_at desc);

create index if not exists api_tokens_hash_idx
  on api_tokens (token_hash)
  where revoked_at is null;

alter table api_tokens enable row level security;

drop policy if exists api_tokens_owner on api_tokens;
create policy api_tokens_owner on api_tokens
  using (user_id = auth.uid()) with check (user_id = auth.uid());

commit;
