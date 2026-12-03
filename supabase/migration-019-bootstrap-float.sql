-- migration-019 — bootstrap pool FLOAT MODE (Emmanuel's ruling,
-- 3 Dec 2026). Run AFTER migration-018, in the Supabase SQL editor.
-- Safe to run more than once.
--
-- WHAT CHANGES: the pool stops backing token face value and becomes a
-- REVOLVING ADVANCE against revenue a player has generated but which
-- is not yet recorded. Recorded revenue repays a user's advance FIRST,
-- so pool availability = total_usd - sum over users of
-- max(0, drawn - recorded). This migration replaces draw_bootstrap_pool
-- with that availability maths (same global advisory lock, same
-- per-batch unique ref) and extends the pool config with the estimate
-- controls. NO table schema changes — the ledger from migration-018
-- already records everything the float needs (gross draws per user);
-- offsets are computed from revenue_records, never stored.
--
-- DELIVERY: paste the chunks in order into ONE editor buffer
-- (each chunk is under ~2 KB for clipboard limits), then Run once.

-- ===== CHUNK 1 — config: seed if absent, add estimate keys if missing =====
insert into public.admin_settings (key, value) values
  ('bootstrap_pool', '{"total_usd": 50, "active": true, "fallback_usd_per_token": 0.0002, "estimate_haircut": 0.25}'::jsonb)
on conflict (key) do nothing;

update public.admin_settings
  set value = value || '{"fallback_usd_per_token": 0.0002, "estimate_haircut": 0.25}'::jsonb
  where key = 'bootstrap_pool';

-- ===== CHUNK 2 — draw function: availability nets recorded revenue =====
create or replace function public.draw_bootstrap_pool(
  p_user uuid, p_amount numeric, p_ref text
) returns numeric
language plpgsql security definer set search_path = public as $$
declare
  v_cfg jsonb;
  v_total numeric;
  v_outstanding numeric;
  v_grant numeric;
begin
  if p_user is null or p_amount is null or p_amount <= 0 then return 0; end if;
  -- One global lock serialises every draw: the sum of OUTSTANDING
  -- advances across all users can never exceed the pool's total_usd.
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
  -- Outstanding = per user, draws minus recorded ad revenue (recorded
  -- revenue repays the float first), floored at zero per user.
  select coalesce(sum(greatest(d.drawn - coalesce(r.recorded, 0), 0)), 0)
    into v_outstanding
  from (select user_id, sum(amount_usd) as drawn
          from public.bootstrap_pool_ledger group by user_id) d
  left join (select user_id, sum(settled_usd) as recorded
               from public.revenue_records group by user_id) r
    on r.user_id = d.user_id;
  v_grant := round(least(p_amount, v_total - v_outstanding), 4);
  if v_grant <= 0 then return 0; end if;
  begin
    insert into public.bootstrap_pool_ledger (user_id, amount_usd, batch_ref)
    values (p_user, v_grant, p_ref);
  exception when unique_violation then
    -- This batch already drew (a concurrent settle of the same user got
    -- here first): the earlier draw stands, never draw it twice.
    return 0;
  end;
  return v_grant;
end;
$$;
