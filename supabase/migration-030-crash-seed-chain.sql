-- Migration 030 — Crash seed hash chain (Emmanuel's ruling, 10 Dec 2026).
-- RUN in the Supabase SQL Editor. Safe to run more than once.
--
-- WHY: per-round seeds are generated and committed in the same instant,
-- so the operator is only ever committed one round at a time. A seed
-- hash chain commits ~10,000 rounds before the first bet: the series
-- terminus hash and checkpoint hashes are published (GET
-- /api/wager/crash-series) before the series' first round exists, and
-- every revealed seed can be checked against them (each reveal also
-- hash-links to the previous round's seed: sha256(seed_{p+1}) = seed_p).
-- Crash-point derivation is UNCHANGED (HMAC-SHA256(seed, "crash:" + n),
-- integer cents) — only the seeds' origin changes.
--
-- ORDER OF OPERATIONS: the code deploys BEFORE this migration and is
-- safe without it (flag off by default; missing tables degrade to
-- today's per-round behaviour with no errors). Activation is a separate
-- deliberate step AFTER this runs: set admin_settings key
-- 'crash_seed_chain' to {"enabled": true}. Series 1 is then generated
-- automatically, starting a few rounds ahead of the live round, so
-- in-flight rounds are untouched. Historical rounds keep
-- seed_series_id NULL and verify exactly as today.
--
-- WHAT THIS ADDS:
--   1) crash_seed_series — one row per series: the published commitments
--      (terminus + checkpoint hashes) and the round range it covers.
--   2) crash_seed_chain — the not-yet-consumed seeds, one row per round
--      number. SECRET until each round crashes (service-role only).
--   3) crash_rounds.seed_series_id / chain_position — which series and
--      position a chained round consumed (NULL = legacy round).
--   4) create_crash_series() — atomic series creation under an advisory
--      lock, so racing generators can never interleave two chains: one
--      lands, the other is told it already exists and adopts the
--      winner's chain whole.

-- ---------- 1) Series commitments ----------
create table if not exists public.crash_seed_series (
  id uuid primary key default gen_random_uuid(),
  game text not null,                       -- 'crash' now, 'double' later
  series_index integer not null,            -- 1, 2, 3, ... per game
  start_round bigint not null,              -- first round_number consuming this series
  length integer not null check (length > 0),
  terminus_hash text not null,              -- sha256(first seed), public before the series starts
  checkpoints jsonb not null,               -- domain-separated checkpoint hashes, every 100 rounds
  status text not null default 'published',
  created_at timestamptz not null default now(),
  published_at timestamptz not null default now(),
  unique (game, series_index),
  unique (game, start_round)
);
alter table public.crash_seed_series enable row level security;
-- No policies: service-role only. Commitments reach the public through
-- GET /api/wager/crash-series, never by direct table read.

-- ---------- 2) The seeds themselves ----------
create table if not exists public.crash_seed_chain (
  game text not null,
  round_number bigint not null,
  series_id uuid not null references public.crash_seed_series (id),
  position integer not null,                -- 0-based within the series
  seed text not null,                       -- SECRET until its round crashes
  primary key (game, round_number),
  unique (series_id, position)
);
alter table public.crash_seed_chain enable row level security;
-- No policies: service-role only, same trust model as the seeds already
-- sitting in crash_rounds before their rounds crash.

-- ---------- 3) Link rounds to their series ----------
alter table public.crash_rounds
  add column if not exists seed_series_id uuid references public.crash_seed_series (id);
alter table public.crash_rounds
  add column if not exists chain_position integer;
-- NULL on both = legacy per-round commitment (all historical rounds,
-- and any round created while the chain flag is off).

-- ---------- 4) Atomic series creation ----------
create or replace function public.create_crash_series(
  p_game text,
  p_series_index integer,
  p_start_round bigint,
  p_length integer,
  p_terminus_hash text,
  p_checkpoints jsonb,
  p_seeds jsonb
)
returns boolean
language plpgsql security definer set search_path = public as $$
declare
  v_id uuid;
begin
  if jsonb_array_length(p_seeds) <> p_length then
    raise exception 'seed count % does not match series length %',
      jsonb_array_length(p_seeds), p_length;
  end if;

  -- Serialise generators per game: exactly one chain can land for a
  -- given series index / start round; the loser returns false and the
  -- app adopts the winner's series whole (no interleaved seeds).
  perform pg_advisory_xact_lock(hashtextextended('seed-chain:' || p_game, 0));

  if exists (
    select 1 from public.crash_seed_series
    where game = p_game
      and (series_index = p_series_index or start_round = p_start_round)
  ) then
    return false;
  end if;

  insert into public.crash_seed_series
    (game, series_index, start_round, length, terminus_hash, checkpoints, status, published_at)
  values
    (p_game, p_series_index, p_start_round, p_length, p_terminus_hash, p_checkpoints, 'published', now())
  returning id into v_id;

  insert into public.crash_seed_chain (game, round_number, series_id, position, seed)
  select p_game, p_start_round + (ord - 1), v_id, (ord - 1)::integer, val
  from jsonb_array_elements_text(p_seeds) with ordinality as t(val, ord);

  return true;
end;
$$;

revoke all on function public.create_crash_series(text, integer, bigint, integer, text, jsonb, jsonb)
  from public, anon, authenticated;
grant execute on function public.create_crash_series(text, integer, bigint, integer, text, jsonb, jsonb)
  to service_role;
