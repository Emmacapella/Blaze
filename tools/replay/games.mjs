// Blaze million-round replay harness — Phase 1 game definitions.
//
// Every simulation below calls the repo's OWN engine functions
// (src/lib/wager/*.ts, compiled by run.mjs) with the same arguments the
// server passes (see README.md "Semantics map"). Every THEORY figure is
// derived independently in this file — from counting arguments and the
// published formulas, never by calling the function under test — so a
// changed constant or comparison in the libs moves the simulation away
// from the theory and fails the run.
//
// All lines stake 100 points with the production default payout cap of
// 10,000 points (admin_settings 'wager' defaults, migration-010), so
// payoutFor() applies exactly as it does live.

export const STAKE = 100;
export const MAX_PAYOUT = 10000;

// ---------------------------------------------------------------- Dice
// diceOutcome(): roll10001 is uniform on 0..10000 (10001 values).
// Under chance c wins on roll10001 < 100c  -> exactly 100c values.
// Over  chance c wins on roll10001 > 100(100-c) -> exactly 100c values.
// Payout (points at stake 100) = floor(9700 / c). All exact.
function diceTheory(chance) {
  const p = (100 * chance) / 10001;
  const mult = Math.floor(9700 / chance);
  return { mean: p * mult, variance: p * (1 - p) * mult * mult, winRate: p };
}
function diceLine(libs, mode, chance) {
  return {
    id: `dice-${mode}-${chance}`,
    game: "dice",
    desc: `mode=${mode} chance=${chance}`,
    theory: diceTheory(chance),
    play(server, client, nonce) {
      const out = libs.dice.diceOutcome(server, client, nonce, mode, chance);
      return out.win ? libs.crash.payoutFor(STAKE, out.payoutCents, MAX_PAYOUT) : 0;
    },
  };
}

// ---------------------------------------------------------------- Limbo
// limboResultCents(r) = max(100, floor(0.97/(1-r) * 100)), r uniform.
// result >= T  <=>  0.97/(1-r) >= T/100  <=>  r >= 1 - 97/T  ->  p = 97/T
// exactly (integer T; the floor drops out of the win condition).
// Payout at stake 100 = T points (targets here stay below the cap).
function limboTheory(targetCents) {
  const p = 97 / targetCents;
  return { mean: p * targetCents, variance: p * (1 - p) * targetCents * targetCents, winRate: p };
}
function limboLine(libs, targetCents) {
  return {
    id: `limbo-target-${targetCents}`,
    game: "limbo",
    desc: `target=${(targetCents / 100).toFixed(2)}x`,
    theory: limboTheory(targetCents),
    play(server, client, nonce) {
      const r = libs.fair.rFor(server, client, nonce);
      const result = libs.limbo.limboResultCents(r);
      return libs.limbo.isLimboWin(result, targetCents) ? libs.crash.payoutFor(STAKE, targetCents, MAX_PAYOUT) : 0;
    },
  };
}

// ---------------------------------------------------------------- Crash
// Round crash = roundCrashCents(seed, round, 100000) (settings default
// cap). Auto-cash at C: planFromCrashCents pays iff min(C, capCeil) <=
// crashCents — ties WIN (review fix, pinned by CRASH-TIE below).
// P(crash >= C) = 97/C by the same inversion as Limbo (C <= 10000 here,
// so neither the round cap nor the payout cap binds).
function crashTheory(cashoutCents) {
  const p = 97 / cashoutCents;
  return { mean: p * cashoutCents, variance: p * (1 - p) * cashoutCents * cashoutCents, winRate: p };
}
function crashLine(libs, cashoutCents) {
  return {
    id: `crash-auto-${cashoutCents}`,
    game: "crash",
    desc: `auto-cashout=${(cashoutCents / 100).toFixed(2)}x`,
    theory: crashTheory(cashoutCents),
    play(server, client, round) {
      const crash = libs.rounds.roundCrashCents(server, round + 1, 100000);
      const plan = libs.crash.planFromCrashCents(crash, STAKE, cashoutCents, MAX_PAYOUT);
      return plan.winCeilCents !== null ? libs.crash.payoutFor(STAKE, plan.winCeilCents, MAX_PAYOUT) : 0;
    },
  };
}

// ---------------------------------------------------------------- Hi-Lo
// A faithful miniature of server.ts stepHiLo (see README semantics map):
// card 0 is the deal (draw index 0); EVERY later draw — guess or skip —
// takes the next index. A skip replaces the current card with the draw.
// A guess wins iff the drawn rank is >= current (higher) or <= current
// (lower): EQUAL RANK WINS BOTH WAYS (hilo.ts isCorrectGuess).
// Multiplier after a correct guess: floor(mult * 97 * 13 / (100 * win))
// where win = winning ranks out of 13 (stepMultiplierCents).
// Cash-out is allowed only after >= 1 correct guess (advanceHiLo).
//
// bugC2=true reproduces the pre-fix server rule (draw at cards.length;
// a skip leaves the length unchanged, so the next guess redraws the
// card the skip just revealed and cannot lose). Used ONLY by the
// harness self-test to prove the skip lines can detect the exploit.
export function playHiLo(libs, server, client, nonce, script, bugC2 = false) {
  const { drawCard, isCorrectGuess, stepMultiplierCents } = libs.hilo;
  let cards = [drawCard(server, client, nonce, 0)];
  let nextIndex = 1;
  let mult = 100;
  let correct = 0;
  const indices = [0];
  const draw = () => {
    const idx = bugC2 ? cards.length : nextIndex;
    const card = drawCard(server, client, nonce, idx);
    indices.push(idx);
    nextIndex = idx + 1;
    return card;
  };
  for (let s = 0; s < script.skips; s++) {
    const next = draw();
    cards[cards.length - 1] = next; // skip replaces the current card
  }
  // Guess phase: `script.guesses` correct guesses (default 1), then the
  // player cashes out (advanceHiLo requires >= 1 correct). A wrong guess
  // at any step busts the bet.
  const guesses = script.guesses ?? 1;
  let finalCard = cards[cards.length - 1];
  for (let g = 0; g < guesses; g++) {
    const current = cards[cards.length - 1];
    const action = script.guess === "optimal"
      ? (13 - current.rank >= current.rank + 1 ? "higher" : "lower")
      : script.guess;
    const next = draw();
    finalCard = next;
    if (!isCorrectGuess(action, current.rank, next.rank)) {
      return { payout: 0, win: false, indices, finalCard: next };
    }
    mult = stepMultiplierCents(mult, current.rank, action);
    cards.push(next);
    correct++;
  }
  const payout = correct >= 1 ? libs.crash.payoutFor(STAKE, mult, MAX_PAYOUT) : 0;
  return { payout, win: true, indices, finalCard };
}

// One-step theories by exact enumeration over the 13 equally likely
// dealt ranks. First-step multiplier from 100 cents, restated from the
// published formula: floor(100 * 97 * 13 / (100 * win)) = floor(1261/win).
function hiloTheory(guess) {
  let mean = 0, m2 = 0, winRate = 0;
  for (let idx = 0; idx < 13; idx++) {
    const win = guess === "higher" ? 13 - idx
      : guess === "lower" ? idx + 1
      : Math.max(13 - idx, idx + 1); // optimal
    const p = win / 13;
    const mult = Math.floor(1261 / win);
    mean += (p * mult) / 13;
    m2 += (p * mult * mult) / 13;
    winRate += p / 13;
  }
  return { mean, variance: m2 - mean * mean, winRate };
}
function hiloLine(libs, id, desc, script, theoryGuess) {
  const theory = (script.guesses ?? 1) === 1 ? hiloTheory(theoryGuess) : hiloTheoryMulti(theoryGuess, script.guesses);
  return {
    id, game: "hi_lo", desc, theory,
    play(server, client, nonce) {
      return playHiLo(libs, server, client, nonce, script).payout;
    },
    winOf(server, client, nonce) {
      return playHiLo(libs, server, client, nonce, script).win;
    },
  };
}

// Multi-step theory by exact recursion over the 13 next ranks. The
// strategy's action rule is the sim's (optimal = larger winning-rank
// count, ties to 'higher'); the step multiplier is restated from the
// published formula floor(mult * 97 * 13 / (100 * win)); the terminal
// payout applies the stake-100 cap arithmetic. Returns the first two
// moments of the payout over the uniform dealt rank.
export function hiloTheoryMulti(guess, guesses) {
  const memo = new Map();
  const actionFor = (rank) => guess === "optimal"
    ? (13 - rank >= rank + 1 ? "higher" : "lower") : guess;
  function moments(rank, mult, stepsLeft) {
    const key = `${rank}|${mult}|${stepsLeft}`;
    if (memo.has(key)) return memo.get(key);
    const action = actionFor(rank);
    const win = action === "higher" ? 13 - rank : rank + 1;
    const nextMult = Math.floor((mult * 97 * 13) / (100 * win));
    let e = 0, m2 = 0;
    for (let next = 0; next < 13; next++) {
      const correct = action === "higher" ? next >= rank : next <= rank;
      if (!correct) continue;
      if (stepsLeft === 1) {
        const pay = Math.min(MAX_PAYOUT, nextMult);
        e += pay / 13; m2 += (pay * pay) / 13;
      } else {
        const [se, sm2] = moments(next, nextMult, stepsLeft - 1);
        e += se / 13; m2 += sm2 / 13;
      }
    }
    const out = [e, m2];
    memo.set(key, out);
    return out;
  }
  let mean = 0, m2 = 0, winRate = 0;
  for (let rank = 0; rank < 13; rank++) {
    const [e, s2] = moments(rank, 100, guesses);
    mean += e / 13; m2 += s2 / 13;
  }
  // Win rate for a multi-step line = P(all guesses correct), from the
  // same recursion with payout replaced by the indicator's moments —
  // recomputed cheaply via a parallel walk.
  const winMemo = new Map();
  function winProb(rank, stepsLeft) {
    const key = `${rank}|${stepsLeft}`;
    if (winMemo.has(key)) return winMemo.get(key);
    const action = actionFor(rank);
    let p = 0;
    for (let next = 0; next < 13; next++) {
      const correct = action === "higher" ? next >= rank : next <= rank;
      if (!correct) continue;
      p += (stepsLeft === 1 ? 1 : winProb(next, stepsLeft - 1)) / 13;
    }
    winMemo.set(key, p);
    return p;
  }
  for (let rank = 0; rank < 13; rank++) winRate += winProb(rank, guesses) / 13;
  return { mean, variance: m2 - mean * mean, winRate };
}

// ---------------------------------------------------------------- lines
export function buildLines(libs) {
  return [
    diceLine(libs, "under", 50),
    diceLine(libs, "over", 10),
    diceLine(libs, "under", 96),
    diceLine(libs, "under", 1),
    limboLine(libs, 101),
    limboLine(libs, 200),
    limboLine(libs, 1000),
    limboLine(libs, 5000),
    crashLine(libs, 101),
    crashLine(libs, 200),
    crashLine(libs, 1000),
    hiloLine(libs, "hilo-optimal-1", "one optimal guess, then cash out", { skips: 0, guess: "optimal" }, "optimal"),
    hiloLine(libs, "hilo-higher-1", "one 'higher' guess, then cash out", { skips: 0, guess: "higher" }, "higher"),
    hiloLine(libs, "hilo-skip1-optimal-1", "C2 line: skip once, one optimal guess, cash out", { skips: 1, guess: "optimal" }, "optimal"),
    hiloLine(libs, "hilo-skip3-optimal-1", "C2 line: skip 3x, one optimal guess, cash out", { skips: 3, guess: "optimal" }, "optimal"),
    hiloLine(libs, "hilo-optimal-3", "three optimal guesses, then cash out", { skips: 0, guess: "optimal", guesses: 3 }, "optimal"),
    hiloLine(libs, "hilo-higher-3", "three 'higher' guesses, then cash out", { skips: 0, guess: "higher", guesses: 3 }, "higher"),
    hiloLine(libs, "hilo-skip1-optimal-3", "skip once, three optimal guesses, cash out", { skips: 1, guess: "optimal", guesses: 3 }, "optimal"),
    hiloLine(libs, "hilo-optimal-5", "five optimal guesses, then cash out", { skips: 0, guess: "optimal", guesses: 5 }, "optimal"),
  ];
}

// ---------------------------------------------------------------- named cases
// Deterministic, non-statistical pins: known-answer vectors from the
// production docs, the crash tie rule, and the C2 draw-index sequence.
export function namedCases(libs) {
  const cases = [];
  const t = (id, ok, detail) => cases.push({ id, ok, detail });

  const doc = { server: "blaze-doc-example-server-seed", client: "blaze-doc-example-client" };
  const d = libs.dice.diceOutcome(doc.server, doc.client, 7, "under", 50);
  t("KNOWN-DICE", d.roll === 15.46, `doc example roll=${d.roll} (expect 15.46)`);

  const lr = libs.limbo.limboResultCents(libs.fair.rFor("743b80e4a35e1e9a0b635ee2806dde4654e7ab9fa6f1a7f89484d2898ca5dcd9", "limbo-player-42", 3));
  t("KNOWN-LIMBO", lr === 1480, `doc example result=${lr} (expect 1480 = 14.80x)`);

  const cc = libs.rounds.roundCrashCents("8f27cab263f2da970c3d1af529929b091c937a6efa7c299688ef405c6dcbc4d6", 70, 100000);
  t("KNOWN-CRASH", cc === 189, `round 70 crash=${cc} (expect 189 = 1.89x)`);

  // Crash tie: find a round that crashes at exactly 2.00x and prove an
  // auto-cashout set at exactly the crash point PAYS (review fix:
  // planFromCrashCents uses ceil <= rawCrashCents).
  let tieRound = -1;
  for (let r = 1; r <= 20000 && tieRound < 0; r++) {
    if (libs.rounds.roundCrashCents("blaze-replay-tie-seed", r, 100000) === 200) tieRound = r;
  }
  if (tieRound < 0) {
    t("CRASH-TIE-200", false, "no round with crash=200 found in 20000 rounds (unexpected)");
  } else {
    const plan = libs.crash.planFromCrashCents(200, STAKE, 200, MAX_PAYOUT);
    t("CRASH-TIE-200", plan.winCeilCents === 200, `round ${tieRound} crashes at 2.00x; auto-cash at 2.00x winCeil=${plan.winCeilCents} (expect 200 = pays)`);
  }
  const above = libs.crash.planFromCrashCents(199, STAKE, 200, MAX_PAYOUT);
  t("CRASH-ABOVE-200", above.winCeilCents === null, `crash 1.99x vs auto-cash 2.00x winCeil=${above.winCeilCents} (expect null = bust)`);

  // Hi-Lo C2 sequence: with the doc seeds (nonce 7) the cards at draw
  // indices 0,1 are 3H, KC. Play skip -> optimal guess and prove the
  // draws consumed indices 0,1,2 in order — the guess was resolved
  // against the card at index 2, NOT a redraw of the index-1 card the
  // skip revealed (the pre-fix behaviour that made the guess unlosable).
  const seq = playHiLo(libs, doc.server, doc.client, 7, { skips: 1, guess: "optimal" });
  const card2 = libs.hilo.drawCard(doc.server, doc.client, 7, 2);
  t("HILO-C2-SEQUENCE",
    JSON.stringify(seq.indices) === "[0,1,2]" && seq.finalCard.rank === card2.rank && seq.finalCard.suit === card2.suit,
    `indices=${JSON.stringify(seq.indices)} final=${libs.hilo.cardLabel(seq.finalCard)} (expect indices [0,1,2], final = draw at index 2)`);

  // The property that made C2 fatal, pinned as deliberate behaviour:
  // equal rank wins on BOTH actions.
  t("HILO-EQUAL-WINS",
    libs.hilo.isCorrectGuess("higher", 5, 5) === true && libs.hilo.isCorrectGuess("lower", 5, 5) === true,
    "equal rank wins on higher and on lower (isCorrectGuess)");

  return cases;
}
