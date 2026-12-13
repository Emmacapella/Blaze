-- migration-032 — P0 security hotfix (13 Dec 2026 audit). Run in the
-- Supabase SQL editor BEFORE or WITH the matching code deploy. The code
-- deploy is safe before this migration (routes retry once on
-- wager_seed_rotation_conflict, which only this migration can raise);
-- this migration is safe before the code deploy (old routes surface a
-- generic error on a conflicting parallel rotation instead of revealing
-- the active seed — fail closed).
--
-- FIXES
-- 1. Parallel seed rotation could reveal the ACTIVE server seed.
--    Both rotate routes read the pre-committed next seed, then call
--    rotate_seed. Two parallel calls both read next seed S: the first
--    rotates old -> S, the second then reveals now-active S and
--    reinserts S as active, so the player knows the live seed.
--    Now: rotations serialise on a per-(user, game) advisory lock, the
--    RPC refuses a new seed whose hash equals the active row's hash or
--    any earlier row for that (user, game), and validates that the
--    supplied hash really is sha256(new seed). A unique index on
--    (user_id, game, server_seed_hash) is added as a backstop when no
--    duplicates already exist.
-- 2. draw_bootstrap_pool (migration-018/019) never revoked EXECUTE, so
--    it was callable by PUBLIC/anon/authenticated. Restrict it to
--    service_role like every other money RPC.
-- 3. Enable RLS on tournaments and (if present live) double_rounds.
--    All app access to both tables goes through the service role, so
--    RLS with no user policies is the intended posture.
--
-- BEFORE RUNNING, check whether the seed flaw was ever exploited —
-- an active hash that also exists on an inactive/revealed row for the
-- same (user, game) means that active seed was revealed:
--   select a.user_id, a.game, a.server_seed_hash
--   from public.user_seeds a
--   join public.user_seeds b
--     on b.user_id = a.user_id and b.game = a.game
--    and b.server_seed_hash = a.server_seed_hash and b.id <> a.id
--   where a.active;
-- Any rows returned: force-rotate those pairs immediately (after any
-- live round in that game settles) and audit that user's wins.
-- Also inspect bootstrap_pool_ledger for batch_ref values that do not
-- match the legitimate settle:<token-id> shape.

-- ---------- 1. Seed rotation guards ----------
create or replace function public.rotate_seed(
  p_user uuid, p_game text, p_new_seed text, p_new_hash text, p_client_seed text default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_old public.user_seeds;
  v_new public.user_seeds;
begin
  -- Serialise rotations for this (user, game): a parallel second call
  -- waits, then sees the NEW active row and is refused below if it
  -- tries to activate the seed that was just revealed to it.
  perform pg_advisory_xact_lock(hashtext('seed-rotate:' || p_user::text || ':' || p_game));
  if p_new_seed is null or length(p_new_seed) < 32
     or p_new_hash is null
     or p_new_hash <> encode(sha256(convert_to(p_new_seed, 'UTF8')), 'hex') then
    raise exception 'wager_seed_invalid';
  end if;
  select * into v_old from public.user_seeds
    where user_id = p_user and active and game = p_game for update;
  if not found then raise exception 'wager_no_seed'; end if;
  -- Never activate a seed that is already known: the active seed
  -- itself, or any seed this (user, game) has used/revealed before.
  if p_new_hash = v_old.server_seed_hash
     or exists (select 1 from public.user_seeds
                where user_id = p_user and game = p_game
                  and server_seed_hash = p_new_hash) then
    raise exception 'wager_seed_rotation_conflict';
  end if;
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

create or replace function public.set_client_seed(
  p_user uuid, p_game text, p_client_seed text, p_new_seed text, p_new_hash text
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_old public.user_seeds;
begin
  perform pg_advisory_xact_lock(hashtext('seed-rotate:' || p_user::text || ':' || p_game));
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

-- Legacy 4-arg shims get the same guards (game = 'legacy').
create or replace function public.rotate_seed(
  p_user uuid, p_new_seed text, p_new_hash text, p_client_seed text default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_old public.user_seeds;
  v_new public.user_seeds;
begin
  perform pg_advisory_xact_lock(hashtext('seed-rotate:' || p_user::text || ':legacy'));
  if p_new_seed is null or length(p_new_seed) < 32
     or p_new_hash is null
     or p_new_hash <> encode(sha256(convert_to(p_new_seed, 'UTF8')), 'hex') then
    raise exception 'wager_seed_invalid';
  end if;
  select * into v_old from public.user_seeds
    where user_id = p_user and active and game = 'legacy' for update;
  if not found then raise exception 'wager_no_seed'; end if;
  if p_new_hash = v_old.server_seed_hash
     or exists (select 1 from public.user_seeds
                where user_id = p_user and game = 'legacy'
                  and server_seed_hash = p_new_hash) then
    raise exception 'wager_seed_rotation_conflict';
  end if;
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
  perform pg_advisory_xact_lock(hashtext('seed-rotate:' || p_user::text || ':legacy'));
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

revoke all on function public.rotate_seed(uuid, text, text, text, text) from public, anon, authenticated;
revoke all on function public.set_client_seed(uuid, text, text, text, text) from public, anon, authenticated;
revoke all on function public.rotate_seed(uuid, text, text, text) from public, anon, authenticated;
revoke all on function public.set_client_seed(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.rotate_seed(uuid, text, text, text, text) to service_role;
grant execute on function public.set_client_seed(uuid, text, text, text, text) to service_role;
grant execute on function public.rotate_seed(uuid, text, text, text) to service_role;
grant execute on function public.set_client_seed(uuid, text, text, text) to service_role;

-- Unique-hash backstop. Skipped with a warning if duplicate hashes
-- already exist (possible evidence the flaw was exploited — see the
-- pre-check query in the header; clean those pairs up, then create
-- this index manually).
do $$
begin
  if exists (
    select 1 from public.user_seeds
    group by user_id, game, server_seed_hash having count(*) > 1
  ) then
    raise warning 'migration-032: duplicate user_seeds hashes exist; unique index NOT created. Investigate before creating user_seeds_unique_hash_per_game.';
  else
    create unique index if not exists user_seeds_unique_hash_per_game
      on public.user_seeds (user_id, game, server_seed_hash);
  end if;
end $$;

-- ---------- 2. Bootstrap pool: service role only ----------
revoke all on function public.draw_bootstrap_pool(uuid, numeric, text)
  from public, anon, authenticated;
grant execute on function public.draw_bootstrap_pool(uuid, numeric, text)
  to service_role;

-- ---------- 3. RLS on tournaments / double_rounds ----------
alter table public.tournaments enable row level security;
-- No user policies: service role only (all app access is server-side).

do $$
begin
  if to_regclass('public.double_rounds') is not null then
    execute 'alter table public.double_rounds enable row level security';
  else
    raise warning 'migration-032: public.double_rounds does not exist in this database; schema drift to reconcile.';
  end if;
end $$;
