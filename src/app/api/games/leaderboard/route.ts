import { NextResponse } from "next/server";
import { createServiceSupabase } from "@/lib/supabase";
import { userFromToken } from "@/lib/accounts";
import { testUserIds } from "@/lib/test-accounts";
import { GAMES, type GameKey } from "@/lib/games";

export const dynamic = "force-dynamic";

/** Monday 00:00 UTC of the current week, and the next Monday (exclusive end). */
function currentWeek(now = new Date()) {
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const offset = (start.getUTCDay() + 6) % 7; // days since Monday
  start.setUTCDate(start.getUTCDate() - offset);
  const end = new Date(start);
  end.setUTCDate(end.getUTCDate() + 7);
  return { start, end };
}

// Per-game weekly leaderboard, computed entirely on the server from
// validated game_scores for ONE game. Players are ranked by their BEST
// single score this week. The client never supplies scores or a user id;
// the caller's own best/rank come ONLY from the Bearer token.
//   GET /api/games/leaderboard?game=stroop_rush
export async function GET(req: Request) {
  const svc = createServiceSupabase();
  if (!svc) return NextResponse.json({ error: "Not configured" }, { status: 503 });

  const gameParam = new URL(req.url).searchParams.get("game") ?? "";
  if (!(gameParam in GAMES)) {
    return NextResponse.json({ error: "Unknown game" }, { status: 400 });
  }
  const game = gameParam as GameKey;

  const { start, end } = currentWeek();

  type ScoreRow = { user_id: string; score: number };
  const rows: ScoreRow[] = [];
  const PAGE = 1000;
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await svc
      .from("game_scores")
      .select("user_id, score")
      .eq("validated", true)
      .eq("game", game)
      .gte("created_at", start.toISOString())
      .lt("created_at", end.toISOString())
      .order("created_at", { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) return NextResponse.json({ error: "Could not load leaderboard" }, { status: 500 });
    rows.push(...((data ?? []) as ScoreRow[]));
    if (!data || data.length < PAGE) break;
  }

  // Best score + games played per user, for this game only.
  const byUser = new Map<string, { bestScore: number; gamesPlayed: number }>();
  for (const r of rows) {
    const cur = byUser.get(r.user_id) ?? { bestScore: 0, gamesPlayed: 0 };
    cur.bestScore = Math.max(cur.bestScore, r.score);
    cur.gamesPlayed += 1;
    byUser.set(r.user_id, cur);
  }
  // Internal/test accounts (migration-020) are excluded at read time —
  // they never appear on the public board and do not shift real ranks.
  const testIds = await testUserIds(svc);
  const ranked = [...byUser.entries()]
    .map(([userId, v]) => ({ userId, ...v }))
    .filter((r) => !testIds.has(r.userId))
    .sort((a, b) => b.bestScore - a.bestScore || b.gamesPlayed - a.gamesPlayed || a.userId.localeCompare(b.userId));

  // Optional caller identity — only from the verified Bearer token.
  const auth = req.headers.get("authorization") ?? "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  const caller = token ? await userFromToken(svc, token) : null;
  const callerIdx = caller ? ranked.findIndex(r => r.userId === caller.id) : -1;

  const top = ranked.slice(0, 10);
  const ids = new Set(top.map(r => r.userId));
  if (caller && callerIdx >= 10) ids.add(caller.id);
  const profiles = new Map<string, { display_name: string | null; country: string | null }>();
  if (ids.size > 0) {
    const { data } = await svc.from("profiles").select("id, display_name, country").in("id", [...ids]);
    for (const p of data ?? []) profiles.set(p.id, { display_name: p.display_name, country: p.country });
  }

  return NextResponse.json({
    game,
    gameLabel: GAMES[game].label,
    weekStart: start.toISOString(),
    weekEnd: end.toISOString(),
    leaderboard: top.map((r, i) => ({
      rank: i + 1,
      displayName: profiles.get(r.userId)?.display_name || "Player",
      country: profiles.get(r.userId)?.country ?? null,
      bestScore: r.bestScore,
      gamesPlayed: r.gamesPlayed,
      isYou: !!caller && r.userId === caller.id,
    })),
    signedIn: !!caller,
    yourBest: callerIdx >= 0 ? ranked[callerIdx].bestScore : null,
    yourRank: callerIdx >= 0 ? callerIdx + 1 : null,
    yourGamesPlayed: callerIdx >= 0 ? ranked[callerIdx].gamesPlayed : null,
  });
}
