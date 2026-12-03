import { NextResponse } from "next/server";
import { wagerGuard } from "@/lib/wager/server";
import { testUserIds } from "@/lib/test-accounts";

export const dynamic = "force-dynamic";

// GET /api/wager/double-bets — public bet tables for Double, mirroring
// crash-bets: ?round=N gives that round's settled bets (biggest payout
// first) for the round-detail modal; otherwise the settled History feed
// and the High Roller board. Display names only.
type Row = {
  user_id: string;
  stake_points: number; payout_points: number; state: string;
  double_round_id: number | null; created_at: string;
  params: { color?: string } | null;
  result: { resultValue?: number; multiplier?: number } | null;
  profiles: { display_name: string } | null;
};

function view(r: Row) {
  return {
    name: r.profiles?.display_name ?? "Player",
    roundNumber: r.double_round_id,
    stake: r.stake_points, payout: r.payout_points,
    profit: r.payout_points - r.stake_points,
    state: r.state, color: r.params?.color ?? null,
    resultValue: r.result?.resultValue ?? null,
    multiplier: r.result?.multiplier ?? null,
    at: r.created_at,
  };
}

export async function GET(req: Request) {
  const guard = await wagerGuard(req, { allowWhenDisabled: true });
  if (!guard.ok) return guard.res;
  const { svc } = guard.g;
  const sel = "user_id, stake_points, payout_points, state, double_round_id, created_at, params, result, profiles(display_name)";
  // Internal/test accounts (migration-020) never appear in public bet
  // tables — filtered at read time, user_id never leaves the route.
  const testIds = await testUserIds(svc);
  const pub = (rows: Row[]) => rows.filter((r) => !testIds.has(r.user_id));

  const roundParam = new URL(req.url).searchParams.get("round");
  if (roundParam !== null) {
    if (!/^\d+$/.test(roundParam) || Number(roundParam) <= 0) {
      return NextResponse.json({ error: "Invalid round" }, { status: 400 });
    }
    const { data } = await svc.from("bets").select(sel)
      .eq("game", "double").eq("double_round_id", Number(roundParam))
      .in("state", ["cashed_out", "busted"])
      .order("payout_points", { ascending: false }).limit(100);
    return NextResponse.json({ round: Number(roundParam), bets: pub((data ?? []) as unknown as Row[]).map(view), serverNow: Date.now() });
  }

  const { data: recent } = await svc.from("bets").select(sel)
    .eq("game", "double").in("state", ["cashed_out", "busted"])
    .order("created_at", { ascending: false }).limit(40);
  const { data: top } = await svc.from("bets").select(sel)
    .eq("game", "double").eq("state", "cashed_out").gt("payout_points", 0)
    .order("payout_points", { ascending: false }).limit(30);
  const highRollers = pub((top ?? []) as unknown as Row[]).map(view);
  return NextResponse.json({
    history: pub((recent ?? []) as unknown as Row[]).map(view),
    highRollers, biggestWin: highRollers[0] ?? null, serverNow: Date.now(),
  });
}
