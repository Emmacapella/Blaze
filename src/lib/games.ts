// Server-side game rules. The client only reports a final score; the
// server decides whether it is plausible and how many points it is worth.
export const GAMES = {
  stroop_rush: { label: "Stroop Rush", maxScore: 2500, minSecondsBetweenPlays: 50 },
  pattern_recall: { label: "Pattern Recall", maxScore: 10000, minSecondsBetweenPlays: 20 },
  perfect_timing: { label: "Perfect Timing", maxScore: 4000, minSecondsBetweenPlays: 25 },
  bubble_shooter: { label: "Bubble Shooter", maxScore: 6000, minSecondsBetweenPlays: 80 },
  minesweeper: { label: "Minesweeper", maxScore: 1500, minSecondsBetweenPlays: 30 },
  fruit_slash: { label: "Fruit Slash", maxScore: 4000, minSecondsBetweenPlays: 50 },
  maze_chase: { label: "Maze Chase", maxScore: 10000, minSecondsBetweenPlays: 60 },
} as const;

export type GameKey = keyof typeof GAMES;

/** Points are always computed here: 10 score = 1 point. */
export function pointsForScore(score: number): number {
  return Math.floor(score / 10);
}
