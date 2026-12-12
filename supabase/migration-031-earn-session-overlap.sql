-- migration-031 — one creditable earn session per user across ALL games
-- (Payload audit overlap fix, 11 Dec 2026). Run AFTER migration-028.
-- Safe to re-run.
--
-- Before this, submit-score consumed a session in one request and then
-- checked overlap only against the same game in another. A player could
-- pre-open all 12 earn games, wait once, and submit them in parallel.
-- submit_earn_session moves consumption, duration/plausibility, the
-- all-games overlap check and credit_earn_tokens into ONE transaction
-- under the same per-user advisory lock credit_earn_tokens already
-- uses. Parallel submits therefore serialise: the first valid session
-- credits; every other pre-opened session started before that winner
-- was used, so it is consumed and rejected as SESSION_OVERLAP. A new
-- session started after the previous submit can credit normally,
-- whichever game it is.
--
-- DEPLOYMENT ORDER: run this migration BEFORE deploying the matching
-- submit-score route. Until then the old route is unaffected; after
-- the route deploys, a missing function fails submits closed.
--
-- DELIVERY: paste the chunks in order into ONE editor buffer
-- (each chunk is under ~2 KB for clipboard limits), then Run once.

-- ===== CHUNK 1 — overlap lookup index =====
create index if not exists game_sessions_user_used_idx
  on public.game_sessions (user_id, used_at desc)
  where used_at is not null;

-- ===== CHUNK 2 — submit_earn_session =====
create or replace function public.submit_earn_session(
  p_user_id uuid, p_session_id uuid, p_game text, p_score integer,
  p_min_duration_sec integer, p_max_points_per_second integer,
  p_max_age_sec integer, p_want_tokens integer,
  p_daily_cap integer, p_available_at timestamptz
) returns table(
  status text, elapsed_sec double precision,
  max_plausible integer, awarded integer,
  capped boolean, score_id uuid
)
language plpgsql security invoker set search_path = public as $$
declare
  v_started_at timestamptz;
  v_used_at timestamptz;
  v_credit record;
-- ===== CHUNK 3 — submit_earn_session body =====
begin
  -- Same lock key as credit_earn_tokens: every earn submit/credit for
  -- this user serialises, across all games and server instances.
  perform pg_advisory_xact_lock(hashtextextended(p_user_id::text, 0));

  -- Consume exactly this unused session, bound to user + game. The
  -- timestamp is taken after lock acquisition, not transaction start.
  update public.game_sessions
     set used_at = clock_timestamp()
   where id = p_session_id and user_id = p_user_id
     and game = p_game and used_at is null
   returning started_at, used_at into v_started_at, v_used_at;
  if not found then
    return query select 'invalid'::text, null::double precision,
      null::integer, 0, false, null::uuid;
    return;
  end if;

  elapsed_sec := extract(epoch from (v_used_at - v_started_at));
  awarded := 0; capped := false; score_id := null; max_plausible := null;
  if elapsed_sec > p_max_age_sec then status := 'expired'; return next; return; end if;
  if elapsed_sec < p_min_duration_sec then status := 'too_fast'; return next; return; end if;
  max_plausible := least(floor(p_max_points_per_second * elapsed_sec), 2147483647)::integer;
  if p_score > max_plausible then status := 'implausible'; return next; return; end if;

-- ===== CHUNK 4 — all-games overlap + credit =====
  -- One creditable session per user across ALL earn games: this
  -- session must have started after every previously consumed earn
  -- session was used. Losers stay consumed, per the C4 contract.
  if exists (
    select 1 from public.game_sessions
     where user_id = p_user_id and id <> p_session_id
       and used_at is not null and v_started_at <= used_at
  ) then
    status := 'overlap'; return next; return;
  end if;

  -- Daily cap + score row + token ledger row, unchanged, same txn.
  select * into v_credit from public.credit_earn_tokens(
    p_user_id, p_game, p_score, p_want_tokens,
    p_daily_cap, p_available_at);
  status := 'ok'; awarded := v_credit.awarded;
  capped := v_credit.capped; score_id := v_credit.score_id;
  return next;
end;
$$;

-- ===== CHUNK 5 — rule-11 execute lockdown =====
revoke execute on function public.submit_earn_session(
  uuid, uuid, text, integer, integer, integer, integer, integer,
  integer, timestamptz) from public, anon, authenticated;
grant execute on function public.submit_earn_session(
  uuid, uuid, text, integer, integer, integer, integer, integer,
  integer, timestamptz) to service_role;
