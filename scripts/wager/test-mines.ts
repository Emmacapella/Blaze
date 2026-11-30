// Offline tests for the Mines maths + fairness derivation.
// Not shipped to production. Run:  tsx scripts/wager/test-mines.ts
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { sha256Hex } from "../../src/lib/wager/fair";
import { comb, initialState, liveView, minePositions, multiplierCents, shuffledBoard, stateAfterSafePick } from "../../src/lib/wager/mines";

let n = 0;
const t = (name: string, fn: () => void) => { fn(); n++; console.log("ok  " + name); };

// WORKED EXAMPLE (also reproduced independently in Node with node:crypto):
const WE = {
  serverSeed: "blaze-doc-example-server-seed",
  hash: "d43f1b2ac5034a8bd3d09a8108dadd1af5dbcb8580f7bfbca7cfa929dbf38dd5",
  clientSeed: "blaze-doc-example-client",
  nonce: 7,
  board: [22, 24, 19, 9, 1, 4, 15, 13, 10, 11, 6, 7, 2, 8, 5, 12, 16, 23, 18, 21, 17, 0, 14, 20, 3],
};

t("worked example: seed hash is pinned", () => {
  assert.equal(sha256Hex(WE.serverSeed), WE.hash);
});

t("worked example: Fisher-Yates board from the uniform stream", () => {
  assert.deepEqual(shuffledBoard(WE.serverSeed, WE.clientSeed, WE.nonce), WE.board);
});

t("worked example: first `mines` shuffled entries are the mines", () => {
  assert.deepEqual(minePositions(WE.serverSeed, WE.clientSeed, WE.nonce, 4), [22, 24, 19, 9]);
  assert.deepEqual(minePositions(WE.serverSeed, WE.clientSeed, WE.nonce, 3), [22, 24, 19]);
});

t("independent verification: raw re-implementation of the published shuffle matches", () => {
  // Deliberately re-implemented from the published spec, sharing no code:
  // uniform stream = digest round 0 -> r (13 hex / 2^52) + six 8-hex / 2^32
  // chunks, then rounds k>=1 (message client:nonce:k) -> eight 8-hex chunks.
  const seed = "some-revealed-seed", client = "player-seed", nonce = 41;
  const uniforms: number[] = [];
  const d0 = createHmac("sha256", seed).update(`${client}:${nonce}`).digest("hex");
  uniforms.push(parseInt(d0.slice(0, 13), 16) / 2 ** 52);
  for (let i = 13; i + 8 <= 61; i += 8) uniforms.push(parseInt(d0.slice(i, i + 8), 16) / 2 ** 32);
  for (let round = 1; uniforms.length < 24; round++) {
    const d = createHmac("sha256", seed).update(`${client}:${nonce}:${round}`).digest("hex");
    for (let i = 0; i + 8 <= 64 && uniforms.length < 24; i += 8) uniforms.push(parseInt(d.slice(i, i + 8), 16) / 2 ** 32);
  }
  const a = Array.from({ length: 25 }, (_, i) => i);
  let u = 0;
  for (let i = 24; i >= 1; i--) { const j = Math.floor(uniforms[u++] * (i + 1)); const tmp = a[i]; a[i] = a[j]; a[j] = tmp; }
  assert.deepEqual(shuffledBoard(seed, client, nonce), a);
});

t("multiplier table: 0.97 x C(25,k)/C(25-mines,k), floored to cents", () => {
  assert.deepEqual([1, 2, 3, 4, 5].map((k) => multiplierCents(3, k)), [110, 125, 144, 167, 195]);
  assert.deepEqual([1, 2, 3, 4, 5].map((k) => multiplierCents(10, k)), [161, 277, 490, 898, 1716]);
  assert.equal(multiplierCents(4, 0), 100);
  assert.equal(multiplierCents(24, 1), 2425);
  assert.equal(comb(25, 5), 53130);
});

t("EV is exactly 0.97 before flooring at every (mines, k)", () => {
  for (let m = 1; m <= 24; m++) {
    for (let k = 1; k <= 25 - m; k++) {
      const survival = comb(25 - m, k) / comb(25, k); // P(survive k picks)
      const exactMult = 97 * comb(25, k) / comb(25 - m, k) / 100;
      assert.ok(Math.abs(survival * exactMult - 0.97) < 1e-9, `m=${m} k=${k}`);
      const floored = multiplierCents(m, k) / 100;
      assert.ok(survival * floored <= 0.97 + 1e-12, `flooring must never beat 0.97: m=${m} k=${k}`);
      assert.ok(floored <= exactMult, `m=${m} k=${k}`);
    }
  }
});

t("live view never exposes mine positions", () => {
  const s = initialState(WE.serverSeed, WE.clientSeed, WE.nonce, 4);
  const v = liveView(stateAfterSafePick(s, 0, 100, 10000));
  assert.deepEqual(Object.keys(v).sort(), ["cashoutPoints", "gems", "mines", "multiplierCents", "nextMultiplierCents", "picks"]);
  assert.ok(!JSON.stringify(v).includes("minePositions"));
  assert.equal(v.multiplierCents, 115); // 4 mines, k=1
  assert.equal(v.cashoutPoints, 115); // stake 100 x 1.15
});

t("board is a permutation of 0..24 for many seeds", () => {
  for (let nonce = 0; nonce < 50; nonce++) {
    const b = shuffledBoard("seed-" + nonce, "client", nonce);
    assert.deepEqual([...b].sort((x, y) => x - y), Array.from({ length: 25 }, (_, i) => i));
  }
});

console.log(`\n${n} tests passed`);
