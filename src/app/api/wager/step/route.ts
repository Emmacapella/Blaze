import { NextResponse } from "next/server";
import { rateLimit } from "@/lib/rateLimit";
import { isCoinSide } from "@/lib/wager/coinflip";
import { TILES } from "@/lib/wager/mines";
import { TOWER_DIFFICULTIES, isTowerDifficulty } from "@/lib/wager/tower";
import {
  advanceBet, availableBalance, betView, readJson, stepCoinFlip, stepHiLo, stepMines, stepTower, towerLiveOf, wagerGuard, type BetRow,
} from "@/lib/wager/server";

export const dynamic = "force-dynamic";

// POST /api/wager/step {betId, params} — step games' progression:
//   coin_flip: params:{choice} — the player's call for the next flip.
//   mines:     params:{tile}   — the tile (0..24) the player picks.
//   tower_legend: params:{tile} — the tile within the CURRENT floor's row;
//              that floor's traps are derived server-side (seed+nonce+floor).
//   hi_lo:     params:{action} — "higher" | "lower" | "skip"; the next
//              card is drawn server-side (seed+nonce+draw counter).
// The client sends only the bet id and its own input; every outcome is
// derived server-side from the bet's stored seed + nonce / stored board.
// The kill switch blocks steps (default guard) but never cash-outs.
export async function POST(req: Request) {
  const guard = await wagerGuard(req);
  if (!guard.ok) return guard.res;
  const { svc, user, settings } = guard.g;
  const rl = await rateLimit(`wager:step:${user.id}`, 30, 10_000);
  if (!rl.ok) return NextResponse.json({ error: "Too many requests", retryAfterSeconds: rl.retryAfterSec }, { status: 429 });

  const body = await readJson(req);
  const betId = typeof body?.betId === "string" ? body.betId : "";
  if (!/^[0-9a-f-]{36}$/i.test(betId)) return NextResponse.json({ error: "Invalid bet" }, { status: 400 });
  const params = (body?.params ?? {}) as Record<string, unknown>;

  // Ownership is enforced by the user_id filter — never by a client claim.
  const { data } = await svc.from("bets").select("*").eq("id", betId).eq("user_id", user.id).maybeSingle();
  if (!data) return NextResponse.json({ error: "Bet not found" }, { status: 404 });
  const bet = data as BetRow;
  if (bet.state !== "placed") {
    return NextResponse.json({ bet: betView(bet), balance: await availableBalance(svc, user.id), serverNow: Date.now() });
  }

  if (bet.game === "tower_legend") {
    const diffRaw = (bet.params as Record<string, unknown>)?.difficulty;
    const diff = isTowerDifficulty(diffRaw) ? diffRaw : towerLiveOf(bet)?.difficulty;
    if (!diff) return NextResponse.json({ error: "Invalid difficulty" }, { status: 400 });
    const tiles = TOWER_DIFFICULTIES[diff].tiles;
    const tile = params.tile;
    if (typeof tile !== "number" || !Number.isInteger(tile) || tile < 0 || tile >= tiles) {
      return NextResponse.json({ error: `Pick a tile between 0 and ${tiles - 1}` }, { status: 400 });
    }
    const stepped = await stepTower(svc, bet, tile, settings);
    return NextResponse.json({ bet: betView(stepped), balance: await availableBalance(svc, user.id), serverNow: Date.now() });
  }

  if (bet.game === "mines") {
    const tile = params.tile;
    if (typeof tile !== "number" || !Number.isInteger(tile) || tile < 0 || tile >= TILES) {
      return NextResponse.json({ error: "Pick a tile between 0 and 24" }, { status: 400 });
    }
    // Already-revealed tile -> 400 (the stored picks are server-side state;
    // a tile the player already picked safe can never be picked again).
    const live = bet.result as unknown as { picks?: unknown } | null;
    if (Array.isArray(live?.picks) && (live.picks as number[]).includes(tile)) {
      return NextResponse.json({ error: "That tile is already revealed" }, { status: 400 });
    }
    const stepped = await stepMines(svc, bet, tile, settings);
    return NextResponse.json({ bet: betView(stepped), balance: await availableBalance(svc, user.id), serverNow: Date.now() });
  }

  if (bet.game === "hi_lo") {
    const action = params.action;
    if (action !== "higher" && action !== "lower" && action !== "skip") {
      return NextResponse.json({ error: "Pick higher, lower or skip" }, { status: 400 });
    }
    // Skip cap (admin setting; stepHiLo enforces it server-side too —
    // this pre-check is only the player-facing message, Mines pattern).
    if (action === "skip") {
      const live = bet.result as unknown as { skips?: unknown } | null;
      const skips = typeof live?.skips === "number" ? live.skips : 0;
      if (skips >= settings.hiloMaxSkips) {
        return NextResponse.json({ error: `No skips left in this round (max ${settings.hiloMaxSkips}) — make a guess` }, { status: 400 });
      }
    }
    const stepped = await stepHiLo(svc, bet, action, settings);
    return NextResponse.json({ bet: betView(stepped), balance: await availableBalance(svc, user.id), serverNow: Date.now() });
  }

  if (bet.game !== "coin_flip") return NextResponse.json({ error: "This game does not take steps" }, { status: 400 });
  const choice = params.choice;
  if (!isCoinSide(choice)) return NextResponse.json({ error: "Pick heads or tails" }, { status: 400 });

  // A bet whose flip 0 was never resolved (interrupted placement) resolves
  // it from its stored placement call first; this request's call is the
  // NEXT flip only when a live series already exists.
  const hasLive = !!bet.result;
  const stepped = hasLive
    ? await stepCoinFlip(svc, bet, choice, settings)
    : await advanceBet(svc, bet, settings, { nowMs: Date.now() });
  return NextResponse.json({ bet: betView(stepped), balance: await availableBalance(svc, user.id), serverNow: Date.now() });
}
