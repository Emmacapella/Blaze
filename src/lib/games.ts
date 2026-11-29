// Server-side game rules. The client only reports a final score; the
// server decides whether it is plausible and how many points it is worth.
export const GAMES = {
  stroop_rush: { label: "Stroop Rush", maxScore: 10000, minSecondsBetweenPlays: 50, tokenDivisor: 150 },
  pattern_recall: { label: "Pattern Recall", maxScore: 10000, minSecondsBetweenPlays: 20, tokenDivisor: 150 },
  perfect_timing: { label: "Perfect Timing", maxScore: 4000, minSecondsBetweenPlays: 25, tokenDivisor: 60 },
  bubble_shooter: { label: "Bubble Shooter", maxScore: 6000, minSecondsBetweenPlays: 80, tokenDivisor: 90 },
  minesweeper: { label: "Minesweeper", maxScore: 1500, minSecondsBetweenPlays: 30, tokenDivisor: 22 },
  fruit_slash: { label: "Fruit Slash", maxScore: 4000, minSecondsBetweenPlays: 50, tokenDivisor: 60 },
  maze_chase: { label: "Maze Chase", maxScore: 10000, minSecondsBetweenPlays: 60, tokenDivisor: 150 },
} as const;

export type GameKey = keyof typeof GAMES;

// Emmanuel's pacing rule (29 Nov 2026): players should see sufficient
// ads and win ~30 games before ~1 GB (552 pts). Calibration: a game
// played WELL (about 60% of the game's maximum score) earns the full
// 40 tokens = ~18 points at the full 45% conversion rate, so ~30 such
// games \u2248 1 GB; weaker games earn proportionally less, and 40 tokens
// is an absolute ceiling per play. Each game's tokenDivisor is set to
// maxScore/40/0.6 so the ceiling is reached at ~60% of its maximum.
// Divisors are one-line tunables as real play data arrives.
export const MAX_TOKENS_PER_PLAY = 40;

/** Tokens are always computed here, never trusted from the client. */
export function tokensForScore(game: GameKey, score: number): number {
  const cfg = GAMES[game];
  return Math.min(Math.floor(score / cfg.tokenDivisor), MAX_TOKENS_PER_PLAY);
}

/** Legacy helper (10 score = 1) kept for any older importers. */
export function pointsForScore(score: number): number {
  return Math.floor(score / 10);
}
