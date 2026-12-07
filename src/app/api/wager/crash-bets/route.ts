import { NextResponse } from "next/server";
import { wagerGuard } from "@/lib/wager/server";
import { testUserIds } from "@/lib/test-accounts";

export const dynamic = "force-dynamic";

// GET /api/wager/crash-bets — the public bet tables under the Crash game
// (BC.Game arrangement): the all-players History and the High Roller
// board, plus the single biggest win for the banner. Display names only —
// the same exposure as the live round feed. Settled bets only.
type Row = {
  user_id: string;
  stake_points: number; payout_points: number; state: string;
  round_id: number | null; created_at: string;
  result: { cashedOutAt?: number | null; crashPoint?: number; reason?: string } | null;
  profiles: { display_name: string } | null;
};

function view(r: Row, crashByRound: Map<number, number>) {
  return {
    name: r.profiles?.display_name ?? "Player",
    roundNumber: r.round_id,
    stake: r.stake_points,
    payout: r.payout_points,
    profit: r.payout_points - r.stake_points,
    state: r.state,
    multiplier: r.result?.cashedOutAt ?? null,
    // Max-win ruling (7 Dec 2026): same flag as the state feed — the tables
    // render "Max win" instead of the cap multiplier for these rows.
    maxWin: r.result?.reason === "cap",
    // C1 (Security Review, 3 Dec 2026): the crash point comes ONLY from
    // the rounds table, and only for rounds that have already crashed
    // (the map is built that way) — NEVER from the bet's stored result,
    // which for a bet cashed out early on a still-flying round would
    // leak where that round is going to crash.
    crashPoint: r.round_id != null ? crashByRound.get(r.round_id) ?? null : null,
    at: r.created_at,
  };
}

export async function GET(req: Request) {
  const guard = await wagerGuard(req, { allowWhenDisabled: true });
  if (!guard.ok) return guard.res;
  const { svc } = guard.g;
  const nowMs = Date.now();

  // Crash points for the rounds these rows belong to — crashed rounds
  // only (crashed_at <= now). Rounds still flying contribute nothing,
  // so their crash point cannot leak through the tables (C1).
  const crashPointsFor = async (rows: Row[]): Promise<Map<number, number>> => {
    const ids = Array.from(new Set(rows.map((r) => r.round_id).filter((x): x is number => typeof x === "number")));
    const map = new Map<number, number>();
    if (ids.length === 0) return map;
    const { data: rounds } = await svc.from("crash_rounds")
      .select("round_number, crash_cents, crashed_at").in("round_number", ids);
    for (const r of (rounds ?? []) as Array<{ round_number: number; crash_cents: number; crashed_at: string }>) {
      if (Date.parse(r.crashed_at) <= nowMs) map.set(r.round_number, r.crash_cents / 100);
    }
    return map;
  };

  const sel = "user_id, stake_points, payout_points, state, round_id, created_at, result, profiles(display_name)";
  // Internal/test accounts (migration-020) never appear in public bet
  // tables — filtered at read time, user_id never leaves the route.
  const testIds = await testUserIds(svc);
  const pub = (rows: Row[]) => rows.filter((r) => !testIds.has(r.user_id));

  // ?round=N — the per-round bets leaderboard for the round detail modal
  // (Batch B item 3): settled bets for that one round only, biggest
  // payout first (busted bets pay 0, so they sort last). Display names
  // only — never user ids or emails.
  const roundParam = new URL(req.url).searchParams.get("round");
  if (roundParam !== null) {
    if (!/^\d+$/.test(roundParam) || Number(roundParam) <= 0) {
      return NextResponse.json({ error: "Invalid round" }, { status: 400 });
    }
    const { data: roundBets } = await svc.from("bets").select(sel)
      .eq("game", "crash").eq("round_id", Number(roundParam))
      .in("state", ["cashed_out", "busted"])
      .order("payout_points", { ascending: false }).limit(100);
    const rows = pub((roundBets ?? []) as unknown as Row[]);
    const crashByRound = await crashPointsFor(rows);
    return NextResponse.json({
      round: Number(roundParam),
      bets: rows.map((r) => view(r, crashByRound)),
      serverNow: Date.now(),
    });
  }

  const { data: recent } = await svc.from("bets").select(sel)
    .eq("game", "crash").in("state", ["cashed_out", "busted"])
    .order("created_at", { ascending: false }).limit(40);

  const { data: top } = await svc.from("bets").select(sel)
    .eq("game", "crash").eq("state", "cashed_out").gt("payout_points", 0)
    .order("payout_points", { ascending: false }).limit(30);

  const recentRows = pub((recent ?? []) as unknown as Row[]);
  const topRows = pub((top ?? []) as unknown as Row[]);
  const crashByRound = await crashPointsFor([...recentRows, ...topRows]);
  const rows = recentRows.map((r) => view(r, crashByRound));
  const highRollers = topRows.map((r) => view(r, crashByRound));

  return NextResponse.json({
    history: rows,
    highRollers,
    biggestWin: highRollers[0] ?? null,
    serverNow: Date.now(),
  });
}
