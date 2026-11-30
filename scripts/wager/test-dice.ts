// Offline tests for Classic Dice maths + fairness derivation.
// Run with a TS runner, e.g. npx tsx scripts/wager/test-dice.ts
// (the repo has no tsx dependency; the Supervisor's verification used
// an equivalent Node/Python recomputation — see the delivery report).
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { hmacDigest, sha256Hex } from "../../src/lib/wager/fair";
import { diceOutcome, isDiceChance, payoutCentsForChance, resolveDice, roll10001FromDigest, targetFor } from "../../src/lib/wager/dice";

let n = 0;
const t = (name: string, fn: () => void) => { fn(); n++; console.log("ok  " + name); };

const WE = { serverSeed: "blaze-doc-example-server-seed", hash: "d43f1b2ac5034a8bd3d09a8108dadd1af5dbcb8580f7bfbca7cfa929dbf38dd5", clientSeed: "blaze-doc-example-client", nonce: 7 };

t("worked example: seed hash pinned", () => assert.equal(sha256Hex(WE.serverSeed), WE.hash));

t("worked example: digest pinned (independent node:crypto HMAC)", () => {
  const d = createHmac("sha256", WE.serverSeed).update(`${WE.clientSeed}:${WE.nonce}`).digest("hex");
  assert.equal(d, "27946ad25c5e6dbf020f39f4028a104dabd96d6ccef0a01c2c4f5fbea6fc797b");
  assert.equal(hmacDigest(WE.serverSeed, WE.clientSeed, WE.nonce), d);
});

t("worked example: roll 15.46 (first 8 hex -> roll10001 1546)", () => {
  const out = diceOutcome(WE.serverSeed, WE.clientSeed, WE.nonce, "under", 50);
  assert.equal(out.roll10001, 1546);
  assert.equal(out.roll, 15.46);
  assert.equal(roll10001FromDigest("27946ad25c5e6dbf020f39f4028a104dabd96d6ccef0a01c2c4f5fbea6fc797b"), 1546);
});

t("worked example: win/lose by mode and chance", () => {
  const d = hmacDigest(WE.serverSeed, WE.clientSeed, WE.nonce); // roll 15.46
  assert.equal(resolveDice(d, "under", 50).win, true);   // 15.46 < 50
  assert.equal(resolveDice(d, "under", 10).win, false);  // 15.46 > 10
  assert.equal(resolveDice(d, "over", 50).win, false);   // target 50, 15.46 < 50
  assert.equal(resolveDice(d, "over", 90).win, true);    // target 10, 15.46 > 10
});

t("payout table at 0.97 (2dp floor)", () => {
  assert.equal(payoutCentsForChance(1), 9700);  // 97.00x
  assert.equal(payoutCentsForChance(10), 970);  // 9.70x
  assert.equal(payoutCentsForChance(25), 388);  // 3.88x
  assert.equal(payoutCentsForChance(50), 194);  // 1.94x
  assert.equal(payoutCentsForChance(96), 101);  // 1.01x
});

t("targets: under T=chance, over T=100-chance, chance unchanged", () => {
  assert.equal(targetFor("under", 50), 50);
  assert.equal(targetFor("over", 50), 50);
  assert.equal(targetFor("under", 10), 10);
  assert.equal(targetFor("over", 10), 90);
  assert.equal(targetFor("over", 96), 4);
});

t("a roll exactly ON the target loses both ways", () => {
  // Craft a digest whose roll10001 is exactly 5000 (roll 50.00):
  // need int32(first8)/2^32*10001 in [5000,5001) -> first8 = ceil(5000*2^32/10001) = 2147200934 = 0x7fffb0be-ish; search a small window.
  let hex: string | null = null;
  for (let v = 2147000000; v < 2147600000; v++) {
    const h = v.toString(16).padStart(8, "0");
    if (roll10001FromDigest(h) === 5000) { hex = h; break; }
  }
  assert.ok(hex, "expected a digest window hitting roll10001=5000");
  assert.equal(resolveDice(hex!, "under", 50).win, false);
  assert.equal(resolveDice(hex!, "over", 50).win, false);
});

t("chance validation: integers 1..96 only", () => {
  for (const ok of [1, 50, 96]) assert.equal(isDiceChance(ok), true);
  for (const bad of [0, 97, 100, 1.5, -3, "50", null, undefined, NaN]) assert.equal(isDiceChance(bad), false);
});

t("RTP: 1M real-HMAC rolls per chance, fixed seed, both modes (deterministic)", () => {
  const SEED = "blaze-dice-simulation-fixed-test-seed";
  const CLIENT = "sim-client";
  const STAKE = 100;
  const ROLLS = 1_000_000;
  // Measured on this exact seed/count (see Part 22 delivery report):
  // 1% under 96.89 / over 96.12 · 10% 96.90 / 96.79 · 50% 97.12 / 96.86 · 96% 96.96 / 96.96.
  // Theoretical RTP is 96.99% everywhere; chance-1 rows carry ~±1% noise at 1M rolls.
  const bounds: Record<number, [number, number]> = { 1: [0.94, 0.985], 10: [0.955, 0.975], 50: [0.955, 0.975], 96: [0.955, 0.975] };
  for (const chance of [1, 10, 50, 96]) {
    const pCents = payoutCentsForChance(chance);
    for (const mode of ["under", "over"] as const) {
      let paid = 0;
      for (let nonce = 0; nonce < ROLLS; nonce++) {
        const out = resolveDice(hmacDigest(SEED, CLIENT, nonce), mode, chance);
        if (out.win) paid += Math.floor((STAKE * pCents) / 100);
      }
      const rtp = paid / (ROLLS * STAKE);
      const [lo, hi] = bounds[chance];
      assert.ok(rtp >= lo && rtp <= hi, `chance ${chance} ${mode}: RTP ${(100 * rtp).toFixed(3)}% outside [${100 * lo}, ${100 * hi}]`);
      assert.ok(rtp <= 0.975 + (chance === 1 ? 0.01 : 0), `chance ${chance} ${mode}: RTP above the 97.5% gate beyond 1%-chance noise`);
    }
  }
});

console.log(`\n${n} test groups passed`);
