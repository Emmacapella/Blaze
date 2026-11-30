import { hmacDigest } from "./fair";

// Classic Dice maths — pure functions, no I/O. SERVER derivation only; the
// client mirrors these formulas solely to recompute REVEALED seeds in the
// fairness verifier (it decides nothing).
//
// BLAZE REPRICING (Emmanuel, 30 Nov 2026): BC.Game runs Dice at a 2% edge
// (payout = 98 / chance). Blaze's edge is 3% — payout = 97 / chance, never
// below. Chance is an INTEGER percent, 1..96 (at 97 the payout would be
// exactly 1.00x, so 96 is the cap; payout there is floor(9700/96) = 1.01x).
//
//   payoutCents = floor(97 * 100 / chance)          [integer cents, 2dp]
//   payout      = min(max_payout, floor(stake * payoutCents / 100))
//
// FAIRNESS (BC.Game's published Dice formula, kept exactly):
//   digest    = HMAC_SHA256(key = server_seed, message = client_seed + ":" + nonce)
//   roll10001 = floor(int32(digest[0..8)) / 2^32 * 10001)   -> 0..10000
//   roll      = roll10001 / 100                             -> 0.00..100.00
//
// TARGETS: the toggle only flips which side of the slider wins; the win
// chance is unchanged.
//   Roll Under T (T = chance):        wins iff roll <  T  (roll10001 <  T * 100)
//   Roll Over  T (T = 100 - chance):  wins iff roll >  T  (roll10001 >  T * 100)
// A roll landing exactly ON the target loses both ways.
//
// WORKED EXAMPLE (pinned by scripts/wager/dice-sim.ts, cross-checked in Python)
//   server_seed = "blaze-doc-example-server-seed"
//   client_seed = "blaze-doc-example-client", nonce = 7
//   digest = 27946ad25c5e6dbf020f39f4028a104dabd96d6ccef0a01c2c4f5fbea6fc797b
//   first 8 hex = "27946ad2" = 664,038,098 -> / 2^32 = 0.1546084...
//   roll10001 = floor(0.1546084... * 10001) = 1546 -> roll = 15.46
//   sha256(server_seed) = d43f1b2ac5034a8bd3d09a8108dadd1af5dbcb8580f7bfbca7cfa929dbf38dd5

export const DICE_MIN_CHANCE = 1;
export const DICE_MAX_CHANCE = 96;

export type DiceMode = "under" | "over";

export function isDiceChance(v: unknown): v is number {
  return typeof v === "number" && Number.isInteger(v) && v >= DICE_MIN_CHANCE && v <= DICE_MAX_CHANCE;
}

export function payoutCentsForChance(chance: number): number {
  return Math.floor(9700 / chance);
}

/** The slider target for a mode + chance. Under: T = chance. Over: T = 100 - chance. */
export function targetFor(mode: DiceMode, chance: number): number {
  return mode === "under" ? chance : 100 - chance;
}

export function roll10001FromDigest(digest: string): number {
  return Math.floor((parseInt(digest.slice(0, 8), 16) / 2 ** 32) * 10001);
}

export type DiceOutcome = {
  roll10001: number;
  roll: number; // 0.00..100.00, 2dp
  target: number;
  win: boolean;
  payoutCents: number;
};

export function resolveDice(digest: string, mode: DiceMode, chance: number): DiceOutcome {
  const roll10001 = roll10001FromDigest(digest);
  const target = targetFor(mode, chance);
  const win = mode === "under" ? roll10001 < target * 100 : roll10001 > target * 100;
  return { roll10001, roll: roll10001 / 100, target, win, payoutCents: payoutCentsForChance(chance) };
}

/** Full derivation from a seed pair + nonce (the server's one call). */
export function diceOutcome(serverSeed: string, clientSeed: string, nonce: number, mode: DiceMode, chance: number): DiceOutcome {
  return resolveDice(hmacDigest(serverSeed, clientSeed, nonce), mode, chance);
}
