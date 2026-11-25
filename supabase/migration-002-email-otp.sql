-- Blaze migration 002 — email OTP auth (decision 25 Nov 2026)
-- Run in the Supabase SQL Editor on the existing project.
-- Profiles were created with phone NOT NULL; email OTP makes email the
-- identity, country is collected at sign-up, phone becomes optional.

alter table public.profiles add column if not exists email text;
alter table public.profiles add column if not exists country text;
alter table public.profiles alter column phone drop not null;
create unique index if not exists profiles_email_unique
  on public.profiles (email) where email is not null;
