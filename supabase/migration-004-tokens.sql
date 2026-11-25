-- Token layer (Emmanuel, 25 Nov 2026): games/ads earn TOKENS; after the hold
-- tokens convert automatically and the user is credited 45% of the token
-- amount as POINTS (Option A as amended by Emmanuel). Token rows keep the
-- gross amount for tracking: earned -> converted -> points credited.
-- Also restores the conversion anchor to 1,000 pts = 0.5 USDT = 3,072 MB:
-- with points gated behind token approval, points are hard to get, so the
-- original rate stands. Safe to run more than once.
create type public.token_status as enum ('pending', 'converted', 'rejected');
create table if not exists public.tokens_ledger (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  kind public.ledger_kind not null,
  amount integer not null,
  status public.token_status not null default 'pending',
  available_at timestamptz,
  source_ref text,
  created_at timestamptz not null default now()
);
create index if not exists tokens_ledger_user_idx
  on public.tokens_ledger (user_id, status, created_at);
alter table public.tokens_ledger enable row level security;
create unique index if not exists points_ledger_source_ref_key
  on public.points_ledger (source_ref);
update public.admin_settings
set value = '{"points": 1000, "usdt": 0.5, "mb": 3072}'::jsonb, updated_at = now()
where key = 'conversion';
