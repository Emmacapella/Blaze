// Offline tests for the Coin Flip maths + fairness derivation.
// Not shipped to production. Run:  tsx scripts/wager/test-coinflip.ts
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { sha256Hex } from "../../src/lib/wager/fair";
import { flipFor, liveState, seriesMultiplierCents } from "../../src/lib/wager/coinflip";

let n = 0;
const t = (name: string, fn: () => void) => { fn(); n++; console.log("ok  " + name); };

// WORKED EXAMPLE (also verified independently with Python's hmac module):
const WE = {
  serverSeed: "blaze-doc-example-server-seed",
  hash: "d43f1b2ac5034a8bd3d09a8108dadd1af5dbcb8580f7bfbca7cfa929dbf38dd5",
  clientSeed: "blaze-doc-example-client",
  nonce: 7,
  digests: [
    "4239c9aeec63a28b623eaf2a037c72e66d01c6dd1a463a39059e6578d264ba77",
    "f213bec3f9005233cb65c41361ed91979663b6fd36461de498f5e7d699e90673",
    "c9d0b92bb1babb56c48e1829683bd3afb9a6ac384158a826beff45e714f11027",
  ],
  sides: ["heads", "tails", "tails"] as const,
};

t("worked example: seed hash is pinned", () => {
  assert.equal(sha256Hex(WE.serverSeed), WE.hash);
});

t("worked example: digests use the :round step input (client:nonce:round)", () => {
  for (let round = 0; round < 3; round++) {
    const d = createHmac("sha256", WE.serverSeed).update(`${WE.clientSeed}:${WE.nonce}:${round}`).digest("hex");
    assert.equal(d, WE.digests[round]);
  }
});

t("worked example: flips resolve heads, tails, tails -> series 3 pays 7.76x", () => {
  for (let round = 0; round < 3; round++) {
    assert.equal(flipFor(WE.serverSeed, WE.clientSeed, WE.nonce, round), WE.sides[round]);
  }
  assert.equal(seriesMultiplierCents(3), 776);
});

t("independent verification: raw HMAC recomputation matches flipFor", () => {
  // Deliberately re-implemented from the published spec, sharing no code.
  const seed = "some-revealed-seed", client = "player-seed", nonce = 41;
  for (let round = 0; round < 8; round++) {
    const hex = createHmac("sha256", Buffer.from(seed, "utf8")).update(`${client}:${nonce}:${round}`).digest("hex");
    const v = Number(BigInt("0x" + hex.slice(0, 8)));
    const side = v / 2 ** 32 * 2 < 1 ? "heads" : "tails";
    assert.equal(flipFor(seed, client, nonce, round), side);
  }
});

t("the :round suffix matters — round 0 is NOT the plain client:nonce digest", () => {
  const plain = createHmac("sha256", WE.serverSeed).update(`${WE.clientSeed}:${WE.nonce}`).digest("hex");
  assert.notEqual(plain, WE.digests[0]);
});

t("multiplier table: 2^n x 0.97 in integer cents", () => {
  assert.equal(seriesMultiplierCents(1), 194);
  assert.equal(seriesMultiplierCents(2), 388);
  assert.equal(seriesMultiplierCents(3), 776);
  assert.equal(seriesMultiplierCents(4), 1552);
  assert.equal(seriesMultiplierCents(5), 3104);
  assert.equal(seriesMultiplierCents(0), 0);
});

t("live state: cash-out is floor(stake x multiplier), capped at max payout", () => {
  const flips = [{ round: 0, choice: "heads" as const, side: "heads" as const, correct: true }];
  const s1 = liveState(1, flips, 100, 10000);
  assert.equal(s1.multiplierCents, 194);
  assert.equal(s1.cashoutPoints, 194);
  const s2 = liveState(1, flips, 333, 10000);
  assert.equal(s2.cashoutPoints, 646); // floor(333 * 194 / 100) = floor(646.02)
  const capped = liveState(10, flips, 1000, 10000);
  assert.equal(capped.cashoutPoints, 10000); // 1000 x 993.28x would be 993,280
});

t("flip distribution sanity: both sides appear over many nonces/rounds", () => {
  let heads = 0; const total = 20000;
  for (let i = 0; i < total; i++) {
    if (flipFor("dist-seed", "dist-client", i, i % 7) === "heads") heads++;
  }
  const frac = heads / total;
  assert.ok(frac > 0.48 && frac < 0.52, `heads fraction ${frac}`);
});

console.log(`\n${n} tests passed`);
