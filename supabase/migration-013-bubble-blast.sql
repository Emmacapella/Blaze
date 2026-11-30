-- Migration 013 — add the Bubble Blast game (30 Nov 2026).
-- Sets the FULL allowed list (all 11 existing games + 'bubble_blast'),
-- following the pattern of the earlier game migrations, so it is safe
-- to run even if an earlier game migration was skipped.
-- RUN THIS in the Supabase SQL Editor BEFORE the bubble-blast branch
-- is merged — scores for 'bubble_blast' cannot bank until it is run.
alter table public.game_scores drop constraint if exists game_scores_game_check;
alter table public.game_scores
  add constraint game_scores_game_check
  check (game in ('stroop_rush', 'pattern_recall', 'perfect_timing',
                  'bubble_shooter', 'minesweeper', 'fruit_slash', 'maze_chase',
                  'math_sprint', 'odd_one_out', 'snake', 'trivia_quiz',
                  'bubble_blast'));
