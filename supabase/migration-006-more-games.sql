-- Migration 006 — add Minesweeper, Fruit Slash and Maze Chase (26 Nov 2026).
-- Sets the FULL allowed list, so it also covers Bubble Shooter if
-- migration-005 has not been run yet.
alter table public.game_scores drop constraint if exists game_scores_game_check;
alter table public.game_scores
  add constraint game_scores_game_check
  check (game in ('stroop_rush', 'pattern_recall', 'perfect_timing',
                  'bubble_shooter', 'minesweeper', 'fruit_slash', 'maze_chase'));
