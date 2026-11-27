-- Migration 007 — support messages (Blaze Part 1, Standards Pass Wave 1)
-- Run this in the Supabase SQL Editor of the CONNECTED project
-- (ivmwqwkatrkayhfdwjxa) — the /contact form posts to POST /api/support,
-- which inserts here with the service role. Until this runs, the route
-- answers a graceful 503 and the form shows a "try again soon" message.
--
-- RLS is enabled with NO public policies on purpose: the anon/authenticated
-- roles get no access at all; only the service role (server-side) can
-- insert, and only the dashboard/service role can read.

create table if not exists public.support_messages (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  email text not null,
  message text not null,
  created_at timestamptz not null default now()
);

alter table public.support_messages enable row level security;

-- No policies are created: with RLS on and no policies, public roles are
-- denied by default while the service role bypasses RLS as usual.
