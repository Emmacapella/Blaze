// Offline RTP simulation for Coin Flip. Not shipped to production.
// Run:  tsx scripts/wager/sim-coinflip.ts [series]
//
// Every flip uses the REAL derivation path (HMAC-SHA256 over
// client:nonce:round, first 8 hex chars -> heads/tails) with a fixed test
// seed, and the real seriesMultiplierCents(). Two fixed strategies:
//   A) cash out after 1 correct flip  -> wins floor(stake x 1.94) at p=1/2
//   B) cash out after 3 correct flips -> wins floor(stake x 7.76) at p=1/8
// Theory: both return exactly 97% before stake flooring (0.5 x 1.94 and
// 0.125 x 7.76 both equal 0.97). Stake 100 divides both payouts exactly,
// so the simulated RTP should land within noise of 97.000% and must
// never exceed 97.5%.
import { flipFor, seriesMultiplierCents } from "../../src/lib/wager/coinflip";

const seriesCount = Number(process.argv[2] ?? 1_000_000);
const SEED = "blaze-simulation-fixed-test-seed";
const CLIENT = "sim-client";
const STAKE = 100;
const MAX_PAYOUT = 1_000_000_000; // cap disabled: this measures the raw edge

function runStrategy(cashOutAt: number): { rtp: number; winRate: number } {
  let paid = 0;
  let wins = 0;
  for (let nonce = 0; nonce < seriesCount; nonce++) {
    // The player always calls heads; flips are 50/50 so the call is arbitrary.
    let series = 0;
    for (let round = 0; round < cashOutAt; round++) {
      if (flipFor(SEED, CLIENT, nonce, round) === "heads") series++;
      else break;
    }
    if (series === cashOutAt) {
      wins++;
      paid += Math.min(MAX_PAYOUT, Math.floor((STAKE * seriesMultiplierCents(series)) / 100));
    }
  }
  return { rtp: paid / (seriesCount * STAKE), winRate: wins / seriesCount };
}

console.log(`Coin Flip — ${seriesCount.toLocaleString()} series per strategy, real-HMAC flips, fixed seed, stake ${STAKE}`);
for (const [label, at, theoryWin] of [["cash out after 1 win", 1, 0.5], ["cash out after 3 wins", 3, 0.125]] as const) {
  const { rtp, winRate } = runStrategy(at);
  const verdict = rtp <= 0.975 && Math.abs(rtp - 0.97) <= 0.005 ? "PASS" : "CHECK";
  console.log(
    `${label}: RTP ${(100 * rtp).toFixed(3)}% (theory 97.000%), win rate ${(100 * winRate).toFixed(3)}% (theory ${(100 * theoryWin).toFixed(3)}%) — ${verdict}`,
  );
}
