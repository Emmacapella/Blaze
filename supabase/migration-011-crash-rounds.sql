-- Migration 011 — Crash shared global rounds (BC.Game model).
-- RUN IN THE SUPABASE SQL EDITOR *BEFORE* the shared-rounds code deploys.
-- Safe to run more than once. Rounds are created by the app server
-- (seed generation stays in TypeScript); this file adds the table,
-- the bets link, the indexes and the atomic bet function.

-- ---------- Shared rounds ----------
create table if not exists public.crash_rounds (
  round_number bigint primary key,
  server_seed text not null,                -- SECRET until the round crashes
  server_seed_hash text not null,           -- sha256(server_seed), public from creation
  crash_cents integer not null check (crash_cents >= 100),
  betting_opens_at timestamptz not null,
  started_at timestamptz not null,
  crashed_at timestamptz not null,
  created_at timestamptz not null default now()
);
alter table public.crash_rounds enable row level security;
create index if not exists crash_rounds_started_idx
  on public.crash_rounds (started_at desc);

-- ---------- Bets link to rounds; per-player seed fields become optional ----------
alter table public.bets
  add column if not exists round_id bigint references public.crash_rounds (round_number);
alter table public.bets alter column seed_id drop not null;
alter table public.bets alter column client_seed drop not null;
alter table public.bets alter column nonce drop not null;

-- One active bet per player per game applies to SOLO (round-less) bets only;
-- crash players may hold the flying round's bet AND the next round's bet.
drop index if exists public.bets_one_active_per_game;
create unique index if not exists bets_one_active_solo
  on public.bets (user_id, game) where state = 'placed' and round_id is null;
create unique index if not exists bets_one_per_round
  on public.bets (user_id, round_id) where state = 'placed' and round_id is not null;
create index if not exists bets_round_idx
  on public.bets (round_id, created_at desc);

-- ---------- place_crash_bet: round resolution + debit + bet, one transaction ----------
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
  v_id uuid := gen_random_uuid();
begin
  if not (s->>'enabled')::boolean then raise exception 'wager_disabled'; end if;

  select flagged into v_flagged from public.profiles where id = p_user;
  if not found then raise exception 'wager_no_profile'; end if;
  if v_flagged then raise exception 'wager_flagged'; end if;

  -- Serialise this player's wagering on their active seed row (the API
  -- ensures it exists). Crash bets do NOT consume its nonce.
  perform 1 from public.user_seeds where user_id = p_user and active for update;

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
    where started_at > now() order by round_number asc limit 1;
  if not found then raise exception 'wager_no_round'; end if;

  -- One bet per player per round.
  select * into v_existing from public.bets
    where user_id = p_user and round_id = v_round.round_number and state = 'placed' limit 1;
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
grant execute on function public.place_crash_bet(uuid, integer, text, jsonb) to service_role;
