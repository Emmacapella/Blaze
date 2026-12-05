import { NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createServiceSupabase } from "@/lib/supabase";
import { userFromToken } from "@/lib/accounts";
import { testUserIds } from "@/lib/test-accounts";
import { TOURNAMENT_SPLIT as SPLIT, poolForWeek } from "@/lib/tournamentFund";

export const dynamic = "force-dynamic";

/** Monday 00:00 UTC of the current week, and the next Monday (exclusive end). */
function currentWeek(now = new Date()) {
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const day = start.getUTCDay(); // 0=Sun … 1=Mon
  const offset = (day + 6) % 7; // days since Monday
  start.setUTCDate(start.getUTCDate() - offset);
  const end = new Date(start);
  end.setUTCDate(end.getUTCDate() + 7);
  return { start, end };
}

type Ranked = { userId: string; totalScore: number; gamesPlayed: number };

/**
 * Accounts that must never rank or win prizes: flagged accounts and
 * internal/test accounts (migration-020). Excluded INSIDE the aggregation
 * itself (Security Review M5, 3 Dec 2026) — not just hidden at display
 * time — so no consumer of this ranking, including prize finalisation,
 * can ever place them. The SQL twin of this rule lives in
 * finalize_tournament() (migration-025).
 */
async function excludedUserIds(svc: SupabaseClient): Promise<Set<string>> {
  const ids = await testUserIds(svc);
  const { data } = await svc.from("profiles").select("id").eq("flagged", true).limit(1000);
  for (const r of data ?? []) ids.add(r.id as string);
  return ids;
}

/** Aggregate one week's validated scores: total score + games per user, ranked. */
async function aggregateWeek(svc: SupabaseClient, start: Date, end: Date): Promise<Ranked[] | null> {
  const excluded = await excludedUserIds(svc);
  type ScoreRow = { user_id: string; score: number };
  const rows: ScoreRow[] = [];
  const PAGE = 1000;
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await svc
      .from("game_scores")
      .select("user_id, score")
      .eq("validated", true)
      .gte("created_at", start.toISOString())
      .lt("created_at", end.toISOString())
      .order("created_at", { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) return null;
    rows.push(...((data ?? []) as ScoreRow[]));
    if (!data || data.length < PAGE) break;
  }
  const byUser = new Map<string, { totalScore: number; gamesPlayed: number }>();
  for (const r of rows) {
    if (excluded.has(r.user_id)) continue;
    const cur = byUser.get(r.user_id) ?? { totalScore: 0, gamesPlayed: 0 };
    cur.totalScore += r.score;
    cur.gamesPlayed += 1;
    byUser.set(r.user_id, cur);
  }
  return [...byUser.entries()]
    .map(([userId, v]) => ({ userId, ...v }))
    .sort((a, b) => b.totalScore - a.totalScore || b.gamesPlayed - a.gamesPlayed || a.userId.localeCompare(b.userId));
}

async function profilesFor(svc: SupabaseClient, ids: string[]) {
  const profiles = new Map<string, { display_name: string | null; country: string | null }>();
  if (ids.length === 0) return profiles;
  const { data } = await svc.from("profiles").select("id, display_name, country").in("id", ids);
  for (const p of data ?? []) profiles.set(p.id, { display_name: p.display_name, country: p.country });
  return profiles;
}

// The leaderboard is computed entirely on the server from validated
// game_scores. The client never supplies scores, totals, or a user id.
// Identity for "your rank" comes ONLY from the Bearer token.
export async function GET(req: Request) {
  const svc = createServiceSupabase();
  if (!svc) return NextResponse.json({ error: "Not configured" }, { status: 503 });

  const { start, end } = currentWeek();

  const ranked = await aggregateWeek(svc, start, end);
  if (!ranked) return NextResponse.json({ error: "Could not load leaderboard" }, { status: 500 });

  // Flagged and test accounts are already excluded inside aggregateWeek
  // (M5), so the ranking here is final — no display-side filtering.
  const visible = ranked;
  const top = visible.slice(0, 20);

  // Optional caller identity — only from the verified Bearer token.
  const auth = req.headers.get("authorization") ?? "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  const caller = token ? await userFromToken(svc, token) : null;
  const callerIdx = caller ? visible.findIndex(r => r.userId === caller.id) : -1;

  // Profiles for everyone we are about to name: top 20 + caller if outside.
  const ids = new Set(top.map(r => r.userId));
  if (caller && callerIdx >= 20) ids.add(caller.id);
  const profiles = await profilesFor(svc, [...ids]);

  const leaderboard = top.map((r, i) => ({
    rank: i + 1,
    displayName: profiles.get(r.userId)?.display_name || "Player",
    country: profiles.get(r.userId)?.country ?? null,
    totalScore: r.totalScore,
    gamesPlayed: r.gamesPlayed,
    isYou: !!caller && r.userId === caller.id,
  }));

  const you = caller && callerIdx >= 0
    ? {
        rank: callerIdx + 1,
        totalScore: visible[callerIdx].totalScore,
        gamesPlayed: visible[callerIdx].gamesPlayed,
        displayName: profiles.get(caller.id)?.display_name || "Player",
        country: profiles.get(caller.id)?.country ?? null,
      }
    : null;

  // ---- Previous completed week (Past Winners) ----
  const prevStart = new Date(start); prevStart.setUTCDate(prevStart.getUTCDate() - 7);
  const prevRanked = (await aggregateWeek(svc, prevStart, start)) ?? [];
  const prevTop = prevRanked.slice(0, 20);
  const prevProfiles = await profilesFor(svc, prevTop.map(r => r.userId));

  // ---- Tournament fund pools — READ-ONLY on this public path (M5):
  // accrual + week finalisation moved out of the request path into the
  // finalize_tournament() SQL function, run by the daily cron
  // (/api/tournament/finalize). Here we only read the pools: the current
  // week's is the accrued fund balance at Mon 00:00 UTC (or the admin's
  // manual override); the past week's is its finalised / derived figure.
  // If the fund ledger is unavailable (migration-019 not run yet), fall
  // back to the legacy hand-set pool — never invent one.
  let currentPoolUsdt: number | null = null;
  let poolUsdt: number | null = null;
  let fundActive = false;
  try {
    const cp = await poolForWeek(svc, start);
    if (cp) {
      fundActive = true;
      if (cp.poolUsdt > 0) currentPoolUsdt = cp.poolUsdt;
      const pp = await poolForWeek(svc, prevStart);
      if (pp && pp.poolUsdt > 0) poolUsdt = pp.poolUsdt;
    }
  } catch { /* fund unavailable — legacy fallback below */ }
  if (!fundActive) {
    const { data: poolSetting } = await svc
      .from("admin_settings").select("value").eq("key", "tournament_pool_usdt").maybeSingle();
    if (typeof poolSetting?.value === "number" && poolSetting.value > 0) poolUsdt = poolSetting.value;
  }

  const pastWeek = {
    weekStart: prevStart.toISOString(),
    weekEnd: start.toISOString(),
    poolUsdt,
    winners: prevTop.map((r, i) => ({
      rank: i + 1,
      displayName: prevProfiles.get(r.userId)?.display_name || "Player",
      country: prevProfiles.get(r.userId)?.country ?? null,
      totalScore: r.totalScore,
      gamesPlayed: r.gamesPlayed,
      // % of the set pool, rounded to 2dp — null when no pool is set.
      prizeUsdt: poolUsdt ? Math.round(poolUsdt * (SPLIT[i] / 100) * 100) / 100 : null,
    })),
  };

  const res = NextResponse.json({
    weekStart: start.toISOString(),
    weekEnd: end.toISOString(),
    // This week's real prize pool from the tournament fund (null = the
    // fund has not accrued anything yet — the page shows % shares only).
    poolUsdt: currentPoolUsdt,
    leaderboard,
    you,
    signedIn: !!caller,
    pastWeek,
  });
  // M4 (tournament half): the anonymous board is identical for everyone,
  // so let the CDN cache it briefly instead of re-scanning a week of
  // scores on every hit. Personalised responses (Bearer token — the
  // "you" fields) are NEVER shared-cached.
  res.headers.set(
    "Cache-Control",
    caller ? "private, no-store" : "public, s-maxage=60, stale-while-revalidate=300",
  );
  return res;
}
