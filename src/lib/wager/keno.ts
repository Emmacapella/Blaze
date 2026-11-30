// Keno maths — pure functions, no I/O. All multipliers are handled as
// integer CENTS (100 = 1.00x) so payouts never suffer float rounding.
//
// Blaze repricing of BC.Game's Keno (Emmanuel, 30 Nov 2026): BC runs a
// 2% edge (0.98 factor); Blaze runs a 3% edge — NEVER below 3%.
//
// THE GAME
//   Board of 40 numbers. The player picks 1–10 numbers and a Risk
//   (Low / Classic / Medium / High), stakes, and 10 numbers are drawn.
//   payout = min(max_payout, floor(stake * multiplierCents(picks, hits,
//   risk) / 100)), where hits = |picks ∩ draw|.
//
// PAYTABLES (PAYTABLE_CENTS below, index [risk][picks-1][hits])
//   Where BC.Game's tables were observed in the 30 Nov scan they are used
//   scaled x0.97/0.98 and rounded to cents (Classic 1/3/5/10 picks; all
//   four risks at 10 picks). The remaining (risk x picks) tables were
//   built in the same family shape — zeros at low hits, rising to the
//   risk's top multiplier; Low pays early and small often, High pays
//   nothing until mid hits then jumps — and tuned at the top end.
//   EVERY table's exact expected value under the hypergeometric draw
//   (pick p, draw 10 of 40: P(hits=h) = C(p,h)·C(40-p,10-h)/C(40,10))
//   lies inside [0.955, 0.970]: the full set runs 0.9572 (Classic 7)
//   to 0.9688 (Classic 10). Pinned by scripts/wager/test-keno.ts, which
//   re-enumerates all 40 tables exactly.
//
// FAIRNESS (published mapping — see the in-game Fairness explainer)
//   The draw comes from the bet's seed pair via fair.ts uniformStream():
//   digest = HMAC_SHA256(server_seed, client_seed + ":" + nonce), then
//   further digests "...:1", "...:2", ... as the stream needs them.
//   A Fisher–Yates shuffle of [1..40] consumes 39 uniforms in order:
//   for i = 39 down to 1, j = floor(u * (i + 1)), swap a[i] and a[j].
//   The first 10 shuffled numbers are the draw.
//
// WORKED EXAMPLE (pinned by scripts/wager/test-keno.ts and reproduced
// independently with Python's hmac module):
//   server_seed = "blaze-doc-example-server-seed"
//                 sha256 = d43f1b2ac5034a8bd3d09a8108dadd1af5dbcb8580f7bfbca7cfa929dbf38dd5
//   client_seed = "blaze-doc-example-client", nonce = 7
//   digest(0)   = 27946ad25c5e6dbf020f39f4028a104dabd96d6ccef0a01c2c4f5fbea6fc797b
//   shuffled    = [4, 38, 40, 23, 14, 30, 19, 3, 11, 8, 21, 13, ...]
//   draw        = [4, 38, 40, 23, 14, 30, 19, 3, 11, 8]
//   Picks [1, 4, 23, 38, 40] on Classic: 4 hits (4, 23, 38, 40) ->
//   multiplier 16.16x -> a 100-pt stake pays 1,616 pts.

import { uniformStream } from "./fair";

export type KenoRisk = "low" | "classic" | "medium" | "high";
export const KENO_RISKS: KenoRisk[] = ["low", "classic", "medium", "high"];

export function isKenoRisk(v: unknown): v is KenoRisk {
  return v === "low" || v === "classic" || v === "medium" || v === "high";
}

export const KENO_NUMBERS = 40;
export const KENO_DRAW_COUNT = 10;
export const KENO_MAX_PICKS = 10;

/** Valid picks: 1–10 unique integers in 1..40. Returns a sorted copy or null. */
export function validPicks(v: unknown): number[] | null {
  if (!Array.isArray(v) || v.length < 1 || v.length > KENO_MAX_PICKS) return null;
  const seen = new Set<number>();
  for (const n of v) {
    if (typeof n !== "number" || !Number.isInteger(n) || n < 1 || n > KENO_NUMBERS) return null;
    if (seen.has(n)) return null;
    seen.add(n);
  }
  return [...seen].sort((a, b) => a - b);
}

// Paytables in integer cents, [risk][picks - 1][hits 0..picks].
export const PAYTABLE_CENTS: Record<KenoRisk, number[][]> = {
  low: [
    [0, 387],
    [0, 115, 900],
    [0, 110, 166, 2036],
    [0, 89, 133, 200, 8800],
    [0, 87, 130, 195, 293, 14108],
    [0, 0, 142, 213, 320, 7200, 28800],
    [0, 0, 126, 190, 285, 428, 9300, 37200],
    [0, 0, 102, 154, 231, 346, 3040, 15200, 60800],
    [0, 0, 88, 133, 200, 300, 450, 3520, 17600, 70400],
    [0, 0, 107, 117, 127, 176, 342, 1273, 4898, 24494, 97979],
  ],
  classic: [
    [0, 387],
    [0, 70, 1200],
    [0, 97, 303, 1018],
    [0, 91, 174, 331, 2200],
    [0, 24, 137, 401, 1616, 3527],
    [0, 0, 136, 258, 492, 3840, 4800],
    [0, 0, 106, 202, 385, 732, 4960, 6200],
    [0, 0, 0, 221, 420, 799, 3800, 6080, 7600],
    [0, 0, 0, 164, 311, 592, 1125, 4400, 7040, 8800],
    [0, 0, 0, 137, 220, 440, 783, 1665, 4898, 7838, 9797],
  ],
  medium: [
    [0, 387],
    [0, 39, 1404],
    [0, 0, 523, 2036],
    [0, 0, 232, 535, 11000],
    [0, 0, 175, 402, 926, 17635],
    [0, 0, 82, 190, 438, 16800, 33600],
    [0, 0, 0, 283, 651, 1498, 21700, 43400],
    [0, 0, 0, 185, 427, 983, 6840, 34200, 68400],
    [0, 0, 0, 138, 317, 730, 1681, 7920, 39600, 79200],
    [0, 0, 0, 156, 195, 391, 685, 2547, 9797, 48989, 97979],
  ],
  high: [
    [0, 387],
    [0, 0, 1667],
    [0, 0, 477, 2545],
    [0, 0, 218, 611, 11000],
    [0, 0, 0, 842, 2359, 17635],
    [0, 0, 0, 213, 599, 26880, 33600],
    [0, 0, 0, 240, 672, 1882, 34720, 43400],
    [0, 0, 0, 0, 472, 1323, 34200, 54720, 68400],
    [0, 0, 0, 0, 431, 1208, 3384, 39600, 63360, 79200],
    [0, 0, 0, 0, 342, 783, 1273, 6172, 48989, 78383, 97979],
  ],
};

/** The paytable (multiplier cents by hits) for a pick count + risk. */
export function paytableCents(pickCount: number, risk: KenoRisk): number[] {
  return PAYTABLE_CENTS[risk][pickCount - 1] ?? [];
}

/** Multiplier in integer cents for a settled bet. */
export function multiplierCents(pickCount: number, hits: number, risk: KenoRisk): number {
  return paytableCents(pickCount, risk)[hits] ?? 0;
}

/** Exact hypergeometric probability of exactly `hits` when picking
 *  `pickCount` numbers and drawing 10 of 40. */
export function hitProbability(pickCount: number, hits: number): number {
  const choose = (n: number, k: number): number => {
    if (k < 0 || k > n) return 0;
    let r = 1;
    for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
    return r;
  };
  return (choose(pickCount, hits) * choose(KENO_NUMBERS - pickCount, KENO_DRAW_COUNT - hits)) / choose(KENO_NUMBERS, KENO_DRAW_COUNT);
}

/** Exact expected value (RTP) of one paytable, by enumeration. */
export function tableEv(pickCount: number, risk: KenoRisk): number {
  const table = paytableCents(pickCount, risk);
  let ev = 0;
  for (let h = 0; h <= pickCount; h++) ev += hitProbability(pickCount, h) * (table[h] / 100);
  return ev;
}

/**
 * The 10 drawn numbers for a bet, derived ONLY from its stored seeds:
 * Fisher–Yates shuffle of [1..40] driven by fair.ts uniformStream(),
 * first 10 entries of the shuffled array.
 */
export function drawFor(serverSeed: string, clientSeed: string, nonce: number): number[] {
  const a = Array.from({ length: KENO_NUMBERS }, (_, i) => i + 1);
  const stream = uniformStream(serverSeed, clientSeed, nonce);
  for (let i = KENO_NUMBERS - 1; i >= 1; i--) {
    const u = stream.next().value as number;
    const j = Math.floor(u * (i + 1));
    const tmp = a[i]; a[i] = a[j]; a[j] = tmp;
  }
  return a.slice(0, KENO_DRAW_COUNT);
}

/** How many of the player's picks appear in the draw. */
export function countHits(picks: number[], draw: number[]): number {
  const drawn = new Set(draw);
  return picks.filter((n) => drawn.has(n)).length;
}

/** Payout in points: floor(stake x multiplier), capped at max payout. */
export function kenoPayout(stake: number, pickCount: number, hits: number, risk: KenoRisk, maxPayout: number): number {
  const cents = multiplierCents(pickCount, hits, risk);
  if (cents <= 0) return 0;
  return Math.min(maxPayout, Math.floor((stake * cents) / 100));
}
