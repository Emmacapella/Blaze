import type { SupabaseClient } from "@supabase/supabase-js";
import { getTokenSettlement } from "@/lib/accounts";

// Part 20 — Streaks & Missions (Emmanuel, 29 Nov 2026).
//
// NO new tables: all state is derived server-side from existing rows.
//   - Daily streak claims are tokens_ledger rows whose source_ref marker is
//     "daily:<UTC date>"            e.g. "daily:2026-11-29"
//   - Mission claims are tokens_ledger rows whose source_ref marker is
//     "mission:<mission id>:<UTC date>" e.g. "mission:play5:2026-11-29"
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
// Uniqueness: tokens_ledger has NO unique index on source_ref (only
// points_ledger does), so a claim is check-then-insert inside the request:
// the marker row is looked up first and a second claim for the same
// day/mission is rejected before any insert happens.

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

export function dailyMarker(dateStr: string): string {
  return `daily:${dateStr}`;
}

export function missionMarker(id: MissionId, dateStr: string): string {
  return `mission:${id}:${dateStr}`;
}

type RewardsConfig = { dailyTable: number[]; missionRewards: Record<MissionId, number> };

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

async function todaysMissionProgress(
  svc: SupabaseClient,
  userId: string,
  today: string,
): Promise<Record<MissionId, number>> {
  const start = `${today}T00:00:00.000Z`;
  const end = `${addUtcDays(today, 1)}T00:00:00.000Z`;
  const { data } = await svc
    .from("game_scores")
    .select("game, score")
    .eq("user_id", userId)
    .gte("created_at", start)
    .lt("created_at", end);
  const rows = (data ?? []) as { game: string; score: number }[];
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
): Promise<Set<MissionId>> {
  const { data } = await svc
    .from("tokens_ledger")
    .select("source_ref")
    .eq("user_id", userId)
    .like("source_ref", `mission:%:${today}`);
  const out = new Set<MissionId>();
  for (const row of data ?? []) {
    const ref = String(row.source_ref ?? "");
    const id = ref.split(":")[1] as MissionId;
    if (MISSIONS.some((m) => m.id === id)) out.add(id);
  }
  return out;
}

export async function getRewardsState(svc: SupabaseClient, userId: string): Promise<RewardsState> {
  const today = utcDateStr(new Date());
  const cfg = await getRewardsConfig(svc);
  const [claims, progress, claimedMissions] = await Promise.all([
    dailyClaimDates(svc, userId),
    todaysMissionProgress(svc, userId, today),
    todaysClaimedMissions(svc, userId, today),
  ]);
  const { streak, claimedToday, streakDayForToday } = streakFromDates(new Set(claims.keys()), today);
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

async function insertRewardTokens(
  svc: SupabaseClient,
  userId: string,
  amount: number,
  sourceRef: string,
): Promise<boolean> {
  const { error } = await svc.from("tokens_ledger").insert({
    user_id: userId, kind: "earn_game", amount,
    status: "pending", available_at: await rewardAvailableAt(svc), source_ref: sourceRef,
  });
  return !error;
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
  // Check-then-insert: tokens_ledger has no unique source_ref index.
  if (await markerExists(svc, userId, marker)) {
    return { ok: false, status: 409, error: "Today's daily bonus is already claimed" };
  }
  const state = await getRewardsState(svc, userId);
  const amount = state.daily.todayBonus;
  if (!(await insertRewardTokens(svc, userId, amount, marker))) {
    return { ok: false, status: 500, error: "Could not credit tokens" };
  }
  return { ok: true, tokensAwarded: amount, state: await getRewardsState(svc, userId) };
}

export async function claimMission(svc: SupabaseClient, userId: string, id: string): Promise<ClaimResult> {
  const def = MISSIONS.find((m) => m.id === id);
  if (!def) return { ok: false, status: 400, error: "Unknown mission" };
  const today = utcDateStr(new Date());
  const marker = missionMarker(def.id, today);
  if (await markerExists(svc, userId, marker)) {
    return { ok: false, status: 409, error: "This mission reward is already claimed" };
  }
  const state = await getRewardsState(svc, userId);
  const mission = state.missions.find((m) => m.id === def.id);
  if (!mission || !mission.complete) {
    return { ok: false, status: 400, error: "Mission not complete yet" };
  }
  if (!(await insertRewardTokens(svc, userId, mission.reward, marker))) {
    return { ok: false, status: 500, error: "Could not credit tokens" };
  }
  return { ok: true, tokensAwarded: mission.reward, state: await getRewardsState(svc, userId) };
}
