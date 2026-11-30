import { NextResponse } from "next/server";
import { rateLimit } from "@/lib/rateLimit";
import { isCoinSide } from "@/lib/wager/coinflip";
import { TOWER_DIFFICULTIES, isTowerDifficulty } from "@/lib/wager/tower";
import {
  advanceBet, availableBalance, betView, readJson, stepCoinFlip, stepTower, towerLiveOf, wagerGuard, type BetRow,
} from "@/lib/wager/server";

export const dynamic = "force-dynamic";

// POST /api/wager/step — step games. Coin Flip: {betId, params:{choice}}.
// Tower Legend: {betId, params:{tile}} — the tile index within the CURRENT
// floor's row; that floor's traps are derived server-side from the bet's
// stored seed + nonce + floor. The kill switch blocks steps (default
// guard) but never cash-outs.
export async function POST(req: Request) {
  const guard = await wagerGuard(req);
  if (!guard.ok) return guard.res;
  const { svc, user, settings } = guard.g;
  const rl = rateLimit(`wager:step:${user.id}`, 30, 10_000);
  if (!rl.ok) return NextResponse.json({ error: "Too many requests", retryAfterSeconds: rl.retryAfterSec }, { status: 429 });

  const body = await readJson(req);
  const betId = typeof body?.betId === "string" ? body.betId : "";
  if (!/^[0-9a-f-]{36}$/i.test(betId)) return NextResponse.json({ error: "Invalid bet" }, { status: 400 });

  const { data } = await svc.from("bets").select("*").eq("id", betId).eq("user_id", user.id).maybeSingle();
  if (!data) return NextResponse.json({ error: "Bet not found" }, { status: 404 });
  const bet = data as BetRow;

  if (bet.game === "tower_legend") {
    const tile = (body?.params as Record<string, unknown> | undefined)?.tile;
    const diffRaw = (bet.params as Record<string, unknown>)?.difficulty;
    const diff = isTowerDifficulty(diffRaw) ? diffRaw : towerLiveOf(bet)?.difficulty;
    if (!diff) return NextResponse.json({ error: "Invalid difficulty" }, { status: 400 });
    const tiles = TOWER_DIFFICULTIES[diff].tiles;
    if (typeof tile !== "number" || !Number.isInteger(tile) || tile < 0 || tile >= tiles) {
      return NextResponse.json({ error: `Pick a tile between 0 and ${tiles - 1}` }, { status: 400 });
    }
    if (bet.state !== "placed") {
      return NextResponse.json({ bet: betView(bet), balance: await availableBalance(svc, user.id), serverNow: Date.now() });
    }
    const stepped = await stepTower(svc, bet, tile, settings);
    return NextResponse.json({ bet: betView(stepped), balance: await availableBalance(svc, user.id), serverNow: Date.now() });
  }

  const choice = (body?.params as Record<string, unknown> | undefined)?.choice;
  if (!isCoinSide(choice)) return NextResponse.json({ error: "Pick heads or tails" }, { status: 400 });
  if (bet.game !== "coin_flip") return NextResponse.json({ error: "This game does not take steps" }, { status: 400 });
  if (bet.state !== "placed") {
    return NextResponse.json({ bet: betView(bet), balance: await availableBalance(svc, user.id), serverNow: Date.now() });
  }
  const hasLive = !!bet.result;
  const stepped = hasLive
    ? await stepCoinFlip(svc, bet, choice, settings)
    : await advanceBet(svc, bet, settings, { nowMs: Date.now() });
  return NextResponse.json({ bet: betView(stepped), balance: await availableBalance(svc, user.id), serverNow: Date.now() });
}
