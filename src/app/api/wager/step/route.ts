import { NextResponse } from "next/server";
import { rateLimit } from "@/lib/rateLimit";
import { isCoinSide } from "@/lib/wager/coinflip";
import {
  advanceBet, availableBalance, betView, readJson, stepCoinFlip, wagerGuard, type BetRow,
} from "@/lib/wager/server";

export const dynamic = "force-dynamic";

// POST /api/wager/step {betId, params:{choice}} — Coin Flip progression
// (Hi-Lo ships in its own change-set). The client sends only the bet id and
// its call for the next flip; the flip itself is derived server-side from
// the bet's stored seed + nonce + round (the series step). The kill switch
// blocks steps (default guard) but never cash-outs.
export async function POST(req: Request) {
  const guard = await wagerGuard(req);
  if (!guard.ok) return guard.res;
  const { svc, user, settings } = guard.g;
  const rl = rateLimit(`wager:step:${user.id}`, 30, 10_000);
  if (!rl.ok) return NextResponse.json({ error: "Too many requests", retryAfterSeconds: rl.retryAfterSec }, { status: 429 });

  const body = await readJson(req);
  const betId = typeof body?.betId === "string" ? body.betId : "";
  if (!/^[0-9a-f-]{36}$/i.test(betId)) return NextResponse.json({ error: "Invalid bet" }, { status: 400 });
  const choice = (body?.params as Record<string, unknown> | undefined)?.choice;
  if (!isCoinSide(choice)) return NextResponse.json({ error: "Pick heads or tails" }, { status: 400 });

  // Ownership is enforced by the user_id filter — never by a client claim.
  const { data } = await svc.from("bets").select("*").eq("id", betId).eq("user_id", user.id).maybeSingle();
  if (!data) return NextResponse.json({ error: "Bet not found" }, { status: 404 });
  const bet = data as BetRow;
  if (bet.game !== "coin_flip") return NextResponse.json({ error: "This game does not take steps" }, { status: 400 });
  if (bet.state !== "placed") {
    return NextResponse.json({ bet: betView(bet), balance: await availableBalance(svc, user.id), serverNow: Date.now() });
  }
  // A bet whose flip 0 was never resolved (interrupted placement) resolves
  // it from its stored placement call first; this request's call is the
  // NEXT flip only when a live series already exists.
  const hasLive = !!bet.result;
  const stepped = hasLive
    ? await stepCoinFlip(svc, bet, choice, settings)
    : await advanceBet(svc, bet, settings, { nowMs: Date.now() });
  return NextResponse.json({ bet: betView(stepped), balance: await availableBalance(svc, user.id), serverNow: Date.now() });
}
