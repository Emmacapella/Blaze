// Server-side game rules. The client only reports a final score; the
// server decides whether it is plausible and how many points it is worth.
export const GAMES = {
  stroop_rush: { label: "Stroop Rush", maxScore: 4000, minSecondsBetweenPlays: 50, tokenDivisor: 10, tokenDivisor: 100 },
  pattern_recall: { label: "Pattern Recall", maxScore: 10000, minSecondsBetweenPlays: 20, tokenDivisor: 10 },
  perfect_timing: { label: "Perfect Timing", maxScore: 4000, minSecondsBetweenPlays: 25, tokenDivisor: 10 },
  bubble_shooter: { label: "Bubble Shooter", maxScore: 6000, minSecondsBetweenPlays: 80, tokenDivisor: 10 },
  minesweeper: { label: "Minesweeper", maxScore: 1500, minSecondsBetweenPlays: 30, tokenDivisor: 10 },
  fruit_slash: { label: "Fruit Slash", maxScore: 4000, minSecondsBetweenPlays: 50, tokenDivisor: 10 },
  maze_chase: { label: "Maze Chase", maxScore: 10000, minSecondsBetweenPlays: 60, tokenDivisor: 10 },
} as const;

export type GameKey = keyof typeof GAMES;

// Emmanuel's pacing rule (29 Nov 2026): a perfect game is worth at most
// ~18 points, so ~30 perfect games \u2248 1 GB (552 pts). At the highest
// conversion rate (45%, revenue mode) 18 points = 40 tokens, so no play
// can ever earn more than 40 tokens; lower rates credit fewer points.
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
