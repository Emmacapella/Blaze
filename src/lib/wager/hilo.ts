// Hi-Lo maths — pure functions, no I/O. SERVER derivation only: cards are
// drawn in src/lib/wager/server.ts from the player's seed pair; this file
// is also safe to import from the client for DISPLAY maths (chances and
// next-step multipliers are public formulas), never for outcomes.
//
// MODEL (BC.Game Hilo, repriced to Blaze's 3% edge — factor 0.97)
//   Ranks are indexed A=0, 2=1, … K=12 (Ace LOWEST, King highest), drawn
//   from an infinite-deck rank model: every draw is uniform over 13 ranks
//   and 4 suits, independent of previous cards.
//   P(higher or same | current rank idx) = (13 - idx) / 13
//   P(lower  or same | current rank idx) = (idx + 1) / 13
//   An equal rank wins on BOTH sides ("or same").
//   Each correct guess multiplies the running total multiplier by
//   0.97 / P(that guess). Skip replaces the current card with a fresh
//   draw — no guess, no multiplier change. Wrong guess busts (stake lost).
//   Cash out is enabled only after >= 1 correct guess; payout =
//   floor(stake x total multiplier), capped at the wager max payout
//   (reaching the cap on a step auto-cashes at the cap).
//
// ROUNDING (stated per the brief): all multipliers are integer CENTS
// (100 = 1.00x). A correct step is
//   newCents = floor(oldCents x 97 x 13 / (100 x winningRanks))
// computed in exact integer arithmetic and floored ONCE per step, so the
// running multiplier can only ever round DOWN in the house's favour by
// less than 0.01x per step. Payouts floor to whole points, as everywhere
// in the wager core.
//
// FAIRNESS / CARD DRAW (published mapping)
//   digest = HMAC_SHA256(key = server_seed,
//                        message = client_seed + ":" + nonce + ":" + round)
//   where round is the card's DRAW index in the round (0 = the dealt
//   card; EVERY step — guess or skip — consumes exactly one draw, so
//   the n-th card the player ever sees is draw n; for round 0 the
//   message is just client_seed + ":" + nonce, matching fair.ts
//   hmacDigest). Then:
//     u  = int32(digest[0..8),  16) / 2^32  -> rank = floor(u  x 13)
//     u2 = int32(digest[8..16), 16) / 2^32  -> suit = floor(u2 x 4)
//   Suits are cosmetic: 0=♠ 1=♥ 2=♦ 3=♣.
//
// WORKED EXAMPLE (reproduce with any HMAC tool; pinned in the report)
//   server_seed = "blaze-doc-example-server-seed"
//   client_seed = "blaze-doc-example-client", nonce = 7
//   sha256(server_seed) = d43f1b2ac5034a8bd3d09a8108dadd1af5dbcb8580f7bfbca7cfa929dbf38dd5
//   Card 0: digest = HMAC(seed, "blaze-doc-example-client:7")
//         = 27946ad25c5e6dbf020f39f4028a104dabd96d6ccef0a01c2c4f5fbea6fc797b
//         first 8 hex 27946ad2 = 664038098 -> u = 0.1546084178
//         rank = floor(u x 13) = 2 -> "3"; next 8 hex 5c5e6dbf
//         -> u2 = 0.3608158675 -> suit = floor(u2 x 4) = 1 -> ♥  =>  3♥
//   Card 1: digest = HMAC(seed, "blaze-doc-example-client:7:1")
//         = f213bec3f9005233cb65c41361ed91979663b6fd36461de498f5e7d699e90673
//         first 8 hex f213bec3 -> u = 0.9456137873 -> rank 12 -> K;
//         next 8 hex f9005233 -> suit 3 -> ♣  =>  K♣
//   Step: from 3♥ (idx 2), "Higher Or Same" has P = 11/13 = 84.62%.
//         K >= 3, so the guess is correct and the multiplier goes
//         floor(100 x 97 x 13 / (100 x 11)) = floor(114.63…) = 114 cents
//         = 1.14x.

import { hmacDigest, TWO_32 } from "./fair";

export const RANK_LABELS = ["A", "2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K"] as const;
export const SUIT_LABELS = ["♠", "♥", "♦", "♣"] as const;

export type HiloCard = { rank: number; suit: number };
export type HiloAction = "higher" | "lower" | "skip";

export type HiloResult = {
  cards: HiloCard[];
  multiplierCents: number;
  correctGuesses: number;
  skips: number;
  /** Draw counter (security fix, 3 Dec 2026 review C2): the fairness
   *  round index the NEXT card will be drawn at. Starts at 1 (card 0 is
   *  the deal) and increments on EVERY draw — guesses and skips alike.
   *  A skip replaces the current card with the draw at nextIndex; it must
   *  never leave the counter unchanged, or the following guess would
   *  redraw the identical card (and equal rank wins on both sides, so
   *  the guess could not lose). Optional in the type because results
   *  stored before the fix have no counter; the server normalises those
   *  on first touch. */
  nextIndex?: number;
  /** Every card drawn so far, in draw order (including cards a skip
   *  replaced) — lets verification re-derive each card at its own round
   *  index. Only already-dealt cards are ever in it; the next card is
   *  drawn at step time and stored nowhere in advance. */
  draws?: HiloCard[];
  /** Optimistic-concurrency version (review M2): incremented on every
   *  state write; the writer guards its update on the version it read,
   *  so two parallel steps can never overwrite each other. */
  v?: number;
  lastAction?: HiloAction;
  lastCorrect?: boolean;
  reason?: string;
};

/** Card from a fairness digest — the published mapping above. */
export function cardFromDigest(digest: string): HiloCard {
  const u = parseInt(digest.slice(0, 8), 16) / TWO_32;
  const u2 = parseInt(digest.slice(8, 16), 16) / TWO_32;
  return { rank: Math.floor(u * 13), suit: Math.floor(u2 * 4) };
}

/** Draw card `round` (0-based index in the round) for a bet. SERVER ONLY
 *  in spirit: it needs the secret server seed, which never leaves the
 *  server while the seed pair is active. */
export function drawCard(serverSeed: string, clientSeed: string, nonce: number, round: number): HiloCard {
  return cardFromDigest(hmacDigest(serverSeed, clientSeed, nonce, round));
}

/** Winning rank count (out of 13) for a guess from rank `idx`. */
export function winningRanks(idx: number, action: "higher" | "lower"): number {
  return action === "higher" ? 13 - idx : idx + 1;
}

/** Chance in [0,1] that the guess wins from rank `idx`. */
export function chanceFor(idx: number, action: "higher" | "lower"): number {
  return winningRanks(idx, action) / 13;
}

export function isCorrectGuess(action: "higher" | "lower", currentIdx: number, nextIdx: number): boolean {
  return action === "higher" ? nextIdx >= currentIdx : nextIdx <= currentIdx;
}

/** One correct step, integer cents, floored once — see ROUNDING above. */
export function stepMultiplierCents(currentCents: number, idx: number, action: "higher" | "lower"): number {
  const win = winningRanks(idx, action);
  return Math.floor((currentCents * 97 * 13) / (100 * win));
}

/** The total multiplier (cents) if this guess wins next — for display. */
export function nextMultiplierCents(currentCents: number, idx: number, action: "higher" | "lower"): number {
  return stepMultiplierCents(currentCents, idx, action);
}

export function cardLabel(card: HiloCard): string {
  return `${RANK_LABELS[card.rank]}${SUIT_LABELS[card.suit]}`;
}

export function emptyResult(firstCard: HiloCard): HiloResult {
  return { cards: [firstCard], multiplierCents: 100, correctGuesses: 0, skips: 0, nextIndex: 1, draws: [firstCard], v: 0 };
}
