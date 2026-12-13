import { NextResponse } from "next/server";
import type { SupabaseClient, User } from "@supabase/supabase-js";
import { createServiceSupabase } from "@/lib/supabase";
import { pointsSummary, userFromToken } from "@/lib/accounts";
import { hmacDigest, newDefaultClientSeed, newServerSeed, plinkoPath, rFor, sha256Hex } from "./fair";
import { payoutFor, planCrash, planFromCrashCents, resolveCrash } from "./crash";
import { isLimboWin, limboResultCents, MAX_TARGET_CENTS, MIN_TARGET_CENTS } from "./limbo";
import { flipFor, isCoinSide, liveState, seriesMultiplierCents, type CoinFlipLive, type CoinSide, type FlipRecord } from "./coinflip";
import { countHits, drawFor, isKenoRisk, kenoPayout, multiplierCents as kenoMultiplierCents, validPicks } from "./keno";
import { diceOutcome, isDiceChance, type DiceMode } from "./dice";
import { isHashDiceWin, rollFor as hashDiceRollFor, winCountFor, MAX_PAYOUT_CENTS as HD_MAX_CENTS, MIN_PAYOUT_CENTS as HD_MIN_CENTS } from "./hashdice";
import { initialState, isMinesCount, liveView, stateAfterSafePick, TILES, type MinesLive, type MinesState } from "./mines";
import { buildRound, phaseAt, type CrashRound } from "./rounds";
import {
  CHAIN_CONFIG, fetchChainSeeds, generateSeries, loadSeries, readChainFlag,
  type ChainSeed, type SeedSeries,
} from "./seed-chain";
import { fullBoard, isTowerDifficulty, liveState as towerLiveState, multiplierCents as towerMultiplierCents, trapsForFloor, TOWER_FLOORS, type TowerDifficulty, type TowerLive, type TowerPick } from "./tower";
import { isDoubleColor, isWinningColor, multiplierForColor } from "./double";
import { buildDoubleRound, doublePhaseAt, nextOpensMs, type DoubleRound } from "./double-rounds";
import { drawCard, emptyResult, isCorrectGuess, stepMultiplierCents, type HiloAction, type HiloResult } from "./hilo";
import { MAX_SEGMENTS, MIN_SEGMENTS, WHEEL_RISKS, wheelLayout, wheelPositionFromU, wheelUFromDigest, type WheelRisk } from "./wheel";
import { isPlinkoMode, isPlinkoRows, plinkoMultiplierCents } from "./plinko";

// Server-side wagering helpers shared by every /api/wager/* route.
// SERVER ONLY (uses the service-role client and the active server seed).

export const WAGER_GAMES = ["crash", "dice", "limbo", "plinko", "wheel", "coin_flip", "hi_lo", "mines", "hash_dice", "keno", "tower_legend", "double"] as const;
export type WagerGame = (typeof WAGER_GAMES)[number];
/** Games whose engines are live. Add each game here only when it passes its test gates. */
export const LIVE_GAMES: WagerGame[] = ["crash", "coin_flip", "limbo", "mines", "hash_dice", "keno", "tower_legend", "dice", "plinko", "wheel", "hi_lo", "double"];

/**
 * Games with a per-user seed pair (migration-016: ONE pair per game — a seed
 * revealed in one game must never let a player compute another game's
 * values). Crash and Double are excluded: shared per-round seeds.
 */
export const SEED_GAMES: WagerGame[] = ["dice", "limbo", "plinko", "wheel", "coin_flip", "hi_lo", "mines", "hash_dice", "keno", "tower_legend"];

/**
 * user_seeds.game value of the pre-016 shared pair (retired in place by
 * migration-016a) and of the housekeeping row the Crash/Double paths use —
 * those games hold no pair of their own.
 */
export const LEGACY_SEED_GAME = "legacy";

export function isSeedGame(game: unknown): game is WagerGame {
  return typeof game === "string" && (SEED_GAMES as string[]).includes(game);
}

export type WagerSettings = {
  enabled: boolean; minStake: number; maxStake: number; maxPayoutPoints: number;
  bettingSeconds: number; crashMaxCents: number;
  /** Hi-Lo: max card skips per round (admin_settings wager.hilo_max_skips). */
  hiloMaxSkips: number;
};

function posInt(v: unknown, fallback: number): number {
  return typeof v === "number" && Number.isInteger(v) && v > 0 ? v : fallback;
}

/** admin_settings key 'wager', with code fallbacks. */
export async function getWagerSettings(svc: SupabaseClient): Promise<WagerSettings> {
  const { data } = await svc.from("admin_settings").select("value").eq("key", "wager").maybeSingle();
  const v = (data?.value ?? {}) as Record<string, unknown>;
  return {
    enabled: v.enabled === false ? false : true,
    minStake: posInt(v.min_stake, 10),
    maxStake: posInt(v.max_stake, 1000),
    maxPayoutPoints: posInt(v.max_payout_points, 10000),
    bettingSeconds: posInt(v.betting_seconds, 10),
    crashMaxCents: posInt(v.crash_max_cents, 100000),
    hiloMaxSkips: posInt(v.hilo_max_skips, 100),
  };
}

export type Guarded = { svc: SupabaseClient; user: User; settings: WagerSettings };

/**
 * Identity + flagged + kill-switch check for EVERY wagering endpoint.
 * Identity comes only from the verified Bearer token.
 *
 * Kill-switch semantics (owner decision, 29 Nov 2026): flipping
 * wager.enabled off stops NEW bets (bet / step routes use the default
 * guard). Exits and reads — cashout, state, history, seeds — pass
 * { allowWhenDisabled: true } so a player already in a round is never
 * trapped by an emergency stop.
 */
export async function wagerGuard(req: Request, opts: { allowWhenDisabled?: boolean } = {}): Promise<{ ok: true; g: Guarded } | { ok: false; res: NextResponse }> {
  const fail = (error: string, status: number) => ({ ok: false as const, res: NextResponse.json({ error }, { status }) });
  const svc = createServiceSupabase();
  if (!svc) return fail("Not configured", 503);
  const auth = req.headers.get("authorization") ?? "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  const user = await userFromToken(svc, token);
  if (!user) return fail("Not signed in", 401);
  const { data: profile } = await svc.from("profiles").select("flagged").eq("id", user.id).maybeSingle();
  if (!profile) return fail("Profile not found", 404);
  if (profile.flagged) return fail("Account flagged for review", 403);
  const settings = await getWagerSettings(svc);
  if (!settings.enabled && !opts.allowWhenDisabled) return fail("Wagering is temporarily unavailable", 503);
  return { ok: true, g: { svc, user, settings } };
}

export async function readJson(req: Request): Promise<Record<string, unknown> | null> {
  try {
    const b = await req.json();
    return b && typeof b === "object" && !Array.isArray(b) ? (b as Record<string, unknown>) : null;
  } catch { return null; }
}

/** Map a Postgres RPC error to a safe client response (never leak internals). */
export function rpcError(message: string | undefined): NextResponse {
  const m = message ?? "";
  if (m.includes("wager_insufficient")) return NextResponse.json({ error: "Not enough available points" }, { status: 400 });
  if (m.includes("wager_stake_range")) return NextResponse.json({ error: "Stake is outside the allowed range" }, { status: 400 });
  if (m.includes("wager_flagged")) return NextResponse.json({ error: "Account flagged for review" }, { status: 403 });
  if (m.includes("wager_disabled")) return NextResponse.json({ error: "Wagering is temporarily unavailable" }, { status: 503 });
  if (m.includes("wager_key_conflict")) return NextResponse.json({ error: "Invalid idempotency key" }, { status: 409 });
  if (m.includes("wager_version_conflict")) return NextResponse.json({ error: "Your round just changed — try again" }, { status: 409 });
  if (m.includes("wager_round_active")) return NextResponse.json({ error: "Finish your active round first" }, { status: 409 });
  if (m.includes("wager_seed_rotation_conflict")) return NextResponse.json({ error: "Seed just rotated — try again" }, { status: 409 });
  if (m.includes("wager_seed_invalid")) return NextResponse.json({ error: "Could not rotate seed — try again" }, { status: 409 });
  if (m.includes("wager_no_round")) return NextResponse.json({ error: "Rounds unavailable, try again" }, { status: 503 });
  if (m.includes("wager_slot_invalid")) return NextResponse.json({ error: "Invalid bet slot" }, { status: 400 });
  if (m.includes("wager_color_invalid")) return NextResponse.json({ error: "Pick red, black or diamond" }, { status: 400 });
  return NextResponse.json({ error: "Could not complete the request" }, { status: 500 });
}

// ---------- Seeds ----------

export type ActiveSeedPublic = { id: string; server_seed_hash: string; client_seed: string; next_nonce: number };

/**
 * Active seed row for ONE game (migration-016: per-game pairs) WITHOUT the
 * secret server seed — safe to shape into responses. A game that has no pair
 * yet lazily gets a FRESH pair of its own — never a copy of another game's.
 * `game` defaults to the retired legacy pair for callers that hold no pair
 * (Crash/Double housekeeping).
 */
export async function ensureSeeds(svc: SupabaseClient, userId: string, game: string = LEGACY_SEED_GAME): Promise<ActiveSeedPublic> {
  const read = () =>
    svc.from("user_seeds").select("id, server_seed_hash, client_seed, next_nonce")
      .eq("user_id", userId).eq("active", true).eq("game", game).maybeSingle();
  const first = await read();
  if (first.data) return first.data as ActiveSeedPublic;
  const seed = newServerSeed();
  // A concurrent first request may win the unique-active index; re-read below.
  await svc.from("user_seeds").insert({
    user_id: userId, game, server_seed: seed, server_seed_hash: sha256Hex(seed), client_seed: newDefaultClientSeed(),
  });
  const again = await read();
  if (!again.data) throw new Error("seed unavailable");
  return again.data as ActiveSeedPublic;
}

export function freshSeedPair(): { seed: string; hash: string } {
  const seed = newServerSeed();
  return { seed, hash: sha256Hex(seed) };
}

export type NextSeedCommit = { seed: string; hash: string };

/**
 * The pre-committed NEXT server seed for the player's active pair
 * (migration-015). Generated once, stored on the active row, and consumed by
 * the next rotation — so the next-hash shown in the Seed Setting sheet is the
 * hash of the seed that will actually be used. Returns null when the columns
 * are unavailable (migration not run yet) so callers fall back to a fresh
 * pair and rotation keeps working exactly as before.
 */
export async function ensureNextSeed(svc: SupabaseClient, userId: string, game: string = LEGACY_SEED_GAME): Promise<NextSeedCommit | null> {
  try {
    const read = () =>
      svc.from("user_seeds").select("next_server_seed, next_server_seed_hash")
        .eq("user_id", userId).eq("active", true).eq("game", game).maybeSingle();
    const first = await read();
    if (first.error) return null;
    if (first.data?.next_server_seed && first.data?.next_server_seed_hash) {
      return { seed: first.data.next_server_seed as string, hash: first.data.next_server_seed_hash as string };
    }
    const { seed, hash } = freshSeedPair();
    // Only fill a still-empty slot: a concurrent request's commit wins.
    const upd = await svc.from("user_seeds")
      .update({ next_server_seed: seed, next_server_seed_hash: hash })
      .eq("user_id", userId).eq("active", true).eq("game", game).is("next_server_seed", null);
    if (upd.error) return null;
    const again = await read();
    if (again.data?.next_server_seed && again.data?.next_server_seed_hash) {
      return { seed: again.data.next_server_seed as string, hash: again.data.next_server_seed_hash as string };
    }
    return null;
  } catch {
    return null;
  }
}

// ---------- Bets ----------

export type BetRow = {
  id: string; user_id: string; game: string; stake_points: number; payout_points: number;
  state: "placed" | "settled" | "cashed_out" | "busted"; idempotency_key: string;
  seed_id: string | null; client_seed: string | null; nonce: number | null; server_seed_hash: string;
  params: Record<string, unknown>; result: Record<string, unknown> | null;
  round_id: number | null;
  double_round_id?: number | null;
  created_at: string; settled_at: string | null;
};

async function settle(svc: SupabaseClient, betId: string, state: "cashed_out" | "busted", payout: number, result: Record<string, unknown>, expectedV?: number | null): Promise<BetRow> {
  // p_expected_v is sent ONLY when the caller supplies a version
  // (migration-026): every pre-existing call keeps the exact 4-argument
  // shape it has always used, and the RPC skips the check for them.
  const args: Record<string, unknown> = { p_bet: betId, p_state: state, p_payout: payout, p_result: result };
  if (typeof expectedV === "number") args.p_expected_v = expectedV;
  const { data, error } = await svc.rpc("settle_bet", args);
  if (error || !data) throw new Error(error?.message ?? "settle failed");
  return (data as { bet: BetRow }).bet;
}

/**
 * The version counter a step game's live state carries in bets.result
 * (the M2 guard: `v`, bumped on every guarded state write). A fresh
 * bet (no stored result) and legacy states without a numeric `v`
 * count as version 0 — exactly how migration-026's settle_bet reads
 * the stored row — so the guard applies from the very first step.
 */
export function betResultVersion(bet: BetRow): number {
  const v = (bet.result as { v?: unknown } | null)?.v;
  return typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : 0;
}

/**
 * Settle a bet whose payout was priced from the live state on `bet`
 * (the step-game cash-out paths), guarded by that state's version
 * (migration-026): if a step landed between the caller's read and the
 * settle, the RPC refuses with wager_version_conflict instead of
 * paying the stale price over the newer state. Losing that race is
 * not an error for the player — the winning step already updated (or
 * settled) the bet — so the fresh row is re-read and returned, and
 * the caller surfaces the current state (a still-placed bet can be
 * cashed out again at its real multiplier).
 */
export async function settleVersioned(svc: SupabaseClient, bet: BetRow, state: "cashed_out" | "busted", payout: number, result: Record<string, unknown>): Promise<BetRow> {
  try {
    return await settle(svc, bet.id, state, payout, result, betResultVersion(bet));
  } catch (e) {
    if (e instanceof Error && e.message.includes("wager_version_conflict")) {
      const { data } = await svc.from("bets").select("*").eq("id", bet.id).maybeSingle();
      return (data as BetRow | null) ?? bet;
    }
    throw e;
  }
}

/**
 * Move a placed bet forward using SERVER time. Outcomes are re-derived from
 * the stored seed + nonce every time (never from the client), so a player who
 * disconnects settles exactly as the precomputed result dictates, finalised
 * lazily by whichever request touches the bet next.
 *
 * Clock note: the round starts at bets.created_at (database clock) and is
 * measured against this server's clock; both are NTP-synced, so skew is
 * milliseconds. `nowMs` should be captured when the request ARRIVED.
 */
export async function advanceBet(svc: SupabaseClient, bet: BetRow, settings: WagerSettings, opts: { cashout?: boolean; nowMs: number }): Promise<BetRow> {
  if (bet.state !== "placed") return bet;
  if (bet.game === "double" || bet.double_round_id != null) return advanceDoubleBet(svc, bet, settings, opts);
  if (bet.round_id != null) return advanceRoundBet(svc, bet, settings, opts);
  if (bet.game === "coin_flip") return advanceCoinFlip(svc, bet, settings, opts);
  if (bet.game === "mines") return advanceMines(svc, bet, settings, opts);
  if (bet.game === "tower_legend") return advanceTower(svc, bet, settings, opts);
  if (bet.game === "hi_lo") return advanceHiLo(svc, bet, settings, opts);
  if (bet.game === "limbo") return advanceLimboBet(svc, bet, settings);
  if (bet.game === "hash_dice") return advanceHashDiceBet(svc, bet, settings);
  if (bet.game === "keno") return advanceKenoBet(svc, bet, settings);
  if (bet.game === "dice") return advanceDiceBet(svc, bet, settings);
  if (bet.game === "plinko") return advancePlinkoBet(svc, bet, settings);
  if (bet.game === "wheel") return advanceWheelBet(svc, bet, settings);
  if (bet.game !== "crash") return bet; // other engines arrive in later change-sets
  if (bet.seed_id == null || bet.client_seed == null || bet.nonce == null) return bet; // solo bets always carry seed fields
  const { data: seedRow } = await svc.from("user_seeds").select("server_seed").eq("id", bet.seed_id).maybeSingle();
  if (!seedRow) throw new Error("seed missing");
  const r = rFor(seedRow.server_seed, bet.client_seed, bet.nonce);
  const autoCents = typeof bet.params?.autoCashoutCents === "number" ? (bet.params.autoCashoutCents as number) : null;
  const plan = planCrash(r, bet.stake_points, autoCents, settings.maxPayoutPoints);
  const tSec = (opts.nowMs - Date.parse(bet.created_at)) / 1000;
  const res = resolveCrash(plan, tSec, !!opts.cashout);
  if (res.status === "running") return bet;
  if (res.status === "busted") {
    return settle(svc, bet.id, "busted", 0, { crashPoint: plan.rawCrashCents / 100, cashedOutAt: null, reason: "crash" });
  }
  // Max-win ruling (Emmanuel, 7 Dec 2026): a bet that rides to the cap is
  // paid EXACTLY the configured maximum — payoutFor's double floor can
  // leave it a few points short (stake 30 -> 9,999 of 10,000), which would
  // contradict the "Max win" the player is shown. Cap from settings, never
  // hardcoded.
  const payout = res.reason === "cap" ? settings.maxPayoutPoints : payoutFor(bet.stake_points, res.cents, settings.maxPayoutPoints);
  return settle(svc, bet.id, "cashed_out", payout, {
    crashPoint: plan.rawCrashCents / 100, cashedOutAt: res.cents / 100, reason: res.reason,
  });
}

// ---------- Limbo (instant game) ----------

/**
 * Limbo settles the moment it is touched: the roll is re-derived from the
 * stored seed + nonce, compared with the target stored in params at
 * placement, and the bet is settled in the same request that placed it
 * (the bet route calls advanceBet immediately after place_bet). There is
 * no clock and no player action after placement, so every call finalises.
 */
async function advanceLimboBet(svc: SupabaseClient, bet: BetRow, settings: WagerSettings): Promise<BetRow> {
  if (bet.seed_id == null || bet.client_seed == null || bet.nonce == null) return bet;
  const targetCents = typeof bet.params?.targetCents === "number" ? (bet.params.targetCents as number) : null;
  if (targetCents === null || !Number.isInteger(targetCents) || targetCents < MIN_TARGET_CENTS || targetCents > MAX_TARGET_CENTS) return bet;
  const { data: seedRow } = await svc.from("user_seeds").select("server_seed").eq("id", bet.seed_id).maybeSingle();
  if (!seedRow) throw new Error("seed missing");
  const r = rFor(seedRow.server_seed as string, bet.client_seed, bet.nonce);
  const resultCents = limboResultCents(r);
  const result = { roll: resultCents / 100, target: targetCents / 100, win: isLimboWin(resultCents, targetCents) };
  if (!result.win) return settle(svc, bet.id, "busted", 0, result);
  const payout = payoutFor(bet.stake_points, targetCents, settings.maxPayoutPoints);
  return settle(svc, bet.id, "cashed_out", payout, result);
}

// ---------- Dice (instant game) ----------

/**
 * Classic Dice settles the moment it is touched, exactly like Limbo: the
 * roll is re-derived from the stored seed + nonce via BC.Game's published
 * formula (first 8 hex of the HMAC digest -> roll 0.00-100.00, see
 * src/lib/wager/dice.ts), compared with the mode + chance stored in
 * params at placement, and the bet is settled in the same request that
 * placed it. Mode and chance are re-validated here — the client never
 * supplies a roll, a target, a win flag or a payout.
 */
async function advanceDiceBet(svc: SupabaseClient, bet: BetRow, settings: WagerSettings): Promise<BetRow> {
  if (bet.seed_id == null || bet.client_seed == null || bet.nonce == null) return bet;
  const mode = bet.params?.mode === "over" ? "over" : bet.params?.mode === "under" ? "under" : null;
  const chance = bet.params?.chance;
  if (mode === null || !isDiceChance(chance)) return bet;
  const { data: seedRow } = await svc.from("user_seeds").select("server_seed").eq("id", bet.seed_id).maybeSingle();
  if (!seedRow) throw new Error("seed missing");
  const out = diceOutcome(seedRow.server_seed as string, bet.client_seed, bet.nonce, mode as DiceMode, chance);
  const result = {
    roll: out.roll, roll10001: out.roll10001, mode, chance, target: out.target,
    payoutMultiplier: out.payoutCents / 100, win: out.win,
  };
  if (!out.win) return settle(svc, bet.id, "busted", 0, result);
  const payout = payoutFor(bet.stake_points, out.payoutCents, settings.maxPayoutPoints);
  return settle(svc, bet.id, "cashed_out", payout, result);
}

// ---------- Hash Dice (instant game) ----------

/**
 * Hash Dice settles the moment it is touched, exactly like Limbo: the
 * roll is re-derived from the stored seed + nonce via the published
 * HMAC-SHA512 5-hex-window method (src/lib/wager/hashdice.ts), compared
 * with the payout + side stored in params at placement, and the bet is
 * settled in the same request that placed it. The client never supplies
 * a roll, a win flag or a payout.
 */
async function advanceHashDiceBet(svc: SupabaseClient, bet: BetRow, settings: WagerSettings): Promise<BetRow> {
  if (bet.seed_id == null || bet.client_seed == null || bet.nonce == null) return bet;
  const targetCents = typeof bet.params?.targetCents === "number" ? (bet.params.targetCents as number) : null;
  const side = bet.params?.side;
  if (targetCents === null || !Number.isInteger(targetCents) || targetCents < HD_MIN_CENTS || targetCents > HD_MAX_CENTS) return bet;
  if (side !== "low" && side !== "high") return bet;
  const { data: seedRow } = await svc.from("user_seeds").select("server_seed").eq("id", bet.seed_id).maybeSingle();
  if (!seedRow) throw new Error("seed missing");
  const roll = hashDiceRollFor(seedRow.server_seed as string, bet.client_seed, bet.nonce);
  const winCount = winCountFor(targetCents);
  const win = isHashDiceWin(roll, winCount, side);
  const result = { roll, winCount, side, win, target: targetCents / 100 };
  if (!win) return settle(svc, bet.id, "busted", 0, result);
  const payout = payoutFor(bet.stake_points, targetCents, settings.maxPayoutPoints);
  return settle(svc, bet.id, "cashed_out", payout, result);
}

// ---------- Keno (instant game) ----------

/**
 * Keno settles the moment it is touched, exactly like Limbo: the draw is
 * re-derived from the stored seed + nonce (Fisher–Yates over the fair.ts
 * uniform stream, see keno.ts), the hits are counted against the picks
 * stored in params at placement, and the bet settles in the same request
 * that placed it. Picks and risk are re-validated here — nothing the
 * client sent after placement can change the outcome.
 */
async function advanceKenoBet(svc: SupabaseClient, bet: BetRow, settings: WagerSettings): Promise<BetRow> {
  if (bet.seed_id == null || bet.client_seed == null || bet.nonce == null) return bet;
  const picks = validPicks((bet.params as Record<string, unknown>)?.picks);
  const risk = (bet.params as Record<string, unknown>)?.risk;
  if (!picks || !isKenoRisk(risk)) return bet;
  const { data: seedRow } = await svc.from("user_seeds").select("server_seed").eq("id", bet.seed_id).maybeSingle();
  if (!seedRow) throw new Error("seed missing");
  const draw = drawFor(seedRow.server_seed as string, bet.client_seed, bet.nonce);
  const hits = countHits(picks, draw);
  const result = { draw, hits, picks, risk, multiplierCents: kenoMultiplierCents(picks.length, hits, risk) };
  const payout = kenoPayout(bet.stake_points, picks.length, hits, risk, settings.maxPayoutPoints);
  if (payout <= 0) return settle(svc, bet.id, "busted", 0, result);
  return settle(svc, bet.id, "cashed_out", payout, result);
}

// ---------- Plinko (instant game) ----------

/**
 * Plinko settles the moment it is touched, exactly like Limbo/Keno: the
 * ball's path is re-derived from the stored seed + nonce via BC.Game's
 * published HMAC-SHA512 method (fair.ts plinkoPath — 8-hex groups, <0.5
 * falls left), the slot is the number of right falls, and the payout comes
 * from the server-side table for the mode + rows stored in params at
 * placement (src/lib/wager/plinko.ts — every table's exact EV under the
 * binomial distribution sits in [0.965, 0.970], Blaze's 3% edge). Mode and
 * rows are re-validated here; the client never supplies a path, a slot or
 * a payout. The path is stored in the result so the client animates the
 * ball along exactly the route the server derived.
 */
async function advancePlinkoBet(svc: SupabaseClient, bet: BetRow, settings: WagerSettings): Promise<BetRow> {
  if (bet.seed_id == null || bet.client_seed == null || bet.nonce == null) return bet;
  const mode = (bet.params as Record<string, unknown>)?.mode;
  const rows = (bet.params as Record<string, unknown>)?.rows;
  if (!isPlinkoMode(mode) || !isPlinkoRows(rows)) return bet;
  const { data: seedRow } = await svc.from("user_seeds").select("server_seed").eq("id", bet.seed_id).maybeSingle();
  if (!seedRow) throw new Error("seed missing");
  const path = plinkoPath(seedRow.server_seed as string, bet.client_seed, bet.nonce, rows);
  const slot = path.filter((d) => d === "R").length;
  const multCents = plinkoMultiplierCents(mode, rows, slot);
  const result = { path: path.join(""), slot, multiplier: multCents / 100, mode, rows };
  const payout = payoutFor(bet.stake_points, multCents, settings.maxPayoutPoints);
  if (payout <= 0) return settle(svc, bet.id, "busted", 0, result);
  return settle(svc, bet.id, "cashed_out", payout, result);
}

// ---------- Wheel (instant game) ----------

/**
 * Wheel settles the moment it is touched, exactly like Limbo: the
 * position is re-derived from the stored seed + nonce via Wheel's
 * published fairness formula (HMAC-SHA256 digest → first 8 hex as a
 * 32-bit uniform → position = min(segments, floor(u × segments) + 1),
 * see wheel.ts), the segment's multiplier is read from the PUBLIC
 * layout for the segments + risk stored in params at placement, and
 * the bet settles in the same request that placed it. Params are
 * re-validated here — nothing the client sent after placement can
 * change the outcome.
 */
async function advanceWheelBet(svc: SupabaseClient, bet: BetRow, settings: WagerSettings): Promise<BetRow> {
  if (bet.seed_id == null || bet.client_seed == null || bet.nonce == null) return bet;
  const segments = bet.params?.segments;
  const risk = bet.params?.risk as WheelRisk;
  if (typeof segments !== "number" || !Number.isInteger(segments) || segments < MIN_SEGMENTS || segments > MAX_SEGMENTS) return bet;
  if (!WHEEL_RISKS.includes(risk)) return bet;
  const { data: seedRow } = await svc.from("user_seeds").select("server_seed").eq("id", bet.seed_id).maybeSingle();
  if (!seedRow) throw new Error("seed missing");
  const digest = hmacDigest(seedRow.server_seed as string, bet.client_seed, bet.nonce);
  const u = wheelUFromDigest(digest);
  const position = wheelPositionFromU(u, segments);
  const segmentIndex = position - 1;
  const layout = wheelLayout(segments, risk);
  const multiplierCents = layout[segmentIndex];
  const result = { segments, risk, position, segmentIndex, multiplier: multiplierCents / 100 };
  if (multiplierCents <= 0) return settle(svc, bet.id, "busted", 0, result);
  const payout = payoutFor(bet.stake_points, multiplierCents, settings.maxPayoutPoints);
  return settle(svc, bet.id, "cashed_out", payout, result);
}

// ---------- Coin Flip (step game) ----------

/** Live series state stored in bets.result while a Coin Flip bet is placed. */
function coinFlipLiveOf(bet: BetRow): CoinFlipLive | null {
  if (!bet.result) return null;
  const r = bet.result as unknown as CoinFlipLive;
  if (typeof r.series !== "number" || !Array.isArray(r.flips)) return null;
  // Rows stored before the M2 version counter existed have no v — they
  // read as version 0; the first guarded write stamps v = 1 on them.
  return typeof r.v === "number" ? r : { ...r, v: 0 };
}

/**
 * Resolve ONE flip of a placed Coin Flip bet (round = flips so far, which
 * equals the current series — every flip recorded while placed was correct).
 * The flip is derived from the bet's stored seed + nonce + round; the
 * client supplies only its call. A wrong call busts the bet; a correct call
 * that reaches the payout cap auto-cashes at the cap; otherwise the new
 * live state is written back onto the still-placed bet row.
 */
export async function stepCoinFlip(svc: SupabaseClient, bet: BetRow, choice: CoinSide, settings: WagerSettings): Promise<BetRow> {
  if (bet.state !== "placed" || bet.game !== "coin_flip") return bet;
  if (bet.seed_id == null || bet.client_seed == null || bet.nonce == null) return bet;
  const { data: seedRow } = await svc.from("user_seeds").select("server_seed").eq("id", bet.seed_id).maybeSingle();
  if (!seedRow) throw new Error("seed missing");
  const live = coinFlipLiveOf(bet);
  const flips: FlipRecord[] = live?.flips ?? [];
  const series = live?.series ?? 0;
  const round = flips.length;
  const side = flipFor(seedRow.server_seed as string, bet.client_seed, bet.nonce, round);
  const record: FlipRecord = { round, choice, side, correct: side === choice };
  const allFlips = [...flips, record];
  if (!record.correct) {
    return settleVersioned(svc, bet, "busted", 0, {
      series, multiplierCents: seriesMultiplierCents(series), flips: allFlips, cashedOut: false, reason: "wrong_guess",
    });
  }
  const next = liveState(series + 1, allFlips, bet.stake_points, settings.maxPayoutPoints);
  if (next.cashoutPoints >= settings.maxPayoutPoints) {
    return settleVersioned(svc, bet, "cashed_out", settings.maxPayoutPoints, {
      series: next.series, multiplierCents: next.multiplierCents, flips: allFlips, cashedOut: true, reason: "cap",
    });
  }
  // M2 (Security & Correctness Review): optimistic concurrency, same
  // pattern as Mines/Tower/Hi-Lo. The stored live state carries a version
  // counter `v`; the write lands ONLY if the stored version still equals
  // the version this step read — a parallel step that landed first bumps
  // the version, this update then matches zero rows, and instead of
  // overwriting the winner's progress this step re-reads and returns the
  // CURRENT stored bet (the losing step is not applied; the client
  // reconciles from the returned view). A fresh bet has no stored result
  // yet, so its first write guards on result IS NULL. Legacy rows without
  // a v read as 0 (see coinFlipLiveOf), so their guard accepts v IS NULL
  // or v = 0. The settle paths above are version-guarded the same way
  // (settleVersioned passes p_expected_v to settle_bet).
  const prevV = live?.v ?? 0;
  const stored = { ...next, v: prevV + 1 };
  let query = svc.from("bets")
    .update({ result: stored as unknown as Record<string, unknown> })
    .eq("id", bet.id).eq("state", "placed");
  if (bet.result == null) query = query.is("result", null);
  else if (prevV === 0) query = query.or("result->>v.is.null,result->>v.eq.0");
  else query = query.filter("result->>v", "eq", String(prevV));
  const { data, error } = await query.select("*").maybeSingle();
  if (error) throw new Error(error.message);
  if (data) return data as BetRow;
  const { data: current } = await svc.from("bets").select("*").eq("id", bet.id).maybeSingle();
  return (current as BetRow | null) ?? bet;
}

/**
 * Coin Flip has no clock: a placed bet changes only when the player acts.
 * advanceBet therefore (a) resolves flip 0 for a fresh bet — its call was
 * stored in params at placement — and (b) settles a cash-out request at
 * stake x the current series multiplier, recomputed here from the stored
 * live state. Anything else leaves the bet exactly as it is.
 */
async function advanceCoinFlip(svc: SupabaseClient, bet: BetRow, settings: WagerSettings, opts: { cashout?: boolean }): Promise<BetRow> {
  const live = coinFlipLiveOf(bet);
  if (!live) {
    const choice = (bet.params as Record<string, unknown>)?.choice;
    if (isCoinSide(choice)) return stepCoinFlip(svc, bet, choice, settings);
    return bet;
  }
  if (opts.cashout && live.series >= 1) {
    const payout = Math.min(settings.maxPayoutPoints, Math.floor((bet.stake_points * live.multiplierCents) / 100));
    return settleVersioned(svc, bet, "cashed_out", payout, {
      series: live.series, multiplierCents: live.multiplierCents, flips: live.flips, cashedOut: true, reason: "manual",
    });
  }
  return bet;
}

// ---------- Mines (step game) ----------

/**
 * Server-side Mines state stored in bets.result while a bet is placed.
 * It contains the mine positions, so it must NEVER reach the client for a
 * placed bet: betView() strips `result` for placed bets and exposes only
 * minesLiveOf()'s position-free view (picks + multiplier + cash-out).
 */
function minesStateOf(bet: BetRow): MinesState | null {
  if (!bet.result) return null;
  const r = bet.result as unknown as MinesState;
  return isMinesCount(r.mines) && Array.isArray(r.minePositions) && Array.isArray(r.picks)
    && typeof r.multiplierCents === "number" ? r : null;
}

/**
 * Write Mines' live state with the review's M2 optimistic-concurrency
 * guard (same pattern as Tower/Hi-Lo on main): the stored state carries a
 * version counter `v`; the update lands ONLY if the stored version still
 * equals the version this step read, so two parallel steps can never
 * overwrite each other and drop a pick. Returns the updated row, or null
 * when the race was lost — callers re-read and return the CURRENT stored
 * bet instead of overwriting the winner's progress. A fresh bet has no
 * stored result yet, so its first write guards on result IS NULL.
 * Legacy rows without a v read as 0, so their guard accepts v IS NULL
 * or v = 0.
 */
async function writeMinesState(svc: SupabaseClient, bet: BetRow, state: MinesState): Promise<BetRow | null> {
  const prev = bet.result as (MinesState & { v?: unknown }) | null;
  const prevV = prev && typeof prev.v === "number" ? prev.v : 0;
  const stored = { ...state, v: prevV + 1 };
  let query = svc.from("bets")
    .update({ result: stored as unknown as Record<string, unknown> })
    .eq("id", bet.id).eq("state", "placed");
  if (prev == null) query = query.is("result", null);
  else if (prevV === 0) query = query.or("result->>v.is.null,result->>v.eq.0");
  else query = query.filter("result->>v", "eq", String(prevV));
  const { data, error } = await query.select("*").maybeSingle();
  if (error) throw new Error(error.message);
  return (data as BetRow | null) ?? null;
}

/** Derive (once) and store the board for a fresh Mines bet. */
async function ensureMinesState(svc: SupabaseClient, bet: BetRow): Promise<{ bet: BetRow; state: MinesState } | null> {
  const existing = minesStateOf(bet);
  if (existing) return { bet, state: existing };
  if (bet.seed_id == null || bet.client_seed == null || bet.nonce == null) return null;
  const mines = (bet.params as Record<string, unknown>)?.mines;
  if (!isMinesCount(mines)) return null;
  const { data: seedRow } = await svc.from("user_seeds").select("server_seed").eq("id", bet.seed_id).maybeSingle();
  if (!seedRow) throw new Error("seed missing");
  const state = initialState(seedRow.server_seed as string, bet.client_seed, bet.nonce, mines);
  const updated = await writeMinesState(svc, bet, state);
  if (updated) return { bet: updated, state };
  // Lost the write race: a parallel request stored the board first (the
  // board is deterministic from the same seed + nonce, so the stored one
  // is identical) — re-read and use it.
  const { data: fresh } = await svc.from("bets").select("*").eq("id", bet.id).maybeSingle();
  if (!fresh) return null;
  const freshState = minesStateOf(fresh as BetRow);
  return freshState ? { bet: fresh as BetRow, state: freshState } : null;
}

/**
 * Resolve ONE tile pick of a placed Mines bet. The board was derived from
 * the bet's stored seed + nonce at placement and lives only in the stored
 * state; the client supplies only the tile index. A mine busts (whole
 * board revealed in the settled result); a safe pick raises the
 * multiplier; reaching the payout cap — or clearing the last gem —
 * auto-cashes at that multiplier.
 */
export async function stepMines(svc: SupabaseClient, bet: BetRow, tile: number, settings: WagerSettings): Promise<BetRow> {
  if (bet.state !== "placed" || bet.game !== "mines") return bet;
  const ensured = await ensureMinesState(svc, bet);
  if (!ensured) return bet;
  const { state } = ensured;
  if (state.picks.includes(tile)) return ensured.bet; // route pre-checks -> 400
  if (state.minePositions.includes(tile)) {
    return settleVersioned(svc, ensured.bet, "busted", 0, {
      mines: state.mines, minePositions: state.minePositions, picks: state.picks,
      bustTile: tile, multiplierCents: state.multiplierCents, cashedOut: false, reason: "mine",
    });
  }
  const next = stateAfterSafePick(state, tile, bet.stake_points, settings.maxPayoutPoints);
  const cleared = next.picks.length >= TILES - next.mines;
  if (next.cashoutPoints >= settings.maxPayoutPoints || cleared) {
    // Emmanuel's ruling (7 Dec): reaching the max win auto-cashes out at
    // exactly the cap and shows "Max win". Reaching the cap exactly is
    // the max win (>=, aligned with Tower/Hi-Lo); the settled result keeps
    // the true ladder
    // multiplier (verification needs it) and carries maxWin so the shown
    // result and the actual payout never disagree. Cap from wager
    // settings (max_payout_points), never hardcoded.
    const uncapped = Math.floor((bet.stake_points * next.multiplierCents) / 100);
    const maxWin = uncapped >= settings.maxPayoutPoints;
    return settleVersioned(svc, ensured.bet, "cashed_out", next.cashoutPoints, {
      mines: next.mines, minePositions: next.minePositions, picks: next.picks,
      multiplierCents: next.multiplierCents, cashedOut: true, reason: cleared && next.cashoutPoints < settings.maxPayoutPoints ? "cleared" : "cap",
      ...(maxWin ? { maxWin: true } : {}),
    });
  }
  const written = await writeMinesState(svc, ensured.bet, next);
  if (written) return written;
  const { data: current } = await svc.from("bets").select("*").eq("id", bet.id).maybeSingle();
  return (current as BetRow | null) ?? ensured.bet;
}

/**
 * Mines has no clock: a placed bet changes only when the player acts.
 * advanceBet therefore (a) initialises a fresh bet's board, and
 * (b) settles a cash-out request at stake x the current multiplier,
 * recomputed here from the stored live state (never from the client).
 */
async function advanceMines(svc: SupabaseClient, bet: BetRow, settings: WagerSettings, opts: { cashout?: boolean }): Promise<BetRow> {
  const ensured = await ensureMinesState(svc, bet);
  if (!ensured) return bet;
  const { state } = ensured;
  if (opts.cashout && state.picks.length >= 1) {
    const uncapped = Math.floor((bet.stake_points * state.multiplierCents) / 100);
    const payout = Math.min(settings.maxPayoutPoints, uncapped);
    return settleVersioned(svc, ensured.bet, "cashed_out", payout, {
      mines: state.mines, minePositions: state.minePositions, picks: state.picks,
      multiplierCents: state.multiplierCents, cashedOut: true, reason: "manual",
      ...(uncapped >= settings.maxPayoutPoints ? { maxWin: true } : {}),
    });
  }
  return ensured.bet;
}

// ---------- Tower Legend (step game) ----------

/** Live climb state stored in bets.result while a Tower bet is placed. */
export function towerLiveOf(bet: BetRow): TowerLive | null {
  if (!bet.result) {
    // A freshly placed bet has no stored result yet (the bet route only
    // validates the difficulty; the stored state is written on the first
    // step by initTowerBet). Its initial live view is fully determined by
    // the stored params: floor 0 active, nothing cleared, 1.00x.
    const d = (bet.params as Record<string, unknown>)?.difficulty;
    return bet.game === "tower_legend" && isTowerDifficulty(d) ? towerLiveState(0, [], bet.stake_points, 0, d) : null;
  }
  const r = bet.result as unknown as TowerLive;
  if (typeof r.cleared !== "number" || !Array.isArray(r.picks) || !isTowerDifficulty(r.difficulty)) return null;
  // Rows stored before the M2 version counter existed have no v — they
  // read as version 0; the first guarded write stamps v = 1 on them.
  return typeof r.v === "number" ? r : { ...r, v: 0 };
}

function towerDifficultyOf(bet: BetRow): TowerDifficulty {
  const d = (bet.params as Record<string, unknown>)?.difficulty;
  return isTowerDifficulty(d) ? d : "easy";
}

async function towerServerSeed(svc: SupabaseClient, bet: BetRow): Promise<string> {
  if (bet.seed_id == null || bet.client_seed == null || bet.nonce == null) throw new Error("seed missing");
  const { data: seedRow } = await svc.from("user_seeds").select("server_seed").eq("id", bet.seed_id).maybeSingle();
  if (!seedRow) throw new Error("seed missing");
  return seedRow.server_seed as string;
}

/** Initialise a freshly placed Tower bet's live state (idempotent). */
export async function initTowerBet(svc: SupabaseClient, bet: BetRow): Promise<BetRow> {
  if (bet.game !== "tower_legend" || bet.state !== "placed") return bet;
  if (towerLiveOf(bet)) return bet;
  const diff = towerDifficultyOf(bet);
  const live = towerLiveState(0, [], bet.stake_points, 10000, diff);
  const { data, error } = await svc.from("bets").update({ result: live as unknown as Record<string, unknown> })
    .eq("id", bet.id).eq("state", "placed").select("*").maybeSingle();
  if (error) throw new Error(error.message);
  return (data as BetRow | null) ?? { ...bet, result: live as unknown as Record<string, unknown> };
}

/**
 * One Tower step, decided entirely server-side: the CURRENT floor's traps
 * are derived at request time from (server seed, client seed, nonce,
 * floor). Trap -> busted, settled result carries the FULL board. Safe ->
 * cleared+1 with the multiplier recomputed fresh from cleared; clearing
 * floor 9 or reaching the payout cap auto-cashes.
 */
export async function stepTower(svc: SupabaseClient, bet: BetRow, tile: number, settings: WagerSettings): Promise<BetRow> {
  if (bet.state !== "placed" || bet.game !== "tower_legend") return bet;
  const placed = await initTowerBet(svc, bet);
  const live = towerLiveOf(placed)!;
  const diff = live.difficulty;
  const floor = live.cleared;
  if (floor >= TOWER_FLOORS) return placed;
  const serverSeed = await towerServerSeed(svc, placed);
  const traps = trapsForFloor(serverSeed, placed.client_seed!, placed.nonce!, floor, diff);
  const pick: TowerPick = { floor, tile, traps, correct: !traps.includes(tile) };
  const picks = [...live.picks, pick];
  if (!pick.correct) {
    return settleVersioned(svc, placed, "busted", 0, {
      difficulty: diff, cleared: live.cleared, multiplierCents: live.multiplierCents,
      picks, board: fullBoard(serverSeed, placed.client_seed!, placed.nonce!, diff), cashedOut: false, reason: "trap",
    });
  }
  const cleared = floor + 1;
  const next = towerLiveState(cleared, picks, placed.stake_points, settings.maxPayoutPoints, diff, live.v + 1);
  if (cleared >= TOWER_FLOORS) {
    return settleVersioned(svc, placed, "cashed_out", next.cashoutPoints, {
      difficulty: diff, cleared, multiplierCents: next.multiplierCents, picks,
      board: fullBoard(serverSeed, placed.client_seed!, placed.nonce!, diff), cashedOut: true, reason: "top",
    });
  }
  if (next.cashoutPoints >= settings.maxPayoutPoints) {
    return settleVersioned(svc, placed, "cashed_out", settings.maxPayoutPoints, {
      difficulty: diff, cleared, multiplierCents: next.multiplierCents, picks,
      board: fullBoard(serverSeed, placed.client_seed!, placed.nonce!, diff), cashedOut: true, reason: "cap",
    });
  }
  // M2 (Security & Correctness Review): optimistic concurrency. The write
  // lands ONLY if the stored result still carries the version this step
  // read (live.v) — a parallel step that landed first bumps the version,
  // this update then matches zero rows, and instead of overwriting the
  // winner's progress (or falling back to a stale local copy, the old
  // behaviour) this step re-reads and returns the CURRENT stored bet: the
  // losing step is simply not applied, and the client reconciles from the
  // returned view. A fresh bet has no stored result yet, so its first step
  // guards on result IS NULL instead. Legacy rows without a v read as 0
  // (see towerLiveOf), so their guard accepts v IS NULL or v = 0.
  let q = svc.from("bets").update({ result: next as unknown as Record<string, unknown> })
    .eq("id", placed.id).eq("state", "placed");
  if (placed.result == null) q = q.is("result", null);
  else if (live.v === 0) q = q.or("result->>v.is.null,result->>v.eq.0");
  else q = q.filter("result->>v", "eq", String(live.v));
  const { data, error } = await q.select("*").maybeSingle();
  if (error) throw new Error(error.message);
  if (data) return data as BetRow;
  const { data: current } = await svc.from("bets").select("*").eq("id", placed.id).maybeSingle();
  return (current as BetRow | null) ?? placed;
}

/** Tower has no clock: advance only settles a cash-out (>= 1 cleared
 *  floor), with the multiplier recomputed from cleared + difficulty —
 *  never taken from client data. */
async function advanceTower(svc: SupabaseClient, bet: BetRow, settings: WagerSettings, opts: { cashout?: boolean }): Promise<BetRow> {
  const live = towerLiveOf(bet);
  if (!live) return bet;
  if (opts.cashout && live.cleared >= 1) {
    const mc = towerMultiplierCents(live.cleared, live.difficulty);
    const payout = Math.min(settings.maxPayoutPoints, Math.floor((bet.stake_points * mc) / 100));
    const serverSeed = await towerServerSeed(svc, bet);
    return settleVersioned(svc, bet, "cashed_out", payout, {
      difficulty: live.difficulty, cleared: live.cleared, multiplierCents: mc, picks: live.picks,
      board: fullBoard(serverSeed, bet.client_seed!, bet.nonce!, live.difficulty), cashedOut: true, reason: "manual",
    });
  }
  return bet;
}

// ---------- Hi-Lo (step game) ----------

/**
 * Live Hi-Lo state stored in bets.result while a bet is placed. Unlike
 * Mines, NOTHING in it is secret: every card in it has already been dealt
 * face-up to the player, and the NEXT card is never stored — it is drawn
 * server-side at step time from (seed, nonce, card index). betView can
 * therefore expose it verbatim as `hilo` while the bet is placed.
 */
export function hiloLiveOf(bet: BetRow): HiloResult | null {
  if (!bet.result) return null;
  const r = bet.result as unknown as HiloResult;
  return Array.isArray(r.cards) && r.cards.length > 0 && typeof r.multiplierCents === "number"
    && typeof r.correctGuesses === "number" ? r : null;
}

async function hiloServerSeed(svc: SupabaseClient, bet: BetRow): Promise<string> {
  if (bet.seed_id == null || bet.client_seed == null || bet.nonce == null) throw new Error("seed missing");
  const { data: seedRow } = await svc.from("user_seeds").select("server_seed").eq("id", bet.seed_id).maybeSingle();
  if (!seedRow) throw new Error("seed missing");
  return seedRow.server_seed as string;
}

/**
 * Write Hi-Lo's live state. With `expectedV` (review M2), the update is
 * additionally guarded on the stored result's version equalling the
 * version the caller read — two parallel steps can then never both
 * land: the loser's update matches no row and this returns null, and
 * the caller re-reads and returns the current state instead of
 * overwriting the winner's step. Unguarded calls (the initial deal)
 * keep the plain state="placed" guard.
 */
async function writeHiLoState(svc: SupabaseClient, bet: BetRow, result: HiloResult, expectedV?: number): Promise<BetRow | null> {
  let q = svc.from("bets")
    .update({ result: result as unknown as Record<string, unknown> })
    .eq("id", bet.id).eq("state", "placed");
  if (expectedV !== undefined) q = q.eq("result->>v", String(expectedV));
  const { data, error } = await q.select("*").maybeSingle();
  if (error) throw new Error(error.message);
  if (data) return data as BetRow;
  return expectedV !== undefined ? null : { ...bet, result: result as unknown as Record<string, unknown> };
}

async function rereadBet(svc: SupabaseClient, bet: BetRow): Promise<BetRow> {
  const { data } = await svc.from("bets").select("*").eq("id", bet.id).maybeSingle();
  return (data as BetRow | null) ?? bet;
}

/** Deal card 0 for a freshly placed Hi-Lo bet (idempotent: a bet that
 *  already has cards — an idempotent replay — is returned untouched). */
async function ensureHiLoState(svc: SupabaseClient, bet: BetRow): Promise<{ bet: BetRow; live: HiloResult } | null> {
  const existing = hiloLiveOf(bet);
  if (existing) return { bet, live: existing };
  if (bet.seed_id == null || bet.client_seed == null || bet.nonce == null) return null;
  const serverSeed = await hiloServerSeed(svc, bet);
  const live = emptyResult(drawCard(serverSeed, bet.client_seed, bet.nonce, 0));
  const updated = await writeHiLoState(svc, bet, live);
  return { bet: updated ?? { ...bet, result: live as unknown as Record<string, unknown> }, live };
}

/**
 * Resolve ONE Hi-Lo action, decided entirely server-side: the next card
 * is drawn at request time from the bet's stored seed + nonce + the
 * state's DRAW COUNTER (live.nextIndex); the client supplies only
 * "higher" | "lower" | "skip". Skip replaces the current card (no
 * guess, no multiplier change) AND consumes the draw — the counter
 * increments on every step. (Security fix, 3 Dec 2026 review C2: the
 * old code drew at index cards.length, which a skip leaves unchanged,
 * so the next guess always redrew the current card and — equal rank
 * winning on both sides — could not lose.) A wrong guess busts; a
 * correct guess steps the multiplier by 0.97 / P(guess) in floored
 * integer cents (see hilo.ts); reaching the payout cap auto-cashes at
 * the cap. State writes are version-guarded (review M2): a parallel
 * step that loses the race writes nothing and returns the fresh state.
 */
export async function stepHiLo(svc: SupabaseClient, bet: BetRow, action: HiloAction, settings: WagerSettings): Promise<BetRow> {
  if (bet.state !== "placed" || bet.game !== "hi_lo") return bet;
  const ensured = await ensureHiLoState(svc, bet);
  if (!ensured) return bet;
  let base = ensured.bet;
  let live = ensured.live;

  // Normalise a result stored before the C2/M2 fix (no draw counter, no
  // version): seed the counter from the visible cards, baseline the
  // version at 0 with one unguarded write, and start `draws` from the
  // visible cards (cards a pre-fix skip replaced are unrecoverable).
  // Every write after this one is version-guarded.
  if (typeof live.nextIndex !== "number" || typeof live.v !== "number") {
    const normalised: HiloResult = {
      ...live,
      nextIndex: typeof live.nextIndex === "number" ? live.nextIndex : live.cards.length,
      draws: live.draws ?? [...live.cards],
      v: 0,
    };
    const upgraded = await writeHiLoState(svc, base, normalised);
    if (upgraded) base = upgraded;
    live = normalised;
  }

  const serverSeed = await hiloServerSeed(svc, base);
  const current = live.cards[live.cards.length - 1];
  const drawIndex = live.nextIndex!;
  const next = drawCard(serverSeed, base.client_seed!, base.nonce!, drawIndex);
  const draws = [...(live.draws ?? live.cards), next];
  const v = (live.v ?? 0) + 1;
  const expectedV = live.v ?? 0;

  if (action === "skip") {
    // The step route pre-checks this with the player-facing message;
    // this is the server-side guard behind it.
    if (live.skips >= settings.hiloMaxSkips) return base;
    const cards = [...live.cards.slice(0, -1), next];
    const written = await writeHiLoState(svc, base, { ...live, cards, skips: live.skips + 1, nextIndex: drawIndex + 1, draws, v }, expectedV);
    return written ?? rereadBet(svc, base);
  }
  if (!isCorrectGuess(action, current.rank, next.rank)) {
    return settleVersioned(svc, base, "busted", 0, {
      cards: [...live.cards, next], multiplierCents: live.multiplierCents,
      correctGuesses: live.correctGuesses, skips: live.skips,
      nextIndex: drawIndex + 1, draws, v, cashedOut: false, reason: "wrong_guess",
    });
  }
  const multiplierCents = stepMultiplierCents(live.multiplierCents, current.rank, action);
  const result: HiloResult = {
    cards: [...live.cards, next], multiplierCents,
    correctGuesses: live.correctGuesses + 1, skips: live.skips,
    nextIndex: drawIndex + 1, draws, v,
  };
  const payout = payoutFor(base.stake_points, multiplierCents, settings.maxPayoutPoints);
  if (payout >= settings.maxPayoutPoints) {
    return settleVersioned(svc, base, "cashed_out", settings.maxPayoutPoints, { ...result, cashedOut: true, reason: "cap" });
  }
  const written = await writeHiLoState(svc, base, result, expectedV);
  return written ?? rereadBet(svc, base);
}

/**
 * Hi-Lo has no clock: a placed bet changes only when the player acts.
 * advanceBet therefore (a) deals card 0 for a fresh bet (the bet route
 * calls advanceBet right after place_bet), and (b) settles a cash-out
 * request at stake x the current multiplier, recomputed here from the
 * stored live state — only after >= 1 correct guess (BC.Game: before
 * that there is nothing to claim; the player can only guess or skip).
 */
async function advanceHiLo(svc: SupabaseClient, bet: BetRow, settings: WagerSettings, opts: { cashout?: boolean }): Promise<BetRow> {
  const ensured = await ensureHiLoState(svc, bet);
  if (!ensured) return bet;
  const { live } = ensured;
  if (opts.cashout && live.correctGuesses >= 1) {
    const payout = payoutFor(ensured.bet.stake_points, live.multiplierCents, settings.maxPayoutPoints);
    return settleVersioned(svc, ensured.bet, "cashed_out", payout, { ...live, cashedOut: true, reason: "manual" });
  }
  return ensured.bet;
}

export type BetView = {
  id: string; game: string; stake: number; payout: number; state: string; nonce: number | null;
  clientSeed: string | null; serverSeedHash: string; revealedServerSeed: string | null;
  roundNumber: number | null;
  doubleRoundNumber: number | null;
  round: { crashPoint: number; revealedServerSeed: string | null } | null;
  params: Record<string, unknown>; result: Record<string, unknown> | null;
  /** Coin Flip only: the live series state of a still-placed bet (past
   *  flips are already resolved, so showing them reveals nothing ahead). */
  live: CoinFlipLive | null;
  /** Mines only: the live board state of a still-placed bet — picks and
   *  multiplier ONLY. Mine positions are never included while placed. */
  minesLive: MinesLive | null;
  /** Tower Legend only: the live climb state of a still-placed bet. It
   *  carries ONLY cleared floors' picks + their (already revealed) traps;
   *  the current and future floors' traps are never included. */
  tower: TowerLive | null;
  /** Hi-Lo only: the live state of a still-placed bet — the cards dealt
   *  face-up so far, the running multiplier and the correct-guess count.
   *  The next card is never included: it is drawn server-side at step
   *  time and stored nowhere. */
  hilo: HiloResult | null;
  createdAt: string; settledAt: string | null;
};

/** Client-safe view. A live round's result is NEVER included. For shared-round
 *  bets, `roundInfo` carries the round's crash point + revealed seed and is
 *  only supplied once that round has crashed. */
export function betView(bet: BetRow, revealedServerSeed: string | null = null, roundInfo: { crashPoint: number; revealedServerSeed: string | null } | null = null): BetView {
  // C1 (Security Review, 3 Dec 2026): a settled bet's stored result can
  // carry its round's crash point (rows settled before the write fix in
  // advanceRoundBet did exactly that). Expose it ONLY when the caller
  // supplied roundInfo — which callers build solely for rounds that have
  // already crashed. Every other game's result is untouched: no other
  // game stores a crashPoint key, so the strip is a no-op for them.
  let result: Record<string, unknown> | null = bet.state === "placed" ? null : bet.result;
  if (result !== null && !roundInfo && "crashPoint" in result) {
    const copy = { ...result };
    delete copy.crashPoint;
    result = copy;
  }
  return {
    id: bet.id, game: bet.game, stake: bet.stake_points, payout: bet.payout_points, state: bet.state,
    nonce: bet.nonce, clientSeed: bet.client_seed, serverSeedHash: bet.server_seed_hash,
    revealedServerSeed: bet.state === "placed" ? null : revealedServerSeed,
    roundNumber: bet.round_id ?? null,
    doubleRoundNumber: bet.double_round_id ?? null,
    round: bet.state === "placed" ? null : roundInfo,
    params: bet.params ?? {}, result,
    live: bet.game === "coin_flip" && bet.state === "placed" ? coinFlipLiveOf(bet) : null,
    minesLive: bet.game === "mines" && bet.state === "placed" ? (() => { const s = minesStateOf(bet); return s ? liveView(s) : null; })() : null,
    tower: bet.game === "tower_legend" && bet.state === "placed" ? towerLiveOf(bet) : null,
    hilo: bet.game === "hi_lo" && bet.state === "placed" ? hiloLiveOf(bet) : null,
    createdAt: bet.created_at, settledAt: bet.settled_at,
  };
}

export async function availableBalance(svc: SupabaseClient, userId: string): Promise<number> {
  return (await pointsSummary(svc, userId)).available;
}

// ---------- Shared Crash rounds ----------

export type RoundView = {
  number: number; phase: "betting" | "flying" | "crashed";
  bettingOpensAt: string; startedAt: string; crashedAt: string;
  serverSeedHash: string;
};

/** Client-safe round view: the seed and crash point are NEVER included. */
export function roundView(round: CrashRound, nowMs: number): RoundView {
  return {
    number: round.round_number, phase: phaseAt(round, nowMs),
    bettingOpensAt: round.betting_opens_at, startedAt: round.started_at, crashedAt: round.crashed_at,
    serverSeedHash: round.server_seed_hash,
  };
}

async function latestRound(svc: SupabaseClient): Promise<CrashRound | null> {
  const { data } = await svc.from("crash_rounds").select("*")
    .order("round_number", { ascending: false }).limit(1).maybeSingle();
  return (data as CrashRound | null) ?? null;
}

/**
 * Seed hash chain state for one ensureRounds call (seed-chain.ts).
 * `legacyBelow`: rounds below this number may use per-round seeds (the
 * pre-chain era + activation buffer); rounds at/above it MUST use chain
 * seeds or not be created at all — never an ad-hoc fallback seed inside
 * or past a series range, which would silently break the published
 * commitment.
 */
type CrashChainState = {
  series: SeedSeries[];
  legacyBelow: number;
  seeds: Map<number, ChainSeed>;
  seededThrough: number;
  generations: number;
};

/**
 * Decide whether this ensureRounds call runs chained, and prepare series
 * state (activation / rollover generation included). Returns null for
 * the legacy path: flag off (the default), or migration-030 not run yet
 * (series table missing) — in both cases behaviour is exactly as before
 * the chain existed, because the code deploys before the migration and
 * activation is a separate deliberate step.
 */
async function prepareCrashChain(svc: SupabaseClient, latest: CrashRound | null): Promise<CrashChainState | null> {
  if (!(await readChainFlag(svc))) return null;
  let series = await loadSeries(svc, "crash");
  if (series === null) return null; // migration-030 not run yet — degrade to legacy
  const nextRound = (latest?.round_number ?? 0) + 1;

  if (series.length === 0) {
    // Activation: series 1 starts a few rounds ahead, so its commitments
    // are public before its first round exists and in-flight rounds are
    // untouched. A racing activator loses cleanly ("existed") and adopts
    // the winner's series.
    const startRound = nextRound + CHAIN_CONFIG.activationBuffer;
    const res = await generateSeries(svc, "crash", 1, startRound);
    if (res === "error") return null; // retry next call; nothing committed yet
    series = await loadSeries(svc, "crash");
    if (!series || series.length === 0) {
      // Series exists but is momentarily unreadable: legacy-seed only
      // below its start, stop at the boundary rather than guess.
      return { series: [], legacyBelow: startRound, seeds: new Map(), seededThrough: 0, generations: 1 };
    }
  } else {
    // Rollover: publish the next series' commitments well before use.
    const lastSeries = series[series.length - 1];
    const end = lastSeries.start_round + lastSeries.length;
    if (end - nextRound < CHAIN_CONFIG.rolloverThreshold) {
      const res = await generateSeries(svc, "crash", lastSeries.series_index + 1, end);
      if (res !== "error") {
        const reloaded = await loadSeries(svc, "crash");
        if (reloaded && reloaded.length > 0) series = reloaded;
      }
      // On error we proceed with what exists; the boundary backstop in
      // nextCrashRound retries generation before any round past the end.
    }
  }

  const legacyBelow = series[0].start_round;
  const seeds = (await fetchChainSeeds(svc, "crash", nextRound, nextRound + 2000)) ?? new Map();
  return { series, legacyBelow, seeds, seededThrough: nextRound + 2000, generations: 0 };
}

/**
 * Build the next round row, or return null to STOP creating rounds this
 * call (chain seed unavailable / generation failed). Stopping is always
 * safe: existing rounds keep play alive and the next poll retries.
 */
async function nextCrashRound(
  svc: SupabaseClient, chain: CrashChainState | null,
  roundNumber: number, opensMs: number, settings: WagerSettings,
): Promise<CrashRound | null> {
  if (!chain || roundNumber < chain.legacyBelow) {
    return buildRound(roundNumber, opensMs, settings.bettingSeconds, settings.crashMaxCents);
  }
  for (;;) {
    const series = chain.series.find(
      (s) => roundNumber >= s.start_round && roundNumber < s.start_round + s.length,
    );
    if (series) {
      let seed = chain.seeds.get(roundNumber);
      if (!seed && roundNumber > chain.seededThrough) {
        const more = await fetchChainSeeds(svc, "crash", roundNumber, roundNumber + 2000);
        if (more) for (const [k, v] of more) chain.seeds.set(k, v);
        chain.seededThrough = roundNumber + 2000;
        seed = chain.seeds.get(roundNumber);
      }
      if (!seed) return null; // missing seed row — stop, never fall back
      return buildRound(roundNumber, opensMs, settings.bettingSeconds, settings.crashMaxCents, seed);
    }
    // Past the last known series: generate the next one synchronously
    // (backstop for backfill crossing a boundary / threshold generation
    // having failed). Bounded per call; failure stops round creation.
    if (chain.series.length === 0 || chain.generations >= 64) return null;
    const lastSeries = chain.series[chain.series.length - 1];
    const res = await generateSeries(
      svc, "crash", lastSeries.series_index + 1, lastSeries.start_round + lastSeries.length,
    );
    chain.generations++;
    if (res === "error") return null;
    const reloaded = await loadSeries(svc, "crash");
    if (!reloaded || reloaded.length === 0) return null;
    chain.series = reloaded;
  }
}

/**
 * Top up the round schedule so a current round and a bettable next round
 * always exist. Rounds chain off the previous round's crash moment; after
 * an idle gap the chain restarts at "now" (round numbers keep climbing).
 * Safe under concurrency: round_number is the PK, a losing insert is
 * ignored and the loop re-reads the canonical row.
 */
export async function ensureRounds(svc: SupabaseClient, settings: WagerSettings): Promise<void> {
  const now = Date.now();
  const latest = await latestRound(svc);

  // Steady state: a current round and a bettable next round already
  // exist — nothing to create, and no chain state to consult.
  if (latest && Date.parse(latest.started_at) > now && Date.parse(latest.crashed_at) > now) return;

  const chain = await prepareCrashChain(svc, latest);

  // The chain NEVER restarts at "now": every round opens the moment the
  // previous round crashes, so if nobody has touched the game for hours,
  // the missed rounds are generated back-to-back until the chain catches
  // up with the clock — the record is continuous, exactly as if players
  // had been watching all along (Emmanuel, 29 Nov 2026). Backfilled rounds
  // are already crashed by the clock when they appear, so they can never
  // accept a bet; any round a player CAN bet on was created — and its
  // seed hash published — before its betting window closed.
  const rows: CrashRound[] = [];
  let last: CrashRound;
  if (latest) {
    last = latest;
  } else {
    const first = await nextCrashRound(svc, chain, 1, now, settings);
    if (!first) return;
    last = first;
    rows.push(last);
  }
  // Append until the newest round launches in the future (so a current
  // round is live and a next round is always queued behind it).
  while ((Date.parse(last.crashed_at) <= now || Date.parse(last.started_at) <= now) && rows.length < 2000) {
    const row = await nextCrashRound(svc, chain, last.round_number + 1, Date.parse(last.crashed_at), settings);
    if (!row) break; // chain seed unavailable — stop; next poll retries
    last = row;
    rows.push(last);
  }
  if (rows.length === 0) return;
  const { error } = await svc.from("crash_rounds")
    .upsert(rows, { onConflict: "round_number", ignoreDuplicates: true });
  if (error) throw new Error(error.message);
}

/** The round currently betting or flying (earliest not-yet-crashed). */
export async function currentRound(svc: SupabaseClient, nowMs: number): Promise<CrashRound | null> {
  const { data } = await svc.from("crash_rounds").select("*")
    .gt("crashed_at", new Date(nowMs).toISOString())
    .order("round_number", { ascending: true }).limit(1).maybeSingle();
  return (data as CrashRound | null) ?? null;
}

/** The round a new bet lands on (earliest not-yet-launched). */
export async function bettableRound(svc: SupabaseClient, nowMs: number): Promise<CrashRound | null> {
  const { data } = await svc.from("crash_rounds").select("*")
    .gt("started_at", new Date(nowMs).toISOString())
    .order("round_number", { ascending: true }).limit(1).maybeSingle();
  return (data as CrashRound | null) ?? null;
}

/** Advance a shared-round bet using the round's own timeline. The crash
 *  point comes from the round row (server-side only); the resolution rules
 *  are exactly the solo game's (auto/cap ceiling beats the crash because
 *  the curve crossed it first; a manual click after the crash busts). */
export async function advanceRoundBet(svc: SupabaseClient, bet: BetRow, settings: WagerSettings, opts: { cashout?: boolean; nowMs: number }): Promise<BetRow> {
  if (bet.state !== "placed" || bet.round_id == null) return bet;
  const { data: round } = await svc.from("crash_rounds").select("*").eq("round_number", bet.round_id).maybeSingle();
  if (!round) throw new Error("round missing");
  const r = round as CrashRound;
  const startedMs = Date.parse(r.started_at);
  if (opts.nowMs < startedMs) return bet; // still queued for its round
  const autoCents = typeof bet.params?.autoCashoutCents === "number" ? (bet.params.autoCashoutCents as number) : null;
  const plan = planFromCrashCents(r.crash_cents, bet.stake_points, autoCents, settings.maxPayoutPoints);
  const tSec = (opts.nowMs - startedMs) / 1000;
  const res = resolveCrash(plan, tSec, !!opts.cashout);
  if (res.status === "running") return bet;
  if (res.status === "busted") {
    return settle(svc, bet.id, "busted", 0, { crashPoint: r.crash_cents / 100, cashedOutAt: null, reason: "crash", round: r.round_number });
  }
  // Max-win ruling (Emmanuel, 7 Dec 2026): same exact-cap rule as the solo
  // path above — a cap win pays settings.maxPayoutPoints to the point, so
  // the payout the player receives is exactly the "Max win" on screen.
  const payout = res.reason === "cap" ? settings.maxPayoutPoints : payoutFor(bet.stake_points, res.cents, settings.maxPayoutPoints);
  // C1 (Security Review, 3 Dec 2026): the crash point is NEVER stored in a
  // cashed_out result — the round is still flying at this moment, and the
  // stored result is exactly what betView / the bet tables read back. A
  // player who cashed out early must not be able to read where the round
  // will crash. (The busted settle above only fires once the crash moment
  // has passed, and betView strips crashPoint at read time regardless —
  // see betView.)
  return settle(svc, bet.id, "cashed_out", payout, {
    cashedOutAt: res.cents / 100, reason: res.reason, round: r.round_number,
  });
}

// ---------- Shared Double rounds ----------

export type DoubleRoundView = {
  number: number; phase: "betting" | "spinning" | "rolled";
  bettingOpensAt: string; startedAt: string; rolledAt: string;
  serverSeedHash: string;
  /** Result segment — included ONLY once betting has closed AND a 2s
   *  skew margin has passed (now >= started_at + 2s, app clock).
   *  Security review M1 (3 Dec 2026): this view reveals on the APP
   *  server's clock while place_double_bet cuts bets off on the
   *  DATABASE clock (at started_at - 1s, migration-024) — the two
   *  margins together guarantee no clock skew between the servers can
   *  open a window where the result is visible but a bet still lands. */
  resultIndex: number | null; resultValue: number | null;
};

export function doubleRoundView(round: DoubleRound, nowMs: number): DoubleRoundView {
  const revealed = nowMs >= Date.parse(round.started_at) + 2000;
  return {
    number: round.round_number, phase: doublePhaseAt(round, nowMs),
    bettingOpensAt: round.betting_opens_at, startedAt: round.started_at, rolledAt: round.rolled_at,
    serverSeedHash: round.server_seed_hash,
    resultIndex: revealed ? round.result_index : null,
    resultValue: revealed ? round.result_value : null,
  };
}

async function latestDoubleRound(svc: SupabaseClient): Promise<DoubleRound | null> {
  const { data } = await svc.from("double_rounds").select("*")
    .order("round_number", { ascending: false }).limit(1).maybeSingle();
  return (data as DoubleRound | null) ?? null;
}

/** Chain Double rounds exactly like Crash's ensureRounds: never restart
 *  at "now", backfill idle gaps (already rolled, never bettable), and
 *  keep a current round plus a queued next round available. */
export async function ensureDoubleRounds(svc: SupabaseClient): Promise<void> {
  const now = Date.now();
  const latest = await latestDoubleRound(svc);
  const rows: DoubleRound[] = [];
  let last: DoubleRound;
  if (latest) {
    last = latest;
  } else {
    last = buildDoubleRound(1, now);
    rows.push(last);
  }
  while ((nextOpensMs(last) <= now || Date.parse(last.started_at) <= now) && rows.length < 2000) {
    last = buildDoubleRound(last.round_number + 1, nextOpensMs(last));
    rows.push(last);
  }
  if (rows.length) {
    const { error } = await svc.from("double_rounds")
      .upsert(rows, { onConflict: "round_number", ignoreDuplicates: true });
    if (error) throw new Error(error.message);
  }
  // Keep the stored status in step with the clock (display/audit only —
  // phases are always derived from timestamps, never from this column).
  await svc.from("double_rounds").update({ status: "rolled" })
    .lte("rolled_at", new Date(now).toISOString()).neq("status", "rolled");
  await svc.from("double_rounds").update({ status: "spinning" })
    .lte("started_at", new Date(now).toISOString()).gt("rolled_at", new Date(now).toISOString())
    .eq("status", "betting");
}

/** The round currently betting, spinning or in its result hold. */
export async function currentDoubleRound(svc: SupabaseClient, nowMs: number): Promise<DoubleRound | null> {
  const { data } = await svc.from("double_rounds").select("*")
    .gt("rolled_at", new Date(nowMs - 1000).toISOString())
    .order("round_number", { ascending: true }).limit(1).maybeSingle();
  return (data as DoubleRound | null) ?? null;
}

/** Settle a Double bet once its round has rolled: winners are cashed_out
 *  at x2 / x14 (capped by max payout), losers busted. The outcome comes
 *  from the round row (server-side only), never from the client. */
export async function advanceDoubleBet(svc: SupabaseClient, bet: BetRow, settings: WagerSettings, opts: { nowMs: number }): Promise<BetRow> {
  if (bet.state !== "placed" || bet.double_round_id == null) return bet;
  const { data: round } = await svc.from("double_rounds").select("*").eq("round_number", bet.double_round_id).maybeSingle();
  if (!round) throw new Error("round missing");
  const r = round as DoubleRound;
  if (opts.nowMs < Date.parse(r.rolled_at)) return bet; // still betting / spinning
  const color = (bet.params as Record<string, unknown>)?.color;
  if (!isDoubleColor(color)) return settle(svc, bet.id, "busted", 0, { resultValue: r.result_value, resultIndex: r.result_index, round: r.round_number, reason: "invalid_color" });
  const result = {
    resultValue: r.result_value, resultIndex: r.result_index, color,
    multiplier: multiplierForColor(color), round: r.round_number,
  };
  if (!isWinningColor(color, r.result_value)) {
    return settle(svc, bet.id, "busted", 0, { ...result, reason: "lose" });
  }
  const payout = Math.min(settings.maxPayoutPoints, bet.stake_points * multiplierForColor(color));
  return settle(svc, bet.id, "cashed_out", payout, { ...result, reason: "win" });
}
