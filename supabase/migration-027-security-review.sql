-- Migration 027 — Security & Correctness Review (3 Dec 2026)
-- Part 2 security package (H1): non-suspending review flags for
-- device signals, and the server-issued device cookie binding.
--
-- review_flag is deliberately separate from profiles.flagged:
-- flagged = suspended (blocks sign-in and play); review_flag =
-- a human should look, the player keeps playing.
alter table public.profiles add column if not exists review_flag boolean not null default false;
alter table public.profiles add column if not exists review_reason text;

-- Only the SHA-256 hash of the device cookie is stored.
alter table public.devices add column if not exists cookie_hash text;
create index if not exists devices_cookie_hash_idx on public.devices (cookie_hash) where cookie_hash is not null;
