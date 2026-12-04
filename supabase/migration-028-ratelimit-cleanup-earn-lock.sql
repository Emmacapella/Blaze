-- migration-028 — rate-limit cleanup + locked earn credit
-- (Security & Correctness Review recheck, 4 Dec 2026: N2 + N3).
-- Run in the Supabase SQL editor AFTER migration-027. Safe to re-run.
--
-- N2: rate_limit_counters rows for one-off keys were never cleaned.
-- rate_limit_hit now also sweeps rows older than a day (the first
-- hit of a fresh bucket for any key triggers the sweep — no cron),
-- backed by a window_start index. The EXECUTE lockdown from
-- migration-023 is re-asserted after the CREATE OR REPLACE.
-- N3: the daily earn-token cap in submit-score was read-then-insert
-- from the app, so parallel submits across different games could
-- read the same pre-cap total and overshoot the day together.
-- credit_earn_tokens moves the cap check + the game_scores insert +
-- the tokens_ledger insert into ONE function under a per-user
-- advisory transaction lock, so credits for one user serialise.
--
-- DELIVERY: paste the chunks in order into ONE editor buffer
-- (each chunk is under ~2 KB for clipboard limits), then Run once.

-- ===== CHUNK 1 — rate_limit_hit: + daily cleanup sweep =====
create index if not exists rate_limit_counters_window_idx
  on public.rate_limit_counters (window_start);
create or replace function public.rate_limit_hit(
  p_key text, p_limit integer, p_window_seconds integer
) returns table(allowed boolean, retry_after_seconds integer)
language plpgsql security definer set search_path = public as $$
declare
  v_ws timestamptz;
  v_count integer;
begin
  if p_window_seconds is null or p_window_seconds <= 0 then
    return query select true, 0;
    return;
  end if;
  v_ws := to_timestamp(floor(extract(epoch from now()) / p_window_seconds) * p_window_seconds);
  insert into public.rate_limit_counters (key, window_start, count)
  values (p_key, v_ws, 1)
  on conflict (key, window_start)
  do update set count = public.rate_limit_counters.count + 1
  returning count into v_count;
  delete from public.rate_limit_counters
  where key = p_key and window_start < v_ws;
  -- N2 cleanup: the first hit of a fresh bucket for any key sweeps
  -- ALL rows older than a day, so one-off keys clean themselves up.
  if v_count = 1 then
    delete from public.rate_limit_counters
    where window_start < now() - interval '1 day';
  end if;
  allowed := v_count <= p_limit;
  retry_after_seconds := case when allowed then 0 else greatest(1,
    ceil(extract(epoch from (v_ws + make_interval(secs => p_window_seconds) - now())))::integer) end;
  return next;
end;
$$;
-- Rule 11 lockdown, re-asserted (CREATE OR REPLACE keeps the grants
-- from migration-023; this keeps the file self-evidently correct).
revoke execute on function public.rate_limit_hit(text, integer, integer)
  from public, anon, authenticated;
grant execute on function public.rate_limit_hit(text, integer, integer)
  to service_role;

-- ===== CHUNK 2 — credit_earn_tokens: cap + inserts, locked =====
create or replace function public.credit_earn_tokens(
  p_user_id uuid, p_game text, p_score integer,
  p_want_tokens integer, p_daily_cap integer, p_available_at timestamptz
) returns table(score_id uuid, awarded integer, capped boolean)
language plpgsql security invoker set search_path = public as $$
declare
  v_today integer;
  v_score_id uuid;
begin
  -- One advisory lock per user for the whole RPC transaction:
  -- parallel credits for the same user serialise here, so the cap
  -- read below can never be raced by another in-flight credit.
  perform pg_advisory_xact_lock(hashtextextended(p_user_id::text, 0));

  select coalesce(sum(amount), 0)::integer into v_today
    from public.tokens_ledger
   where user_id = p_user_id and kind = 'earn_game'
     and created_at >= (date_trunc('day', now() at time zone 'utc') at time zone 'utc');

  awarded := p_want_tokens;
  capped := false;
  if p_daily_cap is not null and p_daily_cap >= 0 then
    if p_want_tokens > greatest(0, p_daily_cap - v_today) then
      awarded := greatest(0, p_daily_cap - v_today);
      capped := true;
    end if;
  end if;

  insert into public.game_scores (user_id, game, score, points_awarded, validated)
  values (p_user_id, p_game, p_score, awarded, true)
  returning id into v_score_id;

  if awarded > 0 then
    insert into public.tokens_ledger (user_id, kind, amount, status, available_at, source_ref)
    values (p_user_id, 'earn_game', awarded, 'pending', p_available_at, v_score_id);
  end if;

  score_id := v_score_id;
  return next;
end;
$$;
-- Rule 11: functions are EXECUTE-able by PUBLIC by default — lock
-- this one to the service role (the app's server code) as well.
revoke execute on function public.credit_earn_tokens(uuid, text, integer, integer, integer, timestamptz)
  from public, anon, authenticated;
grant execute on function public.credit_earn_tokens(uuid, text, integer, integer, integer, timestamptz)
  to service_role;
