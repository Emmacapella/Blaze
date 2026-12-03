// Coin Flip maths — pure functions, no I/O. SERVER derivation only; the
// client displays what the server resolved and never computes an outcome.
//
// SERIES GAME (BC.Game CoinFlip model, repriced to Blaze's 3% edge):
//   - The player stakes once, then calls heads or tails flip after flip.
//   - Each correct call extends the SERIES by 1; a wrong call busts the
//     bet (stake lost). The player may cash out after any correct call.
//   - Multiplier after n consecutive correct calls, in integer CENTS:
//         multiplierCents(n) = 97 * 2^n        (n=1 -> 194 = 1.94x)
//     i.e. 2^n x 0.97 — BC.Game's 0.98 factor repriced by the 0.97 rule.
//   - Payout = min(max_payout, floor(stake * multiplierCents / 100)).
//     If a correct flip makes the payout reach the cap, the series is
//     cashed out automatically at the cap (riding longer pays no more).
//   - RTP: every flip is a fair 50/50, so cashing out after ANY fixed
//     number of wins returns 0.97 x stake in expectation — RTP 97% for
//     every strategy (verified by scripts/wager/sim-coinflip.ts).
//
// FAIRNESS (published mapping — see the in-game Fairness explainer):
//   digest = HMAC_SHA256(key = server_seed,
//                        message = client_seed + ":" + nonce + ":" + round)
//   where round is the 0-based step index WITHIN the series (the bet's
//   nonce is fixed for the whole series; the round separates the flips).
//   Take the first 8 hex chars as an unsigned 32-bit integer v:
//         x = v / 2^32 * 2  in [0, 2);   floor(x) = 0 -> heads, 1 -> tails.
//   (Equivalently: v < 2^31 is heads, otherwise tails.)
//
// WORKED EXAMPLE (pinned by scripts/wager/test-coinflip.ts and reproduced
// independently with Python's hmac module):
//   server_seed = "blaze-doc-example-server-seed"
//                 sha256 = d43f1b2ac5034a8bd3d09a8108dadd1af5dbcb8580f7bfbca7cfa929dbf38dd5
//   client_seed = "blaze-doc-example-client", nonce = 7
//   round 0: message "blaze-doc-example-client:7:0"
//            digest 4239c9aeec63a28b... first 8 hex 4239c9ae = 1,111,083,438
//            x = 0.517389... -> heads
//   round 1: message "blaze-doc-example-client:7:1"
//            digest f213bec3f9005233... first 8 hex f213bec3 = 4,061,380,291
//            x = 1.891228... -> tails
//   round 2: message "blaze-doc-example-client:7:2"
//            digest c9d0b92bb1babb56... first 8 hex c9d0b92b = 3,385,899,307
//            x = 1.576682... -> tails
//   A player calling heads, tails, tails wins 3 straight -> series 3 ->
//   multiplier 97 * 2^3 = 776 cents = 7.76x.

import { hmacDigestForMessage } from "./fair";

export type CoinSide = "heads" | "tails";

export function isCoinSide(v: unknown): v is CoinSide {
  return v === "heads" || v === "tails";
}

/** Series multiplier in integer cents after `series` correct calls. */
export function seriesMultiplierCents(series: number): number {
  if (!Number.isInteger(series) || series < 1) return 0;
  return 97 * 2 ** series;
}

/** The flip for one series step, derived ONLY from the stored seeds. */
export function flipFor(serverSeed: string, clientSeed: string, nonce: number, round: number): CoinSide {
  const digest = hmacDigestForMessage(serverSeed, `${clientSeed}:${nonce}:${round}`);
  const v = parseInt(digest.slice(0, 8), 16);
  return v < 2 ** 31 ? "heads" : "tails";
}

export type FlipRecord = { round: number; choice: CoinSide; side: CoinSide; correct: boolean };

export type CoinFlipLive = {
  series: number;
  multiplierCents: number;
  cashoutPoints: number;
  flips: FlipRecord[];
  /**
   * Optimistic-concurrency version of the stored live state (Security &
   * Correctness Review M2): absent on legacy rows (reads as 0), incremented
   * on every placed-state write, and the write only lands where the stored
   * version still equals the version that was read — parallel steps can no
   * longer overwrite each other. Step games mirror this pattern (Hi-Lo: C2).
   */
  v?: number;
};

/** The live state stored in bets.result while a series is still placed. */
export function liveState(series: number, flips: FlipRecord[], stake: number, maxPayout: number): CoinFlipLive {
  const multiplierCents = seriesMultiplierCents(series);
  return {
    series,
    multiplierCents,
    cashoutPoints: Math.min(maxPayout, Math.floor((stake * multiplierCents) / 100)),
    flips,
  };
}
