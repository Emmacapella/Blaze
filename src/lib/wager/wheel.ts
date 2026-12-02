// Wheel maths — pure functions, no I/O, no secrets. Safe to import from
// client components: the segment layout is PUBLIC (it is drawn on the
// wheel); only the RESULT segment index is decided server-side, from the
// player's seed pair (see fair.ts and the bet route).
//
// Blaze repricing of BC.Game's Wheel (3% house edge, factor 0.97):
//   Low    payouts {0, 1.17, 1.46}
//   Medium payouts {0, 1.46, 1.95, 2.93, 4.89}
//   High   payouts {0, segments × 0.97} — exactly ONE winning segment,
//          so EV = (segments × 0.97) / segments = 0.970 exactly.
//
// All multipliers are integer CENTS (117 = 1.17x) so payouts never suffer
// float rounding.
//
// SEGMENT ALLOCATIONS (counts per payout tier, tier order = payout order)
// were chosen by exhaustive exact search over every integer count vector
// for every segment count 10–50:
//   * the exact EV, Σ count×payout / segments, NEVER exceeds 0.970
//     (the house edge never drops below 3% — Emmanuel's hard rule);
//   * subject to that, EV is maximised, with sane wheel shapes kept:
//     Low keeps the 1.17 tier at least as common as the 1.46 tier;
//     Medium counts descend across the win tiers and the 0 tier is the
//     single largest group.
//   * With the fixed 2dp payout tables, the tighter band [0.965, 0.970]
//     is arithmetically unreachable for some segment counts (proven by
//     the same exhaustive search — e.g. Medium at 10 segments: the
//     closest achievable EVs under 0.970 top out at 0.926 with a
//     descending allocation). Those combinations therefore sit below
//     the band rather than above 0.970. Exact EVs: Low 0.950–0.970,
//     Medium 0.926–0.967, High 0.970. Overall worst case (highest EV)
//     across all 41×3 combinations is 0.970 — never above.
//   * A tier with count 0 at a given segment count is simply absent
//     from that wheel (and from its legend).

export type WheelRisk = "low" | "medium" | "high";
export const WHEEL_RISKS: WheelRisk[] = ["low", "medium", "high"];
export const MIN_SEGMENTS = 10;
export const MAX_SEGMENTS = 50;

const LOW_PAYOUTS_CENTS = [0, 117, 146];
const MEDIUM_PAYOUTS_CENTS = [0, 146, 195, 293, 489];

/** Payout tiers in cents for a risk level at a segment count. */
export function wheelPayoutsCents(risk: WheelRisk, segments: number): number[] {
  if (risk === "low") return [...LOW_PAYOUTS_CENTS];
  if (risk === "medium") return [...MEDIUM_PAYOUTS_CENTS];
  return [0, segments * 97]; // high: segments × 0.97
}

const LOW_COUNTS: Record<number, number[]> = {
  10: [2, 7, 1], 11: [3, 4, 4], 12: [3, 6, 3], 13: [3, 7, 3], 14: [3, 9, 2],
  15: [3, 11, 1], 16: [3, 12, 1], 17: [4, 9, 4], 18: [4, 11, 3], 19: [4, 12, 3],
  20: [4, 14, 2], 21: [4, 16, 1], 22: [5, 12, 5], 23: [5, 14, 4], 24: [5, 16, 3],
  25: [5, 18, 2], 26: [5, 19, 2], 27: [5, 21, 1], 28: [6, 18, 4], 29: [6, 19, 4],
  30: [6, 21, 3], 31: [6, 23, 2], 32: [6, 24, 2], 33: [6, 26, 1], 34: [7, 23, 4],
  35: [7, 24, 4], 36: [7, 26, 3], 37: [7, 28, 2], 38: [7, 29, 2], 39: [7, 31, 1],
  40: [8, 28, 4], 41: [8, 29, 4], 42: [8, 31, 3], 43: [8, 33, 2], 44: [10, 24, 10],
  45: [8, 36, 1], 46: [9, 33, 4], 47: [12, 19, 16], 48: [9, 36, 3], 49: [9, 38, 2],
  50: [9, 40, 1],
};

const MEDIUM_COUNTS: Record<number, number[]> = {
  10: [5, 3, 1, 1, 0], 11: [5, 3, 3, 0, 0], 12: [8, 1, 1, 1, 1], 13: [6, 5, 1, 1, 0],
  14: [7, 3, 3, 1, 0], 15: [9, 3, 1, 1, 1], 16: [7, 7, 1, 1, 0], 17: [10, 3, 2, 1, 1],
  18: [10, 5, 1, 1, 1], 19: [11, 3, 3, 1, 1], 20: [12, 3, 2, 2, 1], 21: [11, 7, 1, 1, 1],
  22: [13, 3, 3, 2, 1], 23: [13, 5, 2, 2, 1], 24: [13, 5, 4, 1, 1], 25: [16, 3, 2, 2, 2],
  26: [14, 5, 5, 1, 1], 27: [17, 3, 3, 2, 2], 28: [17, 5, 2, 2, 2], 29: [16, 5, 5, 2, 1],
  30: [19, 3, 3, 3, 2], 31: [18, 7, 2, 2, 2], 32: [19, 5, 4, 2, 2], 33: [20, 5, 3, 3, 2],
  34: [20, 5, 5, 2, 2], 35: [23, 3, 3, 3, 3], 36: [21, 7, 3, 3, 2], 37: [22, 5, 5, 3, 2],
  38: [24, 5, 3, 3, 3], 39: [22, 7, 6, 2, 2], 40: [25, 5, 4, 3, 3], 41: [25, 7, 3, 3, 3],
  42: [26, 5, 5, 3, 3], 43: [27, 5, 4, 4, 3], 44: [26, 9, 3, 3, 3], 45: [28, 5, 5, 4, 3],
  46: [28, 7, 4, 4, 3], 47: [28, 7, 6, 3, 3], 48: [31, 5, 4, 4, 4], 49: [29, 7, 7, 3, 3],
  50: [32, 5, 5, 4, 4],
};

/** Segment counts per payout tier (tier order = payout order). */
export function wheelCounts(risk: WheelRisk, segments: number): number[] {
  if (risk === "low") return [...LOW_COUNTS[segments]];
  if (risk === "medium") return [...MEDIUM_COUNTS[segments]];
  return [segments - 1, 1]; // high: one winning segment
}

/**
 * The full segment layout — payout cents per segment index 0..segments-1,
 * in wheel order starting at the pointer and going clockwise. Tiers are
 * spread as evenly as possible (each segment takes the tier furthest
 * behind its fair share — a Bresenham-style interleave), so no payout
 * clusters. This function is the published allocation: the client draws
 * exactly this, and the server pays layout[segmentIndex].
 */
export function wheelLayout(segments: number, risk: WheelRisk): number[] {
  const counts = wheelCounts(risk, segments);
  const tiers = wheelPayoutsCents(risk, segments);
  const placed = counts.map(() => 0);
  const out: number[] = [];
  for (let pos = 0; pos < segments; pos++) {
    let bestTier = 0;
    let bestDeficit = -Infinity;
    for (let t = 0; t < counts.length; t++) {
      if (counts[t] === 0) continue;
      const deficit = (counts[t] * (pos + 1)) / segments - placed[t];
      if (deficit > bestDeficit + 1e-12) {
        bestDeficit = deficit;
        bestTier = t;
      }
    }
    out.push(tiers[bestTier]);
    placed[bestTier]++;
  }
  return out;
}

/** Exact expected value (as a multiplier, e.g. 0.968) — exact arithmetic
 *  on integer cents: Σ count×payoutCents / (100 × segments). */
export function wheelExpectedValue(segments: number, risk: WheelRisk): number {
  const counts = wheelCounts(risk, segments);
  const tiers = wheelPayoutsCents(risk, segments);
  let sum = 0;
  for (let t = 0; t < counts.length; t++) sum += counts[t] * tiers[t];
  return sum / (100 * segments);
}

/**
 * Fairness position (BC.Game's published Wheel method, kept):
 *   u = int32(first 8 hex of the HMAC digest, big-endian) / 0x100000000
 *   position = min(segments, floor(u × segments) + 1)   — 1-indexed
 * The segment index is position − 1.
 */
export function wheelPositionFromU(u: number, segments: number): number {
  return Math.min(segments, Math.floor(u * segments) + 1);
}

/** u from a hex HMAC digest (first 8 hex chars, big-endian int32). */
export function wheelUFromDigest(digest: string): number {
  return parseInt(digest.slice(0, 8), 16) / 0x100000000;
}
