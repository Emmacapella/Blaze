import { NextResponse } from "next/server";
import type { SupabaseClient, User } from "@supabase/supabase-js";
import { createServiceSupabase } from "@/lib/supabase";
import { pointsSummary, userFromToken } from "@/lib/accounts";
import { newDefaultClientSeed, newServerSeed, rFor, sha256Hex } from "./fair";
import { payoutFor, planCrash, planFromCrashCents, resolveCrash } from "./crash";
import { drawCard, emptyResult, isCorrectGuess, stepMultiplierCents, type HiloAction, type HiloResult } from "./hilo";
import { buildRound, phaseAt, type CrashRound } from "./rounds";

// Server-side wagering helpers shared by every /api/wager/* route.
// SERVER ONLY (uses the service-role client and the active server seed).

export const WAGER_GAMES = ["crash", "dice", "limbo", "plinko", "wheel", "coin_flip", "hi_lo"] as const;
export type WagerGame = (typeof WAGER_GAMES)[number];
/** Games whose engines are live. Add each game here only when it passes its test gates. */
export const LIVE_GAMES: WagerGame[] = ["crash", "hi_lo"];

export type WagerSettings = {
  enabled: boolean; minStake: number; maxStake: number; maxPayoutPoints: number;
  bettingSeconds: number; crashMaxCents: number;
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
  if (m.includes("wager_round_active")) return NextResponse.json({ error: "Finish your active round first" }, { status: 409 });
  if (m.includes("wager_no_round")) return NextResponse.json({ error: "Rounds unavailable, try again" }, { status: 503 });
  if (m.includes("wager_slot_invalid")) return NextResponse.json({ error: "Invalid bet slot" }, { status: 400 });
  return NextResponse.json({ error: "Could not complete the request" }, { status: 500 });
}

// ---------- Seeds ----------

export type ActiveSeedPublic = { id: string; server_seed_hash: string; client_seed: string; next_nonce: number };

/** Active seed row WITHOUT the secret server seed — safe to shape into responses. */
export async function ensureSeeds(svc: SupabaseClient, userId: string): Promise<ActiveSeedPublic> {
  const read = () =>
    svc.from("user_seeds").select("id, server_seed_hash, client_seed, next_nonce")
      .eq("user_id", userId).eq("active", true).maybeSingle();
  const first = await read();
  if (first.data) return first.data as ActiveSeedPublic;
  const seed = newServerSeed();
  // A concurrent first request may win the unique-active index; re-read below.
  await svc.from("user_seeds").insert({
    user_id: userId, server_seed: seed, server_seed_hash: sha256Hex(seed), client_seed: newDefaultClientSeed(),
  });
  const again = await read();
  if (!again.data) throw new Error("seed unavailable");
  return again.data as ActiveSeedPublic;
}

export function freshSeedPair(): { seed: string; hash: string } {
  const seed = newServerSeed();
  return { seed, hash: sha256Hex(seed) };
}

// ---------- Bets ----------

export type BetRow = {
  id: string; user_id: string; game: string; stake_points: number; payout_points: number;
  state: "placed" | "settled" | "cashed_out" | "busted"; idempotency_key: string;
  seed_id: string | null; client_seed: string | null; nonce: number | null; server_seed_hash: string;
  params: Record<string, unknown>; result: Record<string, unknown> | null;
  round_id: number | null;
  created_at: string; settled_at: string | null;
};

async function settle(svc: SupabaseClient, betId: string, state: "cashed_out" | "busted", payout: number, result: Record<string, unknown>): Promise<BetRow> {
  const { data, error } = await svc.rpc("settle_bet", { p_bet: betId, p_state: state, p_payout: payout, p_result: result });
  if (error || !data) throw new Error(error?.message ?? "settle failed");
  return (data as { bet: BetRow }).bet;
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
  if (bet.round_id != null) return advanceRoundBet(svc, bet, settings, opts);
  if (bet.game === "hi_lo") {
    // Hi-Lo is a STEP game: guesses/skips move it via stepHiloBet() below.
    // The only lazy advance is a cash-out request, settled from the bet
    // row's own server-written result (never from client data), and only
    // after >= 1 correct guess (BC.Game: before that there is nothing to
    // claim — the player can only guess or skip).
    if (!opts.cashout) return bet;
    const res = bet.result as HiloResult | null;
    if (!res || !Array.isArray(res.cards) || res.correctGuesses < 1) return bet;
    const payout = payoutFor(bet.stake_points, res.multiplierCents, settings.maxPayoutPoints);
    return settle(svc, bet.id, "cashed_out", payout, { ...res, reason: "manual" });
  }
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
  const payout = payoutFor(bet.stake_points, res.cents, settings.maxPayoutPoints);
  return settle(svc, bet.id, "cashed_out", payout, {
    crashPoint: plan.rawCrashCents / 100, cashedOutAt: res.cents / 100, reason: res.reason,
  });
}

export type BetView = {
  id: string; game: string; stake: number; payout: number; state: string; nonce: number | null;
  clientSeed: string | null; serverSeedHash: string; revealedServerSeed: string | null;
  roundNumber: number | null;
  round: { crashPoint: number; revealedServerSeed: string | null } | null;
  params: Record<string, unknown>; result: Record<string, unknown> | null;
  createdAt: string; settledAt: string | null;
};

/** Client-safe view. A live round's result is NEVER included. For shared-round
 *  bets, `roundInfo` carries the round's crash point + revealed seed and is
 *  only supplied once that round has crashed. */
export function betView(bet: BetRow, revealedServerSeed: string | null = null, roundInfo: { crashPoint: number; revealedServerSeed: string | null } | null = null): BetView {
  return {
    id: bet.id, game: bet.game, stake: bet.stake_points, payout: bet.payout_points, state: bet.state,
    nonce: bet.nonce, clientSeed: bet.client_seed, serverSeedHash: bet.server_seed_hash,
    revealedServerSeed: bet.state === "placed" ? null : revealedServerSeed,
    roundNumber: bet.round_id ?? null,
    round: bet.state === "placed" ? null : roundInfo,
    params: bet.params ?? {}, result: bet.state === "placed" ? null : bet.result,
    createdAt: bet.created_at, settledAt: bet.settled_at,
  };
}

export async function availableBalance(svc: SupabaseClient, userId: string): Promise<number> {
  return (await pointsSummary(svc, userId)).available;
}

// ---------- Hi-Lo (step game) ----------

/** Client-safe Hi-Lo view. Unlike betView it INCLUDES the live result:
 *  the cards in it have already been dealt face-up to the player, and no
 *  future card is ever stored in the result — each next card is drawn
 *  server-side at step time from the seed + nonce + card index. */
export function hiloBetView(bet: BetRow, revealedServerSeed: string | null = null): BetView {
  const v = betView(bet, revealedServerSeed);
  return { ...v, result: bet.result };
}

async function hiloServerSeed(svc: SupabaseClient, bet: BetRow): Promise<string> {
  if (bet.seed_id == null || bet.client_seed == null || bet.nonce == null) throw new Error("seed missing");
  const { data: seedRow } = await svc.from("user_seeds").select("server_seed").eq("id", bet.seed_id).maybeSingle();
  if (!seedRow) throw new Error("seed missing");
  return seedRow.server_seed as string;
}

async function saveHiloResult(svc: SupabaseClient, bet: BetRow, result: HiloResult): Promise<BetRow> {
  const { error } = await svc.from("bets").update({ result }).eq("id", bet.id).eq("state", "placed");
  if (error) throw new Error(error.message);
  const { data } = await svc.from("bets").select("*").eq("id", bet.id).maybeSingle();
  if (!data) throw new Error("bet missing");
  return data as BetRow;
}

/** Deal card 0 for a freshly placed Hi-Lo bet (idempotent: a bet that
 *  already has cards — an idempotent replay — is returned untouched). */
export async function dealHiloBet(svc: SupabaseClient, bet: BetRow): Promise<BetRow> {
  if (bet.game !== "hi_lo" || bet.state !== "placed") return bet;
  const existing = bet.result as HiloResult | null;
  if (existing && Array.isArray(existing.cards) && existing.cards.length > 0) return bet;
  const serverSeed = await hiloServerSeed(svc, bet);
  const first = drawCard(serverSeed, bet.client_seed!, bet.nonce!, 0);
  return saveHiloResult(svc, bet, emptyResult(first));
}

/**
 * One Hi-Lo step, decided entirely server-side: the next card is drawn
 * from (server seed, client seed, nonce, card index) at request time.
 *  - skip: the drawn card replaces the current card; no guess, no
 *    multiplier change.
 *  - higher/lower: correct -> multiplier steps by 0.97 / P (integer-cent
 *    maths, floored once per step — see hilo.ts); reaching the payout cap
 *    auto-cashes at the cap. Wrong -> busted, payout 0, stake lost.
 */
export async function stepHiloBet(svc: SupabaseClient, bet: BetRow, action: HiloAction, settings: WagerSettings): Promise<BetRow> {
  if (bet.game !== "hi_lo" || bet.state !== "placed") return bet;
  const dealt = await dealHiloBet(svc, bet);
  const res = dealt.result as HiloResult;
  const current = res.cards[res.cards.length - 1];
  const serverSeed = await hiloServerSeed(svc, dealt);
  const next = drawCard(serverSeed, dealt.client_seed!, dealt.nonce!, res.cards.length);
  const cards = [...res.cards, next];

  if (action === "skip") {
    return saveHiloResult(svc, dealt, { ...res, cards, skips: res.skips + 1, lastAction: "skip", lastCorrect: undefined });
  }

  if (!isCorrectGuess(action, current.rank, next.rank)) {
    return settle(svc, dealt.id, "busted", 0, {
      ...res, cards, lastAction: action, lastCorrect: false, reason: "wrong_guess",
    });
  }

  const multiplierCents = stepMultiplierCents(res.multiplierCents, current.rank, action);
  const updated: HiloResult = {
    ...res, cards, multiplierCents,
    correctGuesses: res.correctGuesses + 1, lastAction: action, lastCorrect: true,
  };
  // Payout cap: reaching it auto-cashes at the cap (player-friendly,
  // same rule as Crash's cap).
  if (payoutFor(dealt.stake_points, multiplierCents, settings.maxPayoutPoints) >= settings.maxPayoutPoints) {
    return settle(svc, dealt.id, "cashed_out", settings.maxPayoutPoints, { ...updated, reason: "cap" });
  }
  return saveHiloResult(svc, dealt, updated);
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
 * Top up the round schedule so a current round and a bettable next round
 * always exist. Rounds chain off the previous round's crash moment; after
 * an idle gap the chain restarts at "now" (round numbers keep climbing).
 * Safe under concurrency: round_number is the PK, a losing insert is
 * ignored and the loop re-reads the canonical row.
 */
export async function ensureRounds(svc: SupabaseClient, settings: WagerSettings): Promise<void> {
  const now = Date.now();
  const latest = await latestRound(svc);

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
    last = buildRound(1, now, settings.bettingSeconds, settings.crashMaxCents);
    rows.push(last);
  }
  // Append until the newest round launches in the future (so a current
  // round is live and a next round is always queued behind it).
  while ((Date.parse(last.crashed_at) <= now || Date.parse(last.started_at) <= now) && rows.length < 2000) {
    last = buildRound(last.round_number + 1, Date.parse(last.crashed_at), settings.bettingSeconds, settings.crashMaxCents);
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
  const payout = payoutFor(bet.stake_points, res.cents, settings.maxPayoutPoints);
  return settle(svc, bet.id, "cashed_out", payout, {
    crashPoint: r.crash_cents / 100, cashedOutAt: res.cents / 100, reason: res.reason, round: r.round_number,
  });
}
