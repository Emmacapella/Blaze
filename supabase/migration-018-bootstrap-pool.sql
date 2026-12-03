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
-- TAGGING (fixed with Part 10, 3 Dec 2026): every draw is recorded as a
-- revenue_records row with network = 'bootstrap' AND source_ref
-- 'bootstrap:settle:<first due token id>', settled_usd = the draw,
-- estimated_usd = 0. Part 10's Overview attribution query is fixed as
--   attributed pool = sum(settled_usd) of revenue_records where
--   network = 'bootstrap' OR source_ref LIKE 'bootstrap:%'
-- and approvalCapacity partitions a user's rows by the same test, so
-- ad-revenue figures (settledUsd, admin totals, the tournament fund's
-- 10% accrual) never count seed money.
--
-- RACE SAFETY: draw_bootstrap_pool takes ONE global advisory
-- transaction lock, so concurrent settlements can never attribute more
-- than total_usd in sum; and each settlement batch draws at most once —
-- the partial unique index below makes a batch's source_ref unique
-- among bootstrap rows, so a concurrent settle of the SAME user cannot
-- double-attribute one batch.
--
-- EXHAUSTION: pool empty or active:false -> the draw returns 0 and
-- settlement behaves exactly as pure revenue mode. No cliff, no error.
--
-- DELIVERY: paste the chunks in order into ONE editor buffer
-- (each chunk is under ~2 KB for clipboard limits), then Run once.

-- ===== CHUNK 1 — batch dedupe index + the pool setting =====
create unique index if not exists revenue_records_bootstrap_batch_key
  on public.revenue_records (source_ref)
  where network = 'bootstrap' and source_ref is not null;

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
  -- Drawn so far = exactly what Part 10's Overview card reads.
  select coalesce(sum(settled_usd), 0) into v_drawn
    from public.revenue_records
    where network = 'bootstrap' or source_ref like 'bootstrap:%';
  v_grant := round(least(p_amount, v_total - v_drawn), 4);
  if v_grant <= 0 then return 0; end if;
  begin
    insert into public.revenue_records
      (user_id, network, estimated_usd, settled_usd, source_ref)
    values (p_user, 'bootstrap', 0, v_grant, p_ref);
  exception when unique_violation then
    -- This batch already drew (a concurrent settle of the same user got
    -- here first): the earlier draw stands, never attribute it twice.
    return 0;
  end;
  return v_grant;
end;
$$;
