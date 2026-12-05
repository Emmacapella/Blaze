-- Migration 025 — tournament finalisation hardening (Security & Correctness
-- Review M5, 3 Dec 2026). RUN in the Supabase SQL Editor.
--
-- 1) A unique index on payout_requests.reference so a tournament prize
--    (reference 'tournament:<week>:<rank>') can never be queued twice.
--    If this statement fails, duplicate non-null references already exist —
--    inspect with:
--      select reference, count(*) from public.payout_requests
--      where reference is not null group by 1 having count(*) > 1;
--    and remove the duplicates before re-running.
--
-- 2) finalize_tournament(): accrual + week finalisation as ONE SQL
--    function, so each call runs in a single transaction — a failure
--    rolls everything back and can no longer leave a week marked settled
--    with its results or prizes missing (the old TS path inserted them
--    step by step from a public request). Called ONLY by the service role
--    from the CRON_SECRET-gated /api/tournament/finalize route (daily
--    Vercel cron). Flagged and test (migration-020) accounts are excluded
--    inside the ranking itself, matching the leaderboard aggregation.

-- (Plain unique, not partial: Postgres treats NULL references as distinct,
-- so ordinary payouts with no reference are unaffected, and the function's
-- ON CONFLICT (reference) inference works against this index.)
create unique index if not exists payout_requests_reference_unique
  on public.payout_requests (reference);

create or replace function public.finalize_tournament()
returns jsonb
language plpgsql
as $$
declare
  v_setting jsonb;
  v_pct numeric;
  v_accrued int := 0;
  v_weeks int := 0;
  v_first timestamptz;
  v_week date;
  v_current_monday date;
  v_pool numeric;
  v_tid uuid;
  v_has_test_col boolean;
  v_split numeric[] := array[22, 14, 11, 9, 7, 6, 5, 4, 3.5, 3, 2.5, 2.2, 2, 1.8, 1.6, 1.4, 1.2, 1.1, 0.9, 0.8];
begin
  -- Split config: admin_settings 'tournament_fund', default tournament 10%.
  select value into v_setting from public.admin_settings where key = 'tournament_fund';
  v_pct := coalesce((v_setting ->> 'tournament_pct')::numeric, 10);
  if v_pct < 0 or v_pct > 100 then v_pct := 10; end if;

  -- 1) Accrue settled revenue not yet in the fund ledger (idempotent via
  --    the unique source_ref; pct snapshot per entry, as in the TS sync).
  insert into public.tournament_fund_ledger (kind, amount_usd, pct, source_ref, effective_at)
  select 'accrual', round(r.settled_usd * v_pct / 100, 4), v_pct,
         'revenue:' || r.id::text, r.created_at
  from public.revenue_records r
  where r.settled_usd > 0
    and round(r.settled_usd * v_pct / 100, 4) > 0
  on conflict (source_ref) do nothing;
  get diagnostics v_accrued = row_count;

  -- Exclusion set: flagged always; is_test only when migration-020 has run.
  create temp table _excluded_users (id uuid primary key) on commit drop;
  insert into _excluded_users select id from public.profiles where flagged;
  v_has_test_col := exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'profiles' and column_name = 'is_test'
  );
  if v_has_test_col then
    execute 'insert into _excluded_users select id from public.profiles where is_test on conflict do nothing';
  end if;

  create temp table _ranked (user_id uuid, total int, games int, rn int) on commit drop;

  -- Weeks to visit: from the week of the first score / revenue record up
  -- to (not including) the current week. date_trunc('week', ...) is the
  -- Monday, matching the app's Mon 00:00 UTC rule.
  select min(t) into v_first from (
    select min(created_at) as t from public.game_scores
    union all
    select min(created_at) as t from public.revenue_records
  ) s;
  if v_first is null then
    return jsonb_build_object('accrued_new', v_accrued, 'weeks_finalised', 0);
  end if;
  v_week := (date_trunc('week', v_first at time zone 'UTC'))::date;
  v_current_monday := (date_trunc('week', now() at time zone 'UTC'))::date;

  while v_week < v_current_monday loop
    if not exists (select 1 from public.tournaments where week_start = v_week) then
      delete from _ranked;
      insert into _ranked
      select gs.user_id, sum(gs.score)::int, count(*)::int,
             row_number() over (order by sum(gs.score) desc, count(*) desc, gs.user_id)::int
      from public.game_scores gs
      where gs.validated
        and gs.created_at >= (v_week::timestamp at time zone 'UTC')
        and gs.created_at < ((v_week + 7)::timestamp at time zone 'UTC')
        and not exists (select 1 from _excluded_users e where e.id = gs.user_id)
      group by gs.user_id;

      if exists (select 1 from _ranked) then
        -- Pool = fund balance effective before this week's start
        -- (allocations from earlier weeks in this loop already count).
        select greatest(0, round(coalesce(sum(amount_usd), 0), 2)) into v_pool
        from public.tournament_fund_ledger
        where effective_at < (v_week::timestamp at time zone 'UTC');

        insert into public.tournaments (week_start, week_end, prize_pool_usdt, status)
        values (v_week, v_week + 7, v_pool, 'settled')
        returning id into v_tid;

        if v_pool > 0 then
          insert into public.tournament_fund_ledger (kind, amount_usd, source_ref, week_start, effective_at)
          values ('pool_allocation', -v_pool, 'pool:' || v_week::text, v_week,
                  (v_week::timestamp at time zone 'UTC'))
          on conflict (source_ref) do nothing;
        end if;

        insert into public.tournament_results (tournament_id, user_id, rank, total_score, prize_usdt)
        select v_tid, user_id, rn, total,
               case when v_pool > 0 then round(v_pool * v_split[rn] / 100, 2) else 0 end
        from _ranked
        where rn <= 20;

        if v_pool > 0 then
          insert into public.payout_requests
            (user_id, method, amount_points, amount_value, destination, reference, status)
          select user_id, 'usdt', 0, round(v_pool * v_split[rn] / 100, 2),
                 jsonb_build_object(
                   'source', 'tournament',
                   'week_start', v_week::text,
                   'rank', rn,
                   'note', 'Weekly tournament prize (USDT) — pay to the winner''s USDT address.'
                 ),
                 'tournament:' || v_week::text || ':' || rn,
                 'pending'
          from _ranked
          where rn <= 20 and round(v_pool * v_split[rn] / 100, 2) >= 0.01
          on conflict (reference) do nothing;
        end if;

        v_weeks := v_weeks + 1;
      end if;
    end if;
    v_week := v_week + 7;
  end loop;

  return jsonb_build_object('accrued_new', v_accrued, 'weeks_finalised', v_weeks);
end;
$$;

-- Service role only — never callable by anon/authenticated clients.
revoke all on function public.finalize_tournament() from public, anon, authenticated;
grant execute on function public.finalize_tournament() to service_role;
