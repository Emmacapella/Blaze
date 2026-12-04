import { NextResponse } from "next/server";
import { rateLimit } from "@/lib/rateLimit";
import { MAX_AUTO_CASHOUT_CENTS, MIN_AUTO_CASHOUT_CENTS } from "@/lib/wager/crash";
import { MAX_TARGET_CENTS, MIN_TARGET_CENTS } from "@/lib/wager/limbo";
import { DEFAULT_MINES, isMinesCount } from "@/lib/wager/mines";
import { MAX_PAYOUT_CENTS as HD_MAX_CENTS, MIN_PAYOUT_CENTS as HD_MIN_CENTS, isHashDiceSide } from "@/lib/wager/hashdice";
import { isKenoRisk, validPicks } from "@/lib/wager/keno";
import { DICE_MAX_CHANCE, DICE_MIN_CHANCE, isDiceChance } from "@/lib/wager/dice";
import { isTowerDifficulty } from "@/lib/wager/tower";
import { MAX_SEGMENTS, MIN_SEGMENTS, WHEEL_RISKS, type WheelRisk } from "@/lib/wager/wheel";
import { isPlinkoMode, isPlinkoRows } from "@/lib/wager/plinko";
import {
  LEGACY_SEED_GAME, LIVE_GAMES, WAGER_GAMES, advanceBet, availableBalance, betView, ensureDoubleRounds, ensureRounds, ensureSeeds, isSeedGame, readJson, rpcError, wagerGuard,
  type BetRow, type WagerGame,
} from "@/lib/wager/server";

export const dynamic = "force-dynamic";

// POST /api/wager/bet — the client sends only a game, a stake, an idempotency
// key and the player's own inputs. Identity, limits, balance, outcome, payout
// and timing are all decided here / in the place_bet() database function.
export async function POST(req: Request) {
  const arrivedAt = Date.now();
  const guard = await wagerGuard(req);
  if (!guard.ok) return guard.res;
  const { svc, user, settings } = guard.g;

  const rl = await rateLimit(`wager:bet:${user.id}`, 20, 10_000);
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

  if (game === "dice") {
    // The player's Roll Under / Roll Over mode and integer win chance
    // (1-96%). The roll, the target and the payout are never taken from
    // the client — the server derives all three from the stored params.
    const p = (body.params ?? {}) as Record<string, unknown>;
    if (p.mode !== "under" && p.mode !== "over") {
      return NextResponse.json({ error: "Mode must be Roll Under or Roll Over" }, { status: 400 });
    }
    if (!isDiceChance(p.chance)) {
      return NextResponse.json({ error: `Win chance must be a whole percent between ${DICE_MIN_CHANCE} and ${DICE_MAX_CHANCE}` }, { status: 400 });
    }
    params.mode = p.mode;
    params.chance = p.chance;
  }

  if (game === "limbo") {
    // The player's target payout, normalised to integer cents. The client
    // sends params.targetCents (preferred) or params.target as a multiplier;
    // the roll and the payout are never taken from the client.
    const p = (body.params ?? {}) as Record<string, unknown>;
    let cents: number | null = null;
    if (typeof p.targetCents === "number") cents = p.targetCents;
    else if (p.target !== undefined && p.target !== null && p.target !== "") {
      const x = Number(p.target);
      if (Number.isFinite(x)) cents = Math.round(x * 100);
    }
    if (cents === null || !Number.isInteger(cents) || cents < MIN_TARGET_CENTS || cents > MAX_TARGET_CENTS) {
      return NextResponse.json({ error: "Payout target must be between 1.01x and 9999.99x" }, { status: 400 });
    }
    params.targetCents = cents;
  }

  if (game === "mines") {
    // The player's mine count (1..24, default 4). The board itself is
    // derived server-side at placement from the bet's seed + nonce and
    // stored only in the bet's server-side state — never sent back while
    // the bet is placed.
    const p = (body.params ?? {}) as Record<string, unknown>;
    const m = p.mines === undefined || p.mines === null ? DEFAULT_MINES : p.mines;
    if (!isMinesCount(m)) {
      return NextResponse.json({ error: "Mines must be a whole number between 1 and 24" }, { status: 400 });
    }
    params.mines = m;
  }

  if (game === "hash_dice") {
    // The player's chosen payout (integer cents, 1.01x-100x) and side.
    // The roll, the winning-number count and the payout are all
    // recomputed server-side at settlement; nothing else is trusted.
    const p = (body.params ?? {}) as Record<string, unknown>;
    let cents: number | null = null;
    if (typeof p.targetCents === "number") cents = p.targetCents;
    else if (p.target !== undefined && p.target !== null && p.target !== "") {
      const x = Number(p.target);
      if (Number.isFinite(x)) cents = Math.round(x * 100);
    }
    if (cents === null || !Number.isInteger(cents) || cents < HD_MIN_CENTS || cents > HD_MAX_CENTS) {
      return NextResponse.json({ error: "Payout must be between 1.01x and 100x" }, { status: 400 });
    }
    if (!isHashDiceSide(p.side)) {
      return NextResponse.json({ error: "Pick Low or High" }, { status: 400 });
    }
    params.targetCents = cents;
    params.side = p.side;
  }

  if (game === "keno") {
    // The player's picks (1–10 unique numbers, 1–40) and risk level.
    // The draw, the hit count and the payout are all recomputed
    // server-side at settlement; the client-sent picks are re-validated
    // here and again in advanceKenoBet — nothing else is trusted.
    const p = (body.params ?? {}) as Record<string, unknown>;
    const picks = validPicks(p.picks);
    if (!picks) {
      return NextResponse.json({ error: "Pick 1 to 10 different numbers between 1 and 40" }, { status: 400 });
    }
    if (!isKenoRisk(p.risk)) {
      return NextResponse.json({ error: "Pick a risk level: Low, Classic, Medium or High" }, { status: 400 });
    }
    params.picks = picks;
    params.risk = p.risk;
  }

  if (game === "tower_legend") {
    const p = (body.params ?? {}) as Record<string, unknown>;
    if (!isTowerDifficulty(p.difficulty)) {
      return NextResponse.json({ error: "Pick a difficulty: easy, medium, hard, extreme or nightmare" }, { status: 400 });
    }
    params.difficulty = p.difficulty;
  }

  if (game === "plinko") {
    // The player's mode (regular/high/nightmare, default regular) and row
    // count (8-16, default 12). The path, slot and payout are derived
    // server-side at settlement from the bet's seed + nonce and the
    // server-side multiplier table — nothing else is trusted.
    const p = (body.params ?? {}) as Record<string, unknown>;
    const mode = p.mode === undefined || p.mode === null || p.mode === "" ? "regular" : p.mode;
    if (!isPlinkoMode(mode)) {
      return NextResponse.json({ error: "Pick a mode: Regular, High or Nightmare" }, { status: 400 });
    }
    const rows = p.rows === undefined || p.rows === null ? 12 : p.rows;
    if (!isPlinkoRows(rows)) {
      return NextResponse.json({ error: "Rows must be a whole number between 8 and 16" }, { status: 400 });
    }
    params.mode = mode;
    params.rows = rows;
  }

  if (game === "coin_flip") {
    // The player's call for flip 0; later flips arrive via /api/wager/step.
    const p = (body.params ?? {}) as Record<string, unknown>;
    if (p.choice !== "heads" && p.choice !== "tails") {
      return NextResponse.json({ error: "Pick heads or tails" }, { status: 400 });
    }
    params.choice = p.choice;
  }

  if (game === "wheel") {
    // The player's segment count (10–50) and risk level. The position,
    // the layout and the payout are all recomputed server-side at
    // settlement (advanceWheelBet); the params are re-validated there
    // too — nothing else is trusted.
    const p = (body.params ?? {}) as Record<string, unknown>;
    if (typeof p.segments !== "number" || !Number.isInteger(p.segments) || p.segments < MIN_SEGMENTS || p.segments > MAX_SEGMENTS) {
      return NextResponse.json({ error: `Segments must be a whole number between ${MIN_SEGMENTS} and ${MAX_SEGMENTS}` }, { status: 400 });
    }
    if (!WHEEL_RISKS.includes(p.risk as WheelRisk)) {
      return NextResponse.json({ error: "Pick a risk level: Low, Medium or High" }, { status: 400 });
    }
    params.segments = p.segments;
    params.risk = p.risk;
  }

  if (game === "double") {
    const p = (body.params ?? {}) as Record<string, unknown>;
    if (p.color !== "red" && p.color !== "black" && p.color !== "diamond") {
      return NextResponse.json({ error: "Pick red, black or diamond" }, { status: 400 });
    }
    params.color = p.color;
  }

  // Per-game seed pairs (migration-016): a seed game ensures ITS OWN pair;
  // Crash/Double hold no pair and ensure the legacy housekeeping row their
  // RPCs lock against.
  await ensureSeeds(svc, user.id, isSeedGame(game) ? game : LEGACY_SEED_GAME);

  // Double bets land on the CURRENTLY OPEN shared round only (no
  // next-round queue): place_double_bet() resolves that round, debits
  // and inserts atomically; one open bet per player per round.
  if (game === "double") {
    await ensureDoubleRounds(svc);
    const { data, error } = await svc.rpc("place_double_bet", {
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
