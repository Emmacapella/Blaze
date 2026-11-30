-- Migration 014b — run AFTER migration-014a.
-- place_bet allowlist fix + place_double_bet.
--
-- THE FIX: migration-010's place_bet hard-rejects any game outside
-- ('crash','dice','limbo','plinko','wheel','coin_flip','hi_lo') with
-- 'wager_bad_game', so Mines, Keno, Tower Legend and Hash Dice — which
-- all place bets through place_bet — would have their first live bets
-- rejected by the database. The function below reproduces
-- migration-010's place_bet EXACTLY, with ONLY the allowlist line
-- widened to all 12 wager games (the same list 014a puts in the
-- bets table CHECK). Nothing else in the function changes.

-- ---------- place_bet: debit + bet row + nonce, one transaction ----------
create or replace function public.place_bet(
  p_user uuid, p_game text, p_stake integer, p_idem text, p_params jsonb
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  s jsonb := public.wager_settings();
  v_flagged boolean;
  v_seed public.user_seeds;
  v_existing public.bets;
  v_bet public.bets;
  v_avail bigint;
  v_id uuid := gen_random_uuid();
begin
  if p_game not in ('crash','dice','limbo','plinko','wheel','coin_flip','hi_lo','mines','keno','tower_legend','hash_dice','double') then
    raise exception 'wager_bad_game';
  end if;
  if not (s->>'enabled')::boolean then raise exception 'wager_disabled'; end if;

  select flagged into v_flagged from public.profiles where id = p_user;
  if not found then raise exception 'wager_no_profile'; end if;
  if v_flagged then raise exception 'wager_flagged'; end if;

  -- Serialises ALL of this player's wagering (bets, rotation, balance check).
  select * into v_seed from public.user_seeds where user_id = p_user and active for update;
  if not found then raise exception 'wager_no_seed'; end if;

  -- Idempotent replay: same key returns the original bet, never a 2nd debit.
  select * into v_existing from public.bets where idempotency_key = p_idem;
  if found then
    if v_existing.user_id <> p_user then raise exception 'wager_key_conflict'; end if;
    return jsonb_build_object('status', 'replayed', 'bet', to_jsonb(v_existing));
  end if;

  -- One active bet per player per game.
  select * into v_existing from public.bets
    where user_id = p_user and game = p_game and state = 'placed' limit 1;
  if found then
    return jsonb_build_object('status', 'active_exists', 'bet', to_jsonb(v_existing));
  end if;

  if p_stake < (s->>'min_stake')::int or p_stake > (s->>'max_stake')::int then
    raise exception 'wager_stake_range';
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
                           seed_id, client_seed, nonce, server_seed_hash, params)
    values (v_id, p_user, p_game, p_stake, 'placed', p_idem,
            v_seed.id, v_seed.client_seed, v_seed.next_nonce, v_seed.server_seed_hash,
            coalesce(p_params, '{}'::jsonb))
    returning * into v_bet;

  update public.user_seeds set next_nonce = next_nonce + 1 where id = v_seed.id;

  return jsonb_build_object('status', 'created', 'bet', to_jsonb(v_bet));
end $$;

revoke all on function public.place_bet(uuid, text, integer, text, jsonb) from public, anon, authenticated;
grant execute on function public.place_bet(uuid, text, integer, text, jsonb) to service_role;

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

  -- Serialise this player's wagering on their active seed row (the API
  -- ensures it exists). Double bets do NOT consume its nonce.
  perform 1 from public.user_seeds where user_id = p_user and active for update;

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
