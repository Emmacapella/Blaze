-- Part 21 — Web Push subscriptions (migration-009).
-- One row per browser push subscription; endpoint is unique so a
-- browser re-subscribing upserts instead of duplicating. All access is
-- through server API routes using the service role (which bypasses
-- RLS); identity is always the verified Bearer token's user.
create table if not exists public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  endpoint text unique not null,
  p256dh text not null,
  auth text not null,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now()
);

create index if not exists push_subscriptions_user_id_idx
  on public.push_subscriptions (user_id);

alter table public.push_subscriptions enable row level security;
