// Blaze replay harness — Crash seed-chain named cases (Part 34 verify
// support for Part 15's chain). Builds a deterministic 250-position
// chain exactly as specified — sha256(seed_{p+1}) = seed_p, terminus
// sha256(seed_0), checkpoint_j = sha256("blaze-crash-checkpoint:" +
// seed_{100j}) — then runs the repo's own verifyClient.verifyCrashChain
// against it: checkpoint walk at block edges, terminus, previous-seed
// link, legacy rounds, and tamper cases that must FAIL the check.

import { createHash } from "node:crypto";

const sha = (s) => createHash("sha256").update(s).digest("hex");

export async function chainCases(libs) {
  const cases = [];
  const run = async (id, fn) => {
    try { const { ok, detail } = await fn(); cases.push({ id, ok, detail }); }
    catch (e) { cases.push({ id, ok: false, detail: `threw: ${e instanceof Error ? e.message : String(e)}` }); }
  };
  const vc = libs.verifyClient;

  // Chain: seed_249 is the root secret; each earlier seed is its hash.
  const LENGTH = 250, START = 1000;
  const seeds = new Array(LENGTH);
  seeds[LENGTH - 1] = sha("blaze-chain-test-root");
  for (let p = LENGTH - 2; p >= 0; p--) seeds[p] = sha(seeds[p + 1]);
  const series = [{
    seriesIndex: 1, startRound: START, length: LENGTH,
    terminusHash: sha(seeds[0]),
    checkpoints: [0, 1, 2].map((j) => sha(`blaze-crash-checkpoint:${seeds[100 * j]}`)),
    status: "active", publishedAt: new Date(0).toISOString(),
  }];

  for (const p of [0, 1, 99, 100, 150, 249]) {
    await run(`CHAIN-WALK-${p}`, async () => {
      const c = await vc.verifyCrashChain(seeds[p], START + p, series, p > 0 ? seeds[p - 1] : null);
      const ok = c.chained && c.position === p && c.checkpointMatch === true
        && c.hashesWalked === p % 100 && c.hashesWalked <= 99
        && (p >= 100 || c.terminusMatch === true)
        && (p === 0 ? c.linkMatch === null : c.linkMatch === true);
      return { ok, detail: `p=${p} walked=${c.hashesWalked} checkpoint=${c.checkpointMatch} terminus=${c.terminusMatch} link=${c.linkMatch}` };
    });
  }

  await run("CHAIN-LEGACY", async () => {
    const before = await vc.verifyCrashChain(seeds[0], START - 1, series, null);
    const after = await vc.verifyCrashChain(seeds[0], START + LENGTH, series, null);
    const none = await vc.verifyCrashChain(seeds[0], START + 5, [], null);
    return { ok: !before.chained && !after.chained && !none.chained,
      detail: `before=${before.chained} after=${after.chained} noSeries=${none.chained}` };
  });

  await run("CHAIN-TAMPER-SEED", async () => {
    const c = await vc.verifyCrashChain(sha("attacker-seed"), START + 150, series, seeds[149]);
    return { ok: c.chained && c.checkpointMatch === false && c.linkMatch === false,
      detail: `checkpoint=${c.checkpointMatch} link=${c.linkMatch}` };
  });

  await run("CHAIN-TAMPER-CHECKPOINT", async () => {
    const bad = [{ ...series[0], checkpoints: [series[0].checkpoints[0], sha("forged"), series[0].checkpoints[2]] }];
    const c = await vc.verifyCrashChain(seeds[150], START + 150, bad, seeds[149]);
    return { ok: c.checkpointMatch === false && c.linkMatch === true,
      detail: `checkpoint=${c.checkpointMatch} link=${c.linkMatch}` };
  });

  await run("CHAIN-LINK-UNREVEALED", async () => {
    const c = await vc.verifyCrashChain(seeds[150], START + 150, series, null);
    return { ok: c.checkpointMatch === true && c.linkMatch === null,
      detail: `checkpoint=${c.checkpointMatch} link=${c.linkMatch}` };
  });

  return cases;
}
