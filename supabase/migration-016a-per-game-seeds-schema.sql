-- migration-016a — per-game seed pairs: SCHEMA. Run FIRST of the 016 set
-- (016a → 016b → 016c, then the code deploy; every step is safe in any
-- order after this one — see 016b/016c headers).
--
-- Part 34, Emmanuel's security call (2 Dec 2026): one seed pair per ACCOUNT
-- is a loophole — a server seed revealed through one game lets a player
-- compute upcoming values in every other game on the same pair. From 016,
-- user_seeds is per (user, game), BC.Game-style: each game lazily gets its
-- OWN fresh pair and its own nonce sequence.
--
-- Existing rows: every row created before this migration belongs to the old
-- shared pair. They are stamped game = 'legacy' and RETIRE in place: bets
-- already placed keep resolving through bets.seed_id (unchanged), revealed
-- legacy seeds stay revealed for /verify, and no new bet is ever placed on
-- a legacy row once callers ensure a per-game pair (016b keeps a documented
-- transitional fallback for not-yet-updated callers). Balances and history
-- are untouched — this migration moves no money and rewrites no bets.

alter table public.user_seeds
  add column if not exists game text;

update public.user_seeds set game = 'legacy' where game is null;

alter table public.user_seeds
  alter column game set default 'legacy';

alter table public.user_seeds
  alter column game set not null;

-- One ACTIVE pair per (user, game) instead of one per user. The legacy row
-- is just another game value here, so a user can hold the retired legacy
-- pair plus one active pair per seed game.
drop index if exists public.user_seeds_one_active;

create unique index if not exists user_seeds_one_active_per_game
  on public.user_seeds (user_id, game) where active;

create index if not exists user_seeds_user_game_idx
  on public.user_seeds (user_id, game, created_at desc);
