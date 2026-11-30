// Offline tests for the Keno maths + fairness derivation.
// Not shipped to production. Run:  tsx scripts/wager/test-keno.ts
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { sha256Hex } from "../../src/lib/wager/fair";
import {
  PAYTABLE_CENTS, countHits, drawFor, hitProbability, kenoPayout, multiplierCents, tableEv, validPicks,
  type KenoRisk,
} from "../../src/lib/wager/keno";

let n = 0;
const t = (name: string, fn: () => void) => { fn(); n++; console.log("ok  " + name); };

const RISKS: KenoRisk[] = ["low", "classic", "medium", "high"];

// WORKED EXAMPLE (also verified independently with Python's hmac module):
const WE = {
  serverSeed: "blaze-doc-example-server-seed",
  hash: "d43f1b2ac5034a8bd3d09a8108dadd1af5dbcb8580f7bfbca7cfa929dbf38dd5",
  clientSeed: "blaze-doc-example-client",
  nonce: 7,
  digest0: "27946ad25c5e6dbf020f39f4028a104dabd96d6ccef0a01c2c4f5fbea6fc797b",
  draw: [4, 38, 40, 23, 14, 30, 19, 3, 11, 8],
};

t("worked example: seed hash is pinned", () => {
  assert.equal(sha256Hex(WE.serverSeed), WE.hash);
});

t("worked example: digest(0) is HMAC(server, client:nonce)", () => {
  const d = createHmac("sha256", WE.serverSeed).update(`${WE.clientSeed}:${WE.nonce}`).digest("hex");
  assert.equal(d, WE.digest0);
});

t("worked example: Fisher-Yates draw matches the published shuffle", () => {
  assert.deepEqual(drawFor(WE.serverSeed, WE.clientSeed, WE.nonce), WE.draw);
});

t("independent verification: raw re-implementation of the shuffle matches drawFor", () => {
  // Deliberately re-implemented from the published spec, sharing no code.
  const seed = "some-revealed-seed", client = "player-seed", nonce = 41;
  const uniforms: number[] = [];
  const dig = (round: number) => createHmac("sha256", seed)
    .update(round === 0 ? `${client}:${nonce}` : `${client}:${nonce}:${round}`).digest("hex");
  const d0 = dig(0);
  uniforms.push(parseInt(d0.slice(0, 13), 16) / 2 ** 52);
  for (let i = 13; i + 8 <= 61; i += 8) uniforms.push(parseInt(d0.slice(i, i + 8), 16) / 2 ** 32);
  for (let round = 1; uniforms.length < 39; round++) {
    const d = dig(round);
    for (let i = 0; i + 8 <= 64 && uniforms.length < 39; i += 8) {
      uniforms.push(parseInt(d.slice(i, i + 8), 16) / 2 ** 32);
    }
  }
  const a = Array.from({ length: 40 }, (_, i) => i + 1);
  let k = 0;
  for (let i = 39; i >= 1; i--) {
    const j = Math.floor(uniforms[k++] * (i + 1));
    const tmp = a[i]; a[i] = a[j]; a[j] = tmp;
  }
  assert.deepEqual(drawFor(seed, client, nonce), a.slice(0, 10));
});

t("worked example end to end: picks [1,4,23,38,40] Classic -> 4 hits -> 16.16x -> 100 pts pays 1,616", () => {
  const picks = [1, 4, 23, 38, 40];
  const draw = drawFor(WE.serverSeed, WE.clientSeed, WE.nonce);
  assert.equal(countHits(picks, draw), 4);
  assert.equal(multiplierCents(5, 4, "classic"), 1616);
  assert.equal(kenoPayout(100, 5, 4, "classic", 10000), 1616);
});

t("all 40 paytables: exact hypergeometric EV inside [0.955, 0.970]", () => {
  let min = 1, max = 0;
  for (const risk of RISKS) {
    for (let p = 1; p <= 10; p++) {
      const ev = tableEv(p, risk);
      assert.ok(ev >= 0.955 && ev <= 0.970, `${risk} ${p} picks EV ${ev}`);
      if (ev < min) min = ev;
      if (ev > max) max = ev;
    }
  }
  console.log(`     EV range across all 40 tables: ${min.toFixed(4)} .. ${max.toFixed(4)}`);
});

t("all 40 paytables: shape is hits+1 long, non-decreasing, zero at 0 hits", () => {
  for (const risk of RISKS) {
    for (let p = 1; p <= 10; p++) {
      const table = PAYTABLE_CENTS[risk][p - 1];
      assert.equal(table.length, p + 1);
      assert.equal(table[0], 0);
      for (let h = 1; h <= p; h++) assert.ok(table[h] >= table[h - 1], `${risk} ${p} hits ${h}`);
      assert.ok(table[p] > 0, `${risk} ${p} top pays`);
    }
  }
});

t("observed BC.Game tables survive scaled x0.97/0.98 (spot checks)", () => {
  assert.equal(multiplierCents(1, 1, "classic"), 387); // 3.92 -> 3.87 (tuned 1c so EV <= 0.970)
  assert.equal(multiplierCents(3, 3, "classic"), 1018);
  assert.equal(multiplierCents(5, 5, "classic"), 3527);
  assert.equal(multiplierCents(10, 10, "low"), 97979);
  assert.equal(multiplierCents(10, 9, "medium"), 48989);
  assert.equal(multiplierCents(10, 8, "high"), 48989);
  assert.equal(multiplierCents(10, 10, "classic"), 9797);
});

t("hit probabilities sum to 1 for every pick count", () => {
  for (let p = 1; p <= 10; p++) {
    let s = 0;
    for (let h = 0; h <= p; h++) s += hitProbability(p, h);
    assert.ok(Math.abs(s - 1) < 1e-12, `p=${p} sum=${s}`);
  }
});

t("payout: floor-cents maths and the max-payout cap", () => {
  assert.equal(kenoPayout(333, 5, 4, "classic", 10000), Math.floor(333 * 1616 / 100)); // 5381
  assert.equal(kenoPayout(1000, 10, 10, "low", 10000), 10000); // capped
  assert.equal(kenoPayout(100, 5, 0, "classic", 10000), 0);
  assert.equal(kenoPayout(100, 10, 3, "high", 10000), 0); // high pays from 4 hits at 10 picks
});

t("validPicks: accepts 1-10 unique numbers 1..40, rejects everything else", () => {
  assert.deepEqual(validPicks([40, 1, 7]), [1, 7, 40]);
  assert.equal(validPicks([]), null);
  assert.equal(validPicks([1, 1]), null);
  assert.equal(validPicks([0]), null);
  assert.equal(validPicks([41]), null);
  assert.equal(validPicks([1.5]), null);
  assert.equal(validPicks([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]), null);
  assert.equal(validPicks("7"), null);
});

t("draw sanity: always 10 unique numbers in 1..40, both halves appear over many nonces", () => {
  let low = 0, total = 0;
  for (let i = 0; i < 2000; i++) {
    const d = drawFor("dist-seed", "dist-client", i);
    assert.equal(d.length, 10);
    assert.equal(new Set(d).size, 10);
    for (const x of d) { assert.ok(x >= 1 && x <= 40); total++; if (x <= 20) low++; }
  }
  const frac = low / total;
  assert.ok(frac > 0.47 && frac < 0.53, `low-half fraction ${frac}`);
});

console.log(`\n${n} tests passed`);
