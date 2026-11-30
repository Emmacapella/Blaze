import { NextResponse } from "next/server";
import { rateLimit } from "@/lib/rateLimit";
import { advanceBet, availableBalance, betView, hiloBetView, readJson, wagerGuard, type BetRow } from "@/lib/wager/server";

export const dynamic = "force-dynamic";

// POST /api/wager/cashout {betId}. The multiplier is computed from SERVER time
// at the moment this request arrived — never from anything the client shows.
export async function POST(req: Request) {
  const arrivedAt = Date.now(); // captured before any await: auth latency must not cost the player
  const guard = await wagerGuard(req, { allowWhenDisabled: true });
  if (!guard.ok) return guard.res;
  const { svc, user, settings } = guard.g;
  const rl = rateLimit(`wager:cashout:${user.id}`, 30, 10_000);
  if (!rl.ok) return NextResponse.json({ error: "Too many requests", retryAfterSeconds: rl.retryAfterSec }, { status: 429 });

  const body = await readJson(req);
  const betId = typeof body?.betId === "string" ? body.betId : "";
  if (!/^[0-9a-f-]{36}$/i.test(betId)) return NextResponse.json({ error: "Invalid bet" }, { status: 400 });

  // Ownership is enforced by the user_id filter — never by a client claim.
  const { data } = await svc.from("bets").select("*").eq("id", betId).eq("user_id", user.id).maybeSingle();
  if (!data) return NextResponse.json({ error: "Bet not found" }, { status: 404 });
  const bet = await advanceBet(svc, data as BetRow, settings, { cashout: true, nowMs: arrivedAt });
  // Hi-Lo: cash-out is only enabled after >= 1 correct guess. advanceBet
  // leaves the bet "placed" otherwise — say so plainly instead of
  // returning a confusing still-live bet as if it had cashed out.
  if (bet.game === "hi_lo") {
    if (bet.state === "placed") {
      return NextResponse.json(
        { error: "Make at least one correct guess before cashing out", bet: hiloBetView(bet), balance: await availableBalance(svc, user.id) },
        { status: 400 },
      );
    }
    return NextResponse.json({ bet: hiloBetView(bet), balance: await availableBalance(svc, user.id), serverNow: Date.now() });
  }
  return NextResponse.json({ bet: betView(bet), balance: await availableBalance(svc, user.id), serverNow: Date.now() });
}
