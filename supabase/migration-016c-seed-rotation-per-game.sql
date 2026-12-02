-- migration-016c — per-game seed pairs: rotate_seed + set_client_seed.
-- Run AFTER 016a (016b may run before or after this one).
--
-- NEW 5-arg signatures take p_game and operate ONLY on that game's pair:
--   * the active-row lookup is (user_id + game + active);
--   * the new pair is inserted with game = p_game;
--   * the live-round refusal is scoped to THAT game (bets carry their own
--     game): an open bet in another game neither blocks nor is disturbed —
--     it keeps resolving through its own bets.seed_id. An open bet in the
--     SAME game still blocks rotation, so a pair is never revealed under a
--     live bet.
--
-- The OLD 4-arg signatures are kept as legacy shims with their ORIGINAL
-- semantics (any open bet blocks; operates on the retired 'legacy' pair),
-- so not-yet-updated callers keep working unchanged in any deploy order.
-- New callers always pass p_game. The shims can be dropped in a later
-- cleanup once every caller is per-game.

-- ---------- rotate_seed (per-game) ----------
create or replace function public.rotate_seed(
  p_user uuid, p_game text, p_new_seed text, p_new_hash text, p_client_seed text default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_old public.user_seeds;
  v_new public.user_seeds;
begin
  select * into v_old from public.user_seeds
    where user_id = p_user and active and game = p_game for update;
  if not found then raise exception 'wager_no_seed'; end if;
  -- Never reveal a seed while a live round IN THIS GAME depends on it.
  if exists (select 1 from public.bets
             where user_id = p_user and game = p_game and state = 'placed') then
    raise exception 'wager_round_active';
  end if;
  update public.user_seeds set active = false, revealed_server_seed = server_seed where id = v_old.id;
  insert into public.user_seeds (user_id, game, server_seed, server_seed_hash, client_seed)
    values (p_user, p_game, p_new_seed, p_new_hash, coalesce(p_client_seed, v_old.client_seed))
    returning * into v_new;
  return jsonb_build_object(
    'rotated', true,
    'revealed', jsonb_build_object(
      'server_seed', v_old.server_seed, 'server_seed_hash', v_old.server_seed_hash,
      'client_seed', v_old.client_seed, 'bets', v_old.next_nonce),
    'active', jsonb_build_object(
      'server_seed_hash', v_new.server_seed_hash, 'client_seed', v_new.client_seed,
      'next_nonce', v_new.next_nonce));
end $$;

-- ---------- set_client_seed (per-game) ----------
create or replace function public.set_client_seed(
  p_user uuid, p_game text, p_client_seed text, p_new_seed text, p_new_hash text
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_old public.user_seeds;
begin
  select * into v_old from public.user_seeds
    where user_id = p_user and active and game = p_game for update;
  if not found then raise exception 'wager_no_seed'; end if;
  if v_old.next_nonce = 0 then
    update public.user_seeds set client_seed = p_client_seed where id = v_old.id;
    return jsonb_build_object('rotated', false, 'active', jsonb_build_object(
      'server_seed_hash', v_old.server_seed_hash, 'client_seed', p_client_seed, 'next_nonce', 0));
  end if;
  return public.rotate_seed(p_user, p_game, p_new_seed, p_new_hash, p_client_seed);
end $$;

-- ---------- legacy shims (original 4-arg behaviour, 'legacy' pair) ----------
create or replace function public.rotate_seed(
  p_user uuid, p_new_seed text, p_new_hash text, p_client_seed text default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_old public.user_seeds;
  v_new public.user_seeds;
begin
  select * into v_old from public.user_seeds
    where user_id = p_user and active and game = 'legacy' for update;
  if not found then raise exception 'wager_no_seed'; end if;
  -- Original semantics: ANY live round blocks (the shared pair fed them all).
  if exists (select 1 from public.bets where user_id = p_user and state = 'placed') then
    raise exception 'wager_round_active';
  end if;
  update public.user_seeds set active = false, revealed_server_seed = server_seed where id = v_old.id;
  insert into public.user_seeds (user_id, game, server_seed, server_seed_hash, client_seed)
    values (p_user, 'legacy', p_new_seed, p_new_hash, coalesce(p_client_seed, v_old.client_seed))
    returning * into v_new;
  return jsonb_build_object(
    'rotated', true,
    'revealed', jsonb_build_object(
      'server_seed', v_old.server_seed, 'server_seed_hash', v_old.server_seed_hash,
      'client_seed', v_old.client_seed, 'bets', v_old.next_nonce),
    'active', jsonb_build_object(
      'server_seed_hash', v_new.server_seed_hash, 'client_seed', v_new.client_seed,
      'next_nonce', v_new.next_nonce));
end $$;

create or replace function public.set_client_seed(
  p_user uuid, p_client_seed text, p_new_seed text, p_new_hash text
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_old public.user_seeds;
begin
  select * into v_old from public.user_seeds
    where user_id = p_user and active and game = 'legacy' for update;
  if not found then raise exception 'wager_no_seed'; end if;
  if v_old.next_nonce = 0 then
    update public.user_seeds set client_seed = p_client_seed where id = v_old.id;
    return jsonb_build_object('rotated', false, 'active', jsonb_build_object(
      'server_seed_hash', v_old.server_seed_hash, 'client_seed', p_client_seed, 'next_nonce', 0));
  end if;
  return public.rotate_seed(p_user, p_new_seed, p_new_hash, p_client_seed);
end $$;

-- ---------- Lock the functions down: service role only ----------
revoke all on function public.rotate_seed(uuid, text, text, text, text) from public, anon, authenticated;
revoke all on function public.set_client_seed(uuid, text, text, text, text) from public, anon, authenticated;
revoke all on function public.rotate_seed(uuid, text, text, text) from public, anon, authenticated;
revoke all on function public.set_client_seed(uuid, text, text, text) from public, anon, authenticated;

grant execute on function public.rotate_seed(uuid, text, text, text, text) to service_role;
grant execute on function public.set_client_seed(uuid, text, text, text, text) to service_role;
grant execute on function public.rotate_seed(uuid, text, text, text) to service_role;
grant execute on function public.set_client_seed(uuid, text, text, text) to service_role;
