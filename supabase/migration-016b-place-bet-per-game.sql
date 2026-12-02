-- migration-016b — per-game seed pairs: place_bet. Run AFTER 016a.
--
-- Reproduces the live place_bet (migration-010 as widened by 014b) EXACTLY,
-- with only the seed handling changed:
--   1. The bet draws on the active pair FOR THE BET'S GAME
--      (user_id + game + active), never another game's pair.
--   2. Serialisation: the old code locked the single shared seed row, which
--      serialised ALL of a player's wagering. Per-game rows no longer do
--      that, so an advisory transaction lock per user takes over the job
--      (balance check + debit stay atomic across games).
--   3. Transitional fallback: if no per-game pair exists yet, fall back to
--      the retired 'legacy' pair — that is exactly today's behaviour, and
--      it is what not-yet-updated callers (which ensure only the legacy
--      pair) rely on. Updated callers ensure the per-game pair BEFORE
--      calling place_bet, so the fallback is never reached for them; it
--      can be dropped in a later cleanup once every caller is per-game.
-- Same signature as before: existing callers keep working in any order.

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

  -- Serialises ALL of this player's wagering across games (bets in two
  -- different games must not both pass the balance check against the same
  -- points). Replaces the old single-shared-row lock.
  perform pg_advisory_xact_lock(hashtextextended('wager-user:' || p_user::text, 0));

  -- The pair for THIS game only.
  select * into v_seed from public.user_seeds
    where user_id = p_user and active and game = p_game for update;
  if not found then
    select * into v_seed from public.user_seeds
      where user_id = p_user and active and game = 'legacy' for update;
  end if;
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
