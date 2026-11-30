// Offline RTP simulation + worked-example pin for Classic Dice.
// Not shipped to production. Run:  tsx scripts/wager/dice-sim.ts [rollsPerChance]
//
// Every roll uses the REAL derivation path (HMAC-SHA256 over client:nonce,
// first 8 hex chars -> roll10001) with a fixed test seed, then the real
// dice maths. Default 1,000,000 rolls per chance value (1 / 10 / 50 / 96),
// each played BOTH ways (Roll Under and Roll Over) on the same rolls.
// Stake is 100 pts and the payout cap is disabled, so this measures the
// raw edge: theoretical RTP is 97% for every chance (minus the tiny
// roll10001 granularity: win probability is chance*100/10001, not /10000,
// and the 2dp payout floor — both pull RTP a hair BELOW 97%, never above).
import { hmacDigest, sha256Hex } from "../../src/lib/wager/fair";
import { diceOutcome, payoutCentsForChance, resolveDice } from "../../src/lib/wager/dice";

// ---- worked example pin (cross-checked with Python hmac) ----
{
  const server = "blaze-doc-example-server-seed";
  const client = "blaze-doc-example-client";
  const nonce = 7;
  const digest = hmacDigest(server, client, nonce);
  const out = resolveDice(digest, "under", 50);
  const checks: [string, unknown, unknown][] = [
    ["digest", digest, "27946ad25c5e6dbf020f39f4028a104dabd96d6ccef0a01c2c4f5fbea6fc797b"],
    ["sha256(server)", sha256Hex(server), "d43f1b2ac5034a8bd3d09a8108dadd1af5dbcb8580f7bfbca7cfa929dbf38dd5"],
    ["roll10001", out.roll10001, 1546],
    ["roll", out.roll, 15.46],
    ["under-50 win", out.win, true],
    ["under-10 win", resolveDice(digest, "under", 10).win, false],
    ["over-50 (T=50) win", resolveDice(digest, "over", 50).win, false],
    ["payout 50%", payoutCentsForChance(50), 194],
    ["payout 10%", payoutCentsForChance(10), 970],
    ["payout 1%", payoutCentsForChance(1), 9700],
    ["payout 96%", payoutCentsForChance(96), 101],
    ["diceOutcome matches resolveDice", diceOutcome(server, client, nonce, "under", 50).roll, 15.46],
  ];
  let bad = 0;
  for (const [name, got, want] of checks) {
    if (got !== want) { bad++; console.log(`PIN FAIL ${name}: got ${String(got)} want ${String(want)}`); }
  }
  console.log(bad === 0 ? "Worked-example pin: ALL PASS (roll 15.46 from the doc seeds)" : `Worked-example pin: ${bad} FAILURES`);
  if (bad) process.exit(1);
}

// ---- RTP simulation ----
const rolls = Number(process.argv[2] ?? 1_000_000);
const SEED = "blaze-dice-simulation-fixed-test-seed";
const CLIENT = "sim-client";
const STAKE = 100;
const chances = [1, 10, 50, 96];

console.log(`\nClassic Dice RTP — ${rolls.toLocaleString()} real-HMAC rolls per chance, fixed seed, stake ${STAKE}, cap disabled`);
console.log("chance  mode    win%      theory%   RTP%      verdict");
let allOk = true;
for (const chance of chances) {
  const pCents = payoutCentsForChance(chance);
  for (const mode of ["under", "over"] as const) {
    let wins = 0;
    let paid = 0;
    for (let nonce = 0; nonce < rolls; nonce++) {
      const out = resolveDice(hmacDigest(SEED, CLIENT, nonce), mode, chance);
      if (out.win) { wins++; paid += Math.floor((STAKE * pCents) / 100); }
    }
    const rtp = paid / (rolls * STAKE);
    const ok = rtp <= 0.975 && rtp >= 0.955;
    if (!ok) allOk = false;
    console.log(
      `${String(chance).padEnd(8)}${mode.padEnd(8)}${(100 * wins / rolls).toFixed(3).padEnd(10)}${(100 * chance * 100 / 10001).toFixed(3).padEnd(10)}${(100 * rtp).toFixed(3).padEnd(10)}${ok ? "PASS (~97%, <=97.5%)" : "FAIL"}`,
    );
  }
}
console.log(allOk ? "\nRTP gate: ALL PASS" : "\nRTP gate: FAILURES present");
if (!allOk) process.exit(1);
