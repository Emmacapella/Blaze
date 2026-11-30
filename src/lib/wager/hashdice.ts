// Hash Dice maths — pure functions, no I/O. All payouts are handled as
// integer CENTS (100 = 1.00x) so payouts never suffer float rounding.
//
// Blaze repricing of BC.Game's Hash Dice (Emmanuel, 30 Nov 2026): BC runs
// a 2% edge (Chance = 98 / Payout); Blaze runs a 3% edge — Chance = 97 /
// Payout, expressed exactly in integers:
//
//   winCount = floor(9700000 / payoutCents)    [winning numbers, of 100000]
//   chance % = winCount / 1000
//   Low  wins iff roll <  winCount
//   High wins iff roll >= 100000 - winCount
//   payout  = min(max_payout, floor(stake * payoutCents / 100))
//
// NOTE on the brief's formula: it wrote floor(970000 / payoutCents) with
// the example "1.96x -> 4,948 numbers ≈ 49.48%", but 4,948 numbers out of
// 100,000 is 4.948%, not 49.48% — a dropped zero. The count that makes
// the brief's own example and its EV identity true is used here:
// floor(9700000 / 196) = 49,489 numbers = 49.489% ≈ the stated 49.48%.
// EV is winCount/100000 x payout <= 0.97 BY CONSTRUCTION: winCount is the
// floor of 9700000/payoutCents, so winCount x payoutCents <= 9,700,000,
// i.e. winCount/100000 x (payoutCents/100) <= 0.97 for every payout.
// At 1.96x: EV = 0.49489 x 1.96 = 0.969984. At 100x: 970 numbers, EV 0.97.
//
// ROLL (BC.Game's published method, kept exactly):
//   digest = HMAC_SHA512(key = server_seed, message = client_seed + ":" + nonce)
//   Walk the digest in 5-hex-char windows (each 0..1,048,575): the first
//   window whose value is < 1,000,000 decides; up to 25 windows are tried
//   (125 hex chars). If all 25 fail, the remaining 3 hex chars are used.
//   roll = value % 100000, an integer in [0, 99999], displayed with
//   leading zeros as a five-digit reel (e.g. 04217).
//
// WORKED EXAMPLE (pinned by scripts/wager/test-hashdice.ts):
//   server_seed = "blaze-doc-example-server-seed"
//                 sha256 = d43f1b2ac5034a8bd3d09a8108dadd1af5dbcb8580f7bfbca7cfa929dbf38dd5
//   client_seed = "blaze-doc-example-client", nonce = 27
//   digest (HMAC-SHA512) =
//     f65f8f976636514b21515a13b1515db0f06002316f6f32e88aa58b6494a4e3cf
//     3aeb8dce9acf1eb160fa6070d68464088a48ac71c1e41ccc8489f073f5b29be0
//   window 0 "f65f8" = 1,009,144  >= 1,000,000 -> skip
//   window 1 "f9766" = 1,021,798  >= 1,000,000 -> skip
//   window 2 "36514" =   222,484  <  1,000,000 -> roll = 222484 % 100000
//   roll = 22484  (reel shows "22484")
//   At payout 1.96x on Low (winCount 49489): 22484 < 49489 -> WIN.
//   At payout 1.96x on High (wins from 50511): 22484 < 50511 -> LOSS.
//   At payout 100x on Low (winCount 970): 22484 >= 970 -> LOSS.

import { hmacSha512Digest } from "./fair";

export const MIN_PAYOUT_CENTS = 101; // 1.01x
export const MAX_PAYOUT_CENTS = 10_000; // 100.00x
export const ROLL_SPACE = 100_000;

export type HashDiceSide = "low" | "high";

export function isHashDiceSide(v: unknown): v is HashDiceSide {
  return v === "low" || v === "high";
}

/** Winning-number count out of 100000 for a payout (integer cents). */
export function winCountFor(payoutCents: number): number {
  return Math.floor(9_700_000 / payoutCents);
}

/** Win chance in percent for a payout, e.g. 196 cents (1.96x) -> 49.489%. */
export function chancePctForPayout(payoutCents: number): number {
  return winCountFor(payoutCents) / 1000;
}

/**
 * The roll from a 128-hex-char HMAC-SHA512 digest — the published
 * 5-hex-window walk described in the header. Pure: the test suite and the
 * in-browser verifier share this exact rule.
 */
export function rollFromDigest(digest: string): number {
  for (let i = 0; i < 25; i++) {
    const v = parseInt(digest.slice(i * 5, i * 5 + 5), 16);
    if (Number.isFinite(v) && v < 1_000_000) return v % ROLL_SPACE;
  }
  // All 25 windows were >= 1,000,000: use the remaining 3 hex chars.
  return parseInt(digest.slice(125, 128), 16) % ROLL_SPACE;
}

/** The roll for a bet, derived ONLY from the stored seeds + nonce. */
export function rollFor(serverSeed: string, clientSeed: string, nonce: number): number {
  return rollFromDigest(hmacSha512Digest(serverSeed, clientSeed, nonce));
}

export function isHashDiceWin(roll: number, winCount: number, side: HashDiceSide): boolean {
  return side === "low" ? roll < winCount : roll >= ROLL_SPACE - winCount;
}

/** Five-digit reel display, leading zeros shown (e.g. 4217 -> "04217"). */
export function formatRoll(roll: number): string {
  return String(Math.max(0, Math.min(99_999, Math.floor(roll)))).padStart(5, "0");
}
