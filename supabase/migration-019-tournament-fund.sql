-- Migration 019 — weekly tournament fund ledger (Part 7, 3 Dec 2026).
-- RUN THIS in the Supabase SQL Editor. Until it runs, the tournament code
-- degrades quietly to the legacy hand-set tournament_pool_usdt behaviour.
--
-- The fund has its own ledger. Every settled-revenue record accrues
-- tournament_pct of its settled_usd here (default 10%, admin-adjustable
-- via admin_settings 'tournament_fund'); each completed week's prize pool
-- is allocated OUT of the fund (negative entry), and admins may add
-- 'seed' entries. Balance = sum of amount_usd. Rows are never edited or
-- deleted — corrections are new 'adjustment' entries.

create table if not exists public.tournament_fund_ledger (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('accrual', 'pool_allocation', 'seed', 'adjustment')),
  amount_usd numeric(12, 4) not null,          -- signed: + in, - allocated out
  pct numeric(5, 2),                            -- tournament_pct snapshot (accruals)
  source_ref text unique,                       -- 'revenue:<id>' / 'pool:<week start>' — idempotency
  week_start date,                              -- the week a pool_allocation belongs to
  effective_at timestamptz not null default now(), -- when the entry counts from (revenue time for accruals, week start for allocations)
  created_at timestamptz not null default now()
);

alter table public.tournament_fund_ledger enable row level security;
-- No user policies: service role only (same as revenue_records).

-- Default split for the fund, ONLY if the admin has not set one already.
-- player_pct is informational here — conversion mechanics stay in the app
-- settings that already govern them; the fund reads tournament_pct.
insert into public.admin_settings (key, value)
values ('tournament_fund', '{"player_pct": 45, "tournament_pct": 10, "margin_pct": 45}'::jsonb)
on conflict (key) do nothing;
