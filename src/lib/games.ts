// Server-side game rules. The client only reports a final score; the
// server decides whether it is plausible and how many points it is worth.
//
// Session plausibility (Security Review C4, Dec 2026): every play runs
// inside a server-issued game session (see /api/games/start). Two
// per-game bounds are checked against the session's server-side age:
//   minDurationSec     — a submit younger than this is not a real round.
//                        Set equal to the historical
//                        minSecondsBetweenPlays, which was calibrated
//                        as "a real round takes at least this long";
//                        that field is now legacy (the session consume
//                        supersedes the old last-score check).
//   maxPointsPerSecond — score may not exceed this rate times the
//                        session's age in seconds. Set so that at
//                        exactly minDurationSec the most a submit can
//                        claim is the game's well-played anchor score
//                        (tokenDivisor x 60, where the 60-token ceiling
//                        is reached): pps = anchor / minDurationSec.
//                        Longer real rounds may claim more, up to
//                        maxScore as before.
export const GAMES = {
  stroop_rush: { label: "Stroop Rush", maxScore: 10000, minSecondsBetweenPlays: 50, tokenDivisor: 100, minDurationSec: 50, maxPointsPerSecond: 120 },
  pattern_recall: { label: "Pattern Recall", maxScore: 10000, minSecondsBetweenPlays: 20, tokenDivisor: 100, minDurationSec: 20, maxPointsPerSecond: 300 },
  perfect_timing: { label: "Perfect Timing", maxScore: 4000, minSecondsBetweenPlays: 25, tokenDivisor: 40, minDurationSec: 25, maxPointsPerSecond: 96 },
  bubble_shooter: { label: "Bubble Shooter", maxScore: 6000, minSecondsBetweenPlays: 80, tokenDivisor: 60, minDurationSec: 80, maxPointsPerSecond: 45 },
  minesweeper: { label: "Minesweeper", maxScore: 1500, minSecondsBetweenPlays: 30, tokenDivisor: 15, minDurationSec: 30, maxPointsPerSecond: 30 },
  fruit_slash: { label: "Fruit Slash", maxScore: 4000, minSecondsBetweenPlays: 50, tokenDivisor: 40, minDurationSec: 50, maxPointsPerSecond: 48 },
  maze_chase: { label: "Maze Chase", maxScore: 10000, minSecondsBetweenPlays: 60, tokenDivisor: 100, minDurationSec: 60, maxPointsPerSecond: 100 },
  math_sprint: { label: "Math Sprint", maxScore: 6000, minSecondsBetweenPlays: 50, tokenDivisor: 40, minDurationSec: 50, maxPointsPerSecond: 48 },
  odd_one_out: { label: "Odd One Out", maxScore: 8000, minSecondsBetweenPlays: 50, tokenDivisor: 40, minDurationSec: 50, maxPointsPerSecond: 48 },
  snake: { label: "Snake", maxScore: 10000, minSecondsBetweenPlays: 20, tokenDivisor: 30, minDurationSec: 20, maxPointsPerSecond: 90 },
  trivia_quiz: { label: "Trivia Quiz", maxScore: 1500, minSecondsBetweenPlays: 60, tokenDivisor: 15, minDurationSec: 60, maxPointsPerSecond: 15 },
  bubble_blast: { label: "Bubble Blast", maxScore: 10000, minSecondsBetweenPlays: 60, tokenDivisor: 60, minDurationSec: 60, maxPointsPerSecond: 60 },
} as const;

/** A session older than this can no longer be submitted (6 hours). */
export const SESSION_MAX_AGE_SEC = 6 * 3600;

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

/**
 * Earn-platform caps (Security Review C4): admin_settings key
 * "earn_caps", read live so the admin can tune them without a deploy.
 * Defaults are set for human headroom — a heavy legitimate day is
 * roughly 2,000-4,000 earn tokens — while making script farming
 * pointless: the daily cap is a hard ceiling on earn_game tokens, and
 * the hourly session caps bound how many plays can even be started
 * per user / IP / device.
 */
export type EarnCaps = {
  dailyTokensPerUser: number;
  sessionsPerUserPerHour: number;
  sessionsPerIpPerHour: number;
  sessionsPerDevicePerHour: number;
};

export const EARN_CAPS_DEFAULTS: EarnCaps = {
  dailyTokensPerUser: 6000,
  sessionsPerUserPerHour: 120,
  sessionsPerIpPerHour: 120,
  sessionsPerDevicePerHour: 120,
};

export async function getEarnCaps(
  svc: { from: (t: string) => any },
): Promise<EarnCaps> {
  const { data } = await svc
    .from("admin_settings").select("value").eq("key", "earn_caps").maybeSingle();
  const v = (data?.value ?? {}) as Record<string, unknown>;
  const num = (x: unknown, fallback: number) =>
    typeof x === "number" && Number.isFinite(x) && x >= 0 ? Math.floor(x) : fallback;
  return {
    dailyTokensPerUser: num(v.daily_tokens_per_user, EARN_CAPS_DEFAULTS.dailyTokensPerUser),
    sessionsPerUserPerHour: num(v.sessions_per_user_per_hour, EARN_CAPS_DEFAULTS.sessionsPerUserPerHour),
    sessionsPerIpPerHour: num(v.sessions_per_ip_per_hour, EARN_CAPS_DEFAULTS.sessionsPerIpPerHour),
    sessionsPerDevicePerHour: num(v.sessions_per_device_per_hour, EARN_CAPS_DEFAULTS.sessionsPerDevicePerHour),
  };
}
