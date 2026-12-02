// Offline tests for Plinko: exact table EVs (BigInt binomial enumeration),
// symmetry, and the provably-fair SHA512 path (worked example, also
// recomputed independently with Python's hmac/hashlib).
// Run:  tsx scripts/wager/test-plinko.ts
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { hmacSha512Digest, plinkoPath, plinkoPathFromDigest, sha256Hex } from "../../src/lib/wager/fair";
import { PLINKO_TABLES_CENTS, plinkoMultiplierCents, type PlinkoMode } from "../../src/lib/wager/plinko";

let n = 0;
const t = (name: string, fn: () => void) => { fn(); n++; console.log("ok  " + name); };

function binom(n_: number, k: number): bigint {
  let r = BigInt(1);
  for (let i = 0; i < k; i++) r = (r * BigInt(n_ - i)) / BigInt(i + 1);
  return r;
}

/** Exact EV as a rational pair [num, den]: sum C(rows,k)*cents / (2^rows * 100). */
function evRational(mode: PlinkoMode, rows: number): [bigint, bigint] {
  const tbl = PLINKO_TABLES_CENTS[mode][rows];
  let num = BigInt(0);
  for (let k = 0; k <= rows; k++) num += binom(rows, k) * BigInt(tbl[k]);
  return [num, BigInt(2 ** rows) * BigInt(100)];
}

const MODES: PlinkoMode[] = ["regular", "high", "nightmare"];

t("all 27 tables: symmetric, rows+1 slots, exact EV in [0.965, 0.970]", () => {
  let min = Infinity, max = -Infinity;
  for (const mode of MODES) {
    for (let rows = 8; rows <= 16; rows++) {
      const tbl = PLINKO_TABLES_CENTS[mode][rows];
      assert.equal(tbl.length, rows + 1, `${mode} ${rows} length`);
      assert.deepEqual(tbl, [...tbl].reverse(), `${mode} ${rows} symmetry`);
      const [num, den] = evRational(mode, rows);
      // 0.965 <= num/den <= 0.970, exact integer comparison
      assert.ok(num * BigInt(1000) >= BigInt(965) * den, `${mode} ${rows} EV below band: ${Number(num) / Number(den)}`);
      assert.ok(num * BigInt(1000) <= BigInt(970) * den, `${mode} ${rows} EV above band: ${Number(num) / Number(den)}`);
      const ev = Number(num) / Number(den);
      if (ev < min) min = ev;
      if (ev > max) max = ev;
    }
  }
  console.log(`    EV min ${min.toFixed(6)}  max ${max.toFixed(6)}`);
});

// WORKED EXAMPLE (verified independently with Python hmac/hashlib):
const WE = {
  serverSeed: "blaze-plinko-example-server-seed",
  clientSeed: "blaze-plinko-example-client",
  nonce: 1,
  serverSeedHash: "b945c4a2b8331b30044740c66f9f04f05aa1fc05ae098b121db3df106e04b72d",
  digest:
    "4eb88b3f4820ecd23f2ee5e8552ac947a77afa6c3fdcaccd91db3b06329e30f3" +
    "64f342805760311f56230d58388e6ce3e7337b85abfb39dc85fbc3de3917351f",
  path12: "LLLLRLRLLLLL",
  slot12: 2,
  multCentsHigh12: 667, // 6.67x
};

t("worked example: hash, SHA512 digest, path, slot, payout are pinned", () => {
  assert.equal(sha256Hex(WE.serverSeed), WE.serverSeedHash);
  const digest = hmacSha512Digest(WE.serverSeed, WE.clientSeed, WE.nonce);
  assert.equal(digest, WE.digest);
  const path = plinkoPath(WE.serverSeed, WE.clientSeed, WE.nonce, 12);
  assert.equal(path.join(""), WE.path12);
  const slot = path.filter((s) => s === "R").length;
  assert.equal(slot, WE.slot12);
  assert.equal(plinkoMultiplierCents("high", 12, slot), WE.multCentsHigh12);
  // 100-pt stake at 6.67x pays exactly 667
  assert.equal(Math.floor((100 * WE.multCentsHigh12) / 100), 667);
});

t("independent verification: raw HMAC-SHA512 recomputation matches the library", () => {
  // Deliberately re-implemented from the published spec, sharing no code.
  const seed = "some-revealed-seed", client = "player-seed", nonce = 41;
  const hex = createHmac("sha512", Buffer.from(seed, "utf8")).update(client + ":" + nonce).digest("hex");
  const path: string[] = [];
  for (let i = 0; i < 16; i++) {
    const u = parseInt(hex.slice(i * 8, i * 8 + 8), 16) / 2 ** 32;
    path.push(u < 0.5 ? "L" : "R");
  }
  assert.equal(plinkoPath(seed, client, nonce, 16).join(""), path.join(""));
  assert.equal(plinkoPathFromDigest(hex, 9).join(""), path.slice(0, 9).join(""));
});

t("path length is capped at 16 groups (rows <= 16 always satisfiable)", () => {
  assert.equal(hmacSha512Digest("s", "c", 0).length, 128);
  assert.equal(plinkoPath("s", "c", 0, 16).length, 16);
  assert.equal(plinkoPath("s", "c", 0, 8).length, 8);
});

console.log(`\n${n} plinko test groups passed`);
