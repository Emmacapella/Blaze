-- Blaze migration 026 — settle_bet gains an OPTIONAL expected-version
-- guard (Part 34, closing the Security Review M2 residual named by
-- Part 29).
--
-- Part 29's step guard put a version counter `v` inside the step games'
-- live state (bets.result) so parallel STEPS can no longer overwrite
-- each other. One window stayed open: settle_bet settled by bet id
-- alone, so a step landing in the milliseconds between a cash-out's
-- final state re-read and this RPC could still be overtaken by the
-- settle — the cash-out would pay out at the stale multiplier and
-- overwrite the newer state.
--
-- settle_bet therefore accepts p_expected_v (default null). When a
-- caller supplies it, the settle lands only if the stored result's
-- version still equals it; otherwise the RPC raises
-- wager_version_conflict and the caller re-reads and reprices. When it
-- is omitted (every existing caller: instant games, Crash, Double,
-- conversions), the settle behaves exactly as before.
--
-- The 4-argument form is DROPPED and replaced by the 5-argument form
-- with a default, so existing 4-argument named calls keep resolving to
-- this single definition (keeping both would make those calls
-- ambiguous). The body is migration-010's settle_bet verbatim apart
-- from the version check.
--
-- ROLLOUT ORDER: run this BEFORE the settle-helper code that can send
-- p_expected_v is merged/deployed. (Code that omits the parameter is
-- safe either way.)

drop function if exists public.settle_bet(uuid, text, integer, jsonb);

create or replace function public.settle_bet(
  p_bet uuid,
  p_state text,
  p_payout integer,
  p_result jsonb,
  p_expected_v integer default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_bet public.bets%rowtype;
  v_balance integer;
begin
  if p_state not in ('cashed_out','busted') then
    raise exception 'wager_state_invalid';
  end if;
  if p_payout < 0 or (p_state = 'busted' and p_payout <> 0) then
    raise exception 'wager_payout_invalid';
  end if;

  select * into v_bet from public.bets where id = p_bet for update;
  if not found then raise exception 'wager_no_bet'; end if;

  -- Idempotent: a bet settles exactly once.
  if v_bet.state <> 'placed' then
    return jsonb_build_object('bet', to_jsonb(v_bet), 'already', true);
  end if;

  -- Part 34 (Security Review M2 residual): optimistic-concurrency
  -- guard. A caller that priced this settle from a step game's stored
  -- live state passes the version it read; if a step has landed since
  -- (the stored version has moved), refuse the settle so the stale
  -- payout cannot overwrite the newer state — the caller re-reads and
  -- reprices. A stored state with no numeric `v` counts as version 0.
  if p_expected_v is not null and coalesce(
       case when (v_bet.result ->> 'v') ~ '^[0-9]+$'
            then (v_bet.result ->> 'v')::integer else 0 end,
       0) <> p_expected_v then
    raise exception 'wager_version_conflict';
  end if;

  update public.bets
     set state = p_state, payout_points = p_payout, result = p_result,
         settled_at = now()
   where id = p_bet
   returning * into v_bet;

  if p_payout > 0 then
    insert into public.point_ledger (user_id, delta, reason, ref)
    values (v_bet.user_id, p_payout, 'bet_payout', 'bet:' || p_bet::text)
    returning balance_after into v_balance;

    update public.profiles
       set points_available = v_balance,
           points_total = points_total + p_payout
     where id = v_bet.user_id;
  end if;

  return jsonb_build_object('bet', to_jsonb(v_bet), 'already', false);
end;
$$;

revoke all on function public.settle_bet(uuid, text, integer, jsonb, integer) from public, anon, authenticated;
grant execute on function public.settle_bet(uuid, text, integer, jsonb, integer) to service_role;
