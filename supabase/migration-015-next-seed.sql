-- migration-015-next-seed.sql
-- Part 34 — Seed Setting sheet: pre-commit the NEXT server seed on the active
-- user_seeds row, so the sheet can show the next pair's SHA-256 hash BEFORE
-- rotation (the same commitment the active pair already makes via
-- server_seed_hash). The raw next seed stays server-side only — user_seeds has
-- RLS enabled with no policies, so only the service role can read it — and it
-- becomes the active server seed at the next rotate_seed call. Until this
-- migration runs, the seed routes degrade gracefully (no next hash shown,
-- rotation falls back to a fresh pair, exactly the pre-015 behaviour).

alter table public.user_seeds
  add column if not exists next_server_seed text;

alter table public.user_seeds
  add column if not exists next_server_seed_hash text;
