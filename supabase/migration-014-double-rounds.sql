-- Migration 014 — Double shared global rounds (BC.Game model, Crash template).
-- RUN IN THE SUPABASE SQL EDITOR *BEFORE* the Double code deploys/merges.
-- Safe to run more than once. Rounds are created by the app server
-- (seed generation stays in TypeScript); this migration adds the table,
-- the bets link, the indexes and the atomic bet functions.
--
-- SPLIT FOR PASTING (30 Nov 2026): the single-file paste was mangled by
-- the SQL editor (unterminated dollar-quoted string; nothing executed).
-- This is the complete single-file version. For pasting into the
-- SQL editor use the split files instead: migration-014a first,
-- then migration-014b. Content is identical, including the
-- place_bet allowlist fix in 014b.
--
-- DESIGN NOTES
--  * bets.round_id is FK'd to crash_rounds (migration-011), so Double
--    bets CANNOT reuse it — round numbers overlap. Double bets carry
--    their round in the new bets.double_round_id column instead.
--  * One open bet per (user, round) for Double: a second bet in the
--    same round is rejected outright, whatever colour it is on
--    (Supervisor brief, Part 33 — simplest faithful rule).
--  * Payouts: red x2, black x2, diamond x14 (EV 93.33%, house edge
--    ~6.67% — above Emmanuel's 3% floor, kept exactly as BC.Game's).

-- ============================================================
-- migration-014a: game check + double_rounds table + bets link
-- ============================================================

-- ---------- Game list: allow 'double' bets ----------
alter table public.bets drop constraint if exists bets_game_check;
alter table public.bets add constraint bets_game_check
  check (game in ('crash','dice','limbo','plinko','wheel','coin_flip','hi_lo','mines','keno','tower_legend','hash_dice','double'));

-- ---------- Shared rounds ----------
create table if not exists public.double_rounds (
  round_number bigint primary key,
  server_seed text not null,                -- SECRET until the round has rolled
  server_seed_hash text not null,           -- sha256(server_seed), public from creation
  result_index integer not null check (result_index between 0 and 14),
  result_value integer not null check (result_value between 0 and 14),
  status text not null default 'betting' check (status in ('betting','spinning','rolled')),
  betting_opens_at timestamptz not null,
  started_at timestamptz not null,          -- spin begins; betting closed
  rolled_at timestamptz not null,           -- spin lands; result final
  created_at timestamptz not null default now()
);
alter table public.double_rounds enable row level security;
create index if not exists double_rounds_started_idx
  on public.double_rounds (started_at desc);

-- ---------- Bets link to Double rounds ----------
alter table public.bets
  add column if not exists double_round_id bigint references public.double_rounds (round_number);
create unique index if not exists bets_one_per_double_round
  on public.bets (user_id, double_round_id) where state = 'placed' and double_round_id is not null;
create index if not exists bets_double_round_idx
  on public.bets (double_round_id, created_at desc);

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
