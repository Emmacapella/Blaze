// Offline RTP simulation for Crash (and the Limbo-style distribution it shares).
// Not shipped to production. Run:  tsx scripts/wager/sim.ts [rounds]
//
// Every round uses the REAL derivation path (HMAC-SHA256 over client:nonce,
// first 13 hex chars) with a fixed test seed, then the real crashPointCents().
// A player strategy "cash out at X" wins floor(stake*X) when crash >= X.
import { hmacDigest, rFromDigest } from "../../src/lib/wager/fair";
import { crashPointCents } from "../../src/lib/wager/crash";

const rounds = Number(process.argv[2] ?? 1_000_000);
const SEED = "blaze-simulation-fixed-test-seed";
const CLIENT = "sim-client";
const STAKE = 100;
const MAX_PAYOUT = 1_000_000_000; // cap disabled: this measures the raw edge
const targets = [1.01, 1.5, 2, 3, 5, 10, 100];

const wins = new Map<number, number>();
const paid = new Map<number, number>();
for (const x of targets) { wins.set(x, 0); paid.set(x, 0); }
let instantBusts = 0;

for (let nonce = 0; nonce < rounds; nonce++) {
  const crash = crashPointCents(rFromDigest(hmacDigest(SEED, CLIENT, nonce)));
  if (crash === 100) instantBusts++;
  for (const x of targets) {
    const cents = Math.round(x * 100);
    if (crash >= cents) {
      wins.set(x, wins.get(x)! + 1);
      paid.set(x, paid.get(x)! + Math.min(MAX_PAYOUT, Math.floor((STAKE * cents) / 100)));
    }
  }
}

console.log(`Crash/Limbo distribution — ${rounds.toLocaleString()} real-HMAC rounds, fixed seed, stake ${STAKE}`);
console.log(`instant busts at 1.00x: ${(100 * instantBusts / rounds).toFixed(3)}% (theory 3.960% = 1 - 97/101: every round below 1.01x busts at 1.00x)`);
console.log("target   win%    theory%   RTP%     |dev|    1-sigma   verdict(±0.2%)");
for (const x of targets) {
  const cents = Math.round(x * 100);
  const p = Math.min(1, 97 / cents);         // P(crash >= cents) exactly 97/cents
  const rtp = paid.get(x)! / (rounds * STAKE);
  const sigma = (x * Math.sqrt(p * (1 - p))) / Math.sqrt(rounds);
  const dev = Math.abs(rtp - 0.97 * 1);       // theoretical RTP is 97% for every target (before stake flooring)
  console.log(
    `${String(x).padEnd(8)}${(100 * wins.get(x)! / rounds).toFixed(3).padEnd(8)}${(100 * p).toFixed(3).padEnd(10)}` +
    `${(100 * rtp).toFixed(3).padEnd(9)}${(100 * dev).toFixed(3).padEnd(9)}${(100 * sigma).toFixed(3).padEnd(10)}` +
    `${dev <= 0.002 ? "PASS" : "OUTSIDE (see sigma)"}`,
  );
}
