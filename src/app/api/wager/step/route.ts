import { NextResponse } from "next/server";
import { rateLimit } from "@/lib/rateLimit";
import { availableBalance, hiloBetView, readJson, stepHiloBet, wagerGuard, type BetRow } from "@/lib/wager/server";
import type { HiloAction } from "@/lib/wager/hilo";

export const dynamic = "force-dynamic";

// POST /api/wager/step {betId, params:{action:"higher"|"lower"|"skip"}}
// Hi-Lo progression. The next card is drawn SERVER-SIDE from the bet's
// seed + nonce + card index (see stepHiloBet); the client sends only the
// action. Kill switch blocks this route (default guard) — cashing out an
// already-live round stays possible via /api/wager/cashout.
export async function POST(req: Request) {
  const guard = await wagerGuard(req);
  if (!guard.ok) return guard.res;
  const { svc, user, settings } = guard.g;
  const rl = rateLimit(`wager:step:${user.id}`, 60, 10_000);
  if (!rl.ok) return NextResponse.json({ error: "Too many requests", retryAfterSeconds: rl.retryAfterSec }, { status: 429 });

  const body = await readJson(req);
  const betId = typeof body?.betId === "string" ? body.betId : "";
  if (!/^[0-9a-f-]{36}$/i.test(betId)) return NextResponse.json({ error: "Invalid bet" }, { status: 400 });
  const params = (body?.params ?? {}) as Record<string, unknown>;
  const action = params.action as HiloAction;
  if (action !== "higher" && action !== "lower" && action !== "skip") {
    return NextResponse.json({ error: "Invalid action" }, { status: 400 });
  }

  // Ownership is enforced by the user_id filter — never by a client claim.
  const { data } = await svc.from("bets").select("*").eq("id", betId).eq("user_id", user.id).maybeSingle();
  if (!data) return NextResponse.json({ error: "Bet not found" }, { status: 404 });
  const bet = data as BetRow;
  if (bet.game !== "hi_lo") return NextResponse.json({ error: "This game does not take steps" }, { status: 400 });
  if (bet.state !== "placed") {
    return NextResponse.json({ bet: hiloBetView(bet), balance: await availableBalance(svc, user.id), serverNow: Date.now() });
  }

  const stepped = await stepHiloBet(svc, bet, action, settings);
  return NextResponse.json({ bet: hiloBetView(stepped), balance: await availableBalance(svc, user.id), serverNow: Date.now() });
}
