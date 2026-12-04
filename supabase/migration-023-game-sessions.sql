-- migration-023 — earn-game sessions + Postgres rate limits
-- (Security & Correctness Review, 3 Dec 2026: C4 Critical + M3).
-- Run in the Supabase SQL editor AFTER migration-022. Safe to re-run.
--
-- C4: earn-game scores were client-reported with a check-then-insert
-- rate limit — a script could farm max-score submits in parallel.
-- Now every play runs inside a server-issued session row: starting a
-- game creates it, submitting consumes it with ONE atomic UPDATE
-- (used_at set only where still null), so a session can be spent
-- exactly once and the duration/plausibility checks read a
-- server-side started_at the client cannot forge.
-- M3: rate_limit_counters + rate_limit_hit back src/lib/rateLimit.ts
-- with Postgres, so limits hold across serverless instances (no new
-- vendor). Windows are aligned buckets; expired rows for a key are
-- deleted opportunistically on each hit for that key.
--
-- DELIVERY: paste the chunks in order into ONE editor buffer
-- (each chunk is under ~2 KB for clipboard limits), then Run once.

-- ===== CHUNK 1 — game_sessions =====
create table if not exists public.game_sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  game text not null,
  started_at timestamptz not null default now(),
  used_at timestamptz,
  ip_hash text,
  device_hash text
);
create index if not exists game_sessions_user_game_idx
  on public.game_sessions (user_id, game, used_at);
create index if not exists game_sessions_started_idx
  on public.game_sessions (started_at);
alter table public.game_sessions enable row level security;
-- No user policies: service role only, like the other internal tables.

-- ===== CHUNK 2 — rate_limit_counters =====
create table if not exists public.rate_limit_counters (
  key text not null,
  window_start timestamptz not null,
  count integer not null default 0,
  primary key (key, window_start)
);
alter table public.rate_limit_counters enable row level security;
-- No user policies: service role only (via the function below).

-- ===== CHUNK 3 — rate_limit_hit: one atomic increment-and-check =====
create or replace function public.rate_limit_hit(
  p_key text, p_limit integer, p_window_seconds integer
) returns table(allowed boolean, retry_after_seconds integer)
language plpgsql security definer set search_path = public as $$
declare
  v_ws timestamptz;
  v_count integer;
begin
  if p_window_seconds is null or p_window_seconds <= 0 then
    return query select true, 0;
    return;
  end if;
  v_ws := to_timestamp(floor(extract(epoch from now()) / p_window_seconds) * p_window_seconds);
  insert into public.rate_limit_counters (key, window_start, count)
  values (p_key, v_ws, 1)
  on conflict (key, window_start)
  do update set count = public.rate_limit_counters.count + 1
  returning count into v_count;
  delete from public.rate_limit_counters
  where key = p_key and window_start < v_ws;
  allowed := v_count <= p_limit;
  retry_after_seconds := case when allowed then 0 else greatest(1,
    ceil(extract(epoch from (v_ws + make_interval(secs => p_window_seconds) - now())))::integer) end;
  return next;
end;
$$;
-- Safety-pack rule 11: a SECURITY DEFINER function is EXECUTE-able by
-- PUBLIC by default, so without this anyone (anon / authenticated)
-- could call rate_limit_hit through PostgREST RPC and inflate
-- arbitrary rate-limit keys (lock a user out of wager routes, burn
-- resend/support quotas). Only the service role — the app's server
-- code — may call it. (Self-audit fix, 4 Dec 2026; fold into 023
-- before it is run, so no second migration is needed.)
revoke execute on function public.rate_limit_hit(text, integer, integer)
  from public, anon, authenticated;
grant execute on function public.rate_limit_hit(text, integer, integer)
  to service_role;

-- ===== CHUNK 4 — earn_caps defaults (admin-tunable, read live) =====
insert into public.admin_settings (key, value) values
  ('earn_caps', '{"daily_tokens_per_user": 6000, "sessions_per_user_per_hour": 120, "sessions_per_ip_per_hour": 120, "sessions_per_device_per_hour": 120}'::jsonb)
on conflict (key) do nothing;
