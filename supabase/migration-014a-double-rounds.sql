-- Migration 014 — Double shared global rounds (BC.Game model, Crash template).
-- RUN IN THE SUPABASE SQL EDITOR *BEFORE* the Double code deploys/merges.
-- Safe to run more than once. Rounds are created by the app server
-- (seed generation stays in TypeScript); this migration adds the table,
-- the bets link, the indexes and the atomic bet functions.
--
-- SPLIT FOR PASTING (30 Nov 2026): the single-file paste was mangled by
-- the SQL editor (unterminated dollar-quoted string; nothing executed).
-- Run migration-014a FIRST, then migration-014b. Together they are
-- exactly the original migration-014 plus the place_bet allowlist fix
-- described in 014b.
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
