// Offline tests for the Hash Dice maths + fairness derivation.
// Not shipped to production. Run:  tsx scripts/wager/test-hashdice.ts
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { hmacSha512Digest, sha256Hex } from "../../src/lib/wager/fair";
import {
  chancePctForPayout, formatRoll, isHashDiceWin, rollFor, rollFromDigest, winCountFor,
  MAX_PAYOUT_CENTS, MIN_PAYOUT_CENTS,
} from "../../src/lib/wager/hashdice";

let n = 0;
const t = (name: string, fn: () => void) => { fn(); n++; console.log("ok  " + name); };

// WORKED EXAMPLE (also in src/lib/wager/hashdice.ts header):
const WE = {
  serverSeed: "blaze-doc-example-server-seed",
  hash: "d43f1b2ac5034a8bd3d09a8108dadd1af5dbcb8580f7bfbca7cfa929dbf38dd5",
  clientSeed: "blaze-doc-example-client",
  nonce: 27,
  digest:
    "f65f8f976636514b21515a13b1515db0f06002316f6f32e88aa58b6494a4e3cf" +
    "3aeb8dce9acf1eb160fa6070d68464088a48ac71c1e41ccc8489f073f5b29be0",
  roll: 22484,
};

t("worked example: seed hash is pinned", () => {
  assert.equal(sha256Hex(WE.serverSeed), WE.hash);
});

t("worked example: digest is HMAC-SHA512(server seed, client:nonce)", () => {
  const d = createHmac("sha512", WE.serverSeed).update(`${WE.clientSeed}:${WE.nonce}`).digest("hex");
  assert.equal(d, WE.digest);
  assert.equal(hmacSha512Digest(WE.serverSeed, WE.clientSeed, WE.nonce), WE.digest);
});

t("worked example: window walk skips two >=1,000,000 windows, roll 22484", () => {
  assert.equal(parseInt(WE.digest.slice(0, 5), 16), 1_009_144);
  assert.equal(parseInt(WE.digest.slice(5, 10), 16), 1_021_798);
  assert.equal(parseInt(WE.digest.slice(10, 15), 16), 222_484);
  assert.equal(rollFromDigest(WE.digest), WE.roll);
  assert.equal(rollFor(WE.serverSeed, WE.clientSeed, WE.nonce), WE.roll);
});

t("worked example: win/loss on both sides at pinned payouts", () => {
  assert.equal(isHashDiceWin(WE.roll, winCountFor(196), "low"), true); // 22484 < 49489
  assert.equal(isHashDiceWin(WE.roll, winCountFor(196), "high"), false); // needs >= 50511
  assert.equal(isHashDiceWin(WE.roll, winCountFor(10_000), "low"), false); // needs < 970
});

t("independent verification: raw HMAC recomputation matches rollFor", () => {
  // Deliberately re-implemented from the published spec, sharing no code.
  const seed = "some-revealed-seed", client = "player-seed";
  for (let nonce = 0; nonce < 50; nonce++) {
    const hex = createHmac("sha512", Buffer.from(seed, "utf8")).update(`${client}:${nonce}`).digest("hex");
    let roll: number | null = null;
    for (let i = 0; i < 25; i++) {
      const v = parseInt(hex.slice(i * 5, i * 5 + 5), 16);
      if (v < 1_000_000) { roll = v % 100_000; break; }
    }
    if (roll === null) roll = parseInt(hex.slice(125, 128), 16) % 100_000;
    assert.equal(rollFor(seed, client, nonce), roll);
  }
});

t("fallback branch: all 25 windows >= 1,000,000 uses the last 3 hex chars", () => {
  const digest = "fffff".repeat(25) + "abc"; // 128 chars, every window 0xfffff
  assert.equal(rollFromDigest(digest), parseInt("abc", 16) % 100_000);
});

t("win counts + chance: Chance = 97 / Payout, floored to whole numbers", () => {
  assert.equal(winCountFor(101), 96_039); // 96.039%
  assert.equal(winCountFor(196), 49_489); // 49.489%
  assert.equal(winCountFor(200), 48_500); // 48.5%
  assert.equal(winCountFor(1000), 9_700); // 9.7%
  assert.equal(winCountFor(10_000), 970); // 0.97%
  assert.equal(chancePctForPayout(196), 49.489);
});

t("EV bound: winCount/100000 x payout <= 0.97 for EVERY allowed payout", () => {
  for (let cents = MIN_PAYOUT_CENTS; cents <= MAX_PAYOUT_CENTS; cents++) {
    const ev = (winCountFor(cents) / 100_000) * (cents / 100);
    assert.ok(ev <= 0.97 + 1e-12, `EV ${ev} at ${cents} cents`);
    assert.ok(ev > 0.96, `EV ${ev} suspiciously low at ${cents} cents`);
  }
});

t("win boundaries: Low < winCount, High >= 100000 - winCount, no overlap/gap", () => {
  const wc = winCountFor(200); // 48500
  assert.equal(isHashDiceWin(wc - 1, wc, "low"), true);
  assert.equal(isHashDiceWin(wc, wc, "low"), false);
  assert.equal(isHashDiceWin(100_000 - wc, wc, "high"), true);
  assert.equal(isHashDiceWin(100_000 - wc - 1, wc, "high"), false);
  // For wc <= 50000 the two sides partition nothing in the middle: a roll
  // can win on at most one side.
  for (let roll = 0; roll < 100_000; roll += 977) {
    assert.ok(!(isHashDiceWin(roll, wc, "low") && isHashDiceWin(roll, wc, "high")));
  }
});

t("reel format: five digits, leading zeros", () => {
  assert.equal(formatRoll(0), "00000");
  assert.equal(formatRoll(4217), "04217");
  assert.equal(formatRoll(22484), "22484");
  assert.equal(formatRoll(99999), "99999");
});

console.log(`\n${n} tests passed`);
