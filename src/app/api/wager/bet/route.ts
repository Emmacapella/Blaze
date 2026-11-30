import { NextResponse } from "next/server";
import { rateLimit } from "@/lib/rateLimit";
import { MAX_AUTO_CASHOUT_CENTS, MIN_AUTO_CASHOUT_CENTS } from "@/lib/wager/crash";
import {
  LIVE_GAMES, WAGER_GAMES, advanceBet, availableBalance, betView, ensureRounds, ensureSeeds, readJson, rpcError, wagerGuard,
  type BetRow, type WagerGame,
} from "@/lib/wager/server";
import { MAX_SEGMENTS, MIN_SEGMENTS, WHEEL_RISKS, type WheelRisk } from "@/lib/wager/wheel";

export const dynamic = "force-dynamic";

// POST /api/wager/bet — the client sends only a game, a stake, an idempotency
// key and the player's own inputs. Identity, limits, balance, outcome, payout
// and timing are all decided here / in the place_bet() database function.
export async function POST(req: Request) {
  const arrivedAt = Date.now();
  const guard = await wagerGuard(req);
  if (!guard.ok) return guard.res;
  const { svc, user, settings } = guard.g;

  const rl = rateLimit(`wager:bet:${user.id}`, 20, 10_000);
  if (!rl.ok) return NextResponse.json({ error: "Too many requests", retryAfterSeconds: rl.retryAfterSec }, { status: 429 });

  const body = await readJson(req);
  if (!body) return NextResponse.json({ error: "Invalid request" }, { status: 400 });

  const game = body.game as WagerGame;
  if (!WAGER_GAMES.includes(game)) return NextResponse.json({ error: "Unknown game" }, { status: 400 });
  if (!LIVE_GAMES.includes(game)) return NextResponse.json({ error: "This game is not available yet" }, { status: 400 });

  const stake = body.stake;
  if (typeof stake !== "number" || !Number.isInteger(stake) || stake < settings.minStake || stake > settings.maxStake) {
    return NextResponse.json({ error: `Stake must be a whole number between ${settings.minStake} and ${settings.maxStake}` }, { status: 400 });
  }

  const idem = body.idempotencyKey;
  if (typeof idem !== "string" || !/^[A-Za-z0-9_-]{16,64}$/.test(idem)) {
    return NextResponse.json({ error: "Invalid idempotency key" }, { status: 400 });
  }

  // Game inputs -> normalised params (integers only).
  const params: Record<string, unknown> = {};
  if (game === "crash") {
    const p = (body.params ?? {}) as Record<string, unknown>;
    // Side Bet slot (migration-012): 'main' (default) or 'side', carried
    // in bets.params. Anything else is rejected here; place_crash_bet
    // re-validates server-side.
    if (p.slot !== undefined && p.slot !== null && p.slot !== "") {
      if (p.slot !== "main" && p.slot !== "side") {
        return NextResponse.json({ error: "Invalid bet slot" }, { status: 400 });
      }
      params.slot = p.slot;
    }
    if (p.autoCashout !== undefined && p.autoCashout !== null && p.autoCashout !== "") {
      const x = Number(p.autoCashout);
      const cents = Math.round(x * 100);
      if (!Number.isFinite(x) || cents < MIN_AUTO_CASHOUT_CENTS || cents > MAX_AUTO_CASHOUT_CENTS) {
        return NextResponse.json({ error: "Auto cash-out must be between 1.01x and 100000x" }, { status: 400 });
      }
      params.autoCashoutCents = cents;
    }
  }
  if (game === "wheel") {
    const p = (body.params ?? {}) as Record<string, unknown>;
    const segments = p.segments;
    if (typeof segments !== "number" || !Number.isInteger(segments) || segments < MIN_SEGMENTS || segments > MAX_SEGMENTS) {
      return NextResponse.json({ error: `Segments must be a whole number between ${MIN_SEGMENTS} and ${MAX_SEGMENTS}` }, { status: 400 });
    }
    if (typeof p.risk !== "string" || !WHEEL_RISKS.includes(p.risk as WheelRisk)) {
      return NextResponse.json({ error: "Risk must be low, medium or high" }, { status: 400 });
    }
    params.segments = segments;
    params.risk = p.risk;
  }

  await ensureSeeds(svc, user.id);

  // Crash bets land on the SHARED round schedule: the place_crash_bet()
  // function resolves the bettable round, debits and inserts atomically.
  // A player may hold the flying round's bet AND the next round's bet.
  if (game === "crash") {
    await ensureRounds(svc, settings);
    const { data, error } = await svc.rpc("place_crash_bet", {
      p_user: user.id, p_stake: stake, p_idem: idem, p_params: params,
    });
    if (error || !data) return rpcError(error?.message);
    const out = data as { status: "created" | "replayed" | "active_exists"; bet: BetRow; round: number | null };
    if (out.status === "active_exists") {
      return NextResponse.json(
        { error: "You already have a bet on that round", bet: betView(out.bet), round: out.round, balance: await availableBalance(svc, user.id) },
        { status: 409 },
      );
    }
    // A replayed bet may belong to a round whose time has come: finalise it.
    const settledBet = out.status === "replayed"
      ? await advanceBet(svc, out.bet, settings, { nowMs: arrivedAt })
      : out.bet;
    return NextResponse.json({
      bet: betView(settledBet),
      round: out.round,
      balance: await availableBalance(svc, user.id),
      serverNow: Date.now(),
    });
  }

  let bet: BetRow | null = null;
  for (let attempt = 0; attempt < 2 && !bet; attempt++) {
    const { data, error } = await svc.rpc("place_bet", {
      p_user: user.id, p_game: game, p_stake: stake, p_idem: idem, p_params: params,
    });
    if (error || !data) return rpcError(error?.message);
    const out = data as { status: "created" | "replayed" | "active_exists"; bet: BetRow };
    if (out.status !== "active_exists") { bet = out.bet; break; }
    // An older round is still open: finalise it if its time has come, then retry once.
    const settled = await advanceBet(svc, out.bet, settings, { nowMs: arrivedAt });
    if (settled.state === "placed" || attempt === 1) {
      return NextResponse.json(
        { error: "You already have a round in progress", bet: betView(settled), balance: await availableBalance(svc, user.id) },
        { status: 409 },
      );
    }
  }
  if (!bet) return NextResponse.json({ error: "Could not place bet" }, { status: 500 });

  // Debit has committed. Instant busts (crash point 1.00x) settle right away.
  bet = await advanceBet(svc, bet, settings, { nowMs: arrivedAt });

  return NextResponse.json({
    bet: betView(bet),
    balance: await availableBalance(svc, user.id),
    serverNow: Date.now(),
  });
}
