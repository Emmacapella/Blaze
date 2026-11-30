// Offline RTP simulation for Hi-Lo — run with plain node after compiling
// the REAL fair + hilo modules:
//   ./node_modules/.bin/tsc src/lib/wager/fair.ts src/lib/wager/hilo.ts \
//     --outDir /tmp/hilo-build --module commonjs --target es2020 --skipLibCheck
//   node scripts/wager/sim-hilo.mjs [rounds]
//
// Strategy (fixed, per the Supervisor brief): always guess the
// higher-probability side ("higher or same" when idx <= 6, else "lower or
// same" — ties at idx 6 go higher), never skip, cash out after exactly 2
// correct guesses. Every card uses the real HMAC draw path
// (client:nonce:round) with a fixed test seed. Stake 100 pts; the 10,000
// payout cap cannot bind within 2 steps, so this measures the raw edge.
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { drawCard, isCorrectGuess, stepMultiplierCents, chanceFor } = require("/tmp/hilo-build/hilo.js");

const rounds = Number(process.argv[2] ?? 250000);
const SEED = "blaze-simulation-fixed-test-seed";
const CLIENT = "sim-client";
const STAKE = 100;

let paid = 0, busts = 0, cashouts = 0, guesses = 0, correct = 0;
for (let nonce = 0; nonce < rounds; nonce++) {
  let cents = 100;
  let card = drawCard(SEED, CLIENT, nonce, 0);
  let alive = true;
  for (let step = 1; step <= 2; step++) {
    const action = chanceFor(card.rank, "higher") >= chanceFor(card.rank, "lower") ? "higher" : "lower";
    const next = drawCard(SEED, CLIENT, nonce, step);
    guesses++;
    if (!isCorrectGuess(action, card.rank, next.rank)) { alive = false; break; }
    correct++;
    cents = stepMultiplierCents(cents, card.rank, action);
    card = next;
  }
  if (alive) { cashouts++; paid += Math.floor((STAKE * cents) / 100); }
  else busts++;
}
const rtp = paid / (rounds * STAKE);
console.log(`Hi-Lo — ${rounds.toLocaleString()} real-HMAC rounds, fixed seed, stake ${STAKE}`);
console.log(`strategy: always higher-probability side, cash out after 2 correct guesses`);
console.log(`cashouts: ${cashouts.toLocaleString()} (${(100 * cashouts / rounds).toFixed(3)}%)  busts: ${busts.toLocaleString()} (${(100 * busts / rounds).toFixed(3)}%)`);
console.log(`guess accuracy: ${(100 * correct / guesses).toFixed(3)}% over ${guesses.toLocaleString()} guesses`);
console.log(`total paid: ${paid.toLocaleString()} pts on ${(rounds * STAKE).toLocaleString()} wagered`);
console.log(`RTP: ${(100 * rtp).toFixed(3)}%  (target ≈97%, gate: never above 97.5%)`);
console.log(rtp <= 0.975 ? "GATE PASS" : "GATE FAIL");
