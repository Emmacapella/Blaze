// Distribution + EV simulation for Double. Not shipped to production.
// Run: tsx scripts/wager/sim-double.ts [rounds]
// Uses the REAL derivation (doubleResultIndex over per-round seeds are
// expensive to generate, so rounds are simulated as successive round
// numbers under one fixed seed — the HMAC message varies per round,
// which is exactly the production derivation).
import { doubleResultIndex, DOUBLE_SEGMENTS, colorOfValue, multiplierForColor, type DoubleColor } from "../../src/lib/wager/double";

const rounds = Number(process.argv[2] ?? 1_000_000);
const SEED = "blaze-simulation-fixed-test-seed";
const counts = new Array(15).fill(0) as number[];
let paidRed = 0, paidBlack = 0, paidDiamond = 0;
for (let rn = 1; rn <= rounds; rn++) {
  const idx = doubleResultIndex(SEED, rn);
  counts[idx]++;
  const v = DOUBLE_SEGMENTS[idx];
  const c = colorOfValue(v);
  if (c === "red") paidRed += multiplierForColor("red");
  if (c === "black") paidBlack += multiplierForColor("black");
  if (c === "diamond") paidDiamond += multiplierForColor("diamond");
}
const expected = rounds / 15;
let maxDev = 0;
for (let i = 0; i < 15; i++) {
  const dev = Math.abs(counts[i] - expected) / expected;
  if (dev > maxDev) maxDev = dev;
  console.log(`index ${String(i).padStart(2)} value ${String(DOUBLE_SEGMENTS[i]).padStart(2)} count ${counts[i]} (${(counts[i] / rounds * 100).toFixed(3)}%)`);
}
console.log(`rounds=${rounds} expectedPerIndex=${expected.toFixed(1)} maxDeviation=${(maxDev * 100).toFixed(3)}%`);
console.log(`EV red=${(paidRed / rounds).toFixed(5)} black=${(paidBlack / rounds).toFixed(5)} diamond=${(paidDiamond / rounds).toFixed(5)} (theory 0.93333)`);
const colors: DoubleColor[] = ["red", "black", "diamond"];
void colors;
