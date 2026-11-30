// Offline tests for the Double maths + fairness derivation.
// Not shipped to production. Run: tsx scripts/wager/test-double.ts
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { sha256Hex } from "../../src/lib/wager/fair";
import {
  DOUBLE_SEGMENTS, colorOfValue, doubleResultIndex, doubleResultValue,
  isWinningColor, multiplierForColor,
} from "../../src/lib/wager/double";

let n = 0;
const t = (name: string, fn: () => void) => { fn(); n++; console.log("ok  " + name); };

t("segments: exact BC.Game order, 7 red / 7 black / 1 diamond", () => {
  assert.deepEqual([...DOUBLE_SEGMENTS], [1, 14, 2, 13, 3, 12, 4, 0, 11, 5, 10, 6, 9, 7, 8]);
  assert.equal(DOUBLE_SEGMENTS.filter((v) => colorOfValue(v) === "red").length, 7);
  assert.equal(DOUBLE_SEGMENTS.filter((v) => colorOfValue(v) === "black").length, 7);
  assert.equal(DOUBLE_SEGMENTS.filter((v) => colorOfValue(v) === "diamond").length, 1);
});

t("EV: every colour returns exactly 93.33%", () => {
  assert.ok(Math.abs((7 / 15) * multiplierForColor("red") - 14 / 15) < 1e-12);
  assert.ok(Math.abs((1 / 15) * multiplierForColor("diamond") - 14 / 15) < 1e-12);
});

t("worked example: round 70 of the doc seed rolls the diamond", () => {
  const seed = "blaze-doc-example-server-seed";
  assert.equal(sha256Hex(seed), "d43f1b2ac5034a8bd3d09a8108dadd1af5dbcb8580f7bfbca7cfa929dbf38dd5");
  const digest = createHmac("sha256", seed).update("double:70").digest("hex");
  assert.equal(digest, "7b223856fa0db1a1bc16e055c7ad6a5e3d69a3ce14f8cf8e7a799f700b8f1510");
  assert.equal(doubleResultIndex(seed, 70), 7);
  assert.equal(doubleResultValue(seed, 70), 0);
  assert.equal(isWinningColor("diamond", 0), true);
  assert.equal(isWinningColor("red", 0), false);
});

t("worked example: round 1 of the doc seed rolls red 1", () => {
  assert.equal(doubleResultIndex("blaze-doc-example-server-seed", 1), 0);
  assert.equal(doubleResultValue("blaze-doc-example-server-seed", 1), 1);
});

console.log(`\n${n} tests passed`);
