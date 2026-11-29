import { NextResponse } from "next/server";
import { LIVE_GAMES, advanceBet, availableBalance, betView, wagerGuard, type BetRow, type WagerGame } from "@/lib/wager/server";

export const dynamic = "force-dynamic";

// GET /api/wager/state?game=crash — the player's open round (finalised lazily
// if its outcome point has passed), their Available balance, the stake limits
// and the server clock. This is what the Crash screen polls while a round runs.
export async function GET(req: Request) {
  const arrivedAt = Date.now();
  const guard = await wagerGuard(req, { allowWhenDisabled: true });
  if (!guard.ok) return guard.res;
  const { svc, user, settings } = guard.g;
  const game = new URL(req.url).searchParams.get("game") as WagerGame;
  if (!LIVE_GAMES.includes(game)) return NextResponse.json({ error: "Unknown game" }, { status: 400 });

  const { data } = await svc.from("bets").select("*").eq("user_id", user.id).eq("game", game).eq("state", "placed").maybeSingle();
  let bet: BetRow | null = (data as BetRow | null) ?? null;
  if (bet) bet = await advanceBet(svc, bet, settings, { nowMs: arrivedAt });
  return NextResponse.json({
    bet: bet ? betView(bet) : null,
    balance: await availableBalance(svc, user.id),
    limits: { minStake: settings.minStake, maxStake: settings.maxStake, maxPayout: settings.maxPayoutPoints },
    serverNow: Date.now(),
  });
}
