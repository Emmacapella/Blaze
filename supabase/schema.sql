-- Blaze — Supabase schema (v1, integration phase)
-- Run this in the Supabase SQL Editor when the Blaze project is created.
-- Design notes (locked decisions, 25 Nov 2026):
--  * Points are earned as PENDING and become AVAILABLE after a hold
--    (default 7 days, admin-adjustable). No weekly earning cap.
--  * Users convert only against SETTLED ad revenue (internal tracking).
--  * 1 account per phone number, 1 account per device fingerprint.
--  * Conversion anchor (admin-adjustable): 1,000 pts = 0.5 USDT = 3,072 MB.

create extension if not exists "pgcrypto";

-- ---------- Users ----------
create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  email text unique not null,
  country text,
  phone text unique, -- optional for now; SMS OTP may be added later
  display_name text,
  flagged boolean not null default false,
  flag_reason text,
  created_at timestamptz not null default now()
);

-- ---------- Devices (anti-farming) ----------
create table if not exists public.devices (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  fingerprint_hash text not null unique, -- one account per device
  user_agent text,
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now()
);

-- ---------- Points ledger (the wallet's source of truth) ----------
create type public.ledger_kind as enum (
  'earn_game', 'earn_ad', 'convert_usdt', 'convert_data',
  'payout_naira', 'tournament_prize', 'adjustment'
);
create type public.ledger_status as enum ('pending', 'available', 'consumed', 'held');

create table if not exists public.points_ledger (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  kind public.ledger_kind not null,
  amount integer not null, -- points; negative for conversions/payouts
  status public.ledger_status not null default 'pending',
  available_at timestamptz, -- when a pending earn becomes available
  source_ref text, -- game session id, ad SSV id, payout id, etc.
  created_at timestamptz not null default now()
);
create index if not exists points_ledger_user_idx
  on public.points_ledger (user_id, status, created_at);

-- ---------- Tokens (raw earnings; convert to points on approval) ----------
-- Games and rewarded ads credit TOKENS. Tokens convert to points (1:1) only
-- when APPROVED by the user's settled ad revenue: total convertible tokens
-- = floor(settled revenue x 0.45 / USDT-per-point), so points credited always
-- equal 45% of the revenue the user generated (Emmanuel's model). Token rows
-- keep gross amounts for tracking (earned -> approved -> points credited).
create type public.token_status as enum ('pending', 'converted', 'rejected');
create table if not exists public.tokens_ledger (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  kind public.ledger_kind not null,
  amount integer not null,
  status public.token_status not null default 'pending',
  available_at timestamptz, -- when a pending token becomes convertible
  source_ref text,
  created_at timestamptz not null default now()
);
create index if not exists tokens_ledger_user_idx
  on public.tokens_ledger (user_id, status, created_at);
create unique index if not exists points_ledger_source_ref_key
  on public.points_ledger (source_ref);

-- ---------- Game scores ----------
create table if not exists public.game_scores (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  game text not null check (game in ('stroop_rush', 'pattern_recall', 'perfect_timing', 'bubble_shooter', 'minesweeper', 'fruit_slash', 'maze_chase', 'math_sprint', 'odd_one_out', 'snake', 'trivia_quiz', 'bubble_blast')),
  score integer not null,
  points_awarded integer not null default 0,
  validated boolean not null default false, -- server-side anti-cheat check
  created_at timestamptz not null default now()
);
create index if not exists game_scores_week_idx
  on public.game_scores (game, created_at);

-- ---------- Tournaments (weekly, top 20 paid in USDT) ----------
create table if not exists public.tournaments (
  id uuid primary key default gen_random_uuid(),
  week_start date not null unique,
  week_end date not null,
  prize_pool_usdt numeric(12, 2) not null default 0,
  status text not null default 'open' check (status in ('open', 'settled', 'paid')),
  created_at timestamptz not null default now()
);

create table if not exists public.tournament_results (
  tournament_id uuid not null references public.tournaments (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  rank integer not null check (rank between 1 and 20),
  total_score integer not null,
  prize_usdt numeric(12, 2) not null default 0,
  primary key (tournament_id, rank),
  unique (tournament_id, user_id)
);

-- ---------- Payout requests ----------
create table if not exists public.payout_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  method text not null check (method in ('usdt', 'naira', 'data')),
  amount_points integer not null,
  amount_value numeric(14, 4) not null, -- USDT, naira, or MB depending on method
  destination jsonb not null, -- wallet address / bank account / phone+network
  status text not null default 'pending'
    check (status in ('pending', 'processing', 'completed', 'rejected')),
  reference text,
  created_at timestamptz not null default now(),
  processed_at timestamptz
);

-- ---------- Ad revenue (INTERNAL ONLY — never shown to users) ----------
create table if not exists public.revenue_records (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references public.profiles (id) on delete set null,
  network text not null,
  estimated_usd numeric(12, 4) not null default 0,
  settled_usd numeric(12, 4) not null default 0,
  record_date date not null default current_date,
  source_ref text,
  created_at timestamptz not null default now()
);

-- ---------- Admin settings (key/value; edited in Part 10 admin panel) ----------
create table if not exists public.admin_settings (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);

insert into public.admin_settings (key, value) values
  ('conversion', '{"points": 1000, "usdt": 0.5, "mb": 3072}'::jsonb),
  ('points_hold_days', '7'::jsonb),
  ('revenue_share_percent', '45'::jsonb), -- internal only
  ('min_convert_points', '500'::jsonb),
  ('min_payout_usdt_points', '1000'::jsonb),
  ('min_payout_naira_points', '2000'::jsonb),
  ('min_payout_data_points', '500'::jsonb),
  ('circuit_breaker_level', '"high"'::jsonb),
  -- TEMPORARY (Emmanuel, 25 Nov 2026): timed_auto settles tokens 3h after
  -- earning at 45% credit until real ad revenue lands; then {"mode":"revenue"}.
  ('token_settlement', '{"mode": "timed_auto", "auto_after_hours": 3, "credit_percent": 45}'::jsonb)
on conflict (key) do nothing;

-- ---------- Row Level Security ----------
-- Users can read their own rows; all writes that move points go through
-- server code using the service role key (never exposed to the browser).
alter table public.profiles enable row level security;
alter table public.devices enable row level security;
alter table public.points_ledger enable row level security;
alter table public.tokens_ledger enable row level security;
alter table public.game_scores enable row level security;
alter table public.tournament_results enable row level security;
alter table public.payout_requests enable row level security;
alter table public.revenue_records enable row level security;
alter table public.admin_settings enable row level security;

create policy "own profile" on public.profiles
  for select using (auth.uid() = id);
create policy "own devices" on public.devices
  for select using (auth.uid() = user_id);
create policy "own ledger" on public.points_ledger
  for select using (auth.uid() = user_id);
create policy "own scores" on public.game_scores
  for select using (auth.uid() = user_id);
create policy "own payouts" on public.payout_requests
  for select using (auth.uid() = user_id);
create policy "results are public" on public.tournament_results
  for select using (true);
-- revenue_records and admin_settings: no user policies = service role only.
