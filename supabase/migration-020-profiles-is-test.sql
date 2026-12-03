-- migration-020: profiles.is_test — internal/test account marker.
--
-- Test/internal accounts (QA, acceptance runs) play and get paid like real
-- users, but they must never appear on PUBLIC surfaces. Public read paths
-- exclude is_test accounts at READ time (nothing is deleted; history hides
-- too): the public payouts wall, the tournament leaderboard, the earn-game
-- leaderboards, and the Crash/Double public bet feeds (tables + live feeds).
-- The flag is server-side only — set by an admin (admin user view toggle or
-- SQL), never trusted from the client.
--
-- Run AFTER migration-019. Safe to re-run.

alter table public.profiles
  add column if not exists is_test boolean not null default false;

-- Flag the existing QA account ("Profile Check") so its past activity
-- drops off every public surface the moment this runs:
update public.profiles
  set is_test = true
  where email = 'blaze.profile.check@gmail.com';
