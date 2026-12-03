-- migration-017 — seed-lock hardening for the two shared-round bet
-- functions (place_crash_bet + place_double_bet). Run in the Supabase
-- SQL editor. Safe to run more than once (create or replace).
--
-- THE PROBLEM: both functions serialise a player's wagering with
--   perform 1 from user_seeds where user_id = ... and active for update
-- Since migration-016a a player can hold up to 11 ACTIVE seed rows
-- (one per seed game + the legacy row), and that statement locks them
-- in ARBITRARY order. Two round bets landing at the same moment (a
-- Crash main+side pair, or Crash and Double together) can each grab
-- rows the other then waits for — a rare deadlock-abort that kills
-- one of the bets.
--
-- THE FIX (both functions, identically): take the per-user advisory
-- transaction lock FIRST — the exact lock place_bet has taken since
-- 016b — so all of a player's bet placements are fully serialised,
-- then lock the seed rows in a deterministic order (order by id) as
-- defence in depth. NOTHING else changes: the two bodies below are
-- the live migration-012 / migration-014b2 definitions with only the
-- serialisation block replaced. Limits, idempotency, slot/colour
-- validation, round resolution, balance maths, debits and grants are
-- byte-identical. No nonce is consumed, no money moves differently.
--
-- DELIVERY: paste the chunks in order into ONE editor buffer
-- (each chunk is under ~2 KB for clipboard limits), then Run once.

-- ---------- place_crash_bet: per-slot open-bet rule ----------
create or replace function public.place_crash_bet(
  p_user uuid, p_stake integer, p_idem text, p_params jsonb
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  s jsonb := public.wager_settings();
  v_flagged boolean;
  v_existing public.bets;
  v_bet public.bets;
  v_round public.crash_rounds;
  v_avail bigint;

-- ===== CHUNK 2 — keep pasting, run once at the very end =====
  v_id uuid := gen_random_uuid();
  v_slot text := coalesce(p_params ->> 'slot', 'main');
begin
  if not (s->>'enabled')::boolean then raise exception 'wager_disabled'; end if;

  if v_slot not in ('main', 'side') then raise exception 'wager_slot_invalid'; end if;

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
  -- the same moment. Crash bets do NOT consume any nonce.
  perform pg_advisory_xact_lock(hashtextextended('wager-user:' || p_user::text, 0));
  perform 1 from public.user_seeds
    where user_id = p_user and active order by id for update;

  -- Idempotent replay: same key returns the original bet, never a 2nd debit.
  select * into v_existing from public.bets where idempotency_key = p_idem;
  if found then
    if v_existing.user_id <> p_user then raise exception 'wager_key_conflict'; end if;
    return jsonb_build_object('status', 'replayed', 'bet', to_jsonb(v_existing),
                              'round', v_existing.round_id);
  end if;

  if p_stake < (s->>'min_stake')::int or p_stake > (s->>'max_stake')::int then
    raise exception 'wager_stake_range';
  end if;

  -- Bettable round: the earliest round that has not launched yet (DB clock).
  select * into v_round from public.crash_rounds

-- ===== CHUNK 3 — keep pasting, run once at the very end =====
    where started_at > now() order by round_number asc limit 1;
  if not found then raise exception 'wager_no_round'; end if;

  -- One bet per player per round PER SLOT.
  select * into v_existing from public.bets
    where user_id = p_user and round_id = v_round.round_number and state = 'placed'
      and coalesce(params ->> 'slot', 'main') = v_slot limit 1;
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
                           seed_id, client_seed, nonce, server_seed_hash, params, round_id)
    values (v_id, p_user, 'crash', p_stake, 'placed', p_idem,
            null, null, null, v_round.server_seed_hash,
            coalesce(p_params, '{}'::jsonb), v_round.round_number)
    returning * into v_bet;

  return jsonb_build_object('status', 'created', 'bet', to_jsonb(v_bet),
                            'round', v_round.round_number);
end $$;

revoke all on function public.place_crash_bet(uuid, integer, text, jsonb) from public, anon, authenticated;

-- ===== CHUNK 4 — keep pasting, run once at the very end =====
grant execute on function public.place_crash_bet(uuid, integer, text, jsonb) to service_role;

-- ---------- place_double_bet: round resolution + debit + bet, one transaction ----------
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

-- ===== CHUNK 5 — keep pasting, run once at the very end =====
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
  -- whose betting window is still open (DB clock). There is NO
  -- next-round queue in Double: a bet placed after started_at can
  -- never land on a later round from this call.
  select * into v_round from public.double_rounds
    where betting_opens_at <= now() and started_at > now()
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

-- ===== CHUNK 6 — keep pasting, run once at the very end =====
    values (p_user, 'wager_stake', -p_stake, 'consumed', now(), 'wager:' || v_id || ':stake');

  insert into public.bets (id, user_id, game, stake_points, state, idempotency_key,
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
