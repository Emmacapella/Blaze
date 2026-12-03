-- migration-024-double-bet-cutoff.sql
-- Part 33 (Double) — Security & Correctness Review fix M1 (3 Dec 2026).
--
-- THE HOLE: Double's result was revealed on the APP server's clock
-- (doubleRoundView showed the result from started_at) while
-- place_double_bet accepted bets until started_at on the DATABASE
-- clock. Any positive skew between the two clocks opened a window in
-- which a player could see the result and still place a bet on it.
--
-- THE FIX USES ONE OVERLAPPING MARGIN ON BOTH SIDES:
--   * APP side (code, same delivery): doubleRoundView now reveals the
--     result only at started_at + 2s.
--   * DATABASE side (this migration): place_double_bet resolves the
--     bettable round with started_at > now() + interval '1 second' —
--     bets cut off 1 second BEFORE started_at on the database clock.
-- With margins on both sides, no skew smaller than the margins can
-- make "result visible" and "bet still accepted" true at once.
--
-- BODY PROVENANCE: this is the migration-017-hardened place_double_bet
-- (per-user advisory lock first + seed rows locked ORDER BY id) with
-- ONLY the round-resolution cutoff changed. If migration-017 has
-- already run, this simply re-states its Double half with the new
-- cutoff; if it has not, running this gives Double the 017 hardening
-- too (017's Crash half is unaffected and still stands on its own).
--
-- Paste ALL chunks into ONE editor buffer, in order, and run ONCE.

create or replace function public.place_double_bet(
  p_user uuid, p_stake integer, p_idem text, p_params jsonb
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  s jsonb := public.wager_settings();
  v_flagged boolean;
  v_existing public.bets;
  v_bet public.bets;
  v_round public.double_rounds;
  v_avail bigint;
  v_id uuid := gen_random_uuid();

-- ===== CHUNK 2 — keep pasting, run once at the very end =====
  v_color text := coalesce(p_params ->> 'color', '');
begin
  if not (s->>'enabled')::boolean then raise exception 'wager_disabled'; end if;

  if v_color not in ('red', 'black', 'diamond') then raise exception 'wager_color_invalid'; end if;

  select flagged into v_flagged from public.profiles where id = p_user;
  if not found then raise exception 'wager_no_profile'; end if;
  if v_flagged then raise exception 'wager_flagged'; end if;

  -- Serialise ALL of this player's wagering (migration-017 hardening):
  -- the per-user advisory lock — the same one place_bet takes (016b) —
  -- is taken FIRST, so this bet can never interleave with another bet
  -- placement for the same player. The active seed rows are then locked
  -- in a DETERMINISTIC order (order by id): since 016a a player can hold
  -- up to 11 active rows, and locking them in arbitrary order is what
  -- made a rare deadlock-abort possible when two round bets landed at
  -- the same moment. Double bets do NOT consume any nonce.
  perform pg_advisory_xact_lock(hashtextextended('wager-user:' || p_user::text, 0));
  perform 1 from public.user_seeds
    where user_id = p_user and active order by id for update;

  -- Idempotent replay: same key returns the original bet, never a 2nd debit.

  select * into v_existing from public.bets where idempotency_key = p_idem;
  if found then
    if v_existing.user_id <> p_user then raise exception 'wager_key_conflict'; end if;
    return jsonb_build_object('status', 'replayed', 'bet', to_jsonb(v_existing),
                              'round', v_existing.double_round_id);
  end if;

  if p_stake < (s->>'min_stake')::int or p_stake > (s->>'max_stake')::int then
    raise exception 'wager_stake_range';
  end if;

  -- Bettable round: the CURRENTLY OPEN round only — the earliest round

-- ===== CHUNK 3 — keep pasting, run once at the very end =====
  -- whose betting window is still open (DB clock). There is NO
  -- next-round queue in Double: a bet placed after started_at can
  -- never land on a later round from this call.
  -- M1 cutoff (migration-024): bets close 1 second BEFORE started_at
  -- on the DATABASE clock — combined with the app side revealing the
  -- result only at started_at + 2s (doubleRoundView), no clock skew
  -- between the app and database servers can open a bet-on-a-known-
  -- result window.
  select * into v_round from public.double_rounds
    where betting_opens_at <= now() and started_at > now() + interval '1 second'
    order by round_number asc limit 1;
  if not found then raise exception 'wager_no_round'; end if;

  -- One open bet per player per round (any colour).
  select * into v_existing from public.bets
    where user_id = p_user and double_round_id = v_round.round_number and state = 'placed' limit 1;
  if found then
    return jsonb_build_object('status', 'active_exists', 'bet', to_jsonb(v_existing),
                              'round', v_round.round_number);
  end if;

  -- Same maths as pointsSummary() in src/lib/accounts.ts.
  select greatest(0, coalesce(sum(case
      when status = 'consumed' and amount < 0 then amount
      when status = 'available' then amount
      when status = 'pending' and available_at is not null and available_at <= now() then amount
      else 0 end), 0))
    into v_avail from public.points_ledger where user_id = p_user;
  if p_stake > v_avail then raise exception 'wager_insufficient'; end if;

  insert into public.points_ledger (user_id, kind, amount, status, available_at, source_ref)

    values (p_user, 'wager_stake', -p_stake, 'consumed', now(), 'wager:' || v_id || ':stake');

  insert into public.bets (id, user_id, game, stake_points, state, idempotency_key,

-- ===== CHUNK 4 — keep pasting, run once at the very end =====
                           seed_id, client_seed, nonce, server_seed_hash, params, double_round_id)
    values (v_id, p_user, 'double', p_stake, 'placed', p_idem,
            null, null, null, v_round.server_seed_hash,
            coalesce(p_params, '{}'::jsonb), v_round.round_number)
    returning * into v_bet;

  return jsonb_build_object('status', 'created', 'bet', to_jsonb(v_bet),
                            'round', v_round.round_number);
end $$;

revoke all on function public.place_double_bet(uuid, integer, text, jsonb) from public, anon, authenticated;
grant execute on function public.place_double_bet(uuid, integer, text, jsonb) to service_role;
