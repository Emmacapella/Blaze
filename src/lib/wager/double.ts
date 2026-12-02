// Double maths — pure functions, no I/O. SERVER derivation only; the
// client mirrors these formulas solely to recompute REVEALED seeds in
// the fairness verifier (it decides nothing).
//
// SHARED-ROUNDS game (BC.Game Double, kept exactly — see below). A wheel /
// strip of 15 segments in this repeating order:
//
//     index:  0  1  2  3  4  5  6  7   8  9  10 11 12 13 14
//     value:  1  14 2  13 3  12 4  💎  11 5  10 6  9  7  8
//
//   value 1..7   -> RED     pays x2
//   value 8..14  -> BLACK   pays x2
//   value 0 (💎) -> DIAMOND pays x14   (segment index 7)
//
//   EV = 7/15 x 2 = 1/15 x 14 = 93.33% for every colour, so the house
//   edge is 6.67% (~7% as BC.Game states it). Emmanuel's rule is a
//   MINIMUM 3% edge (higher allowed), so Blaze keeps BC.Game's x2 / x14
//   payouts EXACTLY — no repricing is needed or wanted here.
//
// FAIRNESS (Crash-style per-round seeds, NOT BC.Game's Bitcoin chain):
//   each round's server seed is created with the round; sha256(seed) is
//   PUBLIC from creation and the seed is revealed after the roll.
//     digest = HMAC_SHA256(server_seed, "double:" + round_number)
//     u      = first 13 hex of digest / 2^52          -> u in [0, 1)
//     index  = floor(u x 15)                          -> 0..14
//     value  = SEGMENTS[index]
//
// ROUND TIMING (total cycle ~11s, matched to BC.Game's ~11s):
//   betting window 6s -> spin 4s -> result hold 1s -> next round opens.
//
// WORKED EXAMPLE (pinned by scripts/wager/test-double.ts, cross-checked
// independently in the delivery report):
//   server_seed = "blaze-doc-example-server-seed"
//     sha256 = d43f1b2ac5034a8bd3d09a8108dadd1af5dbcb8580f7bfbca7cfa929dbf38dd5
//   round 70: digest = HMAC_SHA256(seed, "double:70")
//                  = 7b223856fa0db1a1bc16e055c7ad6a5e3d69a3ce14f8cf8e7a799f700b8f1510
//     first 13 hex = "7b223856fa0db" -> u = 0.4809909069390901
//     index = floor(0.4809909069390901 x 15) = 7 -> SEGMENTS[7] = 0 (💎)
//     A 100-pt diamond bet on round 70 wins 100 x 14 = 1,400 pts.

import { rForMessage } from "./fair";

export const DOUBLE_SEGMENTS = [1, 14, 2, 13, 3, 12, 4, 0, 11, 5, 10, 6, 9, 7, 8] as const;
export const DOUBLE_BETTING_SECONDS = 6;
export const DOUBLE_SPIN_SECONDS = 4;
export const DOUBLE_RESULT_SECONDS = 1;
export const DOUBLE_CYCLE_SECONDS = DOUBLE_BETTING_SECONDS + DOUBLE_SPIN_SECONDS + DOUBLE_RESULT_SECONDS; // 11

export type DoubleColor = "red" | "black" | "diamond";

export function isDoubleColor(v: unknown): v is DoubleColor {
  return v === "red" || v === "black" || v === "diamond";
}

export function colorOfValue(value: number): DoubleColor {
  if (value === 0) return "diamond";
  return value <= 7 ? "red" : "black";
}

export function colorOfIndex(index: number): DoubleColor {
  return colorOfValue(DOUBLE_SEGMENTS[index]);
}

/** Payout multiplier (integer) for a colour: red/black x2, diamond x14. */
export function multiplierForColor(color: DoubleColor): number {
  return color === "diamond" ? 14 : 2;
}

export function isWinningColor(color: DoubleColor, resultValue: number): boolean {
  return colorOfValue(resultValue) === color;
}

/** Result segment index 0..14 for a round, from its server seed. */
export function doubleResultIndex(serverSeed: string, roundNumber: number): number {
  const u = rForMessage(serverSeed, `double:${roundNumber}`);
  return Math.min(14, Math.floor(u * 15));
}

export function doubleResultValue(serverSeed: string, roundNumber: number): number {
  return DOUBLE_SEGMENTS[doubleResultIndex(serverSeed, roundNumber)];
}
