// Offline tests for the fair core + Crash maths. Not shipped to production.
// Run:  tsx scripts/wager/test.ts
import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { hmacDigest, rFromDigest, sha256Hex, uniformStream } from "../../src/lib/wager/fair";
import {
  crashPointCents, multiplierCentsAt, payoutFor, planCrash, resolveCrash, GROWTH_RATE,
} from "../../src/lib/wager/crash";

let n = 0;
const t = (name: string, fn: () => void) => { fn(); n++; console.log("ok  " + name); };

// WORKED EXAMPLE (also verified independently with Python's hmac module):
const WORKED_EXAMPLE = {
  serverSeed: "blaze-doc-example-server-seed",
  clientSeed: "blaze-doc-example-client",
  nonce: 7,
  hash: "d43f1b2ac5034a8bd3d09a8108dadd1af5dbcb8580f7bfbca7cfa929dbf38dd5",
  digest: "27946ad25c5e6dbf020f39f4028a104dabd96d6ccef0a01c2c4f5fbea6fc797b",
  r: 0.15460841785204016,
  crashCents: 114, // 1.14x
};

t("worked example: hash, digest, r, crash point are pinned", () => {
  assert.equal(sha256Hex(WORKED_EXAMPLE.serverSeed), WORKED_EXAMPLE.hash);
  const d = hmacDigest(WORKED_EXAMPLE.serverSeed, WORKED_EXAMPLE.clientSeed, WORKED_EXAMPLE.nonce);
  assert.equal(d, WORKED_EXAMPLE.digest);
  assert.equal(rFromDigest(d), WORKED_EXAMPLE.r);
  assert.equal(crashPointCents(WORKED_EXAMPLE.r), WORKED_EXAMPLE.crashCents);
});

t("independent verification: raw HMAC recomputation matches the library", () => {
  // Deliberately re-implemented from the spec text, sharing no code with fair.ts.
  const seed = "some-revealed-seed", client = "player-seed", nonce = 41;
  const hex = createHmac("sha256", Buffer.from(seed, "utf8")).update(client + ":" + nonce).digest("hex");
  const r = Number(BigInt("0x" + hex.slice(0, 13))) / Math.pow(2, 52);
  const crash = Math.max(100, Math.floor(0.97 / (1 - r) * 100));
  assert.equal(crash, crashPointCents(rFromDigest(hmacDigest(seed, client, nonce))));
  assert.equal(createHash("sha256").update(seed).digest("hex"), sha256Hex(seed));
});

t("uniform stream: first value is r; next six are 8-hex chunks; then round 1", () => {
  const s = uniformStream("k", "c", 3);
  const d0 = hmacDigest("k", "c", 3, 0);
  assert.equal(s.next().value, rFromDigest(d0));
  assert.equal(s.next().value, parseInt(d0.slice(13, 21), 16) / 2 ** 32);
  for (let i = 0; i < 5; i++) s.next();
  const d1 = hmacDigest("k", "c", 3, 1);
  assert.equal(s.next().value, parseInt(d1.slice(0, 8), 16) / 2 ** 32);
});

t("edge: r = 0 busts at exactly 1.00x", () => assert.equal(crashPointCents(0), 100));
t("edge: r just below 1 gives a huge point; the cap still bounds the payout", () => {
  const rMax = (2 ** 52 - 1) / 2 ** 52;
  assert.ok(crashPointCents(rMax) > 1e9);
  const plan = planCrash(rMax, 1000, null, 10000);
  assert.equal(plan.capCents, 1000);
  assert.equal(plan.winCeilCents, 1000);
  assert.equal(plan.winKind, "cap");
  assert.equal(payoutFor(1000, 1000, 10000), 10000);
});
t("edge: stake = min (10) caps at 1000x; stake = max (1000) caps at 10x", () => {
  assert.equal(planCrash(0.9999, 10, null, 10000).capCents, 100000);
  assert.equal(planCrash(0.9999, 1000, null, 10000).capCents, 1000);
});
t("payout never exceeds the cap, even for an auto-cashout above it", () => {
  const p = planCrash(0.999999, 1000, 5000, 10000); // auto 50x, cap 10x
  assert.equal(p.winCeilCents, 1000);
  assert.equal(p.winKind, "cap");
  assert.equal(payoutFor(1000, 5000, 10000), 10000);
});
t("integer-cent payouts have no float error (100 stake at 1.15x = 115)", () => {
  assert.equal(payoutFor(100, 115, 10000), 115);
  assert.equal(payoutFor(10, 101, 10000), 10); // floor(10.1)
  assert.equal(payoutFor(333, 250, 10000), 832); // floor(832.5)
});
t("growth: m(0)=1.00, monotonic, matches e^(0.12 t)", () => {
  assert.equal(multiplierCentsAt(0), 100);
  assert.equal(multiplierCentsAt(-5), 100);
  assert.equal(multiplierCentsAt(Math.log(2) / GROWTH_RATE + 1e-9), 200);
  let prev = 100;
  for (let s = 0; s < 120; s += 0.05) { const m = multiplierCentsAt(s); assert.ok(m >= prev); prev = m; }
});
t("crash at 1.00x: busted at t = 0, a cash-out at t = 0 cannot win", () => {
  const p = planCrash(0, 100, null, 10000);
  assert.deepEqual(resolveCrash(p, 0, true), { status: "busted", crashCents: 100 });
});
t("cash-out at the crash instant loses; one tick earlier wins at server multiplier", () => {
  const p = planCrash(0.515, 100, null, 10000); // 0.97/0.485 = 2.0000 -> crash 2.00x
  assert.equal(p.rawCrashCents, 200);
  const tCrash = Math.log(2) / GROWTH_RATE;
  assert.equal(resolveCrash(p, tCrash + 1e-6, true).status, "busted");
  const early = resolveCrash(p, tCrash - 0.05, true);
  assert.equal(early.status, "cashed_out");
  if (early.status === "cashed_out") { assert.equal(early.reason, "manual"); assert.ok(early.cents < 200 && early.cents >= 190); }
});
t("auto-cashout fires at its multiplier, and beats a later manual click", () => {
  const p = planCrash(0.9, 100, 150, 10000); // raw 9.70x, auto 1.50x
  const late = resolveCrash(p, Math.log(3) / GROWTH_RATE, true); // player clicks at ~3x
  assert.deepEqual(late, { status: "cashed_out", cents: 150, reason: "auto" });
  assert.equal(resolveCrash(p, 1, false).status, "running");
});
t("auto-cashout at/above the crash point never pays (crash wins)", () => {
  const p = planCrash(0.515, 100, 200, 10000); // crash 2.00, auto 2.00
  assert.equal(p.winCeilCents, null);
  assert.equal(resolveCrash(p, 20, false).status, "busted");
});
t("disconnect: with no request at all the round still settles per the precomputed result", () => {
  const bust = planCrash(0.515, 100, null, 10000);
  assert.equal(resolveCrash(bust, 3600, false).status, "busted");
  const auto = planCrash(0.9, 100, 150, 10000);
  assert.deepEqual(resolveCrash(auto, 3600, false), { status: "cashed_out", cents: 150, reason: "auto" });
});

console.log(`\n${n} tests passed`);
