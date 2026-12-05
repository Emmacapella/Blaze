import type { SupabaseClient } from "@supabase/supabase-js";
import { getTokenSettlement } from "@/lib/accounts";
import { GAMES, type GameKey } from "@/lib/games";

// Part 20 — Streaks & Missions (Emmanuel, 29 Nov 2026).
//
// NO new tables: all state is derived server-side from existing rows.
//   - Daily streak claims are tokens_ledger rows whose source_ref marker is
//     "daily:<UTC date>"            e.g. "daily:2026-11-29"
//   - Mission claims are tokens_ledger rows whose source_ref marker is
//     "mission:<mission id>:<UTC date>" e.g. "mission:play5:2026-11-29"
//   - The daily featured challenge uses mission id "challenge" with the
//     same marker shape; its game/target rotate by UTC day (see below).
//   - Mission progress is computed from today's game_scores rows.
// The streak itself is derived from the DATES of past daily-claim rows —
// there is no stored counter anywhere.
//
// Rewards are paid in TOKENS, inserted into tokens_ledger exactly the way
// /api/games/submit-score inserts game tokens (kind "earn_game" — the
// ledger_kind enum has no daily/mission value and no new migration is in
// scope — status "pending", available_at from the token-settlement config),
// so they flow through the normal settleTokens conversion gate and are
// never points directly.
//
// Uniqueness (H5 fix, 3 Dec 2026): the claim functions check for the
// marker first (fast path for ordinary repeats), but check-then-insert
// alone races — two parallel claims could both pass the check. The real
// guard is migration-022's UNIQUE partial index on tokens_ledger
// (user_id, source_ref) for daily:/mission: markers: a racing insert
// fails with Postgres 23505 and is answered as "already claimed".

export const FALLBACK_DAILY_TABLE = [10, 15, 20, 25, 30, 40, 50];

export type MissionId = "play5" | "play3games" | "score2000";

export type MissionDef = {
  id: MissionId;
  label: string;
  description: string;
  target: number;
  unit: string;
  fallbackReward: number;
};

export const MISSIONS: MissionDef[] = [
  { id: "play5", label: "Play 5 games", description: "Finish any 5 games today", target: 5, unit: "games", fallbackReward: 20 },
  { id: "play3games", label: "Play 3 different games", description: "Play 3 different games today", target: 3, unit: "games", fallbackReward: 25 },
  { id: "score2000", label: "Score 2,000+", description: "Reach 2,000 or more in a single game today", target: 2000, unit: "score", fallbackReward: 20 },
];

export function utcDateStr(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function addUtcDays(dateStr: string, days: number): string {
  const d = new Date(`${dateStr}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return utcDateStr(d);
}

// ---------- Daily featured challenge ----------
// Each UTC day features ONE game, rotating deterministically through all
// games in src/lib/games.ts: index = (1-based day-of-year) mod (game
// count), in GAMES key order. The challenge is to reach a target score in
// that game TODAY; the target is the game's tokenDivisor x 30 (a score
// worth 30 tokens — half the per-play max), computed from games.ts, never
// hardcoded per game. Reward: 60 tokens (Emmanuel, 29 Nov 2026 — raised
// from 30 so the incentive matches the effort: a full maxed game's
// worth), claimed through the normal mission claim flow with marker
// "mission:challenge:<UTC date>".
export const CHALLENGE_ID = "challenge";
export const CHALLENGE_REWARD = 60;
export const CHALLENGE_TARGET_TOKENS = 30;

export type ChallengeDef = { game: GameKey; label: string; target: number };

export function featuredChallenge(dateStr: string): ChallengeDef {
  const keys = Object.keys(GAMES) as GameKey[];
  const startOfYear = Date.UTC(Number(dateStr.slice(0, 4)), 0, 1);
  const dayMs = new Date(`${dateStr}T00:00:00.000Z`).getTime();
  const dayOfYear = Math.floor((dayMs - startOfYear) / 86400_000) + 1; // 1-based
  const game = keys[dayOfYear % keys.length];
  const cfg = GAMES[game];
  return { game, label: cfg.label, target: cfg.tokenDivisor * CHALLENGE_TARGET_TOKENS };
}

export function dailyMarker(dateStr: string): string {
  return `daily:${dateStr}`;
}

export function missionMarker(id: string, dateStr: string): string {
  return `mission:${id}:${dateStr}`;
}

type RewardsConfig = { dailyTable: number[]; missionRewards: Record<MissionId, number>; challengeReward: number };

function numArray(v: unknown): number[] | null {
  if (!Array.isArray(v)) return null;
  const out = v.filter((n): n is number => typeof n === "number" && Number.isFinite(n) && n > 0);
  return out.length ? out : null;
}

/**
 * Reward amounts come from admin_settings key "daily_rewards" when present.
 * Accepted shapes (all optional, anything unrecognised falls back):
 *   { "daily": [10,15,20,25,30,40,50], "missions": { "play5": 20, ... } }
 *   { "streak": [...] } / { "days": [...] } / a bare array for the daily table
 *   { "day1": 10, "day2": 15, ... } and per-mission keys { "play5": 20 }.
 */
export async function getRewardsConfig(svc: SupabaseClient): Promise<RewardsConfig> {
  const cfg: RewardsConfig = {
    dailyTable: [...FALLBACK_DAILY_TABLE],
    missionRewards: {
      play5: MISSIONS[0].fallbackReward,
      play3games: MISSIONS[1].fallbackReward,
      score2000: MISSIONS[2].fallbackReward,
    },
    challengeReward: CHALLENGE_REWARD,
  };
  const { data } = await svc
    .from("admin_settings").select("value").eq("key", "daily_rewards").maybeSingle();
  const v = data?.value as Record<string, unknown> | unknown[] | null;
  if (!v) return cfg;

  if (Array.isArray(v)) {
    const arr = numArray(v);
    if (arr) cfg.dailyTable = arr;
    return cfg;
  }
  const daily = numArray(v.daily) ?? numArray(v.streak) ?? numArray(v.days) ?? numArray(v.table);
  if (daily) cfg.dailyTable = daily;
  else {
    const byDay: number[] = [];
    for (let i = 1; i <= 7; i++) {
      const n = v[`day${i}`] ?? v[`day_${i}`];
      if (typeof n === "number" && n > 0) byDay[i - 1] = n;
    }
    if (byDay.length) {
      for (let i = 0; i < cfg.dailyTable.length; i++) {
        if (typeof byDay[i] === "number") cfg.dailyTable[i] = byDay[i];
      }
    }
  }
  const missions = (v.missions ?? {}) as Record<string, unknown>;
  for (const m of MISSIONS) {
    const n = missions[m.id] ?? v[m.id];
    if (typeof n === "number" && Number.isFinite(n) && n > 0) cfg.missionRewards[m.id] = Math.floor(n);
  }
  const ch = missions[CHALLENGE_ID] ?? v[CHALLENGE_ID];
  if (typeof ch === "number" && Number.isFinite(ch) && ch > 0) cfg.challengeReward = Math.floor(ch);
  return cfg;
}

/** Bonus for a given streak day (1-based; day 7+ uses the last table entry). */
export function dailyBonusForDay(table: number[], streakDay: number): number {
  const idx = Math.min(Math.max(streakDay, 1), table.length) - 1;
  return Math.floor(table[idx]);
}

export type MissionState = {
  id: MissionId;
  label: string;
  description: string;
  progress: number;
  target: number;
  unit: string;
  complete: boolean;
  claimed: boolean;
  reward: number;
};

export type ChallengeState = {
  game: GameKey;
  label: string;
  target: number;
  best: number; // caller's best score in the featured game today
  complete: boolean;
  claimed: boolean;
  reward: number;
};

export type RewardsState = {
  date: string; // UTC date the state describes
  daily: {
    streak: number; // current streak in days (0 if broken / never started)
    streakDay: number; // the day number TODAY's claim pays for (1-based)
    todayBonus: number; // tokens today's claim pays
    claimedToday: boolean;
    claimedAmount: number | null; // tokens actually paid today, if claimed
    table: number[]; // the 7-day bonus table in effect
  };
  challenge: ChallengeState;
  missions: MissionState[];
};

/** All daily-claim UTC dates for a user, as a set of "YYYY-MM-DD" strings. */
async function dailyClaimDates(svc: SupabaseClient, userId: string): Promise<Map<string, number>> {
  const { data } = await svc
    .from("tokens_ledger")
    .select("source_ref, amount")
    .eq("user_id", userId)
    .like("source_ref", "daily:%");
  const out = new Map<string, number>();
  for (const row of data ?? []) {
    const ref = String(row.source_ref ?? "");
    if (ref.startsWith("daily:")) out.set(ref.slice(6), Number(row.amount) || 0);
  }
  return out;
}

/**
 * Streak maths from claim dates:
 *  - claimed today    -> streak counts consecutive days ending today.
 *  - last claim yesterday -> streak is still alive (ending yesterday);
 *    claiming today extends it.
 *  - anything older   -> streak is broken, today restarts at day 1.
 */
function streakFromDates(dates: Set<string>, today: string) {
  const claimedToday = dates.has(today);
  const yesterday = addUtcDays(today, -1);
  let anchor: string | null = null;
  if (claimedToday) anchor = today;
  else if (dates.has(yesterday)) anchor = yesterday;
  if (!anchor) return { streak: 0, claimedToday, streakDayForToday: 1 };
  let streak = 0;
  let cursor = anchor;
  while (dates.has(cursor)) {
    streak += 1;
    cursor = addUtcDays(cursor, -1);
  }
  return {
    streak,
    claimedToday,
    streakDayForToday: claimedToday ? streak : streak + 1,
  };
}

async function todaysScores(
  svc: SupabaseClient,
  userId: string,
  today: string,
): Promise<{ game: string; score: number }[]> {
  const start = `${today}T00:00:00.000Z`;
  const end = `${addUtcDays(today, 1)}T00:00:00.000Z`;
  const { data } = await svc
    .from("game_scores")
    .select("game, score")
    .eq("user_id", userId)
    .gte("created_at", start)
    .lt("created_at", end);
  return (data ?? []) as { game: string; score: number }[];
}

function missionProgressFromScores(rows: { game: string; score: number }[]): Record<MissionId, number> {
  return {
    play5: rows.length,
    play3games: new Set(rows.map((r) => r.game)).size,
    score2000: rows.reduce((max, r) => Math.max(max, Number(r.score) || 0), 0),
  };
}

async function todaysClaimedMissions(
  svc: SupabaseClient,
  userId: string,
  today: string,
): Promise<Set<string>> {
  const { data } = await svc
    .from("tokens_ledger")
    .select("source_ref")
    .eq("user_id", userId)
    .like("source_ref", `mission:%:${today}`);
  const out = new Set<string>();
  for (const row of data ?? []) {
    const ref = String(row.source_ref ?? "");
    const id = ref.split(":")[1];
    if (id && (MISSIONS.some((m) => m.id === id) || id === CHALLENGE_ID)) out.add(id);
  }
  return out;
}

export async function getRewardsState(svc: SupabaseClient, userId: string): Promise<RewardsState> {
  const today = utcDateStr(new Date());
  const cfg = await getRewardsConfig(svc);
  const [claims, scores, claimedMissions] = await Promise.all([
    dailyClaimDates(svc, userId),
    todaysScores(svc, userId, today),
    todaysClaimedMissions(svc, userId, today),
  ]);
  const progress = missionProgressFromScores(scores);
  const { streak, claimedToday, streakDayForToday } = streakFromDates(new Set(claims.keys()), today);
  const chDef = featuredChallenge(today);
  const chBest = scores
    .filter((r) => r.game === chDef.game)
    .reduce((max, r) => Math.max(max, Number(r.score) || 0), 0);
  return {
    date: today,
    daily: {
      streak,
      streakDay: streakDayForToday,
      todayBonus: dailyBonusForDay(cfg.dailyTable, streakDayForToday),
      claimedToday,
      claimedAmount: claimedToday ? claims.get(today) ?? null : null,
      table: cfg.dailyTable,
    },
    challenge: {
      game: chDef.game,
      label: chDef.label,
      target: chDef.target,
      best: chBest,
      complete: chBest >= chDef.target,
      claimed: claimedMissions.has(CHALLENGE_ID),
      reward: cfg.challengeReward,
    },
    missions: MISSIONS.map((m) => {
      const p = progress[m.id];
      return {
        id: m.id,
        label: m.label,
        description: m.description,
        progress: Math.min(p, m.target),
        target: m.target,
        unit: m.unit,
        complete: p >= m.target,
        claimed: claimedMissions.has(m.id),
        reward: cfg.missionRewards[m.id],
      };
    }),
  };
}

/** available_at for a reward token row — mirrors submit-score exactly. */
async function rewardAvailableAt(svc: SupabaseClient): Promise<string> {
  const settleCfg = await getTokenSettlement(svc);
  if (settleCfg.mode === "timed_auto") {
    return new Date(Date.now() + settleCfg.autoAfterHours * 3600_000).toISOString();
  }
  const { data: holdSetting } = await svc
    .from("admin_settings").select("value").eq("key", "points_hold_days").maybeSingle();
  const holdDays = typeof holdSetting?.value === "number" ? holdSetting.value : 0;
  return new Date(Date.now() + holdDays * 86400_000).toISOString();
}

type InsertOutcome = "ok" | "duplicate" | "error";

/**
 * Insert a reward token row. The real double-claim guard is the database:
 * migration-022's unique partial index on tokens_ledger (user_id,
 * source_ref) for reward markers makes a racing second insert fail with
 * Postgres 23505 (unique_violation), reported here as "duplicate" so the
 * claim functions can answer with the normal already-claimed result
 * instead of a 500. The markerExists check in the claim functions stays
 * as a fast path for the ordinary (non-racing) repeat claim.
 */
async function insertRewardTokens(
  svc: SupabaseClient,
  userId: string,
  amount: number,
  sourceRef: string,
): Promise<InsertOutcome> {
  const { error } = await svc.from("tokens_ledger").insert({
    user_id: userId, kind: "earn_game", amount,
    status: "pending", available_at: await rewardAvailableAt(svc), source_ref: sourceRef,
  });
  if (!error) return "ok";
  if ((error as { code?: string }).code === "23505") return "duplicate";
  return "error";
}

async function markerExists(svc: SupabaseClient, userId: string, sourceRef: string): Promise<boolean> {
  const { data } = await svc
    .from("tokens_ledger")
    .select("id")
    .eq("user_id", userId)
    .eq("source_ref", sourceRef)
    .maybeSingle();
  return !!data;
}

export type ClaimResult =
  | { ok: true; tokensAwarded: number; state: RewardsState }
  | { ok: false; status: number; error: string };

export async function claimDaily(svc: SupabaseClient, userId: string): Promise<ClaimResult> {
  const today = utcDateStr(new Date());
  const marker = dailyMarker(today);
  // Fast path for the ordinary repeat claim; the migration-022 unique
  // index is the real guard against parallel claims (see insertRewardTokens).
  if (await markerExists(svc, userId, marker)) {
    return { ok: false, status: 409, error: "Today's daily bonus is already claimed" };
  }
  const state = await getRewardsState(svc, userId);
  const amount = state.daily.todayBonus;
  const ins = await insertRewardTokens(svc, userId, amount, marker);
  if (ins === "duplicate") {
    return { ok: false, status: 409, error: "Today's daily bonus is already claimed" };
  }
  if (ins === "error") {
    return { ok: false, status: 500, error: "Could not credit tokens" };
  }
  return { ok: true, tokensAwarded: amount, state: await getRewardsState(svc, userId) };
}

export async function claimMission(svc: SupabaseClient, userId: string, id: string): Promise<ClaimResult> {
  const isChallenge = id === CHALLENGE_ID;
  const def = MISSIONS.find((m) => m.id === id);
  if (!def && !isChallenge) return { ok: false, status: 400, error: "Unknown mission" };
  const today = utcDateStr(new Date());
  const marker = missionMarker(id, today);
  if (await markerExists(svc, userId, marker)) {
    return { ok: false, status: 409, error: isChallenge ? "Today's challenge reward is already claimed" : "This mission reward is already claimed" };
  }
  const state = await getRewardsState(svc, userId);
  if (isChallenge) {
    if (!state.challenge.complete) {
      return { ok: false, status: 400, error: "Challenge not complete yet" };
    }
    const ins = await insertRewardTokens(svc, userId, state.challenge.reward, marker);
    if (ins === "duplicate") {
      return { ok: false, status: 409, error: "Today's challenge reward is already claimed" };
    }
    if (ins === "error") {
      return { ok: false, status: 500, error: "Could not credit tokens" };
    }
    return { ok: true, tokensAwarded: state.challenge.reward, state: await getRewardsState(svc, userId) };
  }
  const mission = state.missions.find((m) => m.id === def!.id);
  if (!mission || !mission.complete) {
    return { ok: false, status: 400, error: "Mission not complete yet" };
  }
  const ins = await insertRewardTokens(svc, userId, mission.reward, marker);
  if (ins === "duplicate") {
    return { ok: false, status: 409, error: "This mission reward is already claimed" };
  }
  if (ins === "error") {
    return { ok: false, status: 500, error: "Could not credit tokens" };
  }
  return { ok: true, tokensAwarded: mission.reward, state: await getRewardsState(svc, userId) };
}
