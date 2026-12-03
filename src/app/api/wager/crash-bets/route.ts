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
  result: { cashedOutAt?: number | null; crashPoint?: number } | null;
  profiles: { display_name: string } | null;
};

function view(r: Row) {
  return {
    name: r.profiles?.display_name ?? "Player",
    roundNumber: r.round_id,
    stake: r.stake_points,
    payout: r.payout_points,
    profit: r.payout_points - r.stake_points,
    state: r.state,
    multiplier: r.result?.cashedOutAt ?? null,
    crashPoint: r.result?.crashPoint ?? null,
    at: r.created_at,
  };
}

export async function GET(req: Request) {
  const guard = await wagerGuard(req, { allowWhenDisabled: true });
  if (!guard.ok) return guard.res;
  const { svc } = guard.g;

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
    return NextResponse.json({
      round: Number(roundParam),
      bets: pub((roundBets ?? []) as unknown as Row[]).map(view),
      serverNow: Date.now(),
    });
  }

  const { data: recent } = await svc.from("bets").select(sel)
    .eq("game", "crash").in("state", ["cashed_out", "busted"])
    .order("created_at", { ascending: false }).limit(40);

  const { data: top } = await svc.from("bets").select(sel)
    .eq("game", "crash").eq("state", "cashed_out").gt("payout_points", 0)
    .order("payout_points", { ascending: false }).limit(30);

  const rows = pub((recent ?? []) as unknown as Row[]).map(view);
  const highRollers = pub((top ?? []) as unknown as Row[]).map(view);

  return NextResponse.json({
    history: rows,
    highRollers,
    biggestWin: highRollers[0] ?? null,
    serverNow: Date.now(),
  });
}
