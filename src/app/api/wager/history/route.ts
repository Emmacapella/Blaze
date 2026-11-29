import { NextResponse } from "next/server";
import { advanceBet, availableBalance, betView, wagerGuard, type BetRow } from "@/lib/wager/server";

export const dynamic = "force-dynamic";

// GET /api/wager/history — latest 50 bets with the verification fields:
// game, stake, payout, nonce, client seed, server seed hash (as at bet time),
// the revealed server seed (only once that seed has been rotated out) and the
// derived result. A live round's result is never included.
export async function GET(req: Request) {
  const arrivedAt = Date.now();
  const guard = await wagerGuard(req, { allowWhenDisabled: true });
  if (!guard.ok) return guard.res;
  const { svc, user, settings } = guard.g;

  const { data } = await svc.from("bets").select("*").eq("user_id", user.id)
    .order("created_at", { ascending: false }).limit(50);
  let bets = (data ?? []) as BetRow[];
  // Finalise any open round whose outcome point has passed (disconnect case).
  bets = await Promise.all(bets.map((b) => (b.state === "placed" ? advanceBet(svc, b, settings, { nowMs: arrivedAt }) : b)));

  const seedIds = Array.from(new Set(bets.map((b) => b.seed_id)));
  const revealed = new Map<string, string | null>();
  if (seedIds.length) {
    const { data: seeds } = await svc.from("user_seeds").select("id, revealed_server_seed").in("id", seedIds);
    for (const s of seeds ?? []) revealed.set(s.id as string, (s.revealed_server_seed as string | null) ?? null);
  }
  return NextResponse.json({
    bets: bets.map((b) => betView(b, revealed.get(b.seed_id) ?? null)),
    balance: await availableBalance(svc, user.id),
  });
}
