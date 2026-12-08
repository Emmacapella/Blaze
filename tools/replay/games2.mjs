// Blaze replay harness — Phase 2 game definitions (Wheel, Plinko,
// Mines, Keno, Coin Flip, Hash Dice, Double, Tower).
//
// Same rules as Phase 1 (games.mjs): simulations call the repo's own
// engine functions with the server's arguments (README semantics map);
// theories are derived independently — distribution arguments (uniform
// position, binomial path, hypergeometric draw, exact survival and
// climb probabilities) applied to the games' published data tables.
// At stake 100 every game's payout reduces to min(cap, multiplierCents)
// points, which the theories apply explicitly (the cap is real server
// behaviour, e.g. a 1000x Plinko slot pays the 100x cap at this stake).

import { STAKE, MAX_PAYOUT } from "./games.mjs";

const pay = (multCents) => Math.min(MAX_PAYOUT, multCents);

function comb(n, k) {
  if (k < 0 || k > n) return 0;
  const kk = Math.min(k, n - k);
  let r = 1;
  for (let i = 0; i < kk; i++) r = (r * (n - i)) / (i + 1);
  return r;
}
// Moments of a payout distribution given [probability, payoutPoints].
function moments(pairs) {
  let mean = 0, m2 = 0, winRate = 0;
  for (const [p, v] of pairs) {
    mean += p * v; m2 += p * v * v;
    if (v > 0) winRate += p;
  }
  return { mean, variance: m2 - mean * mean, winRate };
}
const DEFAULT_ROUNDS = [1000000, 250000, 250000];

// ---------------------------------------------------------------- Wheel
// Position is uniform over the segments (u uniform on [0,1)); the
// layout (lib data) gives the payout per segment.
function wheelLine(libs, segments, risk) {
  const layout = libs.wheel.wheelLayout(segments, risk);
  const theory = moments(layout.map((m) => [1 / segments, pay(m)]));
  return {
    id: `wheel-${segments}-${risk}`, game: "wheel", desc: `segments=${segments} risk=${risk}`,
    theory, rounds: DEFAULT_ROUNDS,
    play(server, client, nonce) {
      const digest = libs.fair.hmacDigest(server, client, nonce);
      const pos = libs.wheel.wheelPositionFromU(libs.wheel.wheelUFromDigest(digest), segments);
      const mult = layout[pos - 1];
      return mult > 0 ? libs.crash.payoutFor(STAKE, mult, MAX_PAYOUT) : 0;
    },
  };
}

// ---------------------------------------------------------------- Plinko
// Slot = number of right falls in `rows` fair Bernoulli steps ->
// Binomial(rows, 1/2); the table (lib data) gives the payout per slot.
function plinkoLine(libs, mode, rows) {
  const table = libs.plinko.plinkoTableCents(mode, rows);
  const theory = moments(table.map((m, k) => [comb(rows, k) / 2 ** rows, pay(m)]));
  return {
    id: `plinko-${mode}-${rows}`, game: "plinko", desc: `mode=${mode} rows=${rows}`,
    theory, rounds: DEFAULT_ROUNDS,
    play(server, client, nonce) {
      const path = libs.fair.plinkoPath(server, client, nonce, rows);
      const slot = path.filter((d) => d === "R").length;
      const mult = libs.plinko.plinkoMultiplierCents(mode, rows, slot);
      return mult > 0 ? libs.crash.payoutFor(STAKE, mult, MAX_PAYOUT) : 0;
    },
  };
}

// ---------------------------------------------------------------- Mines
// Strategy: reveal tiles 0,1,2,... in order, cash out after k safe
// picks. Any fixed set of k tiles is mine-free with probability
// C(25-m, k)/C(25, k); the multiplier after k safe picks is the
// published ladder floor(97 * C(25,k) / C(25-m,k)).
function minesLine(libs, mines, k, rounds) {
  const pSurvive = comb(25 - mines, k) / comb(25, k);
  const mult = Math.floor((97 * comb(25, k)) / comb(25 - mines, k));
  const theory = moments([[pSurvive, pay(mult)], [1 - pSurvive, 0]]);
  return {
    id: `mines-${mines}-${k}`, game: "mines", desc: `mines=${mines} cash out after ${k} safe picks`,
    theory, rounds,
    play(server, client, nonce) {
      let state = libs.mines.initialState(server, client, nonce, mines);
      const mineSet = new Set(state.minePositions);
      for (let tile = 0; tile < k; tile++) {
        if (mineSet.has(tile)) return 0;
        state = libs.mines.stateAfterSafePick(state, tile, STAKE, MAX_PAYOUT);
      }
      return state.cashoutPoints;
    },
  };
}

// ---------------------------------------------------------------- Keno
// Picks are the fixed set {1..p}; hits are hypergeometric:
// P(h) = C(p,h) C(40-p, 10-h) / C(40,10); the paytable (lib data)
// gives the payout per hit count for the risk level.
function kenoLine(libs, picks, risk) {
  const table = libs.keno.paytableCents(picks, risk);
  const pairs = [];
  for (let h = 0; h <= picks; h++) {
    pairs.push([(comb(picks, h) * comb(40 - picks, 10 - h)) / comb(40, 10), pay(table[h] ?? 0)]);
  }
  return {
    id: `keno-${risk}-${picks}`, game: "keno", desc: `risk=${risk} picks=${picks} (numbers 1..${picks})`,
    theory: moments(pairs), rounds: [250000, 62500, 62500],
    play(server, client, nonce) {
      const draw = libs.keno.drawFor(server, client, nonce);
      const hits = libs.keno.countHits(Array.from({ length: picks }, (_, i) => i + 1), draw);
      return libs.keno.kenoPayout(STAKE, picks, hits, risk, MAX_PAYOUT);
    },
  };
}

// ---------------------------------------------------------------- Coin Flip
// Strategy: always call heads, cash out after k correct calls. Each
// flip is exactly fair (first 32 bits < 2^31 -> heads, exactly half the
// space); the series multiplier is 97 * 2^k cents (published formula).
function coinFlipLine(libs, k) {
  const mult = 97 * 2 ** k;
  const p = 2 ** -k;
  const theory = moments([[p, pay(mult)], [1 - p, 0]]);
  return {
    id: `coinflip-heads-${k}`, game: "coin_flip", desc: `always heads, cash out after ${k} correct`,
    theory, rounds: DEFAULT_ROUNDS,
    play(server, client, nonce) {
      for (let round = 0; round < k; round++) {
        if (libs.coinflip.flipFor(server, client, nonce, round) !== "heads") return 0;
      }
      return libs.crash.payoutFor(STAKE, libs.coinflip.seriesMultiplierCents(k), MAX_PAYOUT);
    },
  };
}

// ---------------------------------------------------------------- Hash Dice
// The roll is exactly uniform on 0..99999 (accepted 5-hex windows are
// uniform on 0..999999 and the roll is value % 100000, ten pre-images
// per roll). Winning count for a payout target: floor(9,700,000/target)
// (published formula, restated); side 'low' wins on roll < winCount,
// side 'high' on roll >= 100000 - winCount — same count, same theory.
function hashDiceLine(libs, targetCents, side) {
  const winCount = Math.floor(9700000 / targetCents);
  const p = winCount / 100000;
  const theory = moments([[p, pay(targetCents)], [1 - p, 0]]);
  return {
    id: `hashdice-${side}-${targetCents}`, game: "hash_dice", desc: `side=${side} payout=${(targetCents / 100).toFixed(2)}x`,
    theory, rounds: DEFAULT_ROUNDS,
    play(server, client, nonce) {
      const roll = libs.hashdice.rollFor(server, client, nonce);
      const win = libs.hashdice.isHashDiceWin(roll, libs.hashdice.winCountFor(targetCents), side);
      return win ? libs.crash.payoutFor(STAKE, targetCents, MAX_PAYOUT) : 0;
    },
  };
}

// ---------------------------------------------------------------- Double
// Shared rounds (like Crash). The result index is uniform on 0..14;
// the segment table (lib data) holds 7 red, 7 black, 1 diamond(0).
// Payouts: red/black x2, diamond x14 — the deliberate 6.7% edge:
// theory RTP = 14/15 = 93.33 for every colour.
function doubleLine(libs, color) {
  const segments = libs.double.DOUBLE_SEGMENTS;
  const count = segments.filter((v) => libs.double.colorOfValue(v) === color).length;
  const mult = libs.double.multiplierForColor(color);
  const p = count / 15;
  const theory = moments([[p, Math.min(MAX_PAYOUT, STAKE * mult)], [1 - p, 0]]);
  return {
    id: `double-${color}`, game: "double", desc: `bet on ${color}`,
    theory, rounds: DEFAULT_ROUNDS,
    play(server, client, round) {
      const value = libs.double.doubleResultValue(server, round + 1);
      return libs.double.isWinningColor(color, value) ? Math.min(MAX_PAYOUT, STAKE * mult) : 0;
    },
  };
}

// ---------------------------------------------------------------- Tower
// Strategy: climb k floors always picking tile 0, then cash out.
// Floors are independent (distinct HMAC messages); a floor is safe
// with probability safe/tiles from the difficulty spec (lib data);
// the multiplier after k floors is the published ladder
// floor(97 * (tiles/safe)^k) cents.
function towerLine(libs, diff, k) {
  const spec = libs.tower.TOWER_DIFFICULTIES[diff];
  const p = (spec.safe / spec.tiles) ** k;
  const mult = Math.floor(97 * (spec.tiles / spec.safe) ** k);
  const theory = moments([[p, pay(mult)], [1 - p, 0]]);
  return {
    id: `tower-${diff}-${k}`, game: "tower_legend", desc: `difficulty=${diff} cash out after floor ${k}`,
    theory, rounds: DEFAULT_ROUNDS,
    play(server, client, nonce) {
      for (let f = 0; f < k; f++) {
        const traps = libs.tower.trapsForFloor(server, client, nonce, f, diff);
        if (traps.includes(0)) return 0;
      }
      return libs.crash.payoutFor(STAKE, libs.tower.multiplierCents(k, diff), MAX_PAYOUT);
    },
  };
}

// ---------------------------------------------------------------- lines
export function buildLines2(libs) {
  const lines = [];
  for (const seg of [10, 20, 30, 40, 50]) for (const risk of ["low", "medium", "high"]) lines.push(wheelLine(libs, seg, risk));
  for (const mode of ["regular", "high", "nightmare"]) for (const rows of [8, 12, 16]) lines.push(plinkoLine(libs, mode, rows));
  const minesRounds = [500000, 125000, 125000];
  lines.push(minesLine(libs, 3, 1, minesRounds), minesLine(libs, 3, 5, minesRounds),
    minesLine(libs, 3, 10, minesRounds), minesLine(libs, 10, 3, minesRounds),
    minesLine(libs, 10, 8, minesRounds), minesLine(libs, 1, 10, minesRounds),
    minesLine(libs, 24, 1, DEFAULT_ROUNDS));
  for (const risk of ["low", "classic", "medium", "high"]) for (const picks of [1, 5, 10]) lines.push(kenoLine(libs, picks, risk));
  for (const k of [1, 2, 3, 5]) lines.push(coinFlipLine(libs, k));
  for (const t of [101, 196, 1000, 5000, 10000]) lines.push(hashDiceLine(libs, t, "low"));
  lines.push(hashDiceLine(libs, 1000, "high"));
  for (const c of ["red", "black", "diamond"]) lines.push(doubleLine(libs, c));
  lines.push(towerLine(libs, "easy", 3), towerLine(libs, "medium", 3), towerLine(libs, "hard", 2),
    towerLine(libs, "extreme", 2), towerLine(libs, "nightmare", 1), towerLine(libs, "nightmare", 3),
    towerLine(libs, "easy", 9), towerLine(libs, "medium", 9));
  return lines;
}

// ---------------------------------------------------------------- named cases (Phase 2)
// Known-answer vectors from the production docs for the eight games.
export function namedCases2(libs) {
  const cases = [];
  const t = (id, ok, detail) => cases.push({ id, ok, detail });
  const doc = { server: "blaze-doc-example-server-seed", client: "blaze-doc-example-client" };

  // Pinned worked examples, taken from the libs' own headers and the
  // repo's test scripts (scripts/wager/test-*.ts) — the authoritative
  // vectors, each reproduced independently by the game parts.
  const wDigest = libs.fair.hmacDigest("blaze-wheel-example-server-seed", "blaze-wheel-example-client", 1);
  const wPos = libs.wheel.wheelPositionFromU(libs.wheel.wheelUFromDigest(wDigest), 20);
  const wMult = libs.wheel.wheelLayout(20, "medium")[wPos - 1];
  t("KNOWN-WHEEL", wPos === 17 && wMult === 293, `verify-page example position=${wPos} mult=${wMult} (expect 17 / 293)`);

  const pPath = libs.fair.plinkoPath("blaze-plinko-example-server-seed", "blaze-plinko-example-client", 1, 12);
  const pSlot = pPath.filter((d) => d === "R").length;
  const pMult = libs.plinko.plinkoMultiplierCents("high", 12, pSlot);
  t("KNOWN-PLINKO", pPath.join("") === "LLLLRLRLLLLL" && pSlot === 2 && pMult === 667,
    `test-plinko example path=${pPath.join("")} slot=${pSlot} mult=${pMult} (expect LLLLRLRLLLLL / 2 / 667)`);

  const mPos = libs.mines.minePositions(doc.server, doc.client, 7, 3);
  t("KNOWN-MINES", JSON.stringify(mPos) === "[22,24,19]", `lib example positions=${JSON.stringify(mPos)} (expect [22,24,19])`);

  const kDraw = libs.keno.drawFor(doc.server, doc.client, 7);
  t("KNOWN-KENO", JSON.stringify(kDraw) === "[4,38,40,23,14,30,19,3,11,8]", `lib example draw=${JSON.stringify(kDraw)} (expect [4,38,40,23,14,30,19,3,11,8])`);

  const flips = [0, 1, 2].map((r) => libs.coinflip.flipFor(doc.server, doc.client, 7, r));
  t("KNOWN-COINFLIP", JSON.stringify(flips) === '["heads","tails","tails"]', `lib example flips=${JSON.stringify(flips)} (expect heads,tails,tails)`);

  const hdRoll = libs.hashdice.rollFor(doc.server, doc.client, 27);
  t("KNOWN-HASHDICE", hdRoll === 22484, `lib example roll=${hdRoll} (expect 22484)`);

  const tw0 = libs.tower.trapsForFloor(doc.server, doc.client, 7, 0, "easy");
  const tw1 = libs.tower.trapsForFloor(doc.server, doc.client, 7, 1, "easy");
  t("KNOWN-TOWER", JSON.stringify(tw0) === "[1]" && JSON.stringify(tw1) === "[3]", `lib example easy traps floor0=${JSON.stringify(tw0)} floor1=${JSON.stringify(tw1)} (expect [1] / [3])`);

  const dIdx = libs.double.doubleResultIndex(doc.server, 70);
  const dVal = libs.double.doubleResultValue(doc.server, 70);
  t("KNOWN-DOUBLE", dIdx === 7 && dVal === 0 && libs.double.colorOfValue(dVal) === "diamond",
    `doc example round 70 index=${dIdx} value=${dVal} (expect 7 / 0 = diamond)`);

  return cases;
}
