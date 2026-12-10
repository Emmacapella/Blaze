# Million-round replay harness — Phases 1 + 2

Replays fixed-seed rounds through the repo's **own** wager engine
functions and proves each game's return-to-player matches its derived
value — the net that catches the next C2 (Hi-Lo skip) or Crash-tie
defect before it ships. Non-production tooling: nothing here is
imported by the app.

Phase 1: Crash, Dice, Limbo, Hi-Lo. Phase 2 adds Wheel, Plinko,
Mines, Keno, Coin Flip, Hash Dice, Double, Tower and multi-step
Hi-Lo ladders — 83 simulation lines. The MAXWIN named cases
(`maxwin.mjs`) pin Emmanuel's 7 Dec 2026 payout-cap ruling per game,
bringing the named cases to 34 (15 known-answer/semantics pins + 9
MAXWIN + 10 Crash seed-chain cases in `chain.mjs`, which run
`verifyClient.verifyCrashChain` against a deterministic test chain). Per-line round counts are set by variance need (see
`rounds` in the game files; Keno and Mines run fewer, costlier
rounds).

## Run

```
npm run replay              # full: 1M rounds/line (master seed A) + 250k x2 confirmation reps
npm run replay -- --fast    # 100k/line smoke run
npm run replay -- --selftest  # also prove the harness catches the C2 mutant
npm run replay -- --named-only  # named cases only (incl. MAXWIN), no simulation lines
```

Exit code 1 on any failure. Every run writes `report.json`
(git-ignored) with per-line theory, simulated RTP, z-scores and
timings.

## Method

- **Theories are derived independently** in `games.mjs` — from counting
  arguments (Dice: exactly 100c of 10001 roll values win; Limbo/Crash:
  `P(result >= T) = 97/T` by inverting the published formula, the floor
  drops out of the win condition; Hi-Lo: exact enumeration over the 13
  dealt ranks with the published first-step multiplier
  `floor(1261/win)`) — never by calling the function under test. A
  changed constant or comparison in a lib moves the simulation away
  from the theory and fails the run.
- **Statistics:** per-line z-test with the *exact* theoretical
  variance (not sample variance), fail at |z| > 4, three fixed master
  seeds per line, all reps must pass.
- **Named cases** pin deterministic behaviour: known-answer vectors
  from the production docs (Dice 15.46, Limbo 14.80x, Crash round 70 =
  1.89x), the **Crash tie rule** (an auto-cashout set exactly at the
  crash point pays), the **Hi-Lo C2 draw sequence** (a skip
  consumes a draw; the following guess resolves against the *next*
  index, never a redraw of the revealed card), and the **MAXWIN cap
  cases**: a bet reaching the 10,000-point cap settles at exactly
  10,000 through one `settle_bet` RPC with the game's max-win marker
  (Crash/Coin Flip `reason: "cap"`, Mines `maxWin: true`, Tower/Hi-Lo/
  Plinko/Double display rule `payout > 0 && payout >= cap`). Step-game
  cases (Mines/Tower/Hi-Lo/Coin Flip) also assert the settle carries
  `p_expected_v` equal to the live state's version; instant/round
  games assert it is absent. The
  MAXWIN cases execute `server.ts` itself (transpiled by the runner)
  against a fake Supabase client that captures the RPC arguments —
  they pin the settle call the server makes, not a re-derivation of
  it.
- **`--selftest`** replays the Hi-Lo skip line under the pre-fix C2
  draw rule (draw at `cards.length`) and requires the harness to flag
  the resulting ~100% win rate — proof the tests can fail.

## Semantics map (what the simulations model, and where the server does it)

All lines stake 100 points, payout cap 10,000 (the `wager` settings
defaults from migration-010); payouts go through the libs'
`payoutFor(stake, cents, cap)` exactly as `server.ts` settles them.

| Game | Simulation calls | Server path mirrored |
|---|---|---|
| Dice | `diceOutcome(seed, client, nonce, mode, chance)`; win -> `payoutFor(stake, outcome.payoutCents, cap)` | `advanceDiceBet` in `src/lib/wager/server.ts` |
| Limbo | `limboResultCents(rFor(seed, client, nonce))`; win iff `isLimboWin(result, T)` -> `payoutFor(stake, T, cap)` | `advanceLimboBet` |
| Crash | `roundCrashCents(seed, round, 100000)`; `planFromCrashCents(crash, stake, autoCents, cap)`; win iff `winCeilCents != null` (ties pay) | `advanceRoundBet` / `resolveCrash` |
| Hi-Lo | Miniature port of `stepHiLo` in `games.mjs` (`playHiLo`): deal at index 0, every draw (guess or skip) takes the next index, skip replaces the current card, equal rank wins both ways, multiplier via `stepMultiplierCents`, cash-out only after >= 1 correct guess | `stepHiLo` / `advanceHiLo` |
| Wheel | `wheelPositionFromU(wheelUFromDigest(hmacDigest(...)), segments)` into `wheelLayout(segments, risk)` (lib data); theory: uniform position over the layout | `advanceWheelBet` |
| Plinko | `plinkoPath(seed, client, nonce, rows)`; slot = #R; `plinkoMultiplierCents(mode, rows, slot)`; theory: Binomial(rows, 1/2) over the table (lib data) | `advancePlinkoBet` |
| Mines | `initialState` + `stateAfterSafePick` in tile order 0,1,2,...; theory: survival C(25-m,k)/C(25,k) x the published ladder | `stepMines` / `advanceMines` |
| Keno | `drawFor` + `countHits` on picks {1..p}; `kenoPayout`; theory: hypergeometric over the paytable (lib data) | `advanceKenoBet` |
| Coin Flip | `flipFor(seed, client, nonce, round)` series, always heads; theory: (1/2)^k x 97x2^k cents | `stepCoinFlip` / `advanceCoinFlip` |
| Hash Dice | `rollFor` + `isHashDiceWin(roll, winCountFor(target), side)`; theory: roll uniform on 0..99999, win count floor(9,700,000/target) | `advanceHashDiceBet` |
| Double | `doubleResultValue(seed, round)`; win iff `isWinningColor`; theory: segment counts (7 red / 7 black / 1 diamond) x x2/x14 — RTP 93.33, the deliberate 6.7% edge | `advanceDoubleBet` |
| Tower | `trapsForFloor(seed, client, nonce, floor, diff)`, always tile 0; theory: (safe/tiles)^k x the published ladder floor(97 x (tiles/safe)^k) | `stepTower` / `advanceTower` |

**Fidelity limit, stated plainly:** the statistical lines run the
pure engine libs headless under the modelled semantics above; the
Hi-Lo port is a deliberate miniature of `stepHiLo` — if that
function's semantics change, the port and this map must change with
it. The MAXWIN cases go one step further and execute `server.ts`
against a fake Supabase client, but the fake captures RPC arguments
rather than running Postgres: the `settle_bet` RPC body (cap check,
version guard, ledger credit) and the components' rendering are not
executed here.

**The payout cap is part of the model.** At stake 100 the
10,000-point cap truncates any multiplier above 100x, and the theories
apply it (`min(cap, mult)`) — so a few lines verify at RTPs well below
0.97, faithfully: Plinko nightmare-12 (edge slot 742.35x pays 100x ->
realised ~0.654), Plinko nightmare-16 (~0.956), Mines 10 mines / 8
picks (ladder 163.03x pays 100x -> ~0.595). The underlying tables and
ladders are exactly in spec (all 27 Plinko tables' uncapped EVs sit in
[0.9659, 0.9700]); the truncation is the global cap's interaction with
high-multiplier outcomes at this stake, visible here because the
harness models the whole settle path. Limbo targets above 100x are
excluded at stake 100 for the same reason.
