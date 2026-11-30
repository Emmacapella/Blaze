// Server-side game rules. The client only reports a final score; the
// server decides whether it is plausible and how many points it is worth.
export const GAMES = {
  stroop_rush: { label: "Stroop Rush", maxScore: 10000, minSecondsBetweenPlays: 50, tokenDivisor: 100 },
  pattern_recall: { label: "Pattern Recall", maxScore: 10000, minSecondsBetweenPlays: 20, tokenDivisor: 100 },
  perfect_timing: { label: "Perfect Timing", maxScore: 4000, minSecondsBetweenPlays: 25, tokenDivisor: 40 },
  bubble_shooter: { label: "Bubble Shooter", maxScore: 6000, minSecondsBetweenPlays: 80, tokenDivisor: 60 },
  minesweeper: { label: "Minesweeper", maxScore: 1500, minSecondsBetweenPlays: 30, tokenDivisor: 15 },
  fruit_slash: { label: "Fruit Slash", maxScore: 4000, minSecondsBetweenPlays: 50, tokenDivisor: 40 },
  maze_chase: { label: "Maze Chase", maxScore: 10000, minSecondsBetweenPlays: 60, tokenDivisor: 100 },
  math_sprint: { label: "Math Sprint", maxScore: 6000, minSecondsBetweenPlays: 50, tokenDivisor: 40 },
  odd_one_out: { label: "Odd One Out", maxScore: 8000, minSecondsBetweenPlays: 50, tokenDivisor: 40 },
  snake: { label: "Snake", maxScore: 10000, minSecondsBetweenPlays: 20, tokenDivisor: 30 },
  trivia_quiz: { label: "Trivia Quiz", maxScore: 1500, minSecondsBetweenPlays: 60, tokenDivisor: 15 },
  bubble_blast: { label: "Bubble Blast", maxScore: 10000, minSecondsBetweenPlays: 60, tokenDivisor: 60 },
} as const;

export type GameKey = keyof typeof GAMES;

// Emmanuel's pacing rule (29 Nov 2026, revised): ~20 well-played games
// should earn ~1 GB (552 pts) — about 50 MB per game at maximum.
// Calibration: a game played WELL (about 60% of the game's realistic
// maximum score) earns the full 60 tokens = 27 points at the full 45%
// conversion rate (= ~50 MB), so 20 such games ≈ 540 pts ≈ 1 GB;
// weaker games earn proportionally less, and 60 tokens is an absolute
// ceiling per play. Each game's tokenDivisor is set so the ceiling is
// reached at ~60% of its realistic maximum (for Stroop that anchor is
// 6,000 — demonstrated elite play — not the 10,000 anti-cheat ceiling).
// Divisors are one-line tunables as real play data arrives.
export const MAX_TOKENS_PER_PLAY = 60;

/** Tokens are always computed here, never trusted from the client. */
export function tokensForScore(game: GameKey, score: number): number {
  const cfg = GAMES[game];
  return Math.min(Math.floor(score / cfg.tokenDivisor), MAX_TOKENS_PER_PLAY);
}

/** Legacy helper (10 score = 1) kept for any older importers. */
export function pointsForScore(score: number): number {
  return Math.floor(score / 10);
}
