// Offline RTP simulation for Hash Dice. Not shipped to production.
// Run:  tsx scripts/wager/sim-hashdice.ts [rolls]
//
// Every roll uses the REAL production derivation (rollFor: HMAC-SHA512
// over client:nonce + the 5-hex-window walk) with a fixed test seed, and
// the real winCountFor()/isHashDiceWin(). Payouts 1.96x / 10x / 100x on
// BOTH sides, stake 100 (divides every payout used here exactly, except
// 1.96x where floor(100 x 196/100) = 196 exactly too), cap disabled —
// this measures the raw edge. Theory: RTP = winCount/100000 x payout,
// i.e. 0.969984 / 0.97 / 0.97. A run must land within noise of theory,
// never above 97.5%, and the roll distribution must be uniform over
// 0-99999 (decile buckets each within noise of 10%).
import { isHashDiceWin, rollFor, winCountFor } from "../../src/lib/wager/hashdice";

const rolls = Number(process.argv[2] ?? 1_000_000);
const SEED = "blaze-simulation-fixed-test-seed";
const CLIENT = "sim-client";
const STAKE = 100;

console.log(`Hash Dice — ${rolls.toLocaleString()} rolls per payout, production rollFor, fixed seed, stake ${STAKE}`);

const buckets = new Array<number>(10).fill(0);
const allRolls: number[] = new Array(rolls);
for (let nonce = 0; nonce < rolls; nonce++) {
  const roll = rollFor(SEED, CLIENT, nonce);
  allRolls[nonce] = roll;
  buckets[Math.floor(roll / 10_000)]++;
}

for (const cents of [196, 1000, 10_000]) {
  const wc = winCountFor(cents);
  const theory = (wc / 100_000) * (cents / 100);
  for (const side of ["low", "high"] as const) {
    let wins = 0;
    let paid = 0;
    for (let i = 0; i < rolls; i++) {
      if (isHashDiceWin(allRolls[i], wc, side)) { wins++; paid += Math.floor((STAKE * cents) / 100); }
    }
    const rtp = paid / (rolls * STAKE);
    // Sampling noise: sigma of the win rate is sqrt(p(1-p)/N); the RTP
    // sigma is payout x that. A flat tolerance would false-flag the 100x
    // rows (sigma ~1pp at 1M rolls), so the verdict uses a 3.5-sigma band.
    // The hard guarantee is separate and exact: theory RTP <= 97% for
    // every payout by construction (see the EV-bound test).
    const p = wc / 100_000;
    const sigmaRtp = (cents / 100) * Math.sqrt((p * (1 - p)) / rolls);
    const verdict = Math.abs(rtp - theory) <= 3.5 * sigmaRtp ? "PASS" : "CHECK";
    console.log(
      `${(cents / 100).toFixed(2)}x ${side}: RTP ${(100 * rtp).toFixed(3)}% (theory ${(100 * theory).toFixed(3)}%, ` +
      `1σ noise ±${(100 * sigmaRtp).toFixed(3)}pp), win rate ${(100 * (wins / rolls)).toFixed(3)}% (theory ${(100 * p).toFixed(3)}%) — ${verdict}`,
    );
  }
}

const worst = Math.max(...buckets.map((b) => Math.abs(b / rolls - 0.1)));
console.log(
  `uniformity: decile buckets ${buckets.map((b) => ((100 * b) / rolls).toFixed(2) + "%").join(" ")} ` +
  `(worst deviation ${(100 * worst).toFixed(3)}pp) — ${worst <= 0.005 ? "PASS" : "CHECK"}`,
);
