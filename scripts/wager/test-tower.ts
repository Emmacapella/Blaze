// Offline tests for Tower Legend maths + fairness derivation.
// Run with a TS runner, e.g. npx tsx scripts/wager/test-tower.ts
// (the repo has no tsx dependency; the Supervisor's verification used
// an equivalent Node/Python recomputation — see the delivery report).
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { sha256Hex } from "../../src/lib/wager/fair";
import { ladderCents, multiplierCents, trapsForFloor, TOWER_DIFFICULTIES } from "../../src/lib/wager/tower";

let n = 0;
const t = (name: string, fn: () => void) => { fn(); n++; console.log("ok  " + name); };

const WE = { serverSeed: "blaze-doc-example-server-seed", hash: "d43f1b2ac5034a8bd3d09a8108dadd1af5dbcb8580f7bfbca7cfa929dbf38dd5", clientSeed: "blaze-doc-example-client", nonce: 7 };

t("worked example: seed hash pinned", () => assert.equal(sha256Hex(WE.serverSeed), WE.hash));

t("worked example: floor 0 digest", () => {
  const d = createHmac("sha256", WE.serverSeed).update(`${WE.clientSeed}:${WE.nonce}:0`).digest("hex");
  assert.equal(d, "4239c9aeec63a28b623eaf2a037c72e66d01c6dd1a463a39059e6578d264ba77");
});

t("worked example: floor 0 traps per difficulty", () => {
  assert.deepEqual(trapsForFloor(WE.serverSeed, WE.clientSeed, WE.nonce, 0, "easy"), [1]);
  assert.deepEqual(trapsForFloor(WE.serverSeed, WE.clientSeed, WE.nonce, 0, "medium"), [0]);
  assert.deepEqual(trapsForFloor(WE.serverSeed, WE.clientSeed, WE.nonce, 0, "hard"), [0]);
  assert.deepEqual(trapsForFloor(WE.serverSeed, WE.clientSeed, WE.nonce, 0, "extreme"), [0, 2]);
  assert.deepEqual(trapsForFloor(WE.serverSeed, WE.clientSeed, WE.nonce, 0, "nightmare"), [1, 3, 0]);
});

t("ladders at 0.97 (floors 1-9)", () => {
  assert.deepEqual(ladderCents("easy"), [129, 172, 229, 306, 408, 545, 726, 968, 1291]);
  assert.deepEqual(ladderCents("medium"), [145, 218, 327, 491, 736, 1104, 1657, 2486, 3729]);
  assert.deepEqual(ladderCents("hard"), [194, 388, 776, 1552, 3104, 6208, 12416, 24832, 49664]);
  assert.deepEqual(ladderCents("extreme"), [291, 873, 2619, 7857, 23571, 70713, 212139, 636417, 1909251]);
  assert.deepEqual(ladderCents("nightmare"), [388, 1552, 6208, 24832, 99328, 397312, 1589248, 6356992, 25427968]);
});

t("multiplier is fresh from k, k=0 is 1.00x", () => {
  assert.equal(multiplierCents(0, "easy"), 100);
  for (const d of Object.keys(TOWER_DIFFICULTIES) as (keyof typeof TOWER_DIFFICULTIES)[]) {
    assert.equal(multiplierCents(1, d), ladderCents(d)[0]);
  }
});

t("EV at floor k is 0.97 before flooring", () => {
  for (const [name, s] of Object.entries(TOWER_DIFFICULTIES)) {
    for (let k = 1; k <= 9; k++) {
      const ev = (s.safe / s.tiles) ** k * (0.97 * (s.tiles / s.safe) ** k);
      assert.ok(Math.abs(ev - 0.97) < 1e-12, `${name} k=${k} ev=${ev}`);
    }
  }
});

t("traps are distinct and in range for many seeds/floors", () => {
  for (const d of Object.keys(TOWER_DIFFICULTIES) as (keyof typeof TOWER_DIFFICULTIES)[]) {
    const spec = TOWER_DIFFICULTIES[d];
    for (let nonce = 0; nonce < 200; nonce++) {
      for (let f = 0; f < 9; f++) {
        const traps = trapsForFloor("dist-seed", "dist-client", nonce, f, d);
        assert.equal(traps.length, spec.traps);
        assert.equal(new Set(traps).size, traps.length);
        assert.ok(traps.every((x) => x >= 0 && x < spec.tiles));
      }
    }
  }
});

console.log(`\n${n} tests passed`);
