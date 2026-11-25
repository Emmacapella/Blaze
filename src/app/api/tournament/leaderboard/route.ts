import { NextResponse } from "next/server";
import { createServiceSupabase } from "@/lib/supabase";
import { userFromToken } from "@/lib/accounts";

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

// The leaderboard is computed entirely on the server from validated
// game_scores. The client never supplies scores, totals, or a user id.
// Identity for "your rank" comes ONLY from the Bearer token.
export async function GET(req: Request) {
  const svc = createServiceSupabase();
  if (!svc) return NextResponse.json({ error: "Not configured" }, { status: 503 });

  const { start, end } = currentWeek();

  // Fetch this week's validated scores (paged, in case a week gets busy).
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
    if (error) return NextResponse.json({ error: "Could not load leaderboard" }, { status: 500 });
    rows.push(...((data ?? []) as ScoreRow[]));
    if (!data || data.length < PAGE) break;
  }

  // Aggregate: total score + games played per user, across all games.
  const byUser = new Map<string, { totalScore: number; gamesPlayed: number }>();
  for (const r of rows) {
    const cur = byUser.get(r.user_id) ?? { totalScore: 0, gamesPlayed: 0 };
    cur.totalScore += r.score;
    cur.gamesPlayed += 1;
    byUser.set(r.user_id, cur);
  }
  const ranked = [...byUser.entries()]
    .map(([userId, v]) => ({ userId, ...v }))
    .sort((a, b) => b.totalScore - a.totalScore || b.gamesPlayed - a.gamesPlayed || a.userId.localeCompare(b.userId));

  const top = ranked.slice(0, 20);

  // Optional caller identity — only from the verified Bearer token.
  const auth = req.headers.get("authorization") ?? "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  const caller = token ? await userFromToken(svc, token) : null;
  const callerIdx = caller ? ranked.findIndex(r => r.userId === caller.id) : -1;

  // Profiles for everyone we are about to name: top 20 + caller if outside.
  const ids = new Set(top.map(r => r.userId));
  if (caller && callerIdx >= 20) ids.add(caller.id);
  const profiles = new Map<string, { display_name: string | null; country: string | null }>();
  if (ids.size > 0) {
    const { data } = await svc.from("profiles").select("id, display_name, country").in("id", [...ids]);
    for (const p of data ?? []) profiles.set(p.id, { display_name: p.display_name, country: p.country });
  }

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
        totalScore: ranked[callerIdx].totalScore,
        gamesPlayed: ranked[callerIdx].gamesPlayed,
        displayName: profiles.get(caller.id)?.display_name || "Player",
        country: profiles.get(caller.id)?.country ?? null,
      }
    : null;

  return NextResponse.json({
    weekStart: start.toISOString(),
    weekEnd: end.toISOString(),
    leaderboard,
    you,
    signedIn: !!caller,
  });
}
