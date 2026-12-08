// Blaze replay harness — MAXWIN named cases (Emmanuel's 7 Dec 2026
// ruling: reaching the max win auto-cashes out at exactly the cap and
// shows "Max win").
//
// Unlike the statistical lines, these cases execute the repo's own
// server.ts advance/step functions (transpiled by run.mjs) against a
// fake Supabase client that records every table update and captures
// the settle_bet RPC arguments. Each case therefore pins the actual
// settle call the server makes: payout exactly MAX_PAYOUT, state
// cashed_out, exactly one settle_bet RPC, no direct bets update, and
// the game's max-win marker.
//
// Marker shapes are the ones that landed on main:
//   Crash / Coin Flip  result.reason === "cap"
//   Mines              result.maxWin === true (uncapped > cap)
//   Tower / Hi-Lo      display rule: cashed_out && payout >= cap
//                      (the server also settles with reason "cap")
//   Plinko             display rule: payout >= cap AND the uncapped
//                      stake x multiplier would have exceeded the cap
//   Double             a server marker (maxWin / reason "cap") — none
//                      exists yet, so MAXWIN-DOUBLE currently FAILS:
//                      the amount is capped correctly, but nothing
//                      flags the bet for a "Max win" display.
//
// The fake client does not execute Postgres or the settle_bet RPC
// body; it captures the arguments server.ts passes to it. The RPC's
// own cap/version behaviour is covered by the migration tests and the
// settle-path review, not by these cases.

import { MAX_PAYOUT } from "./games.mjs";

const SERVER_SEED = "blaze-maxwin-server";
const CLIENT_SEED = "blaze-maxwin-client";
const SETTINGS = {
  enabled: true,
  minStake: 10,
  maxStake: 1000,
  maxPayoutPoints: MAX_PAYOUT,
  bettingSeconds: 10,
  crashMaxCents: 100000,
  hiloMaxSkips: 100,
};

function bet(overrides = {}) {
  return {
    id: "maxwin-bet",
    user_id: "maxwin-user",
    game: "crash",
    stake_points: 100,
    payout_points: 0,
    state: "placed",
    idempotency_key: "maxwin-key",
    seed_id: "maxwin-seed",
    client_seed: CLIENT_SEED,
    nonce: 0,
    server_seed_hash: "maxwin-hash",
    params: {},
    result: null,
    round_id: null,
    double_round_id: null,
    created_at: new Date(0).toISOString(),
    settled_at: null,
    ...overrides,
  };
}

// Minimal Supabase stand-in: table reads return the configured row;
// updates and RPCs are recorded so a case can prove the settle went
// through settle_bet exactly once and never through a direct update.
function fakeSvc(betRow, rows = {}) {
  const calls = [];
  class Query {
    constructor(table) { this.table = table; }
    select() { return this; }
    eq() { return this; }
    is() { return this; }
    or() { return this; }
    filter() { return this; }
    update(value) { calls.push({ kind: "update", table: this.table, value }); return this; }
    async maybeSingle() { return { data: rows[this.table] ?? null, error: null }; }
  }
  return {
    calls,
    from(table) { return new Query(table); },
    async rpc(name, args) {
      calls.push({ kind: "rpc", name, args });
      return {
        data: { bet: { ...betRow, state: args.p_state, payout_points: args.p_payout, result: args.p_result } },
        error: null,
      };
    },
  };
}

const seedRows = { user_seeds: { server_seed: SERVER_SEED } };

function verdict(svc, marker, markerName, detail) {
  const rpcs = svc.calls.filter((c) => c.kind === "rpc");
  const updates = svc.calls.filter((c) => c.kind === "update");
  const args = rpcs.length === 1 && rpcs[0].name === "settle_bet" ? rpcs[0].args : null;
  const ok = args !== null
    && args.p_state === "cashed_out"
    && args.p_payout === MAX_PAYOUT
    && marker === true
    && updates.length === 0;
  const expectedV = args && "p_expected_v" in args ? args.p_expected_v : "absent";
  return {
    ok,
    detail: `${detail}; settle_bet payout=${args?.p_payout} state=${args?.p_state} `
      + `${markerName}=${marker} rpcs=${rpcs.length} directUpdates=${updates.length} p_expected_v=${expectedV}`,
  };
}

async function runCase(cases, id, fn) {
  try {
    const { ok, detail } = await fn();
    cases.push({ id, ok, detail });
  } catch (e) {
    cases.push({ id, ok: false, detail: `threw: ${e instanceof Error ? e.message : String(e)}` });
  }
}

export async function maxWinCases(libs) {
  const cases = [];
  const server = libs.server;

  // Crash, solo path: stake 30 makes the cap ceiling 333.33x, where
  // payoutFor's double floor would pay 9,999 — the exact-cap rule must
  // pay 10,000. Nonce 39 crashes at 1084.77x, far past the ceiling.
  await runCase(cases, "MAXWIN-CRASH-SOLO", async () => {
    const b = bet({ game: "crash", stake_points: 30, nonce: 39 });
    const svc = fakeSvc(b, seedRows);
    await server.advanceBet(svc, b, SETTINGS, { nowMs: 60000 });
    const result = svc.calls.find((c) => c.kind === "rpc")?.args.p_result;
    return verdict(svc, result?.reason === "cap", "reasonCap",
      `stake=30 capCeil=333.33x cashedOutAt=${result?.cashedOutAt}`);
  });

  // Crash, shared-round path: same exact-cap rule in advanceRoundBet.
  await runCase(cases, "MAXWIN-CRASH-ROUND", async () => {
    const b = bet({
      game: "crash", stake_points: 30, round_id: 70,
      seed_id: null, client_seed: null, nonce: null,
    });
    const svc = fakeSvc(b, {
      crash_rounds: { round_number: 70, crash_cents: 108477, started_at: new Date(0).toISOString() },
    });
    await server.advanceRoundBet(svc, b, SETTINGS, { nowMs: 60000 });
    const result = svc.calls.find((c) => c.kind === "rpc")?.args.p_result;
    return verdict(svc, result?.reason === "cap", "reasonCap",
      `stake=30 round=70 crash=1084.77x cashedOutAt=${result?.cashedOutAt}`);
  });

  // Mines, step path: 10 mines, the 8th safe pick takes the ladder to
  // 163.03x (uncapped 16,303 at stake 100) — auto-cash at the cap
  // with maxWin: true on the settled result.
  const minesState = (picks) => ({
    mines: 10,
    minePositions: [15, 16, 17, 18, 19, 20, 21, 22, 23, 24],
    picks,
    multiplierCents: libs.mines.multiplierCents(10, picks.length),
    cashoutPoints: Math.min(MAX_PAYOUT, libs.mines.multiplierCents(10, picks.length)),
    v: picks.length,
  });
  await runCase(cases, "MAXWIN-MINES-STEP", async () => {
    const b = bet({ game: "mines", result: minesState([0, 1, 2, 3, 4, 5, 6]) });
    const svc = fakeSvc(b);
    await server.stepMines(svc, b, 7, SETTINGS);
    const result = svc.calls.find((c) => c.kind === "rpc")?.args.p_result;
    return verdict(svc, result?.maxWin === true, "maxWin",
      `10 mines/8 picks multiplier=${result?.multiplierCents} reason=${result?.reason}`);
  });

  // Mines, manual cash-out path: the same capped state cashed out by
  // hand still carries maxWin: true.
  await runCase(cases, "MAXWIN-MINES-MANUAL", async () => {
    const b = bet({ game: "mines", result: minesState([0, 1, 2, 3, 4, 5, 6, 7]) });
    const svc = fakeSvc(b);
    await server.advanceBet(svc, b, SETTINGS, { cashout: true, nowMs: 0 });
    const result = svc.calls.find((c) => c.kind === "rpc")?.args.p_result;
    return verdict(svc, result?.maxWin === true, "maxWin",
      `10 mines/8 picks multiplier=${result?.multiplierCents} reason=${result?.reason}`);
  });

  // Tower: nightmare floor 4 takes the ladder from 62.08x to 248.32x;
  // the step auto-settles at the cap (reason "cap") and the display
  // rule (cashed_out && payout >= cap) flags it "Max win".
  await runCase(cases, "MAXWIN-TOWER", async () => {
    const live = {
      difficulty: "nightmare", tiles: 4, trapsPerFloor: 3, cleared: 3,
      multiplierCents: libs.tower.multiplierCents(3, "nightmare"),
      cashoutPoints: libs.tower.multiplierCents(3, "nightmare"),
      picks: [], v: 3,
    };
    const b = bet({ game: "tower_legend", nonce: 0, result: live });
    const svc = fakeSvc(b, seedRows);
    await server.stepTower(svc, b, 0, SETTINGS);
    const args = svc.calls.find((c) => c.kind === "rpc")?.args;
    const display = args?.p_state === "cashed_out" && args?.p_payout >= MAX_PAYOUT;
    return verdict(svc, display && args?.p_result.reason === "cap", "displayMaxWin",
      `nightmare floor 4 multiplier=${args?.p_result.multiplierCents} reason=${args?.p_result.reason}`);
  });

  // Hi-Lo: a correct guess from a 110.00x live multiplier (Ace, higher
  // cannot lose) steps to 106.70x — payoutFor caps it, the step
  // auto-settles at exactly the cap with reason "cap", and the
  // display rule flags it.
  await runCase(cases, "MAXWIN-HILO", async () => {
    const ace = { rank: 0, suit: 0 };
    const live = {
      cards: [ace], multiplierCents: 11000, correctGuesses: 10, skips: 0,
      nextIndex: 1, draws: [ace], v: 10,
    };
    const b = bet({ game: "hi_lo", nonce: 0, result: live });
    const svc = fakeSvc(b, seedRows);
    await server.stepHiLo(svc, b, "higher", SETTINGS);
    const args = svc.calls.find((c) => c.kind === "rpc")?.args;
    const display = args?.p_state === "cashed_out" && args?.p_payout >= MAX_PAYOUT;
    return verdict(svc, display && args?.p_result.reason === "cap", "displayMaxWin",
      `multiplier=${args?.p_result.multiplierCents} reason=${args?.p_result.reason}`);
  });

  // Plinko (instant): nightmare-12 edge slot is 742.35x; nonce 94
  // falls all-left into slot 0. The settle pays the cap and the
  // component's display rule (payout >= cap AND uncapped > cap)
  // flags it. The predicate below restates PlinkoGame.isMaxWin.
  await runCase(cases, "MAXWIN-PLINKO", async () => {
    const b = bet({ game: "plinko", nonce: 94, params: { mode: "nightmare", rows: 12 } });
    const svc = fakeSvc(b, seedRows);
    await server.advanceBet(svc, b, SETTINGS, { nowMs: 0 });
    const args = svc.calls.find((c) => c.kind === "rpc")?.args;
    const m = args?.p_result.multiplier;
    const display = args?.p_payout > 0 && args?.p_payout >= MAX_PAYOUT
      && typeof m === "number" && Math.round(b.stake_points * m * 100) / 100 > MAX_PAYOUT;
    return verdict(svc, display, "displayMaxWin",
      `nightmare-12 slot=${args?.p_result.slot} multiplier=${m}`);
  });

  // Coin Flip: nonce 28 flips heads seven times; the 7th correct call
  // takes the series to 124.16x and auto-cashes at the cap with
  // reason "cap".
  await runCase(cases, "MAXWIN-COINFLIP", async () => {
    const flips = [0, 1, 2, 3, 4, 5].map((round) => ({
      round, choice: "heads", side: "heads", correct: true,
    }));
    const live = {
      series: 6,
      multiplierCents: libs.coinflip.seriesMultiplierCents(6),
      cashoutPoints: libs.coinflip.seriesMultiplierCents(6),
      flips,
    };
    const b = bet({ game: "coin_flip", nonce: 28, result: live });
    const svc = fakeSvc(b, seedRows);
    await server.stepCoinFlip(svc, b, "heads", SETTINGS);
    const result = svc.calls.find((c) => c.kind === "rpc")?.args.p_result;
    return verdict(svc, result?.reason === "cap", "reasonCap",
      `series=${result?.series} multiplier=${result?.multiplierCents}`);
  });

  // Double (instant, shared rounds): a 715-point diamond bet's
  // uncapped win is 10,010, so it pays the cap. Nothing on the
  // settled result flags it as a max win (reason stays "win", no
  // maxWin field) and DoubleGame has no "Max win" display — this
  // case FAILS until a marker/display lands.
  await runCase(cases, "MAXWIN-DOUBLE", async () => {
    const b = bet({
      game: "double", stake_points: 715, double_round_id: 70,
      seed_id: null, client_seed: null, nonce: null,
      params: { color: "diamond" },
    });
    const svc = fakeSvc(b, {
      double_rounds: {
        round_number: 70, result_value: 0, result_index: 7,
        rolled_at: new Date(0).toISOString(),
      },
    });
    await server.advanceBet(svc, b, SETTINGS, { nowMs: 1000 });
    const result = svc.calls.find((c) => c.kind === "rpc")?.args.p_result;
    const marker = result?.maxWin === true || result?.reason === "cap";
    return verdict(svc, marker, "maxWinMarker",
      `stake=715 diamond x14 uncapped=10010 reason=${result?.reason}`);
  });

  return cases;
}
