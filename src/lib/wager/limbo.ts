// Limbo maths — pure functions, no I/O. All multipliers are handled as
// integer CENTS (100 = 1.00x) so payouts never suffer float rounding.
//
// Blaze repricing of BC.Game's Limbo (Emmanuel, 30 Nov 2026): BC runs a
// 2% edge (0.98 factor); Blaze runs a 3% edge — every formula uses 0.97.
//
//   X      = r in [0, 1) from fair.ts (first 13 hex of the HMAC digest / 2^52)
//   result = max(100, floor(0.97 / (1 - X) * 100))     [cents, min 1.00x]
//   win    = result >= target
//   payout = min(max_payout, floor(stake * target_cents / 100))
//   win chance % = 97 / target_multiplier = 9700 / target_cents
//
// The result formula is the same distribution family as Crash's crash
// point; a Limbo bet is an instant, single-player read of it against the
// player's own target instead of a timed cash-out.

export const HOUSE_FACTOR = 0.97;
export const MIN_TARGET_CENTS = 101; // 1.01x
export const MAX_TARGET_CENTS = 999_999; // 9999.99x

/** The rolled multiplier (cents) for the uniform r of a bet. */
export function limboResultCents(r: number): number {
  return Math.max(100, Math.floor((HOUSE_FACTOR / (1 - r)) * 100));
}

/** Win chance in percent for a target, e.g. 200 cents (2.00x) -> 48.5%. */
export function chancePctForTarget(targetCents: number): number {
  return 9700 / targetCents;
}

/** Target (cents) implied by a win-chance percent, clamped to the valid range. */
export function targetCentsForChancePct(pct: number): number {
  if (!Number.isFinite(pct) || pct <= 0) return MAX_TARGET_CENTS;
  const cents = Math.round(9700 / pct);
  return Math.min(MAX_TARGET_CENTS, Math.max(MIN_TARGET_CENTS, cents));
}

export function isLimboWin(resultCents: number, targetCents: number): boolean {
  return resultCents >= targetCents;
}
