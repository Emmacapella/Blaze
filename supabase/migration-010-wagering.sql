-- Migration 010 — Wagering core (provably fair seeds, bets, atomic RPCs).
-- Delivered with the Crash change-set (29 Nov 2026). RUN THIS IN THE SUPABASE
-- SQL EDITOR *BEFORE* the wagering code is deployed — the API routes call the
-- functions below. Safe to run more than once.
--
-- If the editor complains about the two ALTER TYPE lines, run them alone
-- first, then run the rest.
--
-- Design:
--  * No balance column. Stakes are negative 'consumed' rows in points_ledger,
--    wins are positive 'available' rows (same contract as payouts).
--  * Every function is SECURITY DEFINER and executable by service_role ONLY,
--    because they take a user id as an argument (identity is resolved from
--    the Bearer token by the API route, never by the client).
--  * user_seeds / bets have RLS enabled with NO policies: the active server
--    seed and a live round's outcome can never be read with the anon key.

alter type public.ledger_kind add value if not exists 'wager_stake';
alter type public.ledger_kind add value if not exists 'wager_win';

-- ---------- Seeds ----------
create table if not exists public.user_seeds (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  server_seed text not null,                -- SECRET while active
  server_seed_hash text not null,           -- sha256(server_seed), shown up front
  client_seed text not null,
  next_nonce integer not null default 0 check (next_nonce >= 0),
  revealed_server_seed text,                -- filled on rotation
  active boolean not null default true,
  created_at timestamptz not null default now()
);
create unique index if not exists user_seeds_one_active
  on public.user_seeds (user_id) where active;
create index if not exists user_seeds_user_idx
  on public.user_seeds (user_id, created_at desc);
alter table public.user_seeds enable row level security;

-- ---------- Bets ----------
create table if not exists public.bets (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  game text not null check (game in ('crash','dice','limbo','plinko','wheel','coin_flip','hi_lo')),
  stake_points integer not null check (stake_points > 0),
  payout_points integer not null default 0 check (payout_points >= 0),
  state text not null default 'placed' check (state in ('placed','settled','cashed_out','busted')),
  idempotency_key text not null unique,
  seed_id uuid not null references public.user_seeds (id),
  client_seed text not null,
  nonce integer not null,
  server_seed_hash text not null,           -- hash as it was at bet time
  params jsonb not null default '{}'::jsonb,
  result jsonb,
  created_at timestamptz not null default now(),
  settled_at timestamptz
);
-- One active round per player per game.
create unique index if not exists bets_one_active_per_game
  on public.bets (user_id, game) where state = 'placed';
create index if not exists bets_user_created_idx
  on public.bets (user_id, created_at desc);
alter table public.bets enable row level security;

-- A bet that has left 'placed' can never change again.
create or replace function public.bets_final_guard() returns trigger
language plpgsql as $$
begin
  if old.state <> 'placed' then
    raise exception 'wager_bet_final';
  end if;
  return new;
end $$;
drop trigger if exists bets_final_guard on public.bets;
create trigger bets_final_guard before update on public.bets
  for each row execute function public.bets_final_guard();

-- ---------- Settings (same defaults as the code fallbacks) ----------
insert into public.admin_settings (key, value) values
  ('wager', '{"enabled": true, "min_stake": 10, "max_stake": 1000, "max_payout_points": 10000}'::jsonb)
on conflict (key) do nothing;

create or replace function public.wager_settings() returns jsonb
language sql stable set search_path = public as $$
  select jsonb_build_object(
    'enabled', coalesce((select (value->>'enabled')::boolean from public.admin_settings where key = 'wager'), true),
    'min_stake', coalesce((select (value->>'min_stake')::int from public.admin_settings where key = 'wager'), 10),
    'max_stake', coalesce((select (value->>'max_stake')::int from public.admin_settings where key = 'wager'), 1000),
    'max_payout_points', coalesce((select (value->>'max_payout_points')::int from public.admin_settings where key = 'wager'), 10000)
  );
$$;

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
  if p_game not in ('crash','dice','limbo','plinko','wheel','coin_flip','hi_lo') then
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

-- ---------- settle_bet: final state + payout credit, one transaction ----------
create or replace function public.settle_bet(
  p_bet uuid, p_state text, p_payout integer, p_result jsonb
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  s jsonb := public.wager_settings();
  v_bet public.bets;
begin
  if p_state not in ('settled','cashed_out','busted') then raise exception 'wager_bad_state'; end if;
  if p_payout < 0 or p_payout > (s->>'max_payout_points')::int then raise exception 'wager_bad_payout'; end if;
  if p_state = 'busted' and p_payout <> 0 then raise exception 'wager_bad_payout'; end if;

  select * into v_bet from public.bets where id = p_bet for update;
  if not found then raise exception 'wager_no_bet'; end if;
  if v_bet.state <> 'placed' then
    return jsonb_build_object('status', 'already', 'bet', to_jsonb(v_bet));
  end if;

  if p_payout > 0 then
    insert into public.points_ledger (user_id, kind, amount, status, available_at, source_ref)
      values (v_bet.user_id, 'wager_win', p_payout, 'available', now(), 'wager:' || p_bet || ':payout');
  end if;

  update public.bets
     set state = p_state, payout_points = p_payout, result = p_result, settled_at = now()
   where id = p_bet returning * into v_bet;

  return jsonb_build_object('status', 'settled', 'bet', to_jsonb(v_bet));
end $$;

-- ---------- rotate_seed: reveal old, activate fresh ----------
create or replace function public.rotate_seed(
  p_user uuid, p_new_seed text, p_new_hash text, p_client_seed text default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_old public.user_seeds;
  v_new public.user_seeds;
begin
  select * into v_old from public.user_seeds where user_id = p_user and active for update;
  if not found then raise exception 'wager_no_seed'; end if;
  -- Never reveal a seed while a live round still depends on it.
  if exists (select 1 from public.bets where user_id = p_user and state = 'placed') then
    raise exception 'wager_round_active';
  end if;
  update public.user_seeds set active = false, revealed_server_seed = server_seed where id = v_old.id;
  insert into public.user_seeds (user_id, server_seed, server_seed_hash, client_seed)
    values (p_user, p_new_seed, p_new_hash, coalesce(p_client_seed, v_old.client_seed))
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

-- ---------- set_client_seed: plain update if unused, else rotate ----------
create or replace function public.set_client_seed(
  p_user uuid, p_client_seed text, p_new_seed text, p_new_hash text
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_old public.user_seeds;
begin
  select * into v_old from public.user_seeds where user_id = p_user and active for update;
  if not found then raise exception 'wager_no_seed'; end if;
  if v_old.next_nonce = 0 then
    update public.user_seeds set client_seed = p_client_seed where id = v_old.id;
    return jsonb_build_object('rotated', false, 'active', jsonb_build_object(
      'server_seed_hash', v_old.server_seed_hash, 'client_seed', p_client_seed, 'next_nonce', 0));
  end if;
  return public.rotate_seed(p_user, p_new_seed, p_new_hash, p_client_seed);
end $$;

-- ---------- Lock the functions down: service role only ----------
revoke all on function public.place_bet(uuid, text, integer, text, jsonb) from public, anon, authenticated;
revoke all on function public.settle_bet(uuid, text, integer, jsonb) from public, anon, authenticated;
revoke all on function public.rotate_seed(uuid, text, text, text) from public, anon, authenticated;
revoke all on function public.set_client_seed(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.place_bet(uuid, text, integer, text, jsonb) to service_role;
grant execute on function public.settle_bet(uuid, text, integer, jsonb) to service_role;
grant execute on function public.rotate_seed(uuid, text, text, text) to service_role;
grant execute on function public.set_client_seed(uuid, text, text, text) to service_role;
