// Crash maths — pure functions, no I/O. All multipliers are handled as
// integer CENTS (100 = 1.00x) so payouts never suffer float rounding
// (e.g. 100 * 1.15 = 114.99999999999999 in floating point).
//
//   crash point (cents) = max(100, floor(0.97 / (1 - r) * 100))     [3% edge]
//   multiplier at server elapsed time t = floor(e^(0.12 t) * 100) cents
//   payout = min(max_payout, floor(stake * cents / 100))
//
// PAYOUT CAP: Crash's "multiplier caps at max_payout / stake" is implemented
// as a server auto-cash-out at that cap (cap cents = floor(max_payout*100/stake)).
// A player who rides to the cap is paid the maximum rather than busted; the
// round then ends exactly as if they had set that auto-cashout themselves.

export const HOUSE_FACTOR = 0.97;
export const GROWTH_RATE = 0.12; // m(t) = e^(0.12 t), t in seconds
export const MIN_AUTO_CASHOUT_CENTS = 101; // 1.01x
export const MAX_AUTO_CASHOUT_CENTS = 10_000_000; // 100,000x

export function crashPointCents(r: number): number {
  return Math.max(100, Math.floor((HOUSE_FACTOR / (1 - r)) * 100));
}

export function multiplierCentsAt(tSec: number): number {
  if (!(tSec > 0)) return 100;
  return Math.max(100, Math.floor(Math.exp(GROWTH_RATE * tSec) * 100));
}

export function payoutFor(stake: number, cents: number, maxPayout: number): number {
  return Math.min(maxPayout, Math.floor((stake * cents) / 100));
}

export type CrashPlan = {
  rawCrashCents: number;
  capCents: number;
  autoCents: number | null;
  /** Multiplier at which the server cashes the player out, if it comes before the crash. */
  winCeilCents: number | null;
  winKind: "auto" | "cap" | null;
};

export function planCrash(r: number, stake: number, autoCents: number | null, maxPayout: number): CrashPlan {
  return planFromCrashCents(crashPointCents(r), stake, autoCents, maxPayout);
}

/** Same plan when the crash point is already known (shared rounds store it). */
export function planFromCrashCents(rawCrashCents: number, stake: number, autoCents: number | null, maxPayout: number): CrashPlan {
  const capCents = Math.max(100, Math.floor((maxPayout * 100) / stake));
  const ceil = autoCents !== null ? Math.min(autoCents, capCents) : capCents;
  const kind: "auto" | "cap" = autoCents !== null && autoCents <= capCents ? "auto" : "cap";
  // Ties WIN (Security & Correctness Review, 3 Dec 2026): an auto-cashout
  // set exactly at the crash point pays — the curve reached the player's
  // number, so the player got out. The same rule makes the round's own
  // maximum (crashMaxCents) a win ceiling instead of a bust: a rider whose
  // cap ceiling equals a maxed-out round's crash point is paid at the cap
  // (resolveCrash checks the win ceiling before the crash).
  const beatsCrash = ceil <= rawCrashCents;
  return { rawCrashCents, capCents, autoCents, winCeilCents: beatsCrash ? ceil : null, winKind: beatsCrash ? kind : null };
}

export type CrashResolution =
  | { status: "running"; multiplierCents: number }
  | { status: "busted"; crashCents: number }
  | { status: "cashed_out"; cents: number; reason: "manual" | "auto" | "cap" };

/**
 * Where does the round stand at server time t? `cashoutRequested` is true only
 * when a cash-out request has just reached the server at time t. The order of
 * checks is the whole fairness story: an auto/cap cash-out that already fired
 * beats a late manual click, and the crash beats everything at/after its point.
 */
export function resolveCrash(plan: CrashPlan, tSec: number, cashoutRequested: boolean): CrashResolution {
  const m = multiplierCentsAt(tSec);
  if (plan.winCeilCents !== null && m >= plan.winCeilCents) {
    return { status: "cashed_out", cents: plan.winCeilCents, reason: plan.winKind ?? "auto" };
  }
  if (m >= plan.rawCrashCents) return { status: "busted", crashCents: plan.rawCrashCents };
  if (cashoutRequested) return { status: "cashed_out", cents: m, reason: "manual" };
  return { status: "running", multiplierCents: m };
}
