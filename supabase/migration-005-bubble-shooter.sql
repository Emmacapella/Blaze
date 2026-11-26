-- Migration 005 — add the Bubble Shooter game (26 Nov 2026).
-- game_scores.game is a text CHECK constraint (not an enum): widen it.
alter table public.game_scores drop constraint if exists game_scores_game_check;
alter table public.game_scores
  add constraint game_scores_game_check
  check (game in ('stroop_rush', 'pattern_recall', 'perfect_timing', 'bubble_shooter'));
