-- Blaze migration 026 — settle_bet gains an OPTIONAL expected-version
-- guard (Part 34, closing the Security Review M2 residual named by
-- Part 29). CORRECTED REPLACEMENT (4 Dec 2026, review finding N1): the
-- first draft of this file was written against a wrong copy of
-- migration-010's settle_bet (it referenced a point_ledger table and
-- profiles balance columns that do not exist) and was never run.
-- This version was diffed line by line against migration-010's actual
-- settle_bet on main: the body below is migration-010's verbatim, plus
-- exactly three additions — the p_expected_v parameter, the version
-- check, and an 'already' boolean in the two return objects.
--
-- Part 29's step guard put a version counter `v` inside the step
-- games' live state (bets.result) so parallel STEPS can no longer
-- overwrite each other. One window stayed open: settle_bet settled by
-- bet id alone, so a step landing in the milliseconds between a
-- cash-out's final state re-read and this RPC could still be overtaken
-- by the settle — the cash-out would pay out at the stale multiplier
-- and overwrite the newer state.
--
-- settle_bet therefore accepts p_expected_v (default null). When a
-- caller supplies it, the settle lands only if the stored result's
-- version still equals it; otherwise the RPC raises
-- wager_version_conflict and the caller re-reads and reprices. The
-- check sits inside the function, after the bet row's FOR UPDATE lock
-- and the already-settled return, in the same transaction as the
-- settle and the ledger credit. When p_expected_v is omitted (every
-- existing caller: instant games, Crash, Double), the settle behaves
-- exactly as migration-010 defined it.
--
-- Both earlier signatures are dropped first so this file is safe to
-- run whether or not any earlier form exists, and existing 4-argument
-- named calls keep resolving to the single 5-argument definition via
-- the default (keeping both would make those calls ambiguous).
--
-- ROLLOUT ORDER: run this BEFORE the settle-helper code that can send
-- p_expected_v is merged/deployed. (Code that omits the parameter is
-- safe either way.)

drop function if exists public.settle_bet(uuid, text, integer, jsonb);
drop function if exists public.settle_bet(uuid, text, integer, jsonb, integer);

create or replace function public.settle_bet(
  p_bet uuid, p_state text, p_payout integer, p_result jsonb,
  p_expected_v integer default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  s jsonb := public.wager_settings();
  v_bet public.bets;
  v_cur integer;
begin
  if p_state not in ('settled','cashed_out','busted') then raise exception 'wager_bad_state'; end if;
  if p_payout < 0 or p_payout > (s->>'max_payout_points')::int then raise exception 'wager_bad_payout'; end if;
  if p_state = 'busted' and p_payout <> 0 then raise exception 'wager_bad_payout'; end if;

  select * into v_bet from public.bets where id = p_bet for update;
  if not found then raise exception 'wager_no_bet'; end if;
  if v_bet.state <> 'placed' then
    return jsonb_build_object('status', 'already', 'already', true, 'bet', to_jsonb(v_bet));
  end if;

  -- Part 34 (Security Review M2 residual): optimistic-concurrency
  -- guard. A caller that priced this settle from a step game's stored
  -- live state passes the version it read; if a step has landed since
  -- (the stored version has moved), refuse the settle so the stale
  -- payout cannot overwrite the newer state — the caller re-reads and
  -- reprices. A stored state with no numeric `v` counts as version 0.
  if p_expected_v is not null then
    v_cur := case when (v_bet.result ->> 'v') ~ '^[0-9]+$'
                  then (v_bet.result ->> 'v')::integer else 0 end;
    if v_cur <> p_expected_v then raise exception 'wager_version_conflict'; end if;
  end if;

  if p_payout > 0 then
    insert into public.points_ledger (user_id, kind, amount, status, available_at, source_ref)
      values (v_bet.user_id, 'wager_win', p_payout, 'available', now(), 'wager:' || p_bet || ':payout');
  end if;

  update public.bets
     set state = p_state, payout_points = p_payout, result = p_result, settled_at = now()
   where id = p_bet returning * into v_bet;

  return jsonb_build_object('status', 'settled', 'already', false, 'bet', to_jsonb(v_bet));
end $$;

revoke all on function public.settle_bet(uuid, text, integer, jsonb, integer) from public, anon, authenticated;
grant execute on function public.settle_bet(uuid, text, integer, jsonb, integer) to service_role;
