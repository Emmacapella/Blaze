-- migration-018 — bootstrap pool (Emmanuel's design, 3 Dec 2026). Run in
-- the Supabase SQL editor. Safe to run more than once.
--
-- THE DESIGN: a $50 seed pool pays players before real Adsterra revenue
-- ramps. The cap lives in admin_settings 'bootstrap_pool'
-- ({total_usd: 50, active: true}); Emmanuel tops up by editing
-- total_usd — the pool NEVER refills itself. At settlement time a user
-- whose due tokens are not fully backed by their settled AD revenue is
-- attributed a draw from the pool covering the unbacked face value;
-- settlement capacity is then 45% of (settled ad revenue + attributed
-- pool), exactly the revenue-mode formula with a wider backing base.
--
-- DISTINGUISHABILITY: draws are recorded ONLY in bootstrap_pool_ledger,
-- never in revenue_records. Every existing revenue reader — the admin
-- overview totals, the tournament fund's 10% accrual, approvalCapacity's
-- settledUsd — therefore keeps counting AD revenue only, untouched.
--
-- RACE SAFETY: draw_bootstrap_pool takes ONE global advisory
-- transaction lock, so concurrent settlements can never attribute more
-- than total_usd in sum; and each settlement batch draws at most once
-- (batch_ref = the batch's first due token id, unique) so a concurrent
-- settle of the SAME user cannot double-attribute one batch.
--
-- EXHAUSTION: pool empty or active:false -> the draw returns 0 and
-- settlement behaves exactly as pure revenue mode. No cliff, no error.
--
-- DELIVERY: paste the chunks in order into ONE editor buffer
-- (each chunk is under ~2 KB for clipboard limits), then Run once.

-- ===== CHUNK 1 — ledger table + the pool setting =====
create table if not exists public.bootstrap_pool_ledger (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  amount_usd numeric(12, 4) not null check (amount_usd > 0),
  batch_ref text,
  created_at timestamptz not null default now()
);
create index if not exists bootstrap_pool_ledger_user_idx
  on public.bootstrap_pool_ledger (user_id, created_at);
create unique index if not exists bootstrap_pool_ledger_batch_ref_key
  on public.bootstrap_pool_ledger (batch_ref) where batch_ref is not null;
alter table public.bootstrap_pool_ledger enable row level security;
-- No user policies: service role only, like revenue_records.

insert into public.admin_settings (key, value) values
  ('bootstrap_pool', '{"total_usd": 50, "active": true}'::jsonb)
on conflict (key) do nothing;

-- ===== CHUNK 2 — the race-safe draw =====
create or replace function public.draw_bootstrap_pool(
  p_user uuid, p_amount numeric, p_ref text
) returns numeric
language plpgsql security definer set search_path = public as $$
declare
  v_cfg jsonb;
  v_total numeric;
  v_drawn numeric;
  v_grant numeric;
begin
  if p_user is null or p_amount is null or p_amount <= 0 then return 0; end if;
  -- One global lock serialises every draw: the sum attributed across
  -- all users can never exceed the pool's total_usd.
  perform pg_advisory_xact_lock(hashtext('bootstrap_pool_draw'));
  select value into v_cfg from public.admin_settings where key = 'bootstrap_pool';
  if v_cfg is null
     or coalesce((v_cfg->>'active')::boolean, false) is not true then
    return 0;
  end if;
  begin
    v_total := (v_cfg->>'total_usd')::numeric;
  exception when others then
    return 0;
  end;
  if v_total is null or v_total <= 0 then return 0; end if;
  select coalesce(sum(amount_usd), 0) into v_drawn
    from public.bootstrap_pool_ledger;
  v_grant := round(least(p_amount, v_total - v_drawn), 4);
  if v_grant <= 0 then return 0; end if;
  begin
    insert into public.bootstrap_pool_ledger (user_id, amount_usd, batch_ref)
    values (p_user, v_grant, p_ref);
  exception when unique_violation then
    -- This batch already drew (a concurrent settle of the same user got
    -- here first): the earlier draw stands, never attribute it twice.
    return 0;
  end;
  return v_grant;
end;
$$;
